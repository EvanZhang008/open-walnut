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
