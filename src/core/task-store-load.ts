/**
 * The task store's full load (task-manager.ts loadStore): its rows decoded into the cached tasks,
 * each frozen with the fingerprint of the row it came from, and the row shadow of the load.
 */
import { freezeCachedTask, STORE_FREEZE_ENABLED } from './task-cache-rows.js';
import { storedRowFingerprint, type RowFingerprint, type RowShadow } from './task-row-shadow.js';
import { rowToTask } from './task-db.js';
import type { Task } from './types.js';

export type TaskRow = Record<string, any>;

/** The tasks of a load, in row order, and the shadow of its rows (null without the freeze, or when not asked). */
export interface DecodedTaskRows {
  tasks: Task[];
  shadow: RowShadow | null;
}

function decodeOne(row: TaskRow, fingerprints: Map<string, RowFingerprint> | null, order: string[] | null): Task {
  const task = rowToTask(row);
  if (fingerprints && order) {
    // The cached object, decoded from this row a moment ago, is frozen and known to encode to it.
    const id = String(row.id);
    const fingerprint = storedRowFingerprint(row);
    fingerprints.set(id, fingerprint);
    order.push(id);
    freezeCachedTask(task, fingerprint);
  }
  return task;
}

/**
 * The rows decoded in one step. `withShadow`: freeze each task with its row's fingerprint and keep
 * the shadow (the store cache's load; WALNUT_STORE_FREEZE=0 keeps none).
 */
export function decodeTaskRows(rows: readonly TaskRow[], withShadow: boolean): DecodedTaskRows {
  const keep = withShadow && STORE_FREEZE_ENABLED;
  const fingerprints = keep ? new Map<string, RowFingerprint>() : null;
  const order = keep ? [] as string[] : null;
  const tasks = new Array<Task>(rows.length);
  for (let i = 0; i < rows.length; i++) tasks[i] = decodeOne(rows[i]!, fingerprints, order);
  return { tasks, shadow: fingerprints && order ? { fingerprints, order } : null };
}
