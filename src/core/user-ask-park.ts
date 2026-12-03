/**
 * A task that asks the user something is never parked by Walnut or by its own session: its park
 * becomes Needs you (NEED_ACTION), whatever triggers, watches or clocks it holds (2026-11-19, the
 * user's rule: an open ask reads Needs you, never Waiting; 2026-12-02, the org reflection: task
 * mvbddhrq-6617 waited on his Touch ID with a thread in needs and a trigger armed, and each restart's
 * stored-report pass parked it again with a 4-hour clock, which woke it three times for nothing).
 *
 * "Asks the user" is what Walnut itself shows him: a thread of the task in needs, or the task's own
 * report asking him a decision of its own. Main and the leads never read Needs you (org nodes keep
 * their asks in their chat), and a task he snoozed is his to bring back, so neither is touched.
 *
 * Where it is read:
 *  - the writers that decide a park from a report read it fresh from the threads (asksUserFresh):
 *    a turn's report and a restart's pass of stored reports (sessions/report-phase.ts), a report a
 *    session or lead sets (sessions/report-set.ts), the state a turn's thread lines settle
 *    (sessions/status-question.ts);
 *  - the two phase writes every other writer goes through (task-manager.ts updateTask and
 *    updateTaskRaw) read it from the stored row (asksUserNow, its threads counted on user_status) as
 *    the backstop for every park: an idle reap, an error, a routine's fire turn, a trigger, an away
 *    host's replay, and any writer added later. Only a person's own pick (byPerson: the phase
 *    picker with no session caller, a phone's pick) parks it, and copies of rows another server
 *    already wrote (sync pulls, the follower's projection) are not judged again. A write a
 *    companion forwards carries its writer (TaskWriter, on the op's `by`), so the Mac judges it
 *    as the companion did: only a person's park goes through.
 * Guard tests: tests/core/user-ask-park.test.ts.
 */
import type { Task, TaskPhase } from './types.js';

export const ASKS_USER_PARK = 'asks_user' as const;

/**
 * Who made a task write, as it travels with the write to another server (a companion's op to
 * the Mac, TaskOp.by): a person's own pick, a session's call, or Walnut's own (a report, a
 * reap, a trigger). The server that applies it lets only a person's park through; a write
 * that names no writer is an older companion's (opByPerson).
 */
export type TaskWriter = { kind: 'person' } | { kind: 'session'; sid: string } | { kind: 'walnut' };

/** The writer of a write, from the options updateTask and updateTaskRaw take. Pure. */
export function writerOf(opts: { byPerson?: boolean; actorSid?: string } | undefined): TaskWriter {
  if (opts?.actorSid) return { kind: 'session', sid: opts.actorSid };
  return opts?.byPerson === true ? { kind: 'person' } : { kind: 'walnut' };
}

/** A writer read from the wire (a companion op): none when absent, Walnut's own when malformed. */
export function parseTaskWriter(raw: unknown): TaskWriter | undefined {
  if (raw === undefined || raw === null) return undefined;
  const r = (typeof raw === 'object' ? raw : {}) as { kind?: unknown; sid?: unknown };
  if (r.kind === 'person') return { kind: 'person' };
  if (r.kind === 'session' && typeof r.sid === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(r.sid)) return { kind: 'session', sid: r.sid };
  return { kind: 'walnut' };
}

/** Whether a forwarded write's writer is a person (anything else, or none, is not). */
export function personWrote(by: unknown): boolean {
  return !!by && typeof by === 'object' && (by as { kind?: unknown }).kind === 'person';
}

/**
 * Whether the Mac takes a companion's op as a person's write. Every companion since 2026-12-03
 * names its writer (server.ts stamps Walnut's own when the event names none); an op naming
 * none is an older companion's, which judged its own writers' parks before sending, so it
 * keeps the old reading (his) until that companion updates.
 */
export function opByPerson(by: unknown): boolean {
  return by === undefined || personWrote(by);
}

export const ASKS_USER_PARK_NOTE =
  'This task asks the user something (a thread of its own waits on him, or its report asks him): it stays Needs you, '
  + 'and WAITING is not applied. His answer, or a trigger it armed, wakes it; no clock is set.';

type AskFacts = Pick<Task, 'org_role'> & Partial<Pick<Task, 'user_status' | 'status_report' | 'start_date'>>;

/** Its own report asks him a decision of its own (never one folded under another task's or handed up). */
export function reportAsksOwn(r: Task['status_report'] | null | undefined): boolean {
  return r?.state === 'needs' && !!r.ask?.trim() && !r.same_as && !r.decision_owner && !r.same_as_request;
}

/** He snoozed the task itself (a start date ahead): it is his to bring back. */
function snoozedByHim(task: AskFacts, nowMs: number): boolean {
  const at = Date.parse(task.start_date ?? '');
  return Number.isFinite(at) && at > nowMs;
}

/**
 * Whether the task asks the user now, by what its stored row says: a thread of its own in needs
 * (user_status.threads.needs, kept by user-status-sync.ts), or, unless `ownReport` is false, its
 * own report's ask. Pure.
 */
export function asksUserNow(task: AskFacts | null | undefined, opts: { ownReport?: boolean; nowMs?: number } = {}): boolean {
  if (!task || task.org_role || snoozedByHim(task, opts.nowMs ?? Date.now())) return false;
  if ((task.user_status?.threads?.needs ?? 0) > 0) return true;
  return opts.ownReport !== false && reportAsksOwn(task.status_report);
}

/**
 * The same, read fresh: its threads from the store (a thread in needs he has not put aside, as his
 * Threads count it: thread-view.ts snoozedNow), and its own report's ask (`report`, else the stored
 * one) unless `ownReport` is false. Never throws: a store it cannot read falls back to the stored row.
 */
export async function asksUserFresh(
  task: AskFacts & Pick<Task, 'id'>, opts: { ownReport?: boolean; report?: Task['status_report'] } = {},
): Promise<boolean> {
  if (task.org_role || snoozedByHim(task, Date.now())) return false;
  // `report`: the one about to be stored, read in place of the stored one.
  if (opts.ownReport !== false && reportAsksOwn(opts.report !== undefined ? opts.report : task.status_report)) return true;
  try {
    const [{ readThreads }, { asksHim }, { snoozedNow }] = await Promise.all([
      import('./org/threads-store.js'), import('./org/thread-report-ask.js'), import('./org/thread-view.js'),
    ]);
    return (await readThreads(task.id)).threads.some((t) => asksHim(t) && !snoozedNow(t));
  } catch {
    return asksUserNow(task, { ownReport: false });
  }
}

/**
 * What a write that parks `task` (moves it to WAITING) becomes. null: applied as asked. 'NEED_ACTION':
 * moved there instead. 'keep': the phase stays where it is (already Needs you). `person`: his own
 * pick, which always applies. `asksUser`: the fact read fresh by the caller, over the stored row's.
 * The stored row is read for its threads only: its stored report may be an older turn's, whose ask
 * a later turn settled, and the writers that park from a report read that report themselves. Pure.
 */
export function parkOnUserAsk(
  task: AskFacts & Pick<Task, 'phase'>, next: TaskPhase | undefined, writer: { person?: boolean; asksUser?: boolean },
): 'NEED_ACTION' | 'keep' | null {
  if (next !== 'WAITING' || task.phase === 'WAITING' || task.phase === 'COMPLETE' || writer.person) return null;
  if (!(writer.asksUser ?? asksUserNow(task, { ownReport: false }))) return null;
  return task.phase === 'NEED_ACTION' ? 'keep' : 'NEED_ACTION';
}
