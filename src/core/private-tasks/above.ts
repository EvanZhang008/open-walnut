/**
 * Whether a new task has a local one above it: its parent, and every task above that one, whatever their
 * projects. The one question each writer of a create asks before it says "not local" (core/task-queue.ts,
 * replica/write-port.ts), and the primary asks again before it files one (offline-merge/kept-with.ts,
 * core/task-outbox.ts): a create made in one place may reach the primary before the record that says whose
 * subtask it is.
 *
 *   kept      one of them is kept local;
 *   open      none is, and every one was read;
 *   checking  none is yet, and one is still being checked;
 *   unknown   one could not be read.
 *
 * Only `open` may be filed as public. (A subtask born beside its checked parent waits for that check: sync-gate.ts.)
 *
 * A lead's own hold is not its work's (sync-gate.ts, hold-tending.ts): a lead is always local, and what it
 * files is the project's own. Pure: the caller reads the rows.
 */
import type { ProjectRecord, Task } from '../types.js';
import { keptFromProviders } from './visibility.js';

export type Above = 'kept' | 'open' | 'checking' | 'unknown';
export type AboveRow = Pick<Task, 'id'> & { source?: unknown; project?: unknown; parent_task_id?: unknown; org_role?: unknown; sync_hold?: unknown };

/** `first`: the tasks a create names as the ones above it. `projects`: who each project syncs to, where the caller can read it. */
export async function localAbove(
  first: readonly string[], rowOf: (id: string) => Promise<AboveRow | null | undefined>, projects: Record<string, Pick<ProjectRecord, 'source'>> = {},
): Promise<Above> {
  let unknown = false, checking = false;
  const seen = new Set<string>();
  for (const id of first) {
    for (let at: unknown = id; typeof at === 'string' && at && !seen.has(at);) {
      seen.add(at);
      const row = await rowOf(at);
      if (!row) { unknown = true; break; }
      if (row.org_role !== 'lead') {
        if ((row.sync_hold as { state?: unknown } | null | undefined)?.state === 'checking') checking = true;
        else if (keptFromProviders(row as Pick<Task, 'source' | 'project'>, projects)) return 'kept';
      }
      at = row.parent_task_id;
    }
  }
  return unknown ? 'unknown' : checking ? 'checking' : 'open';
}

/** The same of this server's own tasks. Throws when they cannot be read. */
export async function localAboveHere(first: readonly string[]): Promise<Above> {
  if (!first.length) return 'open';
  const [{ taskStoreForReplica }, { matchIdRef }] = await Promise.all([import('../task-manager.js'), import('../../lib/id-ref.js')]);
  const { tasks, registry } = await taskStoreForReplica();
  return localAbove(first, async (id) => {
    // A parent may be named by an older short id; several are none.
    const hits = matchIdRef(tasks, id);
    return hits.length === 1 ? hits[0] : null;
  }, registry.projects ?? {});
}
