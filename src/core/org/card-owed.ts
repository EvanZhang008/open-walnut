/**
 * A card that asks the user and went through its door unread is read again until it has a verdict
 * (2026-12-04: a task's ask went through with no answer from the model in time, named a button that
 * did not exist and a text it never showed, and stood for three days; its 4-hourly re-check woke the
 * session three times and nothing read the card again).
 *
 * At every door (card-whole.ts cardNotWholeRefusal: thread, report, letter, choice) a card the model
 * gave no answer for (a timeout, no time left before the caller's deadline, an answer that could not
 * be read, a failed call) goes as before, and is owed a read: it carries no mark (ask-read-mark.ts)
 * for its words. Every other outcome leaves a mark with the card: whole, let through after its
 * refusals in a row (its writer insisted), or written where no model may be called. With the
 * experiment threads_card_whole off nothing is read, marked or owed.
 *
 * The owed read is off the request path, with the background budget (no 8 s cap), never shared with
 * a door's read: about a minute after the write, then twice more with a backoff (afterDoorWrite, in
 * memory), and on every pass of the needs re-check's clock (runOwedReads, started and never awaited
 * there; a restart forgets nothing, since "owed" is read from the stored card). A read with no answer
 * keeps its try in the card's `unread` mark: OWED_TRIES_IN_A_ROW, then once a day. Each pass starts
 * a door's list after the card the last one ended on, so no card blocks the ones after it.
 *
 * WHOLE: the mark is kept, nothing is told. MISSING: the card stays as he sees it; its writer's
 * session is told once, in the door's own words (card-whole.ts notWholeGap) and what to do with that
 * same ask (card-owed-doors.ts), after its turn and never if it finished; the mark keeps it from being
 * told again for those words, by this read or by the thread check (thread-audit-whole.ts: one mark and
 * one telling per thread card). A card that stopped asking or changed during the call is told nothing.
 *
 * Bounded: at most OWED_PER_PASS reads a pass and OWED_CALLS_PER_HOUR model calls an hour, all of
 * them; primary only; never on an ephemeral copy; a leader switch's stop ends it (homeWritesStopped).
 * Doors: card-owed-doors.ts; guard tests/core/org/card-owed-doors.test.ts.
 */
import { log } from '../../logging/index.js';
import { IS_EPHEMERAL } from '../../constants.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { cardWholeOn, judgeCardWhole, notWholeGap, notWholePathLine, type CardFace, type DoorRead, type WholeDoor } from './card-whole.js';
import { markFor, owedNow, type AskReadMark } from './ask-read-mark.js';
import type { NodeAudit } from './thread-audit-store.js';
import type { SessionRecord, Task } from '../types.js';
import { ACK_LINE_ONLY } from '../../lib/turn-end-marker.js';

/** One card a door reads, as stored now. */
export interface OwedCard {
  /** The card as he reads it: the door's own face builder on the stored card. */
  face: CardFace;
  /** The version of the card a mark holds for (its own words: ask-read-mark.ts `sig`). */
  sig: string;
  /** The task the read is charged to. */
  taskId: string;
  /** The task whose session wrote it, told what it leaves out (none: no one to tell). */
  writer?: string;
  mark?: AskReadMark | null;
  /** What its writer does with this same ask, in a sentence or two. */
  rewrite: string;
}

/** A standing card as a door lists it, cheaply: no face, only what says whether it is owed. */
export interface OwedEntry { ref: string; sig: string; mark?: AskReadMark | null; writer?: string }

/** What one pass reads once for every card it looks at. */
export interface OwedPass {
  now: number;
  /** threads_card_full is on: its stricter rules read the cards (card-full.ts askReadNow). */
  full: boolean;
  /** The pair store's records of the nodes (org/thread-audit.json), read once a pass: the retired thread check's kept verdicts. */
  audit(): Promise<Readonly<Record<string, NodeAudit>>>;
}

/** A door's way back to its stored cards: read one, list the standing ones, keep a mark. */
export interface OwedDoor {
  /** The card `ref` names as stored now, or null when it no longer asks him (answered, gone, not its door's). */
  card(ref: string, pass?: OwedPass): Promise<OwedCard | null>;
  /** Every card of this door that asks him now, with its mark (the pass keeps only the owed ones). */
  standing(all: readonly Task[], pass: OwedPass): Promise<OwedEntry[]>;
  /** Keep `mark` with the card `ref`, under its store's lock, while the card there is still version `mark.sig`. */
  keep(ref: string, mark: AskReadMark): Promise<void>;
}

/** The send source of the note: Walnut's own, words only, its wait comes back (task-wait-resume.ts, org-enabled.ts ORG_OFF_BLOCKED_SOURCES). */
export const CARD_CHECK_SOURCE = 'card-check';

/** When the soon reads come after a write that went unread: about a minute, then a backoff. */
export const OWED_SOON_MS: readonly number[] = [60_000, 5 * 60_000, 20 * 60_000];
/** Cards read in one pass of the clock (each owed one is one model call at most). */
export const OWED_PER_PASS = 4;
/** Model calls of these reads in any hour, soon reads and passes together. */
export const OWED_CALLS_PER_HOUR = 30;
const HOUR = 3_600_000;
/** Soon reads waiting at once (a card past it is read by the pass). */
const SOON_MAX = 50;
const WHAT = 'what it refers to';

const soon = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<OwedOutcome>>();
const calls: number[] = [];
/** Per door, the last card a pass looked at: the next pass starts after it. */
const cursor = new Map<WholeDoor, string>();

/** Test seam: forget every soon read, spent call and place in a list (as a restart does; the cards keep their marks). */
export function resetOwedReads(): void {
  for (const t of soon.values()) clearTimeout(t);
  soon.clear(); calls.length = 0; cursor.clear();
}
/** Tests: the cards waiting for their soon read. */
export const owedSoonWaiting = (): string[] => [...soon.keys()];
/** Tests: every read under way, settled. */
export async function owedReadsSettled(): Promise<void> { while (running.size) await Promise.allSettled([...running.values()]); }

const keyOf = (door: WholeDoor, ref: string): string => `${door}:${ref}`;

/** A pass's shared reads: the thread check's records read at most once. */
export function owedPass(now: number, full: boolean): OwedPass {
  let audit: Promise<Readonly<Record<string, NodeAudit>>> | undefined;
  return {
    now, full,
    audit: () => (audit ??= import('./thread-audit-store.js').then((m) => m.readAudit()).then((f) => f.nodes).catch(() => ({}))),
  };
}

/**
 * After a door's write: the mark kept with the card (`keep`: a door whose write could not carry it,
 * the Board's), and a card that went unread read again soon. Never throws.
 */
export async function afterDoorWrite(door: WholeDoor, ref: string, read: DoorRead | null | undefined, opts: { keep?: boolean } = {}): Promise<void> {
  try {
    if (read?.mark && opts.keep) await (await doors())[door].keep(ref, read.mark);
    if (read?.owed) armSoon(door, ref, 0);
  } catch (err) {
    log.task.warn('card owed: the door\'s read not kept', { door, ref, error: err instanceof Error ? err.message : String(err) });
  }
}

function armSoon(door: WholeDoor, ref: string, n: number): void {
  const key = keyOf(door, ref);
  // An ephemeral copy never reads (its cards are the real Walnut's); the pass reads what does not fit here.
  if (IS_EPHEMERAL || soon.has(key) || soon.size >= SOON_MAX || n >= OWED_SOON_MS.length) return;
  const timer = setTimeout(() => {
    soon.delete(key);
    // A leader switch's stop: no read and no re-arm (the next leader's clock reads what is stored).
    if (homeWritesStopped()) return;
    void readOwed(door, ref).then((r) => { if (r === 'unknown' || r === 'budget') armSoon(door, ref, n + 1); });
  }, OWED_SOON_MS[n]);
  timer.unref?.();
  soon.set(key, timer);
}

export type OwedOutcome = 'off' | 'gone' | 'kept' | 'whole' | 'missing' | 'unknown' | 'budget';

/** A model call may go now (OWED_CALLS_PER_HOUR); spends it. */
function spend(now: number): boolean {
  while (calls.length && now - calls[0]! >= HOUR) calls.shift();
  if (calls.length >= OWED_CALLS_PER_HOUR) return false;
  calls.push(now);
  return true;
}

/**
 * The owed read of one card: none when its mark holds for its words now (a MISSING not yet told is
 * told, with no call), else one call; WHOLE kept, MISSING told to its writer once and kept, no answer
 * kept as a try. Shared by every caller of the same card at once. Never throws.
 */
export function readOwed(door: WholeDoor, ref: string, now = Date.now(), pass?: OwedPass): Promise<OwedOutcome> {
  const key = keyOf(door, ref);
  const had = running.get(key);
  if (had) return had;
  const run = readOne(door, ref, now, pass).catch((err: unknown): OwedOutcome => {
    log.task.warn('card owed: read failed', { door, ref, error: err instanceof Error ? err.message : String(err) });
    return 'unknown';
  });
  running.set(key, run);
  void run.finally(() => { if (running.get(key) === run) running.delete(key); });
  return run;
}

const sameMark = (a: AskReadMark | null | undefined, b: AskReadMark | null | undefined): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

async function readOne(door: WholeDoor, ref: string, now: number, pass?: OwedPass): Promise<OwedOutcome> {
  if (IS_EPHEMERAL || !(await cardWholeOn())) return 'off';
  const { isFollower } = await import('../server-role.js');
  if (isFollower() || homeWritesStopped()) return 'off';
  const d = (await doors())[door];
  // threads_card_full: the stricter rules, as at the door (card-full.ts askReadNow).
  const rules = await (await import('./card-full.js')).askReadNow();
  const full = !!rules;
  const card = await d.card(ref, pass ?? owedPass(now, full));
  if (!card) return 'gone';
  const owes = owedNow(card.mark, card.sig, now, full);
  if (!owes) return 'kept';
  if (owes === 'tell') {
    // Read MISSING with no one reached yet: told now, with no second call.
    const m = card.mark!;
    if (await tell(door, ref, card, m.missing ?? WHAT, full)) await d.keep(ref, { ...m, told: true });
    return 'kept';
  }
  if (!spend(now)) { log.task.info('card owed: no calls left this hour', { door, ref, taskId: card.taskId }); return 'budget'; }
  const had = markFor(card.mark, card.sig, full);
  const n = (had?.verdict === 'unread' ? had.tries ?? 0 : 0) + 1;
  const j = await judgeCardWhole(card.face, card.taskId, now, { ...(rules ?? {}), background: true });
  // A read that made no call (no model here now) spends none.
  if (!j.called) { const i = calls.lastIndexOf(now); if (i >= 0) calls.splice(i, 1); }
  // A row a watch counts: each owed read, its verdict and its try. No card text.
  log.task.info('card owed: read', { door, ref, taskId: card.taskId, verdict: j.verdict, try: n, called: j.called, ms: j.ms, ...(j.why ? { why: j.why } : {}), ...(j.confirm ? { confirm: j.confirm } : {}), ...(j.label ? { label: j.label } : {}) });
  if (j.why === 'stopped') return 'off';
  // The card as it stands after the call (seconds later): answered, rewritten or judged by another
  // reader meanwhile, this verdict is for words he no longer reads, and nobody is told.
  const after = await d.card(ref, owedPass(Date.now(), full)).catch(() => null);
  if (!after || after.sig !== card.sig || !sameMark(after.mark, card.mark)) {
    log.task.info('card owed: the card changed during the read, nothing told', { door, ref, taskId: card.taskId, verdict: j.verdict, gone: !after });
    return 'gone';
  }
  const at = new Date(now).toISOString();
  if (j.verdict === 'unknown') { await d.keep(ref, { sig: card.sig, at, verdict: 'unread', tries: n }); return 'unknown'; }
  const ruled = full ? { full: true as const } : {};
  if (j.verdict === 'whole') { await d.keep(ref, { sig: card.sig, at, verdict: 'whole', ...ruled }); return 'whole'; }
  const missing = j.missing ?? WHAT;
  const told = await tell(door, ref, after, missing, full);
  await d.keep(ref, { sig: card.sig, at, verdict: 'missing', missing, ...(told ? { told: true as const } : {}), ...ruled });
  return 'missing';
}

/** What the writer of a card already up reads: the door's own words for its gap, and what to do with the same ask. Pure. */
export function owedNote(door: WholeDoor, card: Pick<OwedCard, 'face' | 'rewrite'>, missing: string, full: boolean): string {
  const title = (card.face.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  // A card already up: its first post is not its writer's to change, so only posts it draws are named.
  const places = card.face.posts?.length ? { posts: true } : {};
  return `Your card${title ? ` "${title}"` : ''} is up for the user, but the check of what it refers to had no answer when it went, and read now: ${notWholeGap(door, missing, full, places)}. `
    + `${notWholePathLine(full, door, places)} ${card.rewrite} Then ${ACK_LINE_ONLY}.`;
}

/** The session a note to the writer goes into now (its queue rows keep their ids when it is replaced). Never throws. */
async function currentSessionOf(taskId: string): Promise<string | undefined> {
  try {
    const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
    return pickDeliverySession(await getSessionsForTask(taskId).catch(() => [] as SessionRecord[]))?.claudeSessionId;
  } catch {
    return undefined;
  }
}

/**
 * Tell the card's writer, on its session, after the turn it runs; a finished writer is never woken.
 * True when the note went in. Never throws.
 */
async function tell(door: WholeDoor, ref: string, card: OwedCard, missing: string, full: boolean): Promise<boolean> {
  try {
    if (!card.writer) { log.task.info('card owed: no one to tell', { door, ref, taskId: card.taskId }); return false; }
    const writer = await (await import('../task-manager.js')).getTask(card.writer).catch(() => null);
    // Finished: never reopened by a check. Its verdict is kept untold: told only if it reopens while the card still asks.
    if (writer?.phase === 'COMPLETE') { log.task.info('card owed: its writer finished, not told', { door, ref, taskId: card.writer }); return false; }
    // The org off: Main and the VPs hear none of Walnut's own notes (org-enabled.ts); told once it is on again, with no call.
    const { isOrgEnabled, isOrgNode } = await import('./org-enabled.js');
    if (!(await isOrgEnabled()) && isOrgNode(writer)) return false;
    const sid = await currentSessionOf(card.writer);
    if (!sid) { log.task.info('card owed: no session to tell', { door, ref, taskId: card.writer }); return false; }
    const [{ buildWalnutMessage }, { sendMessageToSession }] = await Promise.all([import('../peers/walnut-message-tag.js'), import('../session-message-queue.js')]);
    // `afterTurn`: a running turn keeps the note until it ends, never read inside the reply it is giving him.
    await sendMessageToSession(sid, buildWalnutMessage({
      kind: 'trigger',
      attrs: { from: 'Walnut: card check', note: 'a card of yours that asks the user leaves out what it refers to' },
      body: owedNote(door, card, missing, full),
    }), { source: CARD_CHECK_SOURCE, taskId: card.writer, afterTurn: true });
    log.task.info('card owed: told', { door, ref, taskId: card.writer, sessionId: sid });
    return true;
  } catch (err) {
    log.task.warn('card owed: not told', { door, ref, taskId: card.writer, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

let passes = 0;
let sweeping = false;

/** A door's owed cards in a stable order, starting after `last` (the card the last pass ended on). Pure. */
export function owedOrder(refs: readonly string[], last: string | undefined): string[] {
  const sorted = [...refs].sort();
  const from = last === undefined ? -1 : sorted.findIndex((r) => r > last);
  return from <= 0 ? sorted : [...sorted.slice(from), ...sorted.slice(0, from)];
}

/**
 * One pass of the clock (needs-recheck.ts, every few minutes; a start while one runs does nothing):
 * the standing cards of every door, only those owed a read or a telling, the door a pass starts with
 * going round and each door's list after where the last pass ended, at most OWED_PER_PASS of them
 * read. Returns how many were read.
 */
export async function runOwedReads(now = Date.now(), opts: { tasks?: readonly Task[] } = {}): Promise<number> {
  if (sweeping || IS_EPHEMERAL) return 0;
  sweeping = true;
  let read = 0;
  try {
    if (!(await cardWholeOn())) return 0;
    const { isFollower } = await import('../server-role.js');
    if (isFollower() || homeWritesStopped()) return 0;
    const all = opts.tasks ?? await (await import('../task-manager.js')).listTasks();
    const finished = new Set(all.filter((t) => t.phase === 'COMPLETE').map((t) => t.id));
    const pass = owedPass(now, !!(await (await import('./card-full.js')).askReadNow()));
    const table = await doors();
    const order = Object.keys(table) as WholeDoor[];
    const start = passes++ % order.length;
    for (const door of [...order.slice(start), ...order.slice(0, start)]) {
      const listed = await table[door].standing(all, pass).catch(() => [] as OwedEntry[]);
      // A card judged for its words costs nothing and takes no place; a telling waits while its writer is finished.
      const owed = listed.filter((e) => { const o = owedNow(e.mark, e.sig, now, pass.full); return o === 'read' || (o === 'tell' && !(e.writer && finished.has(e.writer))); });
      for (const ref of owedOrder(owed.map((e) => e.ref), cursor.get(door))) {
        if (read >= OWED_PER_PASS || homeWritesStopped()) return read;
        const r = await readOwed(door, ref, now, pass);
        if (r === 'budget') return read;
        cursor.set(door, ref);
        if (r === 'whole' || r === 'missing' || r === 'unknown') read++;
      }
    }
    return read;
  } catch (err) {
    log.task.warn('card owed: the pass failed', { error: err instanceof Error ? err.message : String(err) });
    return read;
  } finally {
    sweeping = false;
  }
}

async function doors(): Promise<Record<WholeDoor, OwedDoor>> {
  return (await import('./card-owed-doors.js')).OWED_DOORS;
}
