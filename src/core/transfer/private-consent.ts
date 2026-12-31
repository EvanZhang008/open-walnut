/**
 * A task kept local (`Task.sync_hold`) goes to a machine other people use too (hosts/shared-host.ts)
 * only with the user's word: its text stays there where they can read it. The user's own machines need
 * no word: the mark is about outside services, and moving work between them publishes nothing.
 *
 * Its own mark counts, not its whole project's (`via: 'project'`); one still being judged counts too.
 * A host that ran a session of the task before holds its content already.
 */
import type { Task } from '../types.js';
import { normalizeHost } from './planner.js';

export const PRIVATE_NEEDS_OK = 'private_needs_ok';
export const PRIVATE_WORDS = 'Kept local, and other people use that machine too: it moves there only once you confirm it';

/** Whether the task is kept local and `host` is a machine other people use that never ran it. */
export async function newOnSharedHost(task: Pick<Task, 'id' | 'sync_hold'>, host: string): Promise<boolean> {
  if (!task.sync_hold || task.sync_hold.via === 'project') return false;
  const { sharedHow } = await import('../hosts/shared-host.js');
  if (await sharedHow(host) !== 'marked') return false;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const rows = await getSessionsForTask(task.id);
  return !rows.some((r) => normalizeHost(r.host) === host);
}

/**
 * Why a session may not take a task kept local to a shared machine it never ran on; null when it may. The words it
 * passes as the user's ask are looked up in Walnut's record (sessions/user-spoke.ts verifyUsersWords):
 * one whole message he wrote after the task was made local, in the task's own chat or a thread about
 * it. Not the asking task's chat, where "move it there" may be about another task; not one sentence of
 * a longer message, which may be a question he then answered no. The mark itself stays on.
 */
export async function refusePrivateMove(task: Task, host: string, userRequest: unknown): Promise<string | null> {
  if (!await newOnSharedHost(task, host)) return null;
  const { MIN_WHOLE_MESSAGE, verifyUsersWords } = await import('../sessions/user-spoke.js');
  const why = 'This task is kept local and other people use that machine too, so only the user moves it there.';
  const how = `Pass their message asking for it in user_request, whole and word for word (at least ${MIN_WHOLE_MESSAGE} characters), from this task's chat or a thread about it, `
    + 'written since it was made local. Or leave it to them: the task\'s menu moves it.';
  const words = typeof userRequest === 'string' ? userRequest.trim() : '';
  if (words.length < MIN_WHOLE_MESSAGE) return `${why} ${how}`;
  const { listTasks } = await import('../task-manager.js');
  const verdict = await verifyUsersWords(task, task.id, words, await listTasks().catch(() => []), 'first move to a new host', task.sync_hold?.at ?? null, Date.now(), 'whole');
  return verdict.ok ? null : `${why} The words in user_request are no such message in Walnut's record. ${how}`;
}
