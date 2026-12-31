/**
 * A private task's first time on a host needs the user's word: moving work must not put private
 * content on a machine they did not agree to.
 *
 * Private is what keeps a task out of an outside service (`Task.sync_hold`), its own mark and not its
 * whole project's (`via: 'project'`); one still being judged counts, since asking once too often is the
 * safe side. A host that ran a session of the task before holds its content already.
 */
import type { Task } from '../types.js';
import { normalizeHost } from './planner.js';

export const PRIVATE_NEEDS_OK = 'private_needs_ok';
export const PRIVATE_WORDS = 'Private, and it never ran on that host: it moves only once you confirm it';

export async function privateFirstTime(task: Pick<Task, 'id' | 'sync_hold'>, host: string): Promise<boolean> {
  if (!task.sync_hold || task.sync_hold.via === 'project') return false;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const rows = await getSessionsForTask(task.id);
  return !rows.some((r) => normalizeHost(r.host) === host);
}

/**
 * Why a session may not take a private task to a host it never ran on; null when it may. The words it
 * passes as the user's ask are looked up in Walnut's record (sessions/user-spoke.ts verifyUsersWords):
 * one whole message he wrote after the task was made private, in the task's own chat or a thread about
 * it. Not the asking task's chat, where "move it there" may be about another task; not one sentence of
 * a longer message, which may be a question he then answered no. The mark itself stays on.
 */
export async function refusePrivateMove(task: Task, host: string, userRequest: unknown): Promise<string | null> {
  if (!await privateFirstTime(task, host)) return null;
  const { MIN_WHOLE_MESSAGE, verifyUsersWords } = await import('../sessions/user-spoke.js');
  const why = 'This task is private and never ran on that host, so only the user moves it there.';
  const how = `Pass their message asking for it in user_request, whole and word for word (at least ${MIN_WHOLE_MESSAGE} characters), from this task's chat or a thread about it, `
    + 'written since it was made private. Or leave it to them: the task\'s menu moves it.';
  const words = typeof userRequest === 'string' ? userRequest.trim() : '';
  if (words.length < MIN_WHOLE_MESSAGE) return `${why} ${how}`;
  const { listTasks } = await import('../task-manager.js');
  const verdict = await verifyUsersWords(task, task.id, words, await listTasks().catch(() => []), 'first move to a new host', task.sync_hold?.at ?? null, Date.now(), 'whole');
  return verdict.ok ? null : `${why} The words in user_request are no such message in Walnut's record. ${how}`;
}
