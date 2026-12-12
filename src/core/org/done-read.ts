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
 *    owner: the verdict wins), at most DONE_TURN_WAIT_MS from its write's start, well inside the
 *    card write queue's hold (status-thread-carded.ts CARD_WRITE_HOLD_MS), so two turns' writes
 *    keep their order (review r1 of the fix, B1): a line read `handed` by then holds the work and is
 *    never its card's description nor marks it answered (reply-card.ts cardLines doneHeld,
 *    status-thread-line.ts readablePlan: nothing_to_read, told once). A line whose read is still on
 *    is written as given; its verdict, when it comes, is `handed`, and the card still holds what
 *    that line wrote, takes those words and that state off again (done-turn-end.ts). It then takes
 *    the reads (tellDoneLate): any verdict that asks the node, for a line the write did not hold and
 *    the Stop check did not send back, is told through the told path (reply-card-told.ts
 *    refusal.nothing, the Stop check's key), once, after the check that began the read said what it
 *    sent back.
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
  /** The session's last Stop check heard when it began (stopCheckHeard): a later one proves the session wrote again. */
  stopSeq: number;
  /** Its verdicts came (or none will): the turn's end that stopped waiting before this wrote the line as given. */
  settled: boolean;
  /** Settles once that check said what it sent back, or ended (at once with no check). */
  decided: Promise<void>;
  decide: () => void;
}

const reads = new Map<string, DoneRead[]>();
/** Per session, the order number of its last Stop check (stopCheckHeard): a later one proves the session wrote again after an earlier one's send-back. */
const stopsHeard = new Map<string, number>();
let stopSeq = 0;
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
    const read: DoneRead = { keys, startedMs: Date.now(), stopWaits: !!stop, atStop: new Set(), run: Promise.resolve(new Map()), settled: false, stopSeq: stopsHeard.get(sid) ?? 0, decided, decide };
    read.run = judgeDoneCards(taskId, cards).then((r) => noteDoneRead(taskId, cards, keys, r, !read.stopWaits)).finally(() => { read.settled = true; });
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

/** A Stop check of session `sid` began now (reply-card-stop.ts cardLinesAtStop), counted in order across sessions. */
export function stopCheckHeard(sid: string): void {
  stopsHeard.delete(sid);
  stopsHeard.set(sid, ++stopSeq);
  if (stopsHeard.size > SIDS_MAX) stopsHeard.delete(stopsHeard.keys().next().value!);
}

/**
 * Before the turn's end writes `lines` of session `sid`: start the read of lines no read covers, then
 * wait for every read of the session, at most till `byMs` (done-has-result.ts doneReadTimes turnWaitMs
 * from the write's start), so the verdicts in by then are known to the write (doneReadKind). Answers
 * the threads of `lines` whose read was still on at the bound: they are written as given and undone
 * by a late `handed` (done-turn-end.ts). The reads stay for tellDoneLate. Never throws.
 */
export async function doneVerdictsFirst(taskId: string, sid: string, threads: readonly ThreadLike[], lines: readonly LineLike[], byMs = Date.now() + doneReadTimes().turnWaitMs): Promise<Set<string>> {
  try {
    await startDoneRead(taskId, sid, threads, lines);
    const mine = reads.get(sid) ?? [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Wall time, as the queue's hold is (status-thread-carded.ts heldAtMost): never past it.
    await Promise.race([Promise.all(mine.map((r) => r.run.catch(() => undefined))), new Promise<void>((r) => { timer = setTimeout(r, Math.max(0, byMs - Date.now())); timer.unref?.(); })]);
    if (timer) clearTimeout(timer);
    const late = new Set<string>();
    for (const c of lines) {
      const key = c.summary?.trim() ? doneLineKey(taskId, c.thread, c.summary) : '';
      if (key && mine.some((r) => !r.settled && r.keys.get(c.thread) === key)) late.add(c.thread);
    }
    return late;
  } catch {
    return new Set(); // no verdict: the lines are written as their words say
  }
}

/**
 * The threads of `lines` whose Done check verdict the Stop check sent back for the very line the turn
 * ends on, and that the session then heard: a later Stop check of the session began after it (the hook
 * that sent it back did not time out, the session wrote again); and those whose late `handed` was told
 * for the very line (toldLateKeys). The turn's end tells their nothing_to_read no second time (review r1
 * of the fix, M3; the task owner, 2026-12-12). Pure but for the reads kept.
 */
export function toldAtStop(taskId: string, sid: string, lines: readonly LineLike[]): Set<string> {
  const out = new Set<string>();
  const lastStop = stopsHeard.get(sid) ?? 0;
  for (const r of reads.get(sid) ?? []) {
    for (const thread of r.atStop) {
      const line = lines.find((c) => c.thread === thread);
      if (line?.summary?.trim() && lastStop > r.stopSeq && r.keys.get(thread) === doneLineKey(taskId, thread, line.summary)) out.add(thread);
    }
  }
  // A late verdict told for the very line again (tellDoneLate): the verdict wins, the line is refused again, told no second time.
  const late = toldLateKeys.get(sid);
  for (const c of lines) if (c.summary?.trim() && late?.get(c.thread) === doneLineKey(taskId, c.thread, c.summary)) out.add(c.thread);
  return out;
}

/**
 * Per session, by thread, the line whose late verdict was told (tellDoneLate): the same line sent again
 * is held by the kept verdict and refused, and its nothing_to_read is not told a second time; a new
 * wording is read and told anew (the task owner, 2026-12-12: the verdict always wins, told once).
 */
const toldLateKeys = new Map<string, Map<string, string>>();
const TOLD_THREADS_MAX = 64;

function noteToldLate(sid: string, thread: string, key: string): void {
  const cur = toldLateKeys.get(sid) ?? new Map<string, string>();
  cur.delete(thread);
  cur.set(thread, key);
  while (cur.size > TOLD_THREADS_MAX) cur.delete(cur.keys().next().value!);
  toldLateKeys.delete(sid);
  toldLateKeys.set(sid, cur);
  if (toldLateKeys.size > SIDS_MAX) toldLateKeys.delete(toldLateKeys.keys().next().value!);
}

/** Late tellings still running, by session, every one (tests wait for all those running: doneLateSettled; a later turn's never hides an earlier one's undo). */
const telling = new Map<string, Set<Promise<void>>>();

/**
 * The turn's end of session `sid`, after its cards were written: every read of its lines
 * is awaited (each bounded by its own cap), and a verdict that asks the node, for a line written as
 * read, that the Stop check did not send back, is told once (reply-card-told.ts). Starts the read
 * itself for lines no read covers. Returns at once; never throws.
 */
export function tellDoneLate(input: { taskId: string; sessionId: string; threads: readonly ThreadLike[]; lines: readonly LineLike[]; turnEnd: string; held?: ReadonlySet<string>; undo?: ReadonlyMap<string, import('./done-turn-end.js').LateUndo> }): void {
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
        // A line the write held (its verdict came in time: cardLines doneHeld) was told there as nothing_to_read; only
        // those are skipped, so a verdict on a line whose id a merge of the turn moved is still told (review r1 of the fix, m2).
        if (input.held?.has(thread) || r.atStop.has(thread) || !line?.summary || doneLineKey(taskId, thread, line.summary) !== r.keys.get(thread)) continue;
        // Late and `handed`, written as given: its words and state come off the card again, while the card still holds them.
        const undo = v.kind === 'handed' ? input.undo?.get(thread) : undefined;
        const undone = undo ? await (await import('./done-turn-end.js')).undoLate(taskId, thread, undo) : false;
        late.push(undone ? refusal.nothing(thread, v.kind, line.summary, v.why, true) : refusal.nothing(thread, v.kind, line.summary, v.why));
      }
    }
    if (!late.length) return;
    for (const r of await tellRefusals({ taskId, sessionId, refusals: late, turnEnd: input.turnEnd })) {
      const line = r.told && r.done === 'handed' ? lines.find((c) => c.thread === r.thread) : undefined;
      if (line?.summary) noteToldLate(sessionId, line.thread, doneLineKey(taskId, line.thread, line.summary));
    }
  })().catch(() => undefined);
  const runs = telling.get(input.sessionId) ?? new Set<Promise<void>>();
  runs.add(run);
  telling.set(input.sessionId, runs);
  void run.finally(() => { runs.delete(run); if (!runs.size && telling.get(input.sessionId) === runs) telling.delete(input.sessionId); });
}

/** Tests: the late telling of `sid`, once it is done. */
export async function doneLateSettled(sid: string): Promise<void> {
  // Every one running now, never only the newest; one that starts after this call is not waited for.
  await Promise.all([...(telling.get(sid) ?? [])]);
}

/** Tests only. */
export function resetDoneReadsShared(): void {
  reads.clear();
  stopsHeard.clear();
  telling.clear();
  toldLateKeys.clear();
}
