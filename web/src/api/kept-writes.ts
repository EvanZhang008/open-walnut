/**
 * A press or words of the user on a thread, kept in this browser until the server took it.
 *
 * A write of a thread card must survive a server that cannot be reached: sent only once, it would be
 * lost and the user would have to repeat it. So each one is stored here BEFORE it is sent
 * (localStorage, one key per write), and is removed when the server answered it:
 *  - while the server cannot be reached it is sent again, at once when the socket is back and every
 *    few seconds besides; its promise stays open meanwhile, so the card stays as the user left it;
 *  - a reload or a closed tab loses nothing: the next page of this browser takes over what an ended
 *    page left (resumeKeptWrites; a Web Lock per write says whose page still carries it);
 *  - it is applied once: every try carries the one op id (src/web/middleware/op-id.ts answers a
 *    repeated id with the first answer), a session send its one user line (core/sessions/send-once.ts);
 *  - a late one never lands on news the user did not see: from the second try on it says how long ago the press was
 *    (`pressed_ago`), and the server refuses it when the card has news since (core/org/held-press.ts);
 *  - two writes of one thread go in the order they were made.
 *  - one that was said and sent before its words were ready is heard first (voice/kept-voice.ts); one
 *    that cannot be heard stays kept, with its recording, till the user has it heard again or types it.
 * Only an answer of the server's ends it as not saved, and then the card says so.
 *
 * Every write of a thread card goes through here: tests/web/kept-writes-guard.test.ts.
 */
import { holdUnsavedWork } from '@/utils/unsaved-work';
import { log } from '@/utils/log';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './client';
import { ApiError } from './api-error';
import { errorBodyCode } from './coming-back-codes';
import { mintOpId } from './op-id';
import { writeRetryable } from './write-retry';
import { isConnectionFailure } from '@/hooks/send-auto-retry';
import { wsClient } from './ws';
import { VoiceUnheard, dropVoice, hearVoice, type KeptVoice } from '@/voice/kept-voice';
import { voiceIn, withWords } from '@/voice/said-now';
import { buildImageRefsPayload } from './image-upload';
import { isTransientUploadError } from './upload-retry';
import type { ImageAttachment } from './chat';
import { SERVER_UPDATING, serverSays } from '@/utils/server-sends';

export const KEPT_PREFIX = 'walnut.kept-write:';
const LOCK = 'walnut-kept-write:';
/** The wait before each try after the first; the last one repeats. The socket's return ends any of them. */
const WAITS_MS = [600, 1_500, 3_000, 5_000];
/** The card says it is kept only once the server was away this long: a restart by handover is over before. */
const SAY_AFTER_MS = 1_500;
/** A server that answers, and fails, is asked this often; one that cannot be reached, until KEPT_MAX_MS. */
const FAILED_TRIES = 5;
const CUT_TRIES = 3;
const SLOW_TRIES = 3;
/** Past this it is no longer sent by itself. The server knows an op id for 30 days (ledger.ts). */
export const KEPT_MAX_MS = 3 * 24 * 60 * 60_000;
/** How long a card goes on saying that one from an earlier page was not saved. */
const REFUSED_MS = 24 * 60 * 60_000;

export interface KeptWrite {
  id: string;
  /** The op id its next try carries: `id`, unless a restart cut one mid-write (op_cut_by_restart). */
  opId: string;
  /** When he pressed (ISO), and which of that page's it was. */
  at: string;
  n?: number;
  method: 'POST' | 'PATCH' | 'PUT' | 'DELETE' | 'words';
  /** The route; for a session send, the session. */
  path: string;
  body?: Record<string, unknown>;
  quiet?: number[];
  /** The thread it is on: one thread's writes go in order, and its card says what became of a late one. */
  thread?: string;
  /** Writes that go in the order he made them, where that is not one thread's. */
  order?: string;
  /** The node whose list holds the card. */
  node?: string;
  /** Which control it came from (thread-write-failure.tsx WriteHow). */
  how?: string;
  /** The server judges a late one against the card as it is by then: it is told when he pressed. */
  judged?: true;
  /** Worth nothing after this time (a snooze whose end passed). */
  over?: string;
  /** Not safe to run again when a restart cut it mid-write: said as not sent. */
  once?: true;
  /** His words are the draft of one of these keys, or of a part of it (`<key>:...`): gone once they went, back when they did not. */
  drafts?: string[];
  /** What the server must say it takes (utils/server-sends.ts), asked before each try: another build may be back. */
  needs?: string;
  /** Its pictures, till each is uploaded: the body then names them. */
  pictures?: ImageAttachment[];
  /** Said, not typed, and sent before its words were ready: heard here first, then the body holds them (voice/said-now.ts). */
  voice?: KeptVoice;
  /** How often hearing it ran out of time. */
  slow?: number;
  /** Its voice could not be made words: it stays kept with its recording, and goes when the person says so (retryUnheard, dropUnheard). */
  unheard?: { why: string; at: string };
  /** Not sent before this time (ISO): he can still take it back (holdPress). */
  after?: string;
  /** The press it belongs to (Hold), on this page. */
  hold?: string;
  /** Its first try did not get through. */
  waited?: true;
  /** The server refused it on a page he has left: why, for its card, until he acts there. */
  refused?: { why: string; at: string };
}
export type NewKept = Omit<KeptWrite, 'id' | 'opId' | 'at' | 'n' | 'waited' | 'refused' | 'unheard' | 'after' | 'hold'>;

/** What the caller is told while its write waits. */
export interface KeptOpts { onWaiting?: () => void; /** Its voice is words now: the message's whole text. */ onWords?: (text: string) => void }

/** The server was not there for what goes before the write (a picture's upload, what it takes): tried again. */
class NotYet extends Error {}

/** Said in the quiet colour while the server is away: what he did is kept and goes by itself. English UI text. */
export const KEPT_WORDS = 'Saved here. It goes through when Walnut is back.';
/** A Snooze whose time passed while the server was away. English UI text. */
export const OVER_WORDS = 'Not snoozed: its time passed while Walnut was away.';
/** One kept longer than KEPT_MAX_MS. English UI text. */
export const TOO_OLD_WORDS = 'Not sent: Walnut was away for more than 3 days.';
/** English UI text. */
export const TOO_SLOW = 'Turning it into words took too long.';
/** A kept write that came too late to mean anything: its message says why, for him. */
export class KeptTooLate extends Error {}
/** He took it back before it was sent. */
export class TakenBack extends Error {}

// ── The store: one key per write, so two windows never write over each other's ──

function store(w: KeptWrite): boolean {
  try { localStorage.setItem(KEPT_PREFIX + w.id, JSON.stringify(w)); changed(); return true; } catch { return false; }
}
const forget = (id: string): void => { try { localStorage.removeItem(KEPT_PREFIX + id); changed(); } catch { /* storage off */ } };
const watchers = new Set<() => void>();
const changed = (): void => { for (const fn of [...watchers]) fn(); };
function read(key: string): KeptWrite | null {
  try {
    const w = JSON.parse(localStorage.getItem(key) ?? 'null') as Partial<KeptWrite> | null;
    return w && typeof w.id === 'string' && typeof w.opId === 'string' && typeof w.at === 'string' && typeof w.method === 'string' && typeof w.path === 'string' ? w as KeptWrite : null;
  } catch { return null; }
}
function onDisk(): KeptWrite[] {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => k.startsWith(KEPT_PREFIX));
    return keys.flatMap((k) => { const w = read(k); return w ? [w] : []; });
  } catch { return []; }
}
/** Whether something he did in this browser still waits for Walnut: the page's own offline line says it is saved (layout/ConnectionLine.tsx). */
export const keptWaiting = (): boolean => onDisk().some((w) => !!w.waited && !w.refused && !w.unheard);
/** Told when what is kept changes, in this window or another. */
export function onKeptChange(fn: () => void): () => void {
  watchers.add(fn);
  if (typeof window !== 'undefined') window.addEventListener?.('storage', fn);
  return () => { watchers.delete(fn); if (typeof window !== 'undefined') window.removeEventListener?.('storage', fn); };
}
/** Every write this browser keeps, the oldest first; a refusal nobody needs any more goes. */
export function keptWrites(now = Date.now()): KeptWrite[] {
  const all = onDisk();
  const old = all.filter((w) => w.refused && now - Date.parse(w.refused.at) > REFUSED_MS);
  for (const w of old) forget(w.id);
  return all.filter((w) => !old.includes(w)).sort(byPress);
}
const byPress = (a: KeptWrite, b: KeptWrite): number => a.at.localeCompare(b.at) || (a.n ?? 0) - (b.n ?? 0) || a.id.localeCompare(b.id);

/** One refused on an earlier page stays kept, with why, for its card (keptRefusals). */
export function keepRefusal(w: KeptWrite, why: string): void { const { body: _said, pictures: _shown, drafts: _boxes, ...kept } = w; store({ ...kept, refused: { why, at: new Date().toISOString() } }); }
/** One he took back whose words no field took: they stay kept, for him to send or let go (unheardWrites). */
export function keepUnsent(w: KeptWrite, why: string): void { const { after: _wait, hold: _press, ...kept } = w; store({ ...kept, unheard: { why, at: new Date().toISOString() } }); }
/** He acted on the thread: what an earlier page could not save there is no longer said. */
export function forgetRefusals(thread: string): void { for (const w of keptWrites()) if (w.refused && w.thread === thread) forget(w.id); }

// ── Sending ──

/** Sends a session message (session-send.ts deliver); set there, so this file imports no sender. */
let sendWords: ((body: Record<string, unknown>) => Promise<unknown>) | null = null;
export function setKeptSender(send: (body: Record<string, unknown>) => Promise<unknown>): void { sendWords = send; }

/** Its voice made words, which take the clip's place in the write. */
async function hearIn(w: KeptWrite, told: KeptOpts): Promise<void> {
  const voice = w.voice;
  if (!voice) return;
  const text = await hearVoice(voice, (id) => { voice.recordingId = id; store(w); }).catch((err: unknown) => {
    // An engine that never ends is no server that is away: a few times, then he hears of it.
    const slow = /time(d )?.?out/i.test(String(err)), tries = slow ? (w.slow = (w.slow ?? 0) + 1) : 0;
    throw err instanceof VoiceUnheard ? err : tries >= SLOW_TRIES ? new VoiceUnheard(TOO_SLOW) : new NotYet(String(err));
  });
  w.body = withWords(w.body, voice, text);
  delete w.voice;
  store(w);
  void dropVoice(voice);
  told.onWords?.(text);
}

async function attempt(w: KeptWrite, told: KeptOpts): Promise<unknown> {
  if (w.needs) {
    const takes = await serverSays(w.needs);
    if (takes === null) throw new NotYet('Walnut did not say what it takes');
    if (!takes) throw new Error(SERVER_UPDATING);
  }
  await hearIn(w, told);
  if (w.pictures) {
    const refs = await buildImageRefsPayload(w.pictures).catch((err: unknown) => { throw isTransientUploadError(err) ? new NotYet(String(err)) : err; });
    w.body = { ...w.body, ...refs };
    delete w.pictures;
    store(w);
  }
  // How long ago, never a time of this browser's clock: the server's own clock dates it.
  const late = w.waited ? { pressed_ago: Math.max(0, Date.now() - Date.parse(w.at)) } : {};
  if (w.method === 'words') {
    if (!sendWords) throw new Error('No sender for a kept message');
    return sendWords({ ...w.body, ...late });
  }
  const body = w.judged ? { ...w.body, ...late } : w.body;
  const opts = { opId: w.opId, ...(w.quiet ? { quietStatuses: w.quiet } : {}) };
  if (w.method === 'PATCH') return apiPatch(w.path, body, opts);
  if (w.method === 'PUT') return apiPut(w.path, body, opts);
  if (w.method === 'DELETE') return apiDelete(w.path, opts);
  return apiPost(w.path, body, opts);
}

/** No answer, or a proxy's or a host's word that the server is away: it is sent again for as long as it is kept. */
const away = (err: unknown): boolean => !(err instanceof ApiError) || err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504;
/** The socket is open and the server still starts (it takes no message yet), or a server that needs the Mac, which is away. */
const notReady = (err: unknown): boolean => err instanceof Error && (/^Unknown method: /.test(err.message) || (err as { code?: unknown }).code === 'needs_leader');
function comesBack(w: KeptWrite, err: unknown): boolean {
  if (err instanceof NotYet) return true;
  if (err instanceof VoiceUnheard) return false;
  if (err instanceof Error && err.message === SERVER_UPDATING) return false;
  return w.method === 'words' ? isConnectionFailure((err as Error)?.message) || notReady(err) : writeRetryable(err);
}
/** The server that ran it stopped halfway, and refuses that id for good: it may have been saved. */
const cut = (err: unknown): boolean => err instanceof ApiError && errorBodyCode(err.body) === 'op_cut_by_restart';

const sleepers = new Set<() => void>();
const wake = (): void => { for (const fn of [...sleepers]) fn(); };
let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  wsClient.onConnectionChange?.((state) => { if (state === 'connected') wake(); });
  if (typeof window !== 'undefined') window.addEventListener?.('online', wake);
}
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); sleepers.delete(done); resolve(); };
    const timer = setTimeout(done, ms);
    sleepers.add(done);
  });
}

/** The writes this page carries now. */
const live = new Map<string, { w: KeptWrite; done: Promise<unknown> }>();
const lineOf = (w: KeptWrite): string | undefined => w.order ?? w.thread;
/** What he did there before and is not answered yet: it goes first, so an older one tried again never undoes a newer one. */
const ahead = (w: KeptWrite) => [...live.values()].filter((l) => l.w.id !== w.id && !!lineOf(w) && lineOf(l.w) === lineOf(w) && byPress(l.w, w) < 0);

/** The thread as it stands, when it shows what a cut try of `w` was to do. */
async function doneAlready(w: KeptWrite): Promise<unknown> {
  const owner = w.body?.owner;
  const now = await apiGet<{ thread?: { closed?: unknown; snoozed?: unknown } }>(w.path, typeof owner === 'string' ? { owner } : undefined).catch(() => null);
  return (w.body?.close && now?.thread?.closed) || (w.body?.snooze && now?.thread?.snoozed) ? now : null;
}

// ── A press that can be taken back before it is sent ──

/** One press of his whose write waits: which writes are its own is said by the thread it is on, never by when they came. */
interface Hold { id: string; thread: string; until: number; after: number; back?: true; went?: true; claimed?: true; /** Its own write came: once he took it back, what he writes next is another. */ wrote?: true; /** Made on a page that ended (heldAgain). */ over?: true }
const holds: Hold[] = [];
/** A press writes a moment after it (its card is drawn first); a later write on the thread is another press's. */
const PRESS_MS = 5_000;
const NO_ANSWER = new Set(['ack', 'snooze', 'watch', 'undo', 'unread', 'take-back']);
/** What his press on `thread` answers is sent only after `ms`; till then takeBackHeld undoes it with nothing sent. */
export function holdPress(thread: string, ms: number): void {
  const now = Date.now();
  for (let i = holds.length - 1; i >= 0; i--) if (holds[i]!.after + PRESS_MS < now) holds.splice(i, 1);
  holds.push({ id: mintOpId(), thread, until: now + PRESS_MS, after: now + ms });
}
const holdOf = (made: NewKept): Hold | undefined => (made.thread && !NO_ANSWER.has(made.how ?? '') ? holds.filter((h) => h.thread === made.thread && Date.now() < h.until && !h.wrote).pop() : undefined);
const heldFor = (w: KeptWrite): number => (w.after ? Date.parse(w.after) - Date.now() : 0);
const ownHold = (w: KeptWrite): Hold | undefined => (w.hold ? holds.find((h) => h.id === w.hold) : undefined);
/** A press whose page ended before it went: it waits here for what is left of it, and this page can take it back. */
function heldAgain(w: KeptWrite): Hold | undefined {
  if (!w.hold || !w.thread || heldFor(w) <= 0) return undefined;
  const h: Hold = { id: w.hold, thread: w.thread, until: 0, after: Date.parse(w.after!), over: true };
  holds.push(h);
  changed();
  return h;
}
/** The threads of the presses taken over so and not given to anyone yet (claimHold). */
export const heldOver = (): string[] => holds.filter((h) => h.over && !h.claimed && heldUntil(h.id) !== null).map((h) => h.thread);
const heldWrites = (): KeptWrite[] => keptWrites().filter((w) => w.thread && !w.refused && !w.unheard && heldFor(w) > 0 && !ownHold(w)?.back);
/** The threads with an answer of his that has not gone yet, whichever page made it. */
export const heldThreads = (): ReadonlySet<string> => new Set(heldWrites().map((w) => w.thread!));
/** Those with one a page made that ended since: what this page shows of them does not know it. */
export const heldBefore = (): ReadonlySet<string> => new Set(heldWrites().filter((w) => Date.parse(w.at) < performance.timeOrigin).map((w) => w.thread!));
/** What the press of `hold` chose, as the card says it: known from the write itself, so after a reload too. */
export const heldPick = (hold: string): string => { const b = keptWrites().find((w) => w.hold === hold)?.body, pick = b?.threadPick; return typeof pick === 'string' ? `Chose ${pick}` : ''; };
/** The hold of the press he just made on `thread`, for who undoes it; each is given once, so what he does there next has none. */
export function claimHold(thread: string): string | undefined {
  const h = holds.filter((x) => x.thread === thread && !x.claimed && !x.back).pop();
  if (h) h.claimed = true;
  return h?.id;
}
/** The view that had them is drawn anew and does not know them any more: each that still waits is there to be taken over, as after a reload. */
export function releaseHolds(): void { for (const h of holds) if (h.claimed && heldUntil(h.id) !== null) { h.claimed = undefined; h.over = true; } }
/** When it goes out (ms); null: it went, or he took it back. */
export function heldUntil(hold: string): number | null {
  const h = holds.find((x) => x.id === hold);
  return h && !h.back && !h.went && h.after > Date.now() ? h.after : null;
}
/** Take that press back: nothing of it is sent, a write it still makes included, and each caller hears it did not go. False: too late. */
export function takeBackHeld(hold: string): boolean {
  if (heldUntil(hold) === null) return false;
  const h = holds.find((x) => x.id === hold)!;
  h.back = true;
  tookBack.add(h.thread);
  wake();
  changed();
  return true;
}
/** What did not go on `thread` last is what he took back: nothing to say of it. Until he writes there again. */
export const wasTakenBack = (thread: string): boolean => tookBack.has(thread);
const tookBack = new Set<string>();

/** When what he sent on a thread last did not go, and why nothing says so elsewhere: the view that moved on with it brings it back. */
const notSent = new Map<string, { at: number; w: KeptWrite; err: unknown }>();
/** Whether something he sent on `thread` since `at` (ms) did not go. */
export const notSentSince = (thread: string, at: number): boolean => (notSent.get(thread)?.at ?? 0) >= at;
/** That one, and what it was refused with. */
export const notSentOf = (thread: string): { w: KeptWrite; err: unknown } | undefined => notSent.get(thread);

async function carry(w: KeptWrite, opts: KeptOpts): Promise<unknown> {
  let say: ReturnType<typeof setTimeout> | undefined;
  let failed = 0;
  let cuts = 0;
  const waits = () => {
    say ??= setTimeout(() => opts.onWaiting?.(), SAY_AFTER_MS);
    if (w.waited) return;
    w.waited = true;
    store(w);
    log.info('kept-writes', 'kept: the server was not reached', { id: w.id, method: w.method, path: w.path });
  };
  try {
    const hold = ownHold(w) ?? heldAgain(w);
    // Heard while it waits: taken back, his words are what returns to the field.
    const heard = heldFor(w) > 0 ? hearIn(w, opts).catch(() => undefined) : undefined;
    for (let left = heldFor(w); left > 0 && !hold?.back; left = heldFor(w)) await pause(left);
    await heard;
    if (hold?.back) throw new TakenBack('Not sent: you took it back.');
    if (hold) { hold.went = true; changed(); }
    for (let i = 0; ; i++) {
      const before = ahead(w);
      if (before.length) {
        if (before.some((l) => l.w.waited)) waits();
        await Promise.all(before.map((l) => l.done));
        // Behind one that had to wait: late itself.
        if (before.some((l) => l.w.waited)) waits();
      }
      if (w.waited && w.over && Date.now() >= Date.parse(w.over)) throw new KeptTooLate(OVER_WORDS);
      if (w.waited && Date.now() - Date.parse(w.at) > KEPT_MAX_MS) throw w.voice ? new VoiceUnheard(TOO_OLD_WORDS) : new KeptTooLate(TOO_OLD_WORDS);
      try {
        const answer = await attempt(w, opts);
        if (w.waited) log.info('kept-writes', 'kept write taken', { id: w.id, method: w.method, path: w.path, heldMs: Date.now() - Date.parse(w.at) });
        return answer;
      } catch (err) {
        if (cut(err) && !w.once && ++cuts <= CUT_TRIES) {
          // Sent as a new one: naming what he saw, it changes nothing twice.
          w.opId = mintOpId();
          waits();
          store(w);
          continue;
        }
        // Refused after a restart cut an earlier try: that try did it. What stands on the thread is the answer.
        if (cuts && w.method === 'PATCH' && err instanceof ApiError && err.status === 409) { const now = await doneAlready(w); if (now) return now; }
        if (!comesBack(w, err) || (!away(err) && ++failed >= FAILED_TRIES)) throw err;
        waits();
      }
      await pause(WAITS_MS[Math.min(i, WAITS_MS.length - 1)]!);
    }
  } finally { clearTimeout(say); }
}

/** Carry `w` on this page till it is answered. It leaves the store with its answer, but for one whose voice could not be heard; what a refusal means is the caller's. */
function start(w: KeptWrite, opts: KeptOpts, again = false): Promise<unknown> {
  listen();
  const run = carry(w, opts).then(
    (answer) => { live.delete(w.id); if (w.thread && notSent.get(w.thread)?.w.id === w.id) notSent.delete(w.thread); forget(w.id); return answer; },
    (err: unknown) => {
      live.delete(w.id);
      if (w.thread && !(err instanceof TakenBack)) notSent.set(w.thread, { at: Date.now(), w, err });
      if (!(err instanceof TakenBack)) log.warn('kept-writes', 'not taken', { id: w.id, how: w.how, method: w.method, path: w.path, thread: w.thread, error: err instanceof Error ? err.message : String(err) });
      // Said and not heard yet, whatever refused it (his Undo too), and one he tried again here: no box holds those words, so they stay.
      if (w.voice || again) { w.unheard = { why: err instanceof Error ? err.message : String(err), at: new Date().toISOString() }; store(w); } else forget(w.id);
      throw err;
    },
  );
  live.set(w.id, { w, done: run.catch(() => undefined) });
  return run;
}

/** Web Locks where the page has them (https and localhost). Without them the one op id still applies a write once. */
const locks = (): LockManager | undefined => (typeof navigator === 'undefined' ? undefined : navigator.locks);

/** How often he sent words of his on each thread from this page, a pick among options not counted. */
const wrote = new Map<string, number>();
export const wordsOn = (thread: string | undefined): number => (thread && wrote.get(thread)) || 0;

/** How often this page sent anything on each thread: a press of his that is on its way is counted, whatever it waits for. */
const sentOn = new Map<string, number>();
export const writesOn = (thread: string | undefined): number => (thread && sentOn.get(thread)) || 0;

/** Send `made`, kept from now until the server answered. Rejects only with the server's refusal, or as too late. */
let presses = 0;
export function keepWrite<T>(made: NewKept, opts: KeptOpts = {}): Promise<T> {
  const id = mintOpId();
  const voice = made.voice ?? voiceIn(made.body);
  const hold = holdOf(made);
  if (hold) hold.wrote = true;
  if (made.thread && made.how === 'reply') wrote.set(made.thread, wordsOn(made.thread) + 1);
  if (made.thread) sentOn.set(made.thread, writesOn(made.thread) + 1);
  if (made.thread && !hold?.back) tookBack.delete(made.thread);
  const w: KeptWrite = { ...made, ...(voice ? { voice } : {}), ...(hold ? { after: new Date(hold.after).toISOString(), hold: hold.id } : {}), id, opId: id, at: new Date().toISOString(), n: ++presses };
  // Not on the disk (storage off or full): then a reload would lose it, and is told so.
  const release = store(w) ? undefined : holdUnsavedWork(() => ({ what: 'Not saved yet', where: 'Threads', lostOn: 'both' }));
  const run = start(w, opts);
  if (!release) void locks()?.request(LOCK + id, () => run.catch(() => undefined)).catch(() => undefined);
  if (release) void run.catch(() => undefined).finally(release);
  return run as Promise<T>;
}

/** What became of a write an ended page left. */
export type KeptEnd = { ok: true; answer: unknown } | { ok: false; err: unknown };

/**
 * Take over what pages that ended left (a reload, a closed tab): each one no other page still carries
 * is sent from here, late. Called as the console starts and each time the socket is back.
 */
export function resumeKeptWrites(ended: (w: KeptWrite, end: KeptEnd) => void): void {
  for (const kept of keptWrites()) {
    if (kept.refused || kept.unheard || live.has(kept.id)) continue;
    const take = async (lock: Lock | null | undefined): Promise<void> => {
      // Another page carries it, or it was answered since.
      const w = lock === null || live.has(kept.id) ? null : read(KEPT_PREFIX + kept.id);
      if (!w || w.refused || w.unheard) return;
      w.waited = true;
      store(w);
      log.info('kept-writes', 'taken over from a page that ended', { id: w.id, method: w.method, path: w.path, at: w.at });
      try { ended(w, { ok: true, answer: await start(w, {}) }); } catch (err) { ended(w, { ok: false, err }); }
    };
    const l = locks();
    void (l ? l.request(LOCK + kept.id, { ifAvailable: true }, take) : take(undefined)).catch((err: unknown) => { log.warn('kept-writes', 'could not take over a kept write', { id: kept.id, error: String(err) }); });
  }
}

// ── A voice that could not be made words ──

/** The messages whose voice is still not words, of one thread or of all, the oldest first. */
/** `voice` gone: it was heard, and its words were refused as he tried again; they are in its body. */
export const unheardWrites = (thread?: string): KeptWrite[] => keptWrites().filter((w) => w.unheard && (!thread || w.thread === thread));
/** Hear it again, and send it where it was said. Null when it is no longer waiting for that (another window took it). */
export function retryUnheard(id: string, opts: KeptOpts = {}): Promise<unknown> | null {
  const w = read(KEPT_PREFIX + id);
  if (!w?.unheard || live.has(id)) return null;
  delete w.unheard;
  // One that waited before it went waits as long again, with an Undo of its own (heldAgain).
  if (w.hold && w.after) { w.after = new Date(Date.now() + Math.max(0, Date.parse(w.after) - Date.parse(w.at))).toISOString(); w.hold = mintOpId(); }
  // Its age counts from this press: what he does now is not three days late.
  w.at = new Date().toISOString();
  store(w);
  const run = start(w, opts, true);
  void locks()?.request(LOCK + id, () => run.catch(() => undefined)).catch(() => undefined);
  return run;
}
/** The person typed it instead, or does not want it sent: the recording goes too. */
export function dropUnheard(id: string): void {
  const w = read(KEPT_PREFIX + id);
  if (!w?.unheard) return;
  forget(id);
  if (w.voice) void dropVoice(w.voice);
}

/** Tests: a page that ended (what is on the disk stays). */
export function endKeptPageForTest(): void { live.clear(); sleepers.clear(); listening = false; }
