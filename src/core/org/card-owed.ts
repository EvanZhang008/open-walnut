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
 * The owed read is off the request path, with the background budget (no 8 s cap): about a minute
 * after the write, then twice more with a backoff (afterDoorWrite, in memory), and on every pass of
 * the needs re-check's clock (runOwedReads; a restart forgets nothing, since "owed" is read from the
 * stored card), and just before a re-check note on the card (readOwed from needs-recheck.ts and
 * letter-recheck.ts). Older cards without a mark read as not judged yet, and get their read.
 *
 * WHOLE: the mark is kept, nothing is told. MISSING: the card stays as he sees it; its writer's
 * session is told once, in the door's own words (card-whole.ts notWholeGap) and how to rewrite that
 * same ask (card-owed-doors.ts), and the mark keeps it from being told again for those words. A
 * rewrite is read at its door again.
 *
 * Bounded: at most OWED_PER_PASS reads a pass and OWED_CALLS_PER_HOUR model calls an hour, all of
 * them; primary only; never on an ephemeral copy; a leader switch's stop ends it (homeWritesStopped).
 * Doors: card-owed-doors.ts; guard tests/core/org/card-owed-doors.test.ts.
 */
import { log } from '../../logging/index.js';
import { IS_EPHEMERAL } from '../../constants.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { cardWholeOn, judgeCardWhole, notWholeGap, notWholePathLine, type CardFace, type DoorRead, type WholeDoor } from './card-whole.js';
import type { AskReadMark } from './ask-read-mark.js';
import type { Task } from '../types.js';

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
  /** How its writer rewrites this same ask, in one sentence. */
  rewrite: string;
}

/** A door's way back to its stored cards: read one, list the standing ones, keep a mark. */
export interface OwedDoor {
  /** The card `ref` names as stored now, or null when it no longer asks him (answered, gone, not its door's). */
  card(ref: string): Promise<OwedCard | null>;
  /** The refs of this door's cards that ask him now (the pass's list; most carry a mark and cost nothing). */
  standing(all: readonly Task[], now: number): Promise<string[]>;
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
const TRIES_MAX = 300;

const soon = new Map<string, ReturnType<typeof setTimeout>>();
const running = new Map<string, Promise<OwedOutcome>>();
const tries = new Map<string, number>();
const calls: number[] = [];

/** Test seam: forget every soon read, try count and spent call (as a restart does; the cards keep their marks). */
export function resetOwedReads(): void {
  for (const t of soon.values()) clearTimeout(t);
  soon.clear(); tries.clear(); calls.length = 0;
}
/** Tests: the cards waiting for their soon read. */
export const owedSoonWaiting = (): string[] => [...soon.keys()];
/** Tests: every read under way, settled. */
export async function owedReadsSettled(): Promise<void> { while (running.size) await Promise.allSettled([...running.values()]); }

const keyOf = (door: WholeDoor, ref: string): string => `${door}:${ref}`;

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
 * The owed read of one card: none when it has a mark for its words now (a MISSING not yet told is
 * told, with no call), else one call; WHOLE kept, MISSING told to its writer once and kept. Shared
 * by every caller of the same card at once. Never throws.
 */
export function readOwed(door: WholeDoor, ref: string, now = Date.now()): Promise<OwedOutcome> {
  const key = keyOf(door, ref);
  const had = running.get(key);
  if (had) return had;
  const run = readOne(door, ref, key, now).catch((err: unknown): OwedOutcome => {
    log.task.warn('card owed: read failed', { door, ref, error: err instanceof Error ? err.message : String(err) });
    return 'unknown';
  });
  running.set(key, run);
  void run.finally(() => { if (running.get(key) === run) running.delete(key); });
  return run;
}

async function readOne(door: WholeDoor, ref: string, key: string, now: number): Promise<OwedOutcome> {
  if (IS_EPHEMERAL || !(await cardWholeOn())) return 'off';
  const { isFollower } = await import('../server-role.js');
  if (isFollower() || homeWritesStopped()) return 'off';
  const d = (await doors())[door];
  const card = await d.card(ref);
  if (!card) { tries.delete(key); return 'gone'; }
  // threads_card_full: the stricter rules, as at the door (card-full.ts askReadNow).
  const full = await (await import('./card-full.js')).askReadNow();
  const kept = card.mark?.sig === card.sig ? card.mark : null;
  if (kept) {
    // Read MISSING with no one reached: told now, with no second call.
    if (kept.verdict === 'missing' && !kept.told && await tell(door, ref, card, kept.missing ?? 'what it refers to', !!full)) await d.keep(ref, { ...kept, told: true });
    tries.delete(key);
    return 'kept';
  }
  if (!spend(now)) { log.task.info('card owed: no calls left this hour', { door, ref, taskId: card.taskId }); return 'budget'; }
  const n = (tries.get(key) ?? 0) + 1;
  tries.delete(key);
  if (tries.size >= TRIES_MAX) tries.delete(tries.keys().next().value!);
  tries.set(key, n);
  const j = await judgeCardWhole(card.face, card.taskId, now, { ...(full ?? {}), background: true });
  // A read that made no call (no model here now) spends none.
  if (!j.called) { const i = calls.lastIndexOf(now); if (i >= 0) calls.splice(i, 1); }
  // A row a watch counts: each owed read, its verdict and its try. No card text.
  log.task.info('card owed: read', { door, ref, taskId: card.taskId, verdict: j.verdict, try: n, called: j.called, ms: j.ms, ...(j.why ? { why: j.why } : {}) });
  if (j.verdict === 'unknown') return 'unknown';
  tries.delete(key);
  const at = new Date(now).toISOString();
  if (j.verdict === 'whole') { await d.keep(ref, { sig: card.sig, at, verdict: 'whole' }); return 'whole'; }
  const missing = j.missing ?? 'what it refers to';
  const told = await tell(door, ref, card, missing, !!full);
  await d.keep(ref, { sig: card.sig, at, verdict: 'missing', missing, ...(told ? { told: true as const } : {}) });
  return 'missing';
}

/** What the writer of a card already up reads: the door's own words for its gap, and how to rewrite the same ask. Pure. */
export function owedNote(door: WholeDoor, card: Pick<OwedCard, 'face' | 'rewrite'>, missing: string, full: boolean): string {
  const title = (card.face.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  return `Your card${title ? ` "${title}"` : ''} is up for the user, but the check of what it refers to had no answer when it went, and read now: ${notWholeGap(door, missing, full)}. `
    + `${notWholePathLine(full)} ${card.rewrite} The card stays as he sees it until you do.`;
}

/** Tell the card's writer, on its session; true when the note went in. Never throws. */
async function tell(door: WholeDoor, ref: string, card: OwedCard, missing: string, full: boolean): Promise<boolean> {
  try {
    if (!card.writer) { log.task.info('card owed: no one to tell', { door, ref, taskId: card.taskId }); return false; }
    // The org off: Main and the VPs hear none of Walnut's own notes (org-enabled.ts); told once it is on again, with no call.
    const { isOrgEnabled, isOrgNode } = await import('./org-enabled.js');
    if (!(await isOrgEnabled()) && isOrgNode(await (await import('../task-manager.js')).getTask(card.writer).catch(() => null))) return false;
    const [{ getSessionsForTask }, { pickDeliverySession }] = await Promise.all([import('../session-tracker.js'), import('../routines/session-target.js')]);
    const target = pickDeliverySession(await getSessionsForTask(card.writer).catch(() => []));
    if (!target) { log.task.info('card owed: no session to tell', { door, ref, taskId: card.writer }); return false; }
    const [{ buildWalnutMessage }, { sendMessageToSession }] = await Promise.all([import('../peers/walnut-message-tag.js'), import('../session-message-queue.js')]);
    await sendMessageToSession(target.claudeSessionId, buildWalnutMessage({
      kind: 'trigger',
      attrs: { from: 'Walnut: card check', note: 'a card of yours that asks the user leaves out what it refers to' },
      body: owedNote(door, card, missing, full),
    }), { source: CARD_CHECK_SOURCE, taskId: card.writer });
    log.task.info('card owed: told', { door, ref, taskId: card.writer, sessionId: target.claudeSessionId });
    return true;
  } catch (err) {
    log.task.warn('card owed: not told', { door, ref, taskId: card.writer, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

let passes = 0;
let sweeping = false;

/**
 * One pass of the clock (needs-recheck.ts, every few minutes): the standing cards of every door, the
 * door a pass starts with going round, at most OWED_PER_PASS of them read. Returns how many were read.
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
    const table = await doors();
    const order = Object.keys(table) as WholeDoor[];
    const start = passes++ % order.length;
    for (const door of [...order.slice(start), ...order.slice(0, start)]) {
      const refs = await table[door].standing(all, now).catch(() => [] as string[]);
      for (const ref of refs) {
        if (read >= OWED_PER_PASS || homeWritesStopped()) return read;
        const r = await readOwed(door, ref, now);
        if (r === 'budget') return read;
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
