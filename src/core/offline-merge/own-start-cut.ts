/**
 * A start of this server's own, cut by its absence, that gives way to the session the host made of the same
 * task meanwhile. The host's process manager saw both and took the host's first (providers/one-start-core.ts):
 *
 *   the host's record comes here   this server's start is kept from ever coming up on its machine, asked of that
 *                                  machine (cancelPendingStart, which says whether it runs), and its row leaves
 *                                  the task, so the host's session is the task's (yieldOwnStart, apply-session.ts)
 *   this server's start goes out   the host refuses it and names its session: the start is answered with that one
 *                                  (gaveWay, task-start.ts)
 *
 * A start that does run is never touched: both sessions may have worked, and the refusal in apply-session.ts
 * says so in a letter, as before.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import { usedUpStart } from '../sessions/kept-start.js';
import { noteYielded, yieldedTo } from '../sessions/yielded-starts.js';
import type { SessionRecord, Task } from '../types.js';

/** A start whose process this server never heard come up. */
const NEVER_HEARD = new Set(['awaiting_spawn', 'spawn_outcome_unknown', 'remote_unreachable', 'api_error']);
const neverHeard = (r: SessionRecord): boolean => !r.pid && !r.outputFile && !r.firstTurnAt && NEVER_HEARD.has(r.status_reason ?? '');

/** A start with no session row yet: another engine's, whose session gets its id from its worker. Only the task names it, by that worker's runtime id. */
const rowless = (start: Task['last_start'], sid: string): boolean =>
  !!start?.runtime_id && start.session_id !== sid && (start.state === 'starting' || start.state === 'unconfirmed');

/** The row of a start that will not come up any more, off its task. */
async function leaveTask(taskId: string, sid: string, to: string): Promise<void> {
  const [{ updateSessionRecord }, { detachTaskSession }] = await Promise.all([import('../session-tracker.js'), import('../sessions/task-session-claim.js')]);
  await updateSessionRecord(sid, { process_status: 'error', status_reason: 'api_error', status_changed_by: 'session-runner' });
  await detachTaskSession(taskId, sid, `its start gave way to session ${to}, which the host made of the task while this server was away`);
}

/**
 * Free the task for session `sid`, which its host started while this server was away: the one of this server's own
 * starts that never came up leaves it. The machine is asked, and a machine that cannot be asked now makes the
 * drain try again. Nothing changes for a task that has a session which ran.
 */
export async function yieldOwnStart(task: Task, sid: string): Promise<void> {
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  const own = await taskConversation(task.id, { retire: true });
  if (own ? own.claudeSessionId === sid || !neverHeard(own) : !rowless(task.last_start, sid)) return;
  const { cancelPendingStartOf, CancelNotAskableError } = await import('../sessions/cancel-pending-start.js');
  const attempt = !own || task.last_start?.session_id === own.claudeSessionId ? task.last_start : undefined;
  const ownId = own?.claudeSessionId ?? attempt!.runtime_id!;
  let answer: Awaited<ReturnType<typeof cancelPendingStartOf>>;
  try {
    answer = await cancelPendingStartOf({ sid: attempt?.runtime_id || ownId, sessionId: own?.claudeSessionId, host: own?.host ?? attempt?.host });
  } catch (err) {
    // A machine too old to say, or with no link now and not the one that drains: as before this rule.
    if (err instanceof CancelNotAskableError) return;
    throw err;
  }
  if (answer.ok === false || answer.cancelled !== true || answer.alive !== false) return;
  noteYielded(ownId, sid);
  if (own) await leaveTask(task.id, own.claudeSessionId, sid);
  log.session.info('offline handover: this server\'s own start of the task never came up; the host\'s session is the task\'s', { taskId: task.id, sessionId: sid, ownSessionId: ownId, host: own?.host ?? attempt?.host });
}

/** The task's start is the host's now: no start of this server's own is under way for it, or waits for it. */
export async function startIsTheHosts(taskId: string, sid: string, host: string, at: number): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => (!cur.last_start && !cur.start_queue ? null : {
    last_start: { id: randomUUID(), at: new Date(at).toISOString(), state: 'started' as const, session_id: sid, host },
    ...(cur.start_queue ? { start_queue: null as never } : {}), ...usedUpStart(cur),
  }), { source: 'offline-handover' });
}

/**
 * The session the task has instead of this server's start `sid` (its session id, or its worker's runtime id), which
 * just failed: the host refused it or it was cancelled there (yieldedTo). Its row, if it has one, leaves the task.
 * Null: it failed for a reason of its own.
 */
export async function gaveWay(taskId: string, sid: string | undefined): Promise<string | null> {
  const to = yieldedTo(sid);
  if (!sid || !to) return null;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  if ((await getSessionByClaudeId(sid))?.taskId === taskId) await leaveTask(taskId, sid, to);
  return to;
}

/** How long a start with words of its own waits for the host's session to be taken over here. */
const TAKEN_OVER_MS = 30_000;

/** The host's session once its record was taken over here, for words that are to go into it; null: not in time. */
export async function takenOver(taskId: string, sid: string, waitMs = TAKEN_OVER_MS): Promise<SessionRecord | null> {
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  for (const until = Date.now() + waitMs; ;) {
    const row = await getSessionByClaudeId(sid);
    if (row?.taskId === taskId) return row;
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, 250));
  }
}
