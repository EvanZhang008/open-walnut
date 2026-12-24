/**
 * The Done check's reads of a reply's lines at the turn's end (experiment threads_done_has_result;
 * done-has-result.ts reads the cards).
 *  - The turn's end begins one read of its lines and waits for this session's reads before it writes
 *    them (doneVerdictsFirst; 2026-12-12, the task owner: the verdict wins), at most DONE_TURN_WAIT_MS
 *    from its write's start, well inside the card write queue's hold (status-thread-carded.ts
 *    CARD_WRITE_HOLD_MS), so two turns' writes keep their order (review r1 of the fix, B1): a line read
 *    `handed` by then holds the work and is never its card's description nor marks it answered
 *    (reply-card.ts cardLines doneHeld, status-thread-line.ts readablePlan). A line whose read is still
 *    on is written as given; its verdict, when it comes, is `handed`, and the card still holds what that
 *    line wrote, takes those words and that state off again (done-turn-end.ts).
 *  - Only words that are not on the card are told (reply-card-told.ts refusal.nothing), once
 *    (tellDoneLate); any other verdict on a line written as given is logged and tells nothing
 *    (2026-12-23, the user: no pile of checks over an agent's words).
 * One model call per line text: a line already being read is never read twice. Kept in memory, per
 * session, until a turn's end takes them, at most READS_PER_SID reads a session and SIDS_MAX sessions.
 */
import { doneCardsToRead, doneHasResultOn, doneLineKey, doneReadTimes, judgeDoneCards, noteDoneRead, type DoneVerdict, type LineLike, type ThreadLike } from './done-has-result.js';

/** One read of a reply's lines. */
export interface DoneRead {
  /** The line keys it reads, by thread (done-has-result.ts doneLineKey). */
  keys: ReadonlyMap<string, string>;
  /** Its verdicts, once it answered (empty with no answer). */
  run: Promise<Map<string, DoneVerdict>>;
  /** Its verdicts came (or none will): the turn's end that stopped waiting before this wrote the line as given. */
  settled: boolean;
}

const reads = new Map<string, DoneRead[]>();
const SIDS_MAX = 500;
const READS_PER_SID = 16;

/** Begin one read of `lines` for session `sid` (none with the switch off, or no line to read: null). Never throws. */
export async function startDoneRead(taskId: string, sid: string, threads: readonly ThreadLike[], lines: readonly LineLike[]): Promise<DoneRead | null> {
  try {
    if (!(await doneHasResultOn())) return null;
    const mine = reads.get(sid) ?? [];
    // A line some read of this session already takes is never read twice.
    const { cards, keys } = doneCardsToRead(taskId, threads, lines, new Set(mine.flatMap((r) => [...r.keys.values()])));
    if (!cards.length) return null;
    const read: DoneRead = { keys, run: Promise.resolve(new Map()), settled: false };
    read.run = judgeDoneCards(taskId, cards).then((r) => noteDoneRead(taskId, cards, keys, r)).finally(() => { read.settled = true; });
    reads.delete(sid);
    reads.set(sid, [...mine, read].slice(-READS_PER_SID));
    if (reads.size > SIDS_MAX) reads.delete(reads.keys().next().value!);
    return read;
  } catch {
    return null;
  }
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
 * The threads of `lines` whose late `handed` was told before for the very line (toldLateKeys): the turn's
 * end refuses it again and tells its nothing_to_read no second time (the task owner, 2026-12-12). Pure
 * but for what was told.
 */
export function toldLateOf(taskId: string, sid: string, lines: readonly LineLike[]): Set<string> {
  const late = toldLateKeys.get(sid);
  return new Set(lines.filter((c) => c.summary?.trim() && late?.get(c.thread) === doneLineKey(taskId, c.thread, c.summary)).map((c) => c.thread));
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
 * The turn's end of session `sid`, after its cards were written: every read of its lines is awaited
 * (each bounded by its own cap), and a late `handed` takes its line's words and state off the card
 * again, while the card still holds them (`undo`), and is told once. A line the write held already
 * (`held`) was told there. Returns at once; never throws.
 */
export function tellDoneLate(input: { taskId: string; sessionId: string; threads: readonly ThreadLike[]; lines: readonly LineLike[]; turnEnd: string; held?: ReadonlySet<string>; undo?: ReadonlyMap<string, import('./done-turn-end.js').LateUndo> }): void {
  const run = (async () => {
    const { taskId, sessionId, lines } = input;
    const all = reads.get(sessionId) ?? [];
    reads.delete(sessionId);
    if (!all.length) return;
    const { refusal, tellRefusals } = await import('./reply-card-told.js');
    const late: Array<ReturnType<typeof refusal.nothing>> = [];
    for (const r of all) {
      for (const [thread, v] of await r.run) {
        const line = lines.find((c) => c.thread === thread);
        const undo = v.kind === 'handed' && !input.held?.has(thread) ? input.undo?.get(thread) : undefined;
        // Only for the line the turn ended on, as the read read it.
        if (!undo || !line?.summary || doneLineKey(taskId, thread, line.summary) !== r.keys.get(thread)) continue;
        if (await (await import('./done-turn-end.js')).undoLate(taskId, thread, undo)) late.push(refusal.nothing(thread, line.summary, v.why, true));
      }
    }
    if (!late.length) return;
    for (const r of await tellRefusals({ taskId, sessionId, refusals: late, turnEnd: input.turnEnd })) {
      const line = r.told ? lines.find((c) => c.thread === r.thread) : undefined;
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
  telling.clear();
  toldLateKeys.clear();
}
