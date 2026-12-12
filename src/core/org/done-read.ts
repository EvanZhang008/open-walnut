/**
 * One Done check read per reply, shared by the Stop check and the turn's end (experiment
 * threads_done_has_result; done-has-result.ts reads the cards). 2026-11-30, production: every read
 * hit its 2.5 s deadline inside the Stop check's 3 s, so no verdict ever reached a node.
 *
 *  - The Stop check begins the read (startDoneRead) beside its writes and waits for it up to
 *    DONE_STOP_WAIT_MS from its start (doneInTime): a verdict by then goes back in that turn, as
 *    before (reply-card-stop.ts CARD_STOP_LINES.nothing), and the check says which it sent back
 *    (sentAtStop; stopCheckEnded when it ended without saying, a throw or a give-up included).
 *  - The read goes on up to its cap (DONE_READ_CAP_MS awake). The turn's end waits for this
 *    session's reads of its lines before it writes them (doneVerdictsFirst; 2026-12-12, the task
 *    owner: the verdict wins): a line read `handed` holds the work and is never its card's
 *    description nor marks it answered (reply-card.ts cardLines doneHeld, status-thread-line.ts
 *    readablePlan: nothing_to_read, told once). It then takes the reads (tellDoneLate): any other
 *    verdict that asks the node and was not sent back by the Stop check is told through the told
 *    path (reply-card-told.ts refusal.nothing, the Stop check's key), once, after the check that
 *    began the read said what it sent back; those lines are written as given.
 *  - A turn end whose lines no read of the session covers (no Stop check, an older hook) starts
 *    the read itself. One model call per line text: a line already being read is never read twice.
 * Kept in memory, per session, until a turn's end takes them (two Stop checks in one turn, however
 * far apart, keep both reads), at most READS_PER_SID reads a session and SIDS_MAX sessions.
 */
import { setAwakeTimeout } from '../../lib/awake-deadline.js';
import { doneCardsToRead, doneHasResultOn, doneLineKey, doneReadTimes, judgeDoneCards, noteDoneRead, type DoneVerdict, type LineLike, type ThreadLike } from './done-has-result.js';

/** One read of a reply's lines. */
export interface DoneRead {
  /** The line keys it reads, by thread (done-has-result.ts doneLineKey). */
  keys: ReadonlyMap<string, string>;
  /** Its verdicts that ask the node, once it answered (empty with no answer). */
  run: Promise<Map<string, DoneVerdict>>;
  startedMs: number;
  /** The Stop check still waits for it: a verdict now is in time, not late. */
  stopWaits: boolean;
  /** The threads whose verdict the Stop check sent back in its turn (set only where it sends it: sentAtStop). */
  atStop: Set<string>;
  /** Settles once that check said what it sent back, or ended (at once with no check). */
  decided: Promise<void>;
  decide: () => void;
}

const reads = new Map<string, DoneRead[]>();
/** The reads each Stop check began, till it ends (a turn's end may have taken them from `reads` by then). */
const byStop = new WeakMap<object, DoneRead[]>();
const SIDS_MAX = 500;
const READS_PER_SID = 16;
/** How long a turn's end waits, past a read's own answer, for the check that began it to say what it sent back. */
const DECIDE_WAIT_MS = 5_000;

/**
 * Begin one read of `lines` for session `sid` (none with the switch off, or no line to read: null).
 * `stop`: the Stop check that begins it (its own object), which waits for it a while. Never throws.
 */
export async function startDoneRead(taskId: string, sid: string, threads: readonly ThreadLike[], lines: readonly LineLike[], stop?: object): Promise<DoneRead | null> {
  try {
    if (!(await doneHasResultOn())) return null;
    const mine = reads.get(sid) ?? [];
    // A line some read of this session already takes is never read twice.
    const { cards, keys } = doneCardsToRead(taskId, threads, lines, new Set(mine.flatMap((r) => [...r.keys.values()])));
    if (!cards.length) return null;
    let decide = () => {};
    const decided = stop ? new Promise<void>((r) => { decide = r; }) : Promise.resolve();
    const read: DoneRead = { keys, startedMs: Date.now(), stopWaits: !!stop, atStop: new Set(), run: Promise.resolve(new Map()), decided, decide };
    read.run = judgeDoneCards(taskId, cards).then((r) => noteDoneRead(taskId, cards, keys, r, !read.stopWaits));
    reads.delete(sid);
    reads.set(sid, [...mine, read].slice(-READS_PER_SID));
    if (stop) byStop.set(stop, [...(byStop.get(stop) ?? []), read]);
    if (reads.size > SIDS_MAX) reads.delete(reads.keys().next().value!);
    return read;
  } catch {
    return null;
  }
}

/** The Stop check's wait: the read's verdicts by DONE_STOP_WAIT_MS from its start, else none (the turn's end tells a later one). */
export async function doneInTime(read: DoneRead | null): Promise<Map<string, DoneVerdict>> {
  if (!read) return new Map();
  const left = doneReadTimes().stopWaitMs - (Date.now() - read.startedMs);
  let timer: { clear(): void } | undefined;
  const got = await Promise.race([read.run, new Promise<null>((r) => { timer = setAwakeTimeout(() => r(null), Math.max(1, left)).unref(); })]);
  timer?.clear();
  read.stopWaits = false;
  return got ?? new Map();
}

/** The Stop check sent back these threads' verdicts (none: it sent none back); the turn's end tells the rest. */
export function sentAtStop(read: DoneRead | null, threads: Iterable<string>): void {
  if (!read) return;
  for (const id of threads) read.atStop.add(id);
  read.decide();
}

/** The Stop check `stop` ended (returned, threw or gave up): its reads it said nothing of are decided as sent nothing. */
export function stopCheckEnded(stop: object): void {
  for (const r of byStop.get(stop) ?? []) r.decide();
  byStop.delete(stop);
}

/**
 * Before the turn's end writes `lines` of session `sid`: start the read of lines no read covers, then
 * wait for every read of the session (each ends by its own cap), so the verdicts are known to the write
 * (done-has-result.ts doneReadKind). The reads stay for tellDoneLate. Never throws.
 */
export async function doneVerdictsFirst(taskId: string, sid: string, threads: readonly ThreadLike[], lines: readonly LineLike[]): Promise<void> {
  try {
    await startDoneRead(taskId, sid, threads, lines);
    await Promise.all((reads.get(sid) ?? []).map((r) => r.run.catch(() => undefined)));
  } catch { /* no verdict: the lines are written as their words say */ }
}

/** Late tellings still running, by session (tests wait for them: doneLateSettled). */
const telling = new Map<string, Promise<void>>();

/**
 * The turn's end of session `sid`, after its cards were written: every read of its lines
 * is awaited (each bounded by its own cap), and a verdict that asks the node, for a line written as
 * read, that the Stop check did not send back, is told once (reply-card-told.ts). Starts the read
 * itself for lines no read covers. Returns at once; never throws.
 */
export function tellDoneLate(input: { taskId: string; sessionId: string; threads: readonly ThreadLike[]; lines: readonly LineLike[]; turnEnd: string }): void {
  const run = (async () => {
    const { taskId, sessionId, lines } = input;
    // Lines no read of the session covers are read now (no Stop check, an older hook); then this turn takes them all.
    await startDoneRead(taskId, sessionId, input.threads, lines);
    const all = reads.get(sessionId) ?? [];
    reads.delete(sessionId);
    if (!all.length) return;
    const { refusal, tellRefusals } = await import('./reply-card-told.js');
    const late: Array<ReturnType<typeof refusal.nothing>> = [];
    for (const r of all) {
      const verdicts = await r.run;
      // What its Stop check sent back is known only once it said so (bounded: a check that hangs).
      let timer: { clear(): void } | undefined;
      await Promise.race([r.decided, new Promise<void>((ok) => { timer = setAwakeTimeout(ok, DECIDE_WAIT_MS).unref(); })]);
      timer?.clear();
      for (const [thread, v] of verdicts) {
        const line = lines.find((c) => c.thread === thread);
        // Told only for the line the turn ended on, as the read read it, and never what the Stop check sent back.
        // A line read `handed` was held by the write itself (doneVerdictsFirst) and told there as nothing_to_read.
        if (v.kind === 'handed' || r.atStop.has(thread) || !line?.summary || doneLineKey(taskId, thread, line.summary) !== r.keys.get(thread)) continue;
        late.push(refusal.nothing(thread, v.kind, line.summary, v.why));
      }
    }
    if (late.length) await tellRefusals({ taskId, sessionId, refusals: late, turnEnd: input.turnEnd });
  })().catch(() => undefined);
  telling.set(input.sessionId, run);
  void run.finally(() => { if (telling.get(input.sessionId) === run) telling.delete(input.sessionId); });
}

/** Tests: the late telling of `sid`, once it is done. */
export async function doneLateSettled(sid: string): Promise<void> {
  await telling.get(sid);
}

/** Tests only. */
export function resetDoneReadsShared(): void {
  reads.clear();
  telling.clear();
}
