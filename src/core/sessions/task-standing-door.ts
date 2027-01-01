/**
 * The leader's side of a host's ask whether a task of its own sessions is still open (task-standing.ts):
 * a route on the door a host's own service reaches over its link (core/plugins/backend-leader-door.ts), so
 * the caller is the host that link belongs to. It is told one boolean, and only of a task with a session on
 * that host: the task is one that host's copies lack (one kept off a shared host, replication/host-private.ts, or a new one).
 */
import { HOST_TASK_OPEN_ASK } from '../../lib/plugin-backend-names.js';
import { registerBackendLeaderRoute, type BackendLeaderAnswer } from '../plugins/backend-leader-door.js';
import { oneDaemonNow } from '../session-channel/revoked-hosts.js';
import { execHostOf } from './session-row-owner.js';
import { teamStopAbove, type TaskOpenAsk } from './task-standing.js';

export async function answerHostTaskOpen(hostKey: string, body: Partial<Record<keyof TaskOpenAsk, unknown>>): Promise<BackendLeaderAnswer> {
  const { taskId } = body;
  if (typeof taskId !== 'string' || !taskId) return { status: 400, json: { error: 'taskId is required' } };
  const [{ listTasksByIds }, { getSessionsForTask }] = await Promise.all([import('../task-manager.js'), import('../session-tracker.js')]);
  const [task] = await listTasksByIds([taskId]);
  // Deleted: its sessions are unlinked from it, and there is nothing left to keep from anyone.
  if (!task) return { status: 200, json: { open: false } };
  // One machine may be linked under two names: only the tie this leader's own links prove (revoked-hosts.ts).
  const runsThere = (await getSessionsForTask(taskId)).some((s) => {
    const host = execHostOf(s);
    return host !== undefined && oneDaemonNow(hostKey, host);
  });
  if (!runsThere) return { status: 403, json: { error: `no session of that task runs on ${hostKey}` } };
  const open = task.phase !== 'COMPLETE' && !(body.continues === true && await teamStopAbove(task));
  return { status: 200, json: { open } };
}

/** Serve it for the leader's whole life; returns its removal. */
export function installHostTaskOpenAsk(): () => void {
  return registerBackendLeaderRoute(HOST_TASK_OPEN_ASK, ({ from, body }) => answerHostTaskOpen(from.hostKey, body), { ofHost: true });
}
