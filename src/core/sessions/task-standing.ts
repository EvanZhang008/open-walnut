/**
 * Whether a session's task is still open: the one place that says so for code a host runs.
 *
 * A shared host's copies never hold a task Walnut keeps local (replication/host-private.ts), a new task
 * reaches every host seconds late, and their sessions run there all the same. So on a host "this copy has no such task" is not "the task is completed":
 *
 *   the copy holds it            its phase says
 *   it does not, on the leader   gone: the leader's store is the whole of it
 *   it does not, on a host       the leader is asked over this host's link (HOST_TASK_OPEN_ASK,
 *                                task-standing-door.ts): one id out, one boolean back, never a title or a text
 *   the leader does not say      taken as open, with a line in the log (away, older than the ask, too slow)
 *
 * Why (2026-12-23): 45 of the 253 open tasks were not in a dev host's copy, each kept local. Read as
 * completed, their idle sessions were never compacted, and on 2026-12-22 two turns a restart cut were
 * handed back as "no task" and never resumed.
 * Ratchet: tests/core/sessions/missing-task-is-not-complete-ratchet.test.ts.
 */
import { HOST_TASK_OPEN_ASK } from '../../lib/plugin-backend-names.js';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';

/** `gone`: no such task anywhere (only the leader can tell it from `closed`). */
export type TaskStanding = 'open' | 'closed' | 'gone';

export interface TaskStandingNow {
  standing: TaskStanding;
  /** The task where this server holds it: null on a host whose copy lacks it, open or not. */
  task: Task | null;
}

export interface TaskOpenAsk {
  taskId: string;
  /** Asked before a wait continues the session by itself: a task whose team was stopped says no too. */
  continues?: true;
}

/** What asks (its words in the log), and the session it asks for. */
export interface StandingAsker { by: string; sessionId?: string; continues?: boolean }

/** Every caller sits in a timer, a recovery or a turn's end: none waits longer than this on the leader. */
export const TASK_OPEN_WAIT_MS = 5_000;

const isClosed = (task: Pick<Task, 'phase'>): boolean => task.phase === 'COMPLETE';

/** A team_stop on the task or on any task above it (team-stop.ts): a person's stop of the whole team. */
export async function teamStopAbove(task: Task): Promise<boolean> {
  const { getTask } = await import('../task-manager.js');
  let at: Task | null = task;
  for (let i = 0; at && i < 8; i++) {
    if (at.team_stop) return true;
    at = at.parent_task_id ? await getTask(at.parent_task_id).catch(() => null) : null;
  }
  return false;
}

/** The leader's word, or why there is none. */
async function askLeader(ask: TaskOpenAsk): Promise<{ open: boolean } | { why: string }> {
  const { hostLeaderClient } = await import('../../replica/backend-leader-client.js');
  const client = hostLeaderClient();
  if (!client) return { why: 'no link to the leader' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<{ why: string }>((r) => { timer = setTimeout(() => r({ why: 'no answer in time' }), TASK_OPEN_WAIT_MS); timer.unref?.(); });
  const said = client.call(HOST_TASK_OPEN_ASK, { ...ask }, TASK_OPEN_WAIT_MS).then(
    ({ status, json }) => (status === 200 && typeof json.open === 'boolean' ? { open: json.open } : { why: `the leader answered ${status}` }),
    (err: unknown) => ({ why: err instanceof Error ? err.message : String(err) }),
  );
  return Promise.race([said, late]).finally(() => clearTimeout(timer));
}

/** Where the task stands now. Never throws. */
export async function taskStanding(taskId: string, asker: StandingAsker): Promise<TaskStandingNow> {
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  if (task) return { standing: isClosed(task) ? 'closed' : 'open', task };
  const { isHostReplica } = await import('../server-role.js');
  if (!isHostReplica()) return { standing: 'gone', task: null };
  const said = await askLeader({ taskId, ...(asker.continues ? { continues: true as const } : {}) });
  if ('open' in said) return { standing: said.open ? 'open' : 'closed', task: null };
  log.session.info('task not in this host\'s copy, and the leader did not say whether it is open: taken as open', {
    taskId, ...(asker.sessionId ? { sessionId: asker.sessionId } : {}), by: asker.by, why: said.why,
  });
  return { standing: 'open', task: null };
}

/** Whether the task is still open (taskStanding), for a caller that needs nothing else of it. */
export async function taskStillOpen(taskId: string, asker: StandingAsker): Promise<boolean> {
  return (await taskStanding(taskId, asker)).standing === 'open';
}
