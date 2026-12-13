/**
 * The task store's full load (task-manager.ts loadStore): its rows decoded into the cached tasks,
 * each frozen with the fingerprint of the row it came from, and the row shadow of the load.
 *
 * The rows of the server's first load are read on a worker thread (readTaskRowsOffThread): at a
 * host's restart on 2026-12-13 the one `SELECT * FROM tasks` of the boot held the loop thread
 * 4,309 ms before the server listened (8,853 rows, 35 MB of text, its file cold: 785 ms on the CPU
 * in a 5,607 ms hold). Their decode then runs on the loop in slices (decodeTaskRowsInSlices), so no
 * one step holds it long either. Which of the two loads applies, and when an off-thread read is
 * dropped, is task-manager.ts's (prewarmTaskStore).
 */
import { sharedLoopBudget, type LoopBudget } from '../providers/loop-budget.js';
import { readOffThread } from '../lib/sqlite-read-worker.js';
import type { Database } from '../lib/sqlite.js';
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

/** An off-thread read of the rows that has not answered by then is given up: the first reader loads in place. */
export const BOOT_LOAD_DEADLINE_MS = 30_000;

/** Every task row, read on a worker thread from one snapshot of `db`'s file, in the order the loop's own scan reads them. */
export async function readTaskRowsOffThread(db: Database, deadlineMs = BOOT_LOAD_DEADLINE_MS): Promise<TaskRow[]> {
  const [rows] = await readOffThread(db, [{ sql: 'SELECT * FROM tasks' }], { deadlineMs });
  return (rows ?? []) as TaskRow[];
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

/** decodeTaskRows, yielding the loop whenever this turn's shared budget is spent. Its objects are no one's until applied. */
export async function decodeTaskRowsInSlices(rows: readonly TaskRow[], withShadow: boolean, budget: LoopBudget = sharedLoopBudget): Promise<DecodedTaskRows> {
  const keep = withShadow && STORE_FREEZE_ENABLED;
  const fingerprints = keep ? new Map<string, RowFingerprint>() : null;
  const order = keep ? [] as string[] : null;
  const tasks = new Array<Task>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    if (budget.over()) await budget.yieldTurn();
    tasks[i] = decodeOne(rows[i]!, fingerprints, order);
  }
  return { tasks, shadow: fingerprints && order ? { fingerprints, order } : null };
}
