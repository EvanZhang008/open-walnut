/**
 * The task store's full load (task-manager.ts loadStore): its rows decoded into the cached tasks,
 * each frozen with the fingerprint of the row it came from, and the row shadow of the load.
 *
 * The rows of the server's first load are read on a worker thread (readTaskRowsOffThread): at a
 * host's restart on 2026-12-13 the one `SELECT * FROM tasks` of the boot held the loop thread
 * 4,309 ms before the server listened (8,853 rows, 35 MB of text, its file cold: 785 ms on the CPU
 * in a 5,607 ms hold). They come back in parts of TASK_ROWS_PER_MESSAGE rows and are decoded on
 * the loop in slices (decodeTaskRowsInSlices), so no one step holds it long either. Which of the two
 * loads applies, and when an off-thread read is dropped, is task-manager.ts's (the boot load).
 */
import { LOOP_BUDGET_MS } from '../providers/loop-budget.js';
import { readOffThread, readRowDigestsOffThread, rowDigest, type RowDigests } from '../lib/sqlite-read-worker.js';
import type { Database } from '../lib/sqlite.js';
import { freezeCachedTask, storedFingerprint, STORE_FREEZE_ENABLED } from './task-cache-rows.js';
import { INSERT_COLS, sameFingerprint, storedRowFingerprint, type RowFingerprint, type RowShadow } from './task-row-shadow.js';
import { rowToTask } from './task-db.js';
import type { Task } from './types.js';

export type TaskRow = Record<string, any>;

/** The tasks of a load, in row order, and the shadow of its rows (null without the freeze, or when not asked). */
export interface DecodedTaskRows {
  tasks: Task[];
  shadow: RowShadow | null;
  /** The registry tables' rows, when read with the rows (the worker's snapshot). */
  registry?: RegistryRows;
  /** Tasks kept from `reuse` (their rows unchanged) rather than decoded again. */
  reused?: number;
  /** Rows compared with the object `reuse` held for them (the change log did not say whether they changed). */
  compared?: number;
  /** Where the change log stood in the snapshot the rows were read from (task-manager.ts changeLogMark); none when not read with them. */
  logMark?: ChangeLogMark | null;
}

/**
 * The change log's position a load's rows are complete through (task-db.ts taskChangeLogStatements), and
 * the schema it was read under: `seq` the highest entry number (never deleted: task-db.ts), `schema`
 * PRAGMA schema_version. Read in the same snapshot as the rows, or before them (then the rows are
 * complete through at least it, and a catch-up only reads some rows again).
 */
export interface ChangeLogMark { seq: number; schema: number }

/** The log position and schema, as one row: null seq when the log was never written. */
export const CHANGE_LOG_MARK_SQL = 'SELECT (SELECT MAX(seq) FROM task_row_changes) AS seq, (SELECT schema_version FROM pragma_schema_version) AS schema';
/** The mark from its row (CHANGE_LOG_MARK_SQL, read only when the log is in the file): null without one. */
export function changeLogMarkOf(row: { seq: number | null; schema: number } | undefined): ChangeLogMark | null {
  if (!row) return null;
  return { seq: row.seq ?? 0, schema: row.schema };
}

/**
 * Cached task objects of an earlier snapshot by id (task-manager.ts droppedTasks): a row stored as
 * one of them remembers (its stored fingerprint, task-cache-rows.ts) is that object, frozen and
 * known to encode to the row, so it is kept and the row is not decoded again. Only with the shadow:
 * the kept object's fingerprint is the shadow's, the identity writeStore's judgement compares.
 */
export type ReusableTasks = ReadonlyMap<string, Task>;

/** The registry tables a load reads beside the rows (task-manager.ts registryOfRows). */
export const REGISTRY_SQL = {
  projects: 'SELECT name, source, order_index, metadata FROM task_projects ORDER BY (order_index IS NULL), order_index ASC, name ASC',
  groups: 'SELECT id, label, hidden, project, parent_id FROM task_groups',
  tiers: 'SELECT id, label FROM custom_tiers ORDER BY order_index ASC',
} as const;
export interface RegistryRows {
  projects: { name: string; source: string; order_index: number | null; metadata: string | null }[];
  groups: { id: string; label: string; hidden: number; project: string | null; parent_id: string | null }[];
  tiers: { id: string; label: string }[];
}

/** An off-thread read of the rows that has not answered by then is given up (task-manager.ts joinBootLoad arms one more load, then a reader loads in place). */
export const BOOT_LOAD_DEADLINE_MS = 30_000;

/** Rows per message from the worker: about 2 MB of a heavy store, a few ms for the loop to take. */
export const TASK_ROWS_PER_MESSAGE = 500;

/**
 * Every task row, in the order the loop's own scan reads them, and the registry tables' rows, read
 * on a worker thread from one snapshot of `db`'s file: the apply on the loop then runs no SQLite at
 * all (the registry's cold pages held it 19 ms read there, 2026-12-13).
 */
export async function readTaskRowsOffThread(db: Database, deadlineMs = BOOT_LOAD_DEADLINE_MS): Promise<{ rows: TaskRow[]; registry: RegistryRows; logMark: ChangeLogMark | null }> {
  const [mark, rows, projects, groups, tiers] = await readOffThread(db, [
    // First, in the same snapshot: the rows are complete through this position of the change log.
    { sql: CHANGE_LOG_MARK_SQL, ifTable: 'task_row_changes' },
    { sql: 'SELECT * FROM tasks' },
    { sql: REGISTRY_SQL.projects }, { sql: REGISTRY_SQL.groups }, { sql: REGISTRY_SQL.tiers },
  ], { deadlineMs, chunkRows: TASK_ROWS_PER_MESSAGE });
  return {
    rows: (rows ?? []) as TaskRow[],
    registry: { projects: (projects ?? []) as RegistryRows['projects'], groups: (groups ?? []) as RegistryRows['groups'], tiers: (tiers ?? []) as RegistryRows['tiers'] },
    logMark: changeLogMarkOf(mark?.[0] as { seq: number | null; schema: number } | undefined),
  };
}

/** Digests per message from the worker (readTaskDigestsOffThread): about 50 KB. */
export const TASK_DIGESTS_PER_MESSAGE = 2_000;

/**
 * Every task row's id and digest (sqlite-read-worker.ts rowDigest over INSERT_COLS, the values a
 * stored fingerprint holds), in the order the loop's own scan reads them, read on a worker thread:
 * the full compare (task-manager.ts compareEveryRow). About 25 bytes a row come to the loop, where
 * the rows themselves were 35 MB for 8,853 tasks.
 */
export function readTaskDigestsOffThread(db: Database, deadlineMs = BOOT_LOAD_DEADLINE_MS): Promise<RowDigests> {
  return readRowDigestsOffThread(db, { sql: 'SELECT * FROM tasks', key: 'id', columns: INSERT_COLS }, { deadlineMs, chunkRows: TASK_DIGESTS_PER_MESSAGE });
}

/** A stored fingerprint's digest (rowDigest), computed once per fingerprint: a cached task keeps its own until its row changes. */
const fingerprintDigests = new WeakMap<RowFingerprint, bigint>();
export function fingerprintDigest(fingerprint: RowFingerprint): bigint {
  let digest = fingerprintDigests.get(fingerprint);
  if (digest === undefined) {
    digest = rowDigest(fingerprint);
    fingerprintDigests.set(fingerprint, digest);
  }
  return digest;
}

/**
 * One row's task, and whether it was kept from `reuse`. `changed`: the ids the change log says changed
 * since `reuse`'s snapshot was complete (read with these rows): a row not among them is that snapshot's
 * own, kept with no compare, and one among them is decoded with none (a compare of two equal rows
 * reads each long text through: 44 ms for 8,853 rows, 2026-12-16).
 */
function decodeOne(row: TaskRow, fingerprints: Map<string, RowFingerprint> | null, order: string[] | null, reuse: ReusableTasks | undefined, counts: { reused: number; compared: number }, changed?: ReadonlySet<string>): Task {
  if (!fingerprints || !order) return rowToTask(row);
  const id = String(row.id);
  order.push(id);
  const earlier = reuse?.get(id);
  if (changed && earlier !== undefined && !changed.has(id)) {
    const kept = storedFingerprint(earlier);
    if (kept !== undefined) {
      fingerprints.set(id, kept);
      counts.reused += 1;
      return earlier;
    }
  }
  const fingerprint = storedRowFingerprint(row);
  const known = earlier && !changed?.has(id) ? storedFingerprint(earlier) : undefined;
  if (known !== undefined) counts.compared += 1;
  if (known !== undefined && sameFingerprint(known, fingerprint)) {
    fingerprints.set(id, known);
    counts.reused += 1;
    return earlier!;
  }
  // The cached object, decoded from this row a moment ago, is frozen and known to encode to it.
  const task = rowToTask(row);
  fingerprints.set(id, fingerprint);
  freezeCachedTask(task, fingerprint);
  return task;
}

/**
 * The rows decoded in one step. `withShadow`: freeze each task with its row's fingerprint and keep
 * the shadow (the store cache's load; WALNUT_STORE_FREEZE=0 keeps none).
 */
export function decodeTaskRows(rows: readonly TaskRow[], withShadow: boolean, reuse?: ReusableTasks, changed?: ReadonlySet<string>): DecodedTaskRows {
  const keep = withShadow && STORE_FREEZE_ENABLED;
  const fingerprints = keep ? new Map<string, RowFingerprint>() : null;
  const order = keep ? [] as string[] : null;
  const tasks = new Array<Task>(rows.length);
  const counts = { reused: 0, compared: 0 };
  for (let i = 0; i < rows.length; i++) tasks[i] = decodeOne(rows[i]!, fingerprints, order, reuse, counts, changed);
  return { tasks, shadow: fingerprints && order ? { fingerprints, order } : null, reused: counts.reused, compared: counts.compared };
}

/**
 * The loop's own setImmediate, taken when this module loads: a test's fake timers (installed later)
 * never hold back a server's boot load.
 */
const realSetImmediate = globalThis.setImmediate;
const yieldTurn = (): Promise<void> => new Promise<void>((resolve) => { realSetImmediate(resolve); });
/** The same turn of the loop for a catch-up from the change log (task-manager.ts catchUp). */
export const yieldLoopTurn = yieldTurn;

/**
 * A wait until the loop's timers and I/O have had their phases. One immediate set from an I/O
 * callback (the read's last part comes as a worker's message) runs in the same iteration's check
 * phase, before any timer or request; one set from that immediate waits for the next iteration's.
 * The yields between slices need only one: each is set from an immediate already.
 */
export const yieldPastTimersAndIo = (): Promise<void> => new Promise<void>((resolve) => { realSetImmediate(() => { realSetImmediate(resolve); }); });

/**
 * The boot load's slice of decoding (task-manager.ts loadOffThread, a leader's and a follower's):
 * a turn a slice, and during a start each turn waits behind the start's own steps. 2026-12-14 to 15,
 * clouddev's host replica: 160 to 330 ms of decoding in 4 ms slices took 4,168 to 9,469 ms of wall
 * time, the loop held between the slices by the session daemon's and the session side's synchronous
 * file writes and spawns. Half the turns at this size; a slice still holds the loop less than the
 * read's own tail mostly does (the first slice comes only after the loop's timers and I/O, below).
 */
export const BOOT_DECODE_SLICE_MS = 8;

/**
 * decodeTaskRows, yielding the loop every `sliceMs` of decoding, and before the first slice
 * until the loop's timers and I/O have run: the callback that brought the rows (the read's last part
 * and its join) is a turn's work already. 2026-12-15, the boot load of 8,853 tasks
 * (tests/core/task-store-boot-load-budget.test.ts, its turns labelled): that turn and the first slice
 * together were the load's longest hold, up to 39 ms of loop CPU, and with one immediate between
 * them a timer still waited for both (node 24: message, immediate, then the timer). Its objects are
 * no one's until applied.
 */
export async function decodeTaskRowsInSlices(rows: readonly TaskRow[], withShadow: boolean, sliceMs = LOOP_BUDGET_MS, reuse?: ReusableTasks, onSlice?: (ms: number) => void): Promise<DecodedTaskRows> {
  const keep = withShadow && STORE_FREEZE_ENABLED;
  const fingerprints = keep ? new Map<string, RowFingerprint>() : null;
  const order = keep ? [] as string[] : null;
  const tasks = new Array<Task>(rows.length);
  const counts = { reused: 0, compared: 0 };
  let sliceAt = -Infinity;
  for (let i = 0; i < rows.length; i++) {
    if (performance.now() - sliceAt >= sliceMs) {
      if (i > 0) onSlice?.(performance.now() - sliceAt);
      await (i === 0 ? yieldPastTimersAndIo() : yieldTurn());
      sliceAt = performance.now();
    }
    tasks[i] = decodeOne(rows[i]!, fingerprints, order, reuse, counts);
  }
  if (rows.length > 0) onSlice?.(performance.now() - sliceAt);
  return { tasks, shadow: fingerprints && order ? { fingerprints, order } : null, reused: counts.reused, compared: counts.compared };
}
