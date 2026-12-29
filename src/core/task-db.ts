/**
 * task-db.ts — SQLite foundation for the tasks store.
 *
 * This module owns the singleton SQLite connection (src/lib/sqlite.ts), schema
 * initialization (WAL + busy_timeout + NORMAL sync), and the row↔Task
 * (de)serialization helpers that the rest of the rewrite (task-manager,
 * migration, bulk update APIs) builds on top of.
 *
 * Do NOT add business logic here. This file is the storage primitive only.
 * Phase rules, terminal-phase guards, dirty checks, and plugin content
 * validation all live in task-manager.ts on top of these helpers.
 */

import Database, { walCheckpointsOffLoopOn, type Database as DatabaseType } from '../lib/sqlite.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { TASKS_DIR } from '../constants.js';
import { log } from '../logging/index.js';
import { guardCopyHandle, openApplyConnection } from '../replica/copy-guard.js';
import { isHostReplica } from './server-role.js';
import { reopenIfWiped } from '../lib/sqlite-wiped.js';
import { addRowPadColumn } from '../lib/sqlite-row-pad.js';
import { readOffThread } from '../lib/sqlite-read-worker.js';
import type { Task } from './types.js';
import { migratePhase } from './phase.js';
import { normalizeTags, tagsAreNormal } from './tag-model.js';
import { migrateFocusTier } from './types.js';
import { INBOX_PROJECT, isInboxProject, projectOrInbox } from './inbox-project.js';
import type { ExtIndexSpec } from './integration-types.js';
import { TASK_CHANGE_LOG_TABLE, TASK_DB_MAX_SUPPORTED_VERSION, TASK_DB_SCHEMA_VERSION } from './task-db-version.js';
import { noteStoreOpenFailure } from '../lib/store-open-failures.js';
import { walLeftAtOpen } from './sqlite-wal-checkpoint.js';

/** SQLite file path. Sits next to the legacy tasks.json in the same dir. */
export const TASK_DB_PATH = path.join(TASKS_DIR, 'tasks.sqlite');

/**
 * Columns that map directly onto a `Task` field. Order matters for prepared
 * statements and is used by `taskToRow` / `rowToTask` to decide which fields
 * get their own column vs spill into the `payload` JSON blob.
 *
 * Keep this list in sync with the schema below and the Task type in types.ts.
 * Any `Task` key not in this set is packed into `payload` on write and merged
 * back onto the task object on read — that's the "future-proof fallback" the
 * plan refers to. It means adding an optional Task field doesn't require a
 * schema migration; we only add a dedicated column when we want to query or
 * index on that field.
 */
const EXPLICIT_TASK_COLUMNS = [
  'id',
  'title',
  'project',
  'status',
  'phase',
  'priority',
  'source',
  'parent_task_id',
  'due_date',
  'start_date',
  'created_at',
  'updated_at',
  'completed_at',
  'sprint',
  'focus_tier',
  'pinned',
  'ext',
  'tags',
  'depends_on',
  'session_ids',
  'note',
  'summary',
  'description',
  'conversation_log',
  'sync_error',
  '_synced_at',
] as const;

/**
 * Columns that hold a JSON-encoded value. Everything else is stored as text
 * (or INTEGER for `pinned`). `payload` is also JSON but handled separately.
 */
const JSON_COLUMNS = new Set<string>([
  'ext',
  'tags',
  'depends_on',
  'session_ids',
  'conversation_log',
]);

/**
 * Task keys handled by explicit columns. Used by `taskToRow` to decide which
 * keys spill into `payload`. Built from `EXPLICIT_TASK_COLUMNS` plus the
 * `_syncedAt` alias (stored as `_synced_at`, see note on column naming below).
 */
const EXPLICIT_TASK_KEYS = new Set<string>([
  ...EXPLICIT_TASK_COLUMNS,
  // Task type uses camelCase `_syncedAt`; column is snake `_synced_at`.
  '_syncedAt',
]);

/**
 * Retired Task keys. NOT columns and NOT allowed into the `payload` spillover
 * blob either — see the denylist in `taskToRow`. Project is the single grouping
 * layer, so `category` must never come back; `needs_attention` was renamed to
 * `unread` (v6 migration) and an old client spelling it must not resurrect a
 * second read marker beside the real one; `waiting` was the pre-0.5.2 "wait
 * until" record, folded into the WAITING phase (v12 migration).
 */
const RETIRED_TASK_KEYS = new Set<string>(['category', 'needs_attention', 'waiting']);

// ── Singleton ──────────────────────────────────────────────────────────────
let db: DatabaseType | null = null;
let initAttempted = false;
// The original open error, rethrown on every subsequent call. Without this a
// failed open degrades to `getDb()` returning null forever, and every caller's
// `getDb()!.prepare(...)` dies with an uninformative "null.prepare" TypeError
// while the real cause (e.g. a database file that cannot be opened) is
// logged exactly once and lost.
let initError: unknown = null;
/** Bumped on every open: a cache built on an earlier handle is stale (data_version is per connection). */
let generation = 0;

/** Which open of the database the shared handle is (see `generation`). */
export function dbGeneration(): number {
  return generation;
}

/**
 * Return the shared SQLite handle, lazily opening + initializing it on the
 * first call.
 *
 * On open we match the pragmas used in usage/tracker.ts:
 *   - journal_mode=WAL          → readers don't block the single writer.
 *   - busy_timeout=5000         → retry for 5s when another process holds the
 *                                 db lock (hook child procs may write).
 *   - synchronous=NORMAL        → fsync only at checkpoint time. Acceptable
 *                                 for task data where a <1s write loss on
 *                                 power failure is fine (sync plugins will
 *                                 repull on next tick).
 *   - foreign_keys=ON           → future-proof for child tables.
 */
export function getDb(): DatabaseType | null {
  if (db) {
    const live = reopenIfWiped(TASK_DB_PATH, db, openShared, closeShared);
    if (live !== db) { db = live; generation += 1; }
    return db;
  }
  if (initAttempted) throw initError; // previous open failed; rethrow the real cause (no hot-loop retry)
  initAttempted = true;
  try {
    db = openShared();
    generation += 1;
    return db;
  } catch (err) {
    initError = err;
    log.task.error('task-db open failed', { path: TASK_DB_PATH, err: String(err) });
    noteStoreOpenFailure('tasks', TASK_DB_PATH, err);
    throw err;
  }
}

/**
 * This process is a server (openOffLoop). A plugin's bundle holds a copy of this module of its own, which nobody
 * put in server mode: on 2026-12-28 and 12-29 it scanned every task row at its open and read them all on the
 * server's loop, up to 0.8 s at a time. The mark is the process's, so such a copy starts as the server's own did.
 */
const SERVER_PROCESS = Symbol.for('open-walnut.taskStoreServerProcess');
const markOf = globalThis as { [SERVER_PROCESS]?: true };

/** A server put its task store in server mode in this process, this copy of the module's or another's. */
export function inServerProcess(): boolean {
  return markOf[SERVER_PROCESS] === true;
}

/** A server's start (openOffLoop): its first open leaves the row repairs owed, for repairOwedRows. */
let openOffLoopOn = inServerProcess();
/** The next open is a server start's first: it defers the repairs. A reopen in a running server repairs in place. */
let deferNextOpen = openOffLoopOn;
let rowRepairsOwed = false;
/** The rows the deferred repairs still have to rewrite, by repair (null: not scanned yet). */
let repairsLeft: { timestamps: number | null; tags: number | null } = { timestamps: null, tags: null };
/** The open's WAL truncation, done on a worker before this process opened the file (truncateWalBeforeOpen). */
let walTruncatedBeforeOpen: unknown = null;
/** The checkpoint after a rewrite while it runs (checkpointAfterRewrite). */
let afterRewrite: Promise<void> | null = null;
const repairStats = { truncations: 0, scans: 0, rewrites: 0 };

/**
 * How long the start waits for each of its workers before it goes on without them (listening waits
 * for the init): the truncation (its own busy wait is 5 s of it), the repairs' scan, their warm-up
 * read. Each has its way on: a later checkpoint empties the WAL, the repairs wait for the next start, the rewrite
 * reads its pages on the loop.
 */
export const START_WORKER_DEADLINE_MS = 10_000;

/**
 * A server's start (task-manager.ts enterTaskStoreServerMode, before anything opens this database):
 * the first open's work over the whole file leaves the loop. The row repairs (timestamps, tags),
 * whose scans of the whole table held a leader's start on the loop about 1 s (8,853 rows, 35 MB of
 * text, its file cold, 2026-12-13), are left owed for the init's repairOwedRows, its scan on a
 * worker; the WAL's truncation (341 ms on the loop after a restart left a WAL behind) runs on a
 * worker just before the open (truncateWalBeforeOpen). Only an open still to come defers: with the
 * file already open nothing is armed. A later open in the same server (a reopen after closeDb or a
 * wiped file) repairs in place, as a CLI command's open does (a hook process opens the raw file,
 * src/hooks/shared.ts, and repairs nothing).
 */
export function openOffLoop(): void {
  markOf[SERVER_PROCESS] = true;
  openOffLoopOn = true;
  if (!db) deferNextOpen = true;
}

/** A server's start set the open's work off the loop (openOffLoop). */
export function openOffLoopArmed(): boolean {
  return openOffLoopOn;
}

/**
 * A server's start, before its first open of this file (openOffLoop): the open's
 * `wal_checkpoint(TRUNCATE)` on a worker's connection, when there is a WAL to empty. Nothing in this
 * process has the file open yet, so only another process's connection can make it wait (5 s at
 * most, as at the open). Busy (another connection still reads the WAL's end) counts as done for this
 * start: what is left waits for the periodic checkpoint or the next start, never a second wait on
 * the loop. A failed worker, or one past START_WORKER_DEADLINE_MS, counts the same way: its native
 * checkpoint may still hold the file, and the open's TRUNCATE on the loop would wait for it (up to
 * 5 s) and then copy what is left in one call; the WAL is emptied by a later checkpoint.
 */
export async function truncateWalBeforeOpen(): Promise<void> {
  if (!openOffLoopOn || !deferNextOpen || db || walTruncatedBeforeOpen || isHostReplica()) return;
  const wal = fs.statSync(`${TASK_DB_PATH}-wal`, { throwIfNoEntry: false });
  // No WAL, or an empty one: nothing to move, and the open's own TRUNCATE has no frame to copy.
  if (!wal || wal.size === 0 || !fs.existsSync(TASK_DB_PATH)) return;
  // Left to the periodic checkpoint, and the open is told so: it never asks again and truncates on the loop.
  if (walLeftAtOpen(TASK_DB_PATH)) { walTruncatedBeforeOpen = { left: true }; return; }
  repairStats.truncations += 1;
  let result: Awaited<ReturnType<typeof import('./sqlite-wal-checkpoint.js')['checkpointOffThread']>>;
  try {
    const { checkpointOffThread } = await import('./sqlite-wal-checkpoint.js');
    result = await checkpointOffThread(TASK_DB_PATH, START_WORKER_DEADLINE_MS, 'TRUNCATE');
  } catch (err) {
    result = { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
  if (db) return; // opened meanwhile: that open truncated itself
  walTruncatedBeforeOpen = { ...result, offThread: true };
  if (!result.ok) {
    log.task.warn('task-db: WAL checkpoint before open failed off the loop; the open leaves the WAL to a later checkpoint', { error: result.message });
    return;
  }
  if (result.busy) {
    log.task.warn('task-db: WAL checkpoint before open was busy (another connection still reads the WAL); the rest waits for the next checkpoint', {
      frames: result.log, checkpointed: result.checkpointed, framesLeft: Math.max(0, (result.log ?? 0) - (result.checkpointed ?? 0)),
    });
  }
}

/** Open and initialize the shared handle (getDb, and a test's reopen after a wipe). */
function openShared(): DatabaseType {
  // Both taken at once, whatever happens next: a failed open must not leave a truncation done for
  // it to a later open, which would skip its own.
  const truncatedBefore = walTruncatedBeforeOpen;
  walTruncatedBeforeOpen = null;
  const deferRepairs = openOffLoopOn && deferNextOpen;
  deferNextOpen = false;
  fs.mkdirSync(path.dirname(TASK_DB_PATH), { recursive: true });
  // Every transaction on this connection begins IMMEDIATE (the write lock taken at BEGIN). A deferred
  // one that reads and then writes takes that lock at its first write, where SQLite does not wait
  // (busy_timeout is not asked once a transaction is open): it is refused at once ("database is
  // locked") when another connection holds the lock for a moment, as a checkpoint on a worker thread
  // does (sqlite-wal-checkpoint.ts), or another process's write. At BEGIN it waits, up to
  // busy_timeout. Measured 2026-12-14, one connection reading then writing while three threads
  // checkpointed: deferred, 218 of 196,120 refused (PASSIVE) and 336,060 of 407,600 (TRUNCATE);
  // immediate, none. Guard: tests/core/task-store-immediate-transactions.test.ts.
  // Not on a host replica: its shared handle is read only (query_only, replica/copy-guard.ts), where
  // BEGIN IMMEDIATE is refused; the copy's writer is the apply connection (transaction()).
  const handle = new Database(TASK_DB_PATH, { immediateTransactions: !isHostReplica() });
  try {
    const schemaVersion = handle.pragma('user_version', { simple: true }) as number;
    // Reject newer data before any pragma/schema write; see docs/decision/task-session-status.md.
    if (schemaVersion > MAX_SUPPORTED_SCHEMA_VERSION) {
      handle.close();
      throw new Error(`Task database schema ${schemaVersion} is newer than supported schema ${MAX_SUPPORTED_SCHEMA_VERSION}; use a newer Walnut build.`);
    }
    handle.pragma('journal_mode = WAL');
    handle.pragma('busy_timeout = 5000');
    // wal_autocheckpoint: SQLite moves WAL → main file every N pages (default
    // 1000 ≈ 4MB). Belt-and-suspenders vs the explicit wal_checkpoint below,
    // because hook child processes open their own handles and never hit the
    // explicit-checkpoint code path — without this they could grow the WAL
    // unboundedly between server restarts.
    handle.pragma('wal_autocheckpoint = 1000');
    handle.pragma('synchronous = NORMAL');
    handle.pragma('foreign_keys = ON');

    handle.exec(SCHEMA_SQL);
    // Self-gated on user_version: a copy file this code already knows is left as it is.
    runOneTimeMigrations(handle);
    // After any migration that rebuilds the table; a host replica's file stays the shape of its copy.
    if (!isHostReplica()) addRowPadColumn(handle, 'tasks');
    // The task rows' change log (ensureTaskChangeLog), after any migration that rebuilds the table.
    // Not on a host replica: its file is a copy, written only by the follower's apply connection.
    if (!isHostReplica()) ensureTaskChangeLog(handle);
    // A host replica's file is a copy of the Mac's rows, kept byte for byte by the
    // follower apply connection (docs/plan/walnut-replica-servers-impl.md, section 4:
    // "the replica skips its own store migrations on copy files"). The Mac ran these
    // data fixes on its own rows; here they would change the copy behind its hashes.
    let checkpoint: unknown = null;
    if (!isHostReplica()) {
      // A server start's first open leaves them to its init, which scans on a worker (repairOwedRows).
      if (deferRepairs) {
        rowRepairsOwed = true;
        repairsLeft = { timestamps: null, tags: null };
      } else {
        rowRepairsOwed = false;
        backfillNullTimestamps(handle);
        normalizeStoredTags(handle);
      }

      // Truncate the WAL on open. Without this the WAL grows unboundedly
      // between process restarts (observed at 80MB in prod). Returns
      // { busy, log, checkpointed } per SQLite docs. A server's start did it on
      // a worker just before (truncateWalBeforeOpen).
      if (truncatedBefore) {
        checkpoint = truncatedBefore;
      } else if (!walLeftAtOpen(TASK_DB_PATH)) {
        try {
          checkpoint = handle.pragma('wal_checkpoint(TRUNCATE)');
        } catch (err) {
          log.task.warn('task-db: WAL checkpoint on open failed', { err: String(err) });
        }
      }
    }

    // A host replica's copy reads only; its one writer is the apply connection (replica/copy-guard.ts).
    guardCopyHandle(handle, 'tasks');
    log.task.info('task-db opened', { path: TASK_DB_PATH });
    log.task.info('task-db: WAL checkpoint on open', { result: checkpoint });
    return handle;
  } catch (err) {
    try { handle.close(); } catch { /* the open failed anyway */ }
    // The start's first open is still to come: the next one defers as this one would have.
    if (deferRepairs) { deferNextOpen = true; rowRepairsOwed = false; }
    throw err;
  }
}

/** Close a shared handle a test's wipe replaced, with the apply connection on its file. */
function closeShared(old: DatabaseType): void {
  if (applyHandle) {
    try { applyHandle.close(); } catch { /* replaced anyway */ }
    applyHandle = null;
  }
  old.close();
}

/** The follower apply connection of this store on a host replica (replica/copy-guard.ts). */
export function openCopyApplyConnection(): DatabaseType {
  getDb();
  return openApplyConnection(TASK_DB_PATH, 'tasks');
}

// The follower apply scope of a host replica: the copy's one writer. Inside it
// (and only on a host replica) transaction() runs on the apply connection, so
// the replica's copy steps write through the same task-manager code as the
// companion's while every other write still meets the read-only shared handle.
const copyApplyScope = new AsyncLocalStorage<true>();
let applyHandle: DatabaseType | null = null;

/** Run `fn` as the copy's writer (task-replica-store.ts). Off a host replica it just runs `fn`. */
export function withCopyApply<T>(fn: () => Promise<T>): Promise<T> {
  if (!isHostReplica()) return fn();
  return copyApplyScope.run(true, fn);
}

/** Inside withCopyApply on a host replica. */
export function inCopyApply(): boolean {
  return copyApplyScope.getStore() === true;
}

function copyApplyHandle(): DatabaseType {
  applyHandle ??= openCopyApplyConnection();
  return applyHandle;
}

/**
 * Close the handle. Safe to call when already closed or never opened.
 * Intended for test teardown and graceful shutdown; production code should
 * not need to close/reopen during normal operation.
 */
export function closeDb(): void {
  if (applyHandle) {
    try { applyHandle.close(); } catch (err) { log.task.warn('task-db apply connection close error', { err: String(err) }); }
    applyHandle = null;
  }
  if (db) {
    try { db.close(); } catch (err) { log.task.warn('task-db close error', { err: String(err) }); }
    db = null;
  }
  initAttempted = false;
  initError = null;
  // The repairs owed are the closed handle's: the next open repairs in place (a reopen in a running server).
  rowRepairsOwed = false;
  walTruncatedBeforeOpen = null;
}

/** Tests: back to repairs at the open, none owed (a server's start set it in an earlier case). */
export function _resetRowRepairsForTesting(): void {
  delete markOf[SERVER_PROCESS];
  openOffLoopOn = false;
  deferNextOpen = false;
  rowRepairsOwed = false;
  repairsLeft = { timestamps: null, tags: null };
  walTruncatedBeforeOpen = null;
  Object.assign(repairStats, { truncations: 0, scans: 0, rewrites: 0 });
}

/** Tests: the checkpoint after a rewrite has ended (a case's worker must not reach into the next case's file). */
export async function _rowRepairsSettledForTesting(): Promise<void> {
  await afterRewrite;
}

/** Tests: how many WAL truncations on a worker, candidate scans and locked rewrites ran since the last reset. */
export function _rowRepairStatsForTesting(): Readonly<typeof repairStats> {
  return { ...repairStats };
}

/**
 * Run `fn` inside a single SQLite transaction.
 *
 * Begun IMMEDIATE, as every transaction that may write the store (openDb: why; a host replica's
 * read-only shared handle keeps the deferred kind), run synchronously, committed on return and
 * rolled back on a throw.
 *
 * NOTE: `fn` must be synchronous. `better-sqlite3` is synchronous by design;
 * mixing awaits inside a transaction causes silent commit-before-completion.
 * If you need async work, do it before/after the transaction, not inside.
 */
export function transaction<T>(fn: (db: DatabaseType) => T): T {
  const shared = getDb();
  if (!shared) {
    throw new Error('task-db: transaction() called before database was successfully opened');
  }
  const handle = inCopyApply() ? copyApplyHandle() : shared;
  const tx = handle.transaction(fn);
  // The copy's apply connection (a host replica's one writer) is opened elsewhere
  // (src/replica/copy-guard.ts), so its kind is named here; the shared handle has its own (openDb).
  return inCopyApply() ? tx.immediate(handle) : tx(handle);
}

// ── (De)serialization ──────────────────────────────────────────────────────

/**
 * Convert a SQLite row back to a `Task` object. JSON columns are parsed;
 * `pinned` is coerced from INTEGER to boolean; `payload` keys are merged
 * back onto the top-level object (with explicit columns winning on collision
 * so stale payload data can't override a real column value).
 *
 * Unknown / null columns are stripped so the returned object matches the
 * "JSON-loaded" shape the rest of the code expects. Callers are responsible
 * for further normalization (phase migration, defaults, etc.) —
 * that logic stays in task-manager.ts.
 */
export function rowToTask(row: Record<string, any>): Task {
  // Start from payload so explicit columns can override any leftover keys.
  let task: Record<string, any> = {};
  if (row.payload != null && row.payload !== '') {
    try {
      const parsed = JSON.parse(row.payload);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        task = { ...parsed };
      }
    } catch (err) {
      // Corrupt payload shouldn't take the whole task down; log and move on.
      log.task.warn('rowToTask: payload JSON parse failed', { id: row.id, err: String(err) });
    }
  }

  // Explicit columns.
  for (const col of EXPLICIT_TASK_COLUMNS) {
    const val = row[col];
    if (val === undefined || val === null) continue;
    if (JSON_COLUMNS.has(col)) {
      // Empty-string sentinels from older migrations land here; treat as absent.
      if (val === '') continue;
      try {
        task[col] = JSON.parse(val);
      } catch (err) {
        log.task.warn('rowToTask: JSON column parse failed', { id: row.id, col, err: String(err) });
      }
    } else if (col === 'pinned') {
      task.pinned = val === 1 || val === true;
    } else {
      task[col] = val;
    }
  }

  // Column is `_synced_at` (snake) but Task interface uses `_syncedAt` (camel).
  if (row._synced_at != null && row._synced_at !== '') {
    task._syncedAt = row._synced_at;
  }

  // Required-field fallbacks — the DB may have NULL where Task requires a value
  // (pre-migration data). Mirror the JSON-load defaults so downstream code
  // never sees `undefined` for these fields.
  // Every task has a project (inbox-project.ts). A NULL or empty column is a row an older
  // build wrote (or an older leader's projection copied here): it reads as the Inbox, so no
  // caller ever sees a task without a project.
  if (typeof task.project !== 'string' || isInboxProject(task.project)) task.project = projectOrInbox(task.project);
  if (typeof task.session_ids === 'undefined') task.session_ids = [];
  if (typeof task.description === 'undefined') task.description = '';
  if (typeof task.summary === 'undefined') task.summary = '';
  if (typeof task.note === 'undefined') task.note = '';

  // Retired phase names → their current equivalent. The v7 migration already
  // rewrote every row in THIS database, so this is the net for rows that arrive
  // by another door: a cloud replica seeded from an older primary's projection,
  // a plugin pull echoing a stale remote status, a hand-edited row. Without it
  // an old value survives hydration, fails VALID_PHASES, and renders as a blank
  // phase — migratePhase existed for exactly this and had NO caller at all
  // until now.
  if (typeof task.phase === 'string') task.phase = migratePhase(task.phase) ?? task.phase;

  // Same net for a retired pin tier ('backlog' → 'wait', v13): the row may come
  // from an older replica's projection or a plugin pull after this database's
  // own rows were rewritten.
  if (typeof task.focus_tier === 'string') task.focus_tier = migrateFocusTier(task.focus_tier);

  // Every tag is key:value (tag-model.ts). normalizeStoredTags rewrote this database's rows at
  // open; this is the net for a row written by an older build or another door since.
  if (Array.isArray(task.tags) && !tagsAreNormal(task.tags)) {
    const tags = normalizeTags(task.tags);
    if (tags.length) task.tags = tags;
    else delete task.tags;
  }

  return task as Task;
}

/**
 * Convert a `Task` (or a partial patch) to a row suitable for prepared
 * INSERT / UPDATE statements. Explicit columns are picked out; any remaining
 * keys are JSON-stringified into the `payload` column so we don't silently
 * drop fields that don't have a dedicated column yet.
 *
 * Returns a `Record<string, any>` keyed by column name. Callers bind these
 * by name using `@col` placeholders (`stmt.run(row)`) — that's what makes
 * this safe for partial UPDATEs (just omit the key).
 *
 * NOTE: passing a `Partial<Task>` is supported — missing keys are simply
 * absent from the return object. But passing a Task with `pinned:false`
 * and expecting "do not update pinned" is ambiguous; callers that need
 * true partial-update semantics should filter the patch before calling.
 */
export function taskToRow(task: Partial<Task>): Record<string, any> {
  const row: Record<string, any> = {};

  // Explicit columns.
  for (const col of EXPLICIT_TASK_COLUMNS) {
    if (col === '_synced_at') continue; // aliased below
    if (!(col in task)) continue;
    const val = (task as Record<string, any>)[col];
    if (val === undefined) continue;
    if (col === 'tags' && Array.isArray(val)) {
      // Stored in key:value form whatever the writer sent (tag-model.ts).
      row.tags = JSON.stringify(normalizeTags(val));
    } else if (col === 'focus_tier' && typeof val === 'string') {
      // A retired tier name from an older client lands as its successor, so
      // no row ever stores 'backlog' again after the v13 rewrite.
      row.focus_tier = migrateFocusTier(val);
    } else if (JSON_COLUMNS.has(col)) {
      row[col] = val === null ? null : JSON.stringify(val);
    } else if (col === 'pinned') {
      row.pinned = val ? 1 : 0;
    } else if (col === 'project') {
      // The write backstop of "every task has a project": a missing, empty or cleared
      // project is the Inbox, whichever door wrote it (tests/core/inbox-project-guard.test.ts).
      row.project = projectOrInbox(typeof val === 'string' ? val : null);
    } else {
      row[col] = val;
    }
  }

  // camelCase Task field → snake_case column.
  if ('_syncedAt' in task) {
    row._synced_at = (task as Record<string, any>)._syncedAt ?? null;
  }

  // Anything left over (not an explicit column, not _syncedAt) goes to payload.
  const payload: Record<string, any> = {};
  let hasPayload = false;
  for (const key of Object.keys(task)) {
    if (EXPLICIT_TASK_KEYS.has(key)) continue;
    // Retired keys are DROPPED, never spilled into payload. Without this a
    // legacy-shaped write (an old cloud op, a stale client, a `POST /api/tasks`
    // body spread) round-trips `task.category` back to life via the payload
    // blob — rowToTask merges payload keys onto the task object.
    if (RETIRED_TASK_KEYS.has(key)) continue;
    const val = (task as Record<string, any>)[key];
    if (val === undefined) continue;
    // null is the explicit-clear marker (same as the column path, where it
    // writes SQL NULL). For a payload field "cleared" = key ABSENT from the
    // blob — storing a literal null would leak back out of rowToTask as a
    // null field value, which the in-memory Task contract never carries. The
    // key still counts as payload-touching (hasPayload) so a patch that ONLY
    // clears a payload field still rewrites the payload column.
    if (val === null) { hasPayload = true; continue; }
    payload[key] = val;
    hasPayload = true;
  }
  if (hasPayload) {
    row.payload = JSON.stringify(payload);
  } else if ('payload' in task) {
    // Explicit clear request.
    row.payload = null;
  }

  return row;
}

/**
 * taskToRow for a WHOLE row (an insert, a replace, a replica copy): a task object with no
 * `project` key at all still lands in the Inbox, where taskToRow alone (a patch reader)
 * would leave the column out and the insert would store NULL.
 */
export function taskToFullRow(task: Partial<Task>): Record<string, any> {
  const row = taskToRow(task);
  if (row.project === undefined || row.project === null) row.project = INBOX_PROJECT;
  return row;
}

// Re-export the column list so task-manager / migration can build prepared
// statements without duplicating the ordering.
export const TASK_COLUMNS: readonly string[] = EXPLICIT_TASK_COLUMNS;

// ── Schema ─────────────────────────────────────────────────────────────────
// Idempotent. Safe to run on every open — matches the pattern in session-db.ts.
// Keep comments in-file rather than in separate docs so schema drift is
// obvious during code review.
//
// IMPORTANT: SCHEMA_SQL must stay idempotent (all CREATE ... IF NOT EXISTS).
// One-time destructive migrations (DROP INDEX / DROP TABLE) live in
// ONE_TIME_MIGRATIONS below, gated by PRAGMA user_version.

// Project registry: the single grouping layer and the sync-claim point.
// Identity is case-insensitive (COLLATE NOCASE PK) so two spellings of the same
// project can never coexist. The empty project ('' = Inbox) never gets a row and
// can never be claimed by a provider.
//
// ⚠️ KNOWN, ACCEPTED ASYMMETRY: SQLite's NOCASE folds ASCII A-Z only, while JS
// `toLowerCase()` folds Unicode. So "Ärger" vs "ärger" are ONE project to every
// JS-side lookup but TWO distinct PK values to SQLite. The JS side is the
// ENFORCER of project identity (ensureProjectRowLocked does an explicit
// lowercased existence check under the write lock — it does NOT rely on
// ON CONFLICT); NOCASE is only the ASCII-case backstop for cross-process writes.
// metadata JSON: default_cwd, default_host, summary, summary_task_count,
//                legacy_category, remote_list, tracking_note.
//   tracking_note = the vault-relative path (WITH .md) of this project's ONE
//   tracking note, e.g. "Projects/Marina/Tracking.md" — same convention as
//   config.favorites.notes. It is the AUTHORITY on where the note lives: the
//   derived path (trackingNotePathFor in src/core/tracking-note.ts) only says
//   where a note that does not exist yet should go, and a rename deliberately
//   does NOT move the note, it just keeps pointing at it.
// Future nesting = add a nullable `parent` column.
//
// Its own const because the historical v1→v2 migration DROPs a long-dead table
// of the same name — the v5 branch has to be able to recreate it after that.
const TASK_PROJECTS_DDL = `
  CREATE TABLE IF NOT EXISTS task_projects (
    name        TEXT PRIMARY KEY COLLATE NOCASE,
    source      TEXT NOT NULL DEFAULT 'local',
    order_index INTEGER,
    metadata    TEXT
  );
`;

/**
 * The ids of task rows any connection changed, in commit order, kept by triggers in the file itself:
 * every writer fires them (this process, a CLI's, the on-stop hook's raw UPDATE, an older Walnut
 * build, the sqlite3 shell), so a server whose cache another connection made stale re-reads only the
 * rows changed since its cache's position (task-manager.ts planCatchUp) instead of every task. On
 * the Mac's server log of 2026-12-15, 13 reloads read every row on the loop (`loadStore` in the
 * stall lines: 3,928 ms in all, the longest 879 ms), and 2 more inside probe timeouts (424 ms).
 *
 * `seq` is the rowid: each insert takes the highest number plus one, so committed entries are
 * numbered without gaps (a rolled-back insert gives its number back), and no delete ever removes the
 * highest (the keep_newest trigger skips it), so a number is never given twice: a reader that finds
 * fewer entries after its position than numbers knows some were lost and reads every row instead. Not
 * AUTOINCREMENT: its sqlite_sequence write on each insert made a write of every row 2 to 3 times as
 * slow. Every insert drops the entry TASK_CHANGE_LOG_CAP before it, so the table stays small whoever
 * writes (last_insert_rowid() inside a trigger is the trigger's own insert); nothing else prunes it.
 *
 * The triggers cannot fail on a sound file: the log's id takes NULL (tasks.id may hold one), and the
 * table has no other constraint. So a task write fails for the log only when something outside
 * Walnut broke the table (dropped it, put a view, other columns or a constraint in its place): then
 * every write of every process to tasks fails with an error naming task_row_changes, until a
 * process of this build opens the file (ensureTaskChangeLog mends it) or the triggers are dropped by
 * hand (docs/reference/production-server.md gives the commands). No build retries a write without
 * them.
 *
 * Versions: a trigger's name carries the version of the build that made it
 * (task_row_changes_v1_insert, ...). A build makes and mends only its own version's triggers, drops
 * only lower versions', and changes nothing when a higher version's are in the file: two builds that
 * open the same file never rewrite each other's. A build reads only its own version's log: with a
 * higher version's triggers in the file it makes none and its server reads every row at a reload
 * (changeLogTriggersOf), since a name says nothing of what a trigger does.
 * What the log cannot see is checked by its reader: a REPLACE that deletes another row on a unique
 * key fires no delete trigger (recursive_triggers is off), so the reader takes the table's ids from
 * its index; a schema change (an older build rebuilding the table drops these triggers) moves
 * schema_version, and the reader then reads every row. An older build ignores the table; its writes
 * still log. WALNUT_TASK_CHANGE_LOG=0: an open drops this version's triggers and every lower
 * version's, and makes none, for that process only: a process without the setting makes them again
 * at its next open. Each drop and each make moves schema_version, so a server whose cache position
 * was read before it reads every row at its next reload, and no write made while the triggers were
 * gone is missed.
 */
export { TASK_CHANGE_LOG_TABLE };
/** The version this build's triggers carry in their names. */
export const TASK_CHANGE_LOG_VERSION = 1;
/** Entries the log keeps at most (about 1 MB): as many as a catch-up reads (task-manager.ts CATCH_UP_MAX_ENTRIES). */
export const TASK_CHANGE_LOG_CAP = 20_000;
const TRIGGER_KINDS = ['insert', 'update', 'delete', 'keep_newest'] as const;
type TriggerKind = (typeof TRIGGER_KINDS)[number];
/** Version `v`'s trigger of `kind`; version 0 is the unversioned set made before versions. */
const triggerName = (v: number, kind: TriggerKind): string => (v === 0 ? `task_row_changes_${kind}` : `task_row_changes_v${v}_${kind}`);
/** This build's four triggers. */
export const TASK_CHANGE_LOG_TRIGGERS: readonly string[] = TRIGGER_KINDS.map((kind) => triggerName(TASK_CHANGE_LOG_VERSION, kind));
/** The version of a trigger of the log by its name; null for any other trigger. */
function triggerVersion(name: string): { version: number; kind: TriggerKind } | null {
  const m = /^task_row_changes_(?:v([1-9][0-9]*)_)?(insert|update|delete|keep_newest)$/.exec(name);
  return m ? { version: m[1] ? Number(m[1]) : 0, kind: m[2] as TriggerKind } : null;
}
/** The names of every trigger that may be the log's, one row (CHANGE_LOG_TRIGGERS_SQL's `names`, space-separated). */
export const CHANGE_LOG_TRIGGERS_SQL = "SELECT group_concat(name, ' ') AS names FROM sqlite_master WHERE type = 'trigger' AND name GLOB 'task_row_changes_*'";
/**
 * The log as this build may read it, from the names of its triggers (CHANGE_LOG_TRIGGERS_SQL's
 * `names`): `whole` when this version's four triggers are all in the file and no newer version's
 * is; `newer` when a newer build's trigger is there. A build trusts only its own version's log: a
 * name says nothing of what a trigger does, and a newer build's may log in another way. With a newer
 * build's triggers in the file this build makes none (changeLogWork), and its server reads every row
 * at a reload (task-manager.ts planCatchUp), as with the log off.
 */
export function changeLogTriggersOf(names: string | null | undefined): { whole: boolean; newer: boolean } {
  const mine = new Set<TriggerKind>();
  let newer = false;
  for (const name of (names ?? '').split(' ')) {
    const t = triggerVersion(name);
    if (!t) continue;
    if (t.version > TASK_CHANGE_LOG_VERSION) newer = true;
    else if (t.version === TASK_CHANGE_LOG_VERSION) mine.add(t.kind);
  }
  return { whole: !newer && mine.size === TRIGGER_KINDS.length, newer };
}
/** The log's table, then this build's triggers by name, one statement each; `cap`: TASK_CHANGE_LOG_CAP (a test makes a smaller one). */
export function taskChangeLogStatements(cap: number = TASK_CHANGE_LOG_CAP): { table: string; triggers: Record<string, string> } {
  const trim = `DELETE FROM task_row_changes WHERE seq <= last_insert_rowid() - ${Math.max(1, Math.floor(cap))};`;
  const name = (kind: TriggerKind) => triggerName(TASK_CHANGE_LOG_VERSION, kind);
  return {
    table: 'CREATE TABLE IF NOT EXISTS task_row_changes (seq INTEGER PRIMARY KEY, id TEXT)',
    triggers: {
      [name('keep_newest')]: `CREATE TRIGGER IF NOT EXISTS ${name('keep_newest')} BEFORE DELETE ON task_row_changes WHEN OLD.seq >= (SELECT MAX(seq) FROM task_row_changes) BEGIN SELECT RAISE(IGNORE); END`,
      [name('insert')]: `CREATE TRIGGER IF NOT EXISTS ${name('insert')} AFTER INSERT ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); ${trim} END`,
      [name('update')]: `CREATE TRIGGER IF NOT EXISTS ${name('update')} AFTER UPDATE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); INSERT INTO task_row_changes (id) SELECT OLD.id WHERE OLD.id IS NOT NEW.id; ${trim} END`,
      [name('delete')]: `CREATE TRIGGER IF NOT EXISTS ${name('delete')} AFTER DELETE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (OLD.id); ${trim} END`,
    },
  };
}
/** The whole log as one script (a test makes one with a smaller cap). */
export function taskChangeLogSql(cap: number = TASK_CHANGE_LOG_CAP): string {
  const { table, triggers } = taskChangeLogStatements(cap);
  return [table, ...Object.values(triggers)].map((sql) => `${sql};`).join('\n');
}
/** WALNUT_TASK_CHANGE_LOG=0: no log at all, neither read (task-manager.ts) nor written (an open drops this build's triggers). */
export function taskChangeLogEnabled(): boolean {
  return process.env.WALNUT_TASK_CHANGE_LOG !== '0';
}

/** What an open finds of the log: the table's shape, and the triggers by version. */
interface ChangeLogState {
  /** 'missing', 'sound' (a table an insert of an id alone always fits), or what is wrong with it. */
  table: 'missing' | 'sound' | 'a view' | 'other columns' | 'other constraints';
  /** Every trigger of the log in the file, with its version. */
  triggers: { name: string; version: number }[];
}
function readChangeLogState(handle: DatabaseType): ChangeLogState {
  const type = handle.prepare('SELECT type FROM sqlite_master WHERE name = ?').pluck().get(TASK_CHANGE_LOG_TABLE) as string | undefined;
  let table: ChangeLogState['table'] = 'missing';
  if (type === 'table') {
    const cols = handle.prepare(`PRAGMA table_info(${TASK_CHANGE_LOG_TABLE})`).all() as { name: string; type: string; notnull: number; dflt_value: unknown; pk: number }[];
    const seq = cols.find((c) => c.name === 'seq');
    const id = cols.find((c) => c.name === 'id');
    // seq the rowid (INTEGER PRIMARY KEY), id taking NULL, and no other column an insert of an id alone fails on.
    const sound = seq !== undefined && seq.pk === 1 && cols.filter((c) => c.pk > 0).length === 1 && /^integer$/i.test(seq.type)
      && id !== undefined && id.notnull === 0
      && cols.every((c) => c === seq || c === id || c.notnull === 0 || c.dflt_value !== null);
    // Nor a constraint an insert of an id may fail on (put there from outside): a unique index (the
    // second write of a task would fail), a CHECK, a foreign key.
    const unique = (handle.prepare(`PRAGMA index_list(${TASK_CHANGE_LOG_TABLE})`).all() as { unique: number }[]).some((i) => i.unique === 1);
    const sql = handle.prepare('SELECT sql FROM sqlite_master WHERE name = ?').pluck().get(TASK_CHANGE_LOG_TABLE) as string | null;
    const constrained = unique || /\b(CHECK|REFERENCES|UNIQUE)\b/i.test(sql ?? '');
    table = !sound ? 'other columns' : constrained ? 'other constraints' : 'sound';
  } else if (type !== undefined) {
    table = 'a view';
  }
  const names = (handle.prepare(CHANGE_LOG_TRIGGERS_SQL).get() as { names: string | null } | undefined)?.names ?? '';
  const triggers = names.split(' ').flatMap((name) => { const t = triggerVersion(name); return t ? [{ name, version: t.version }] : []; });
  return { table, triggers };
}

/** The statements that make `state` this build's log (none when it is already, or a newer build's log is there). */
function changeLogWork(state: ChangeLogState, on: boolean): string[] {
  // A trigger of this build's name is taken as this build's: by name, never by its text.
  const present = new Set(state.triggers.map((t) => t.name));
  // Off: this build's triggers and every older build's dropped, nothing made (a newer build's are its own).
  if (!on) return state.triggers.filter((t) => t.version <= TASK_CHANGE_LOG_VERSION).map((t) => `DROP TRIGGER IF EXISTS "${t.name}"`);
  // A newer build's log: its own to keep; this build changes nothing, and makes nothing of its own.
  if (state.triggers.some((t) => t.version > TASK_CHANGE_LOG_VERSION)) return [];
  const work: string[] = [];
  for (const t of state.triggers) if (t.version < TASK_CHANGE_LOG_VERSION) work.push(`DROP TRIGGER IF EXISTS "${t.name}"`);
  if (state.table === 'a view') work.push(`DROP VIEW IF EXISTS ${TASK_CHANGE_LOG_TABLE}`);
  else if (state.table === 'other columns' || state.table === 'other constraints') work.push(`DROP TABLE IF EXISTS ${TASK_CHANGE_LOG_TABLE}`);
  const want = taskChangeLogStatements();
  if (state.table !== 'sound') work.push(want.table);
  // The table made again drops the trigger on it (keep_newest): made again too (IF NOT EXISTS).
  for (const name of TASK_CHANGE_LOG_TRIGGERS) if (!present.has(name) || state.table !== 'sound') work.push(want.triggers[name]!);
  return work;
}

/**
 * The change log at an open: this build's version made where it is missing or its table is broken,
 * lower versions' triggers dropped, nothing changed when a newer build's are in the file (see the
 * table's comment). Read first without the write lock (an open that finds the log whole takes none),
 * then again inside the write transaction that changes it, so two processes opening together decide
 * on what the file holds then. Never fails the open, and on an error changes nothing: a busy file is
 * most likely another process's open making the same log.
 */
export function ensureTaskChangeLog(handle: DatabaseType, on: boolean = taskChangeLogEnabled()): void {
  try {
    const found = readChangeLogState(handle);
    const newer = found.triggers.filter((t) => t.version > TASK_CHANGE_LOG_VERSION).map((t) => t.name);
    // A newer build's log (a rollback across a log version): this build makes none, and its server
    // reads every row at each reload until those triggers are dropped (by hand, docs/reference/production-server.md).
    if (on && newer.length > 0) {
      log.task.warn('task change log of a newer build in the file: this build makes none, and its server reads every row at each reload; drop those triggers by hand to bring this build\'s back', { newer });
    }
    if (changeLogWork(found, on).length === 0) return;
    let done: { state: ChangeLogState; work: string[] } | null = null;
    handle.transaction(() => {
      const state = readChangeLogState(handle);
      const work = changeLogWork(state, on);
      for (const sql of work) handle.exec(sql);
      done = { state, work };
    })();
    const made = done as { state: ChangeLogState; work: string[] } | null;
    if (!made || made.work.length === 0) return;
    if (!on) {
      // The switch holds for this process only: a process without it makes them again at its next open.
      log.task.warn('task change log triggers dropped at open (WALNUT_TASK_CHANGE_LOG=0); a process without the setting makes them again at its open', {
        dropped: made.state.triggers.filter((t) => t.version <= TASK_CHANGE_LOG_VERSION).map((t) => t.name),
      });
    } else if (made.state.table !== 'missing' || made.state.triggers.length > 0) {
      // A file that had the log and lost part of it (a fresh file, or one an older build made, has none to mend).
      log.task.warn('task change log mended at open', { table: made.state.table, triggers: made.state.triggers.map((t) => t.name) });
    }
  } catch (err) {
    log.task.warn('task change log could not be made at open; left as it was (readers read every row while it is not whole)', { error: err instanceof Error ? err.message : String(err) });
  }
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    project TEXT,
    status TEXT,
    phase TEXT,
    priority TEXT,
    source TEXT,
    parent_task_id TEXT,
    due_date TEXT,
    start_date TEXT,
    created_at TEXT,
    updated_at TEXT,
    completed_at TEXT,
    sprint TEXT,
    focus_tier TEXT,
    pinned INTEGER DEFAULT 0,
    ext TEXT,
    tags TEXT,
    depends_on TEXT,
    session_ids TEXT,
    note TEXT,
    summary TEXT,
    description TEXT,
    conversation_log TEXT,
    sync_error TEXT,
    _synced_at TEXT,
    payload TEXT
  );
  CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project);
  CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status);
  CREATE INDEX IF NOT EXISTS tasks_source ON tasks(source);
  CREATE INDEX IF NOT EXISTS tasks_updated_at ON tasks(updated_at);
  CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent_task_id);

  -- Composable task query (queryTasks in task-manager.ts) pushes time windows and
  -- phase sets into SQL. The trailing id keeps the query's stable tie-breaker
  -- (id ASC) inside the index, so a windowed top-N never needs the table.
  -- CREATE INDEX IF NOT EXISTS is idempotent → no PRAGMA user_version bump.
  -- Deliberately NOT indexed: pinned (a low-selectivity boolean).
  CREATE INDEX IF NOT EXISTS tasks_created_at_id ON tasks(created_at, id);
  CREATE INDEX IF NOT EXISTS tasks_updated_at_id ON tasks(updated_at, id);
  CREATE INDEX IF NOT EXISTS tasks_phase_updated_at_id ON tasks(phase, updated_at, id);

  -- Plugin ext-id indexes are no longer baked into SCHEMA_SQL — each plugin
  -- declares its own ext-index spec via PluginApi.registerExtIndex, and the
  -- loader calls ensureExtIndexes() after plugins finish loading. This keeps
  -- core agnostic to which plugins exist and lets external plugins (loaded
  -- from ~/.open-walnut/plugins/) bring their own indexes without touching
  -- core code.

  ${TASK_PROJECTS_DDL}

  -- Folder registry (local-only; formerly "virtual groups"). Maps Task.group_id
  -- (stored in the tasks.payload blob) to a per-project folder: label + owning
  -- project ('' = Inbox) + optional parent folder (nesting). Membership itself
  -- lives on the tasks (tasks.group_id); this table holds the folder records.
  CREATE TABLE IF NOT EXISTS task_groups (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    hidden INTEGER NOT NULL DEFAULT 0,
    project TEXT NOT NULL DEFAULT '',
    parent_id TEXT
  );

  -- User-defined focus tiers (local-only). Ids are ct_* strings referenced by
  -- tasks.focus_tier; order_index preserves the user's Settings ordering.
  CREATE TABLE IF NOT EXISTS custom_tiers (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    order_index INTEGER
  );

  -- Remote-identity ledger: which remote item ids this store has ever owned,
  -- released (ext cleared by a source migration), or deleted. Sync pull paths
  -- consult it so a remote id a local task once owned can NEVER mint a second
  -- local task (the fork bug: 141 tasks re-created under new ids, 35 losing
  -- their session links, before 2026-08-20). Replaces the ms-todo-only
  -- deletedMsIds array in ms-todo-delta.json, which was capped at 500 and
  -- silently evicted old tombstones.
  -- state: 'owned' | 'released' | 'deleted'.
  -- remote_delete_confirmed: for state='deleted', 1 once the remote item is
  -- verified gone (delete returned success or 404); the sync tick retries
  -- unconfirmed deletions so local deletes never block on network.
  CREATE TABLE IF NOT EXISTS task_remote_links (
    remote_source TEXT NOT NULL,
    remote_id     TEXT NOT NULL,
    task_id       TEXT,
    remote_list   TEXT,
    state         TEXT NOT NULL,
    reason        TEXT,
    remote_delete_confirmed INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL,
    PRIMARY KEY (remote_source, remote_id)
  );
  CREATE INDEX IF NOT EXISTS task_remote_links_task ON task_remote_links(task_id);
  CREATE INDEX IF NOT EXISTS task_remote_links_unconfirmed
    ON task_remote_links(remote_source, state, remote_delete_confirmed)
    WHERE state = 'deleted' AND remote_delete_confirmed = 0;

  -- Project tombstone / redirect ledger: which project names the human removed,
  -- and where a renamed/merged one went. Consulted by the ONE place a registry
  -- row can be minted, so a deleted project cannot grow back under its old name
  -- from ANY writer — a provider pull re-creating it from the surviving remote
  -- list is the bug this exists for (2026-09-08: deleted 21:15, back 21:21).
  -- redirect_to NULL = gone (writers get Inbox); set = follow to the survivor.
  -- remote_list_ids: JSON array of provider container ids, so a remote list
  -- RENAMED after the removal is still recognized (the name half would miss it).
  -- Identity is case-insensitive, with the same accepted ASCII-vs-Unicode
  -- asymmetry as task_projects: the JS side is the enforcer, NOCASE the backstop.
  CREATE TABLE IF NOT EXISTS task_project_tombstones (
    name            TEXT PRIMARY KEY COLLATE NOCASE,
    source          TEXT NOT NULL DEFAULT 'local',
    remote_list_ids TEXT,
    redirect_to     TEXT,
    reason          TEXT,
    deleted_at      TEXT NOT NULL
  );
`;

/**
 * Schema version tracked via PRAGMA user_version.
 *
 * Why this exists: earlier releases ran `DROP INDEX IF EXISTS` + CREATE on
 * every open to let the plugin ext-id indexes change their json_extract path
 * (e.g. jira $.jira.key → $.jira.issue_key). That pays 40-400ms of CPU every
 * server start, even when the schema is already current.
 *
 * This gate runs each migration exactly once per database; subsequent opens
 * are a single cheap PRAGMA read.
 *
 * Bump SCHEMA_VERSION and add an `if (from < N)` branch for each new one-time
 * migration. Keep the branch append-only — never edit or reorder old ones.
 */
/**
 * Exported so migration tests can assert "the DB ended up current" without
 * hardcoding a number that every future bump would break.
 */
export const SCHEMA_VERSION = TASK_DB_SCHEMA_VERSION;
/** 14 = router areas stamp (core/router/data-version.ts); migrations never touch it. */
export const MAX_SUPPORTED_SCHEMA_VERSION = TASK_DB_MAX_SUPPORTED_VERSION;

function runOneTimeMigrations(handle: DatabaseType): void {
  const current = handle.pragma('user_version', { simple: true }) as number;
  if (current >= SCHEMA_VERSION) return;

  if (current < 2) {
    // v1 → v2: drop the dead `task_projects` table that the initial migration
    // created but no runtime code reads or writes. NOTE: v5 reuses that name for
    // the live project registry, so it recreates the table right after — do not
    // "clean up" that seemingly redundant CREATE.
    //
    // Drop any stale plugin ext-id indexes from old releases — indexes whose
    // json_extract path drifted (e.g. jira originally pointed at $.jira.key
    // instead of $.jira.issue_key) need to disappear so the loader can
    // recreate them with the current path. We list a small known-stale set
    // by sniffing sqlite_master for any index name starting with the
    // historical prefix `idx_tasks_ext_` so we don't have to enumerate every
    // plugin id ever shipped.
    const staleIndexes = handle
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_tasks_ext_%'",
      )
      .all() as { name: string }[];
    for (const { name } of staleIndexes) {
      // Identifier comes from sqlite_master, not user input — safe to inline.
      handle.exec(`DROP INDEX IF EXISTS "${name}";`);
    }
    handle.exec(`DROP TABLE IF EXISTS task_projects;`);
    // We don't recreate the indexes here — the integration loader calls
    // ensureExtIndexes() after plugins are loaded, which recreates whatever
    // the currently-installed plugin set declares.
  }

  if (current < 3) {
    // v2 → v3: add the `hidden` flag to task_groups (Focus-area collapse). Older
    // DBs created the table without it; CREATE TABLE IF NOT EXISTS won't alter an
    // existing table, so add the column here. Guard against re-runs (a fresh DB
    // already has it from the current CREATE) by sniffing the column list.
    const cols = handle.prepare(`PRAGMA table_info(task_groups)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === 'hidden')) {
      handle.exec(`ALTER TABLE task_groups ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`);
    }
  }

  if (current < 4) {
    // v3 → v4: add the `start_date` column ("start working on" time — drives the
    // Now view's deferral). CREATE TABLE IF NOT EXISTS won't alter an existing
    // table, so add it here; sniff the column list to stay re-run safe.
    const cols = handle.prepare(`PRAGMA table_info(tasks)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === 'start_date')) {
      handle.exec(`ALTER TABLE tasks ADD COLUMN start_date TEXT;`);
    }
  }

  if (current < 5) {
    // v4 → v5: category removal — Project becomes the single grouping layer.
    migrateToProjectOnly(handle);
  }

  if (current < 6) {
    // v5 → v6: `needs_attention` → `unread` (the read/unread marker rename).
    migrateReadMarkerToUnread(handle);
  }

  if (current < 7) {
    // v6 → v7: the 7-phase lifecycle collapses to 5.
    migratePhasesToFive(handle);
  }

  if (current < 8) {
    // v7 → v8: WAIT removed — "blocked/parked" is just TODO (user call
    // 2026-08-18: a separate parked phase confused humans and agents alike;
    // deliberate parking lives on the 'wait' PIN TIER, a different axis).
    migrateWaitToTodo(handle);
  }

  if (current < 10) {
    // v9 → v10: virtual groups become per-project FOLDERS (nestable). Adds the
    // project/parent_id columns and backfills each folder's project from its
    // members (majority wins; minority members leave the folder — a folder
    // belongs to exactly one project by design).
    //
    // Numbered 10, not 9: the production DB was found stamped user_version=9
    // by an interim build (the WAIT-phase removal briefly shipped as v9 before
    // being renumbered to v8 on commit), so a `< 9` guard would silently skip
    // this migration there and the new columns would never exist. The body is
    // fully idempotent (column sniffs, INSERT OR IGNORE, recompute-from-live-
    // members) so any starting state — 8, the stray 9, or a fresh DB — lands
    // in the same place.
    migrateGroupsToFolders(handle);
  }

  if (current < 11) {
    // v10 → v11: `AGENT_COMPLETE` → `NEED_ACTION` (phase rename only).
    migrateAgentCompleteToNeedAction(handle);
  }

  if (current < 12) {
    // v11 → v12: the pre-0.5.2 `waiting` record (a TODO parked on a trigger)
    // becomes the WAITING phase; the record itself is retired.
    migrateWaitingRecordsToPhase(handle);
  }

  if (current < 13) {
    // v12 → v13: the Backlog pin tier is retired; its rows move to Parked.
    migrateBacklogTierToWait(handle);
  }

  handle.pragma('user_version = ' + SCHEMA_VERSION);
}

// ── v5: category removal ───────────────────────────────────────────────────

/** Whole-file backup written once, before the v5 rewrite touches anything. */
export const TASK_DB_PRE_V5_BACKUP_PATH = `${TASK_DB_PATH}.pre-v5.backup`;

/**
 * Legacy MS To-Do list-name encoding (the old `buildListName`): "Cat / Proj",
 * or just the category when the two matched. Used to pre-seed the
 * `remote_list` alias so pushes keep landing in the existing remote list.
 *
 * Exported so the JSON→SQLite importer seeds the SAME alias (task-db-migration.ts).
 */
export function legacyListName(category: string, project: string): string {
  // Case-insensitive equality: everything else in this migration folds case, and
  // MS To-Do list lookup lowercases too, so "Work"/"work" was ONE list named
  // "Work" — not "Work / work".
  if (!category || !project || category.toLowerCase() === project.toLowerCase()) {
    return category || project;
  }
  return `${category} / ${project}`;
}

/**
 * Majority-weighted provider claim for a project merged from several legacy
 * categories: the provider owning the most TASKS wins; a genuine tie (or no
 * provider at all) falls back to 'local', loudly.
 *
 * Weighting by task count — not by distinct contributing category, which counts a
 * 1-task straggler as much as a 700-task group — matters on real data: a project
 * merged from a 722-task ms-todo category plus one stray task filed under another
 * provider's category IS an ms-todo project, and labelling it `local` would make
 * pushTask refuse all 722 (it hard-refuses any task whose project registry row
 * names a different source).
 *
 * Shared by BOTH migration paths (v4→v5 SQLite, and the JSON→SQLite importer) so
 * they can never diverge on the claim a project ends up with.
 */
export function pickMajoritySource(
  weights: Map<string, number>,
  projectName: string,
): string {
  const ranked = [...weights.entries()]
    .filter(([src, n]) => src && src !== 'local' && n > 0)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  if (ranked.length === 0) return 'local';
  if (ranked.length === 1) return ranked[0][0];
  if (ranked[0][1] > ranked[1][1]) {
    log.task.warn('task-db: project merged categories from several providers, majority wins', {
      project: projectName, source: ranked[0][0], weights: Object.fromEntries(ranked),
    });
    return ranked[0][0];
  }
  log.task.warn('task-db: project merged categories with tied sources, using local', {
    project: projectName, weights: Object.fromEntries(ranked),
  });
  return 'local';
}

function parseYamlObject(text: string | null | undefined): Record<string, unknown> | null {
  if (!text || !text.trim()) return null;
  try {
    const parsed = yaml.load(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (err) {
    log.task.warn('task-db v5: metadata YAML parse failed', { err: String(err) });
  }
  return null;
}

/** Copy keys that aren't already present. First writer wins; conflicts are logged. */
function mergeFirstWins(
  target: Record<string, unknown>,
  src: Record<string, unknown>,
  context: string,
): void {
  for (const [key, value] of Object.entries(src)) {
    if (key in target) {
      if (JSON.stringify(target[key]) !== JSON.stringify(value)) {
        log.task.warn('task-db v5: metadata conflict, keeping first value', { context, key });
      }
      continue;
    }
    target[key] = value;
  }
}

/**
 * Target project name for a legacy (category, project) pair.
 *
 * Rules (locked in the refactor plan):
 *  - "Quick Start" under ANY category was a routing artifact → Inbox ('').
 *  - Degenerate group (project empty, or equal to the category case-insensitively):
 *    the category carried the grouping information, so its name is promoted to
 *    the project name — EXCEPT category 'Inbox' (or no category), which is Inbox.
 *  - Otherwise the real project name survives unchanged.
 *
 * WHY promote the degenerate group instead of flattening it to Inbox:
 *  1. Inbox has NO registry row by design, so a flatten would throw away the
 *     grouping entirely — `legacy_category`, `default_cwd`, and the provider
 *     claim have nowhere to live.
 *  2. It preserves the MS To-Do list correspondence: the legacy list for a
 *     degenerate group was named after the category alone (see `legacyListName`),
 *     so promoting the category name keeps `remote_list` resolvable and pushes
 *     landing in the list the account already has.
 *  3. Measured stakes on real data: ~1200 tasks sit in degenerate groups vs ~330
 *     in the genuinely-Inbox ones — flattening would have dumped the bulk of the
 *     store into an unstructured, unclaimable bucket.
 *
 * The pull side MUST agree with this rule or sync undoes the migration — see
 * `routePulledListToProject` in src/utils/format.ts.
 */
export function promoteLegacyGroup(category: string, project: string): string {
  const cat = (category ?? '').trim();
  const proj = (project ?? '').trim();
  if (proj.toLowerCase() === 'quick start') return '';
  if (!proj || proj.toLowerCase() === cat.toLowerCase()) {
    if (!cat || cat.toLowerCase() === 'inbox') return '';
    return cat;
  }
  return proj;
}

interface LegacyGroup {
  /** Raw column values — used verbatim in the UPDATE's WHERE clause. */
  category: string | null;
  project: string | null;
  taskCount: number;
  target: string;
  /** Canonical spelling after the case-insensitive merge. */
  final: string;
}

function migrateToProjectOnly(handle: DatabaseType): void {
  // MUST come before the sniff below: on a fresh DB every branch runs, and the
  // historical v1→v2 branch DROPs a long-dead table that now shares this name —
  // so it deletes the registry SCHEMA_SQL just created. Re-assert it here.
  handle.exec(TASK_PROJECTS_DDL);

  const cols = handle.prepare(`PRAGMA table_info(tasks)`).all() as { name: string }[];
  if (!cols.some((c) => c.name === 'category')) {
    // Fresh install (SCHEMA_SQL already project-only) or an already-migrated DB
    // whose user_version somehow lagged. Nothing to rewrite.
    return;
  }

  // ── Backup (never overwrite: the FIRST pre-v5 snapshot is the valuable one) ──
  try {
    if (!fs.existsSync(TASK_DB_PRE_V5_BACKUP_PATH)) {
      // Through this connection, never a plain file copy of the open database: closing the
      // copy's descriptor would drop SQLite's locks on it (src/lib/held-file-handle.ts).
      handle.prepare('VACUUM INTO ?').run(TASK_DB_PRE_V5_BACKUP_PATH);
      log.task.info('task-db v5: wrote pre-migration backup', { path: TASK_DB_PRE_V5_BACKUP_PATH });
    }
  } catch (err) {
    // A missing backup must not block the migration — the user would be stuck on
    // a schema the running code can no longer read.
    log.task.warn('task-db v5: backup failed (continuing)', {
      path: TASK_DB_PRE_V5_BACKUP_PATH,
      err: String(err),
    });
  }

  const summary = handle.transaction(() => {
    // 1. Sentinel metadata tasks → plain objects, then delete the rows.
    const sentinels = handle
      .prepare(
        `SELECT category, project, title, description FROM tasks
          WHERE title IN ('.metadata_project', '.metadata_category')`,
      )
      .all() as { category: string | null; project: string | null; title: string; description: string | null }[];

    const catMeta = new Map<string, Record<string, unknown>>();  // lower(category) → settings
    const projMeta = new Map<string, Record<string, unknown>>(); // "lower(cat) lower(proj)" → settings
    const sentinelPairs: { category: string | null; project: string | null }[] = [];
    for (const row of sentinels) {
      const cat = (row.category ?? '').trim().toLowerCase();
      const settings = parseYamlObject(row.description);
      if (row.title === '.metadata_category') {
        if (!settings) continue;
        const bucket = catMeta.get(cat) ?? {};
        mergeFirstWins(bucket, settings, `category:${cat}`);
        catMeta.set(cat, bucket);
        continue;
      }
      // Project-level sentinel: remember the pair so a project whose only row
      // was the sentinel still gets a registry row (it may hold default_cwd).
      sentinelPairs.push({ category: row.category, project: row.project });
      if (!settings) continue;
      const key = `${cat}\u0000${(row.project ?? '').trim().toLowerCase()}`;
      const bucket = projMeta.get(key) ?? {};
      mergeFirstWins(bucket, settings, `project:${key}`);
      projMeta.set(key, bucket);
    }
    handle
      .prepare(`DELETE FROM tasks WHERE title IN ('.metadata_project', '.metadata_category')`)
      .run();

    // 2. Group snapshot (post-sentinel-deletion so sentinels can't skew counts).
    const groups: LegacyGroup[] = (
      handle
        .prepare(`SELECT category, project, COUNT(*) AS n FROM tasks GROUP BY category, project`)
        .all() as { category: string | null; project: string | null; n: number }[]
    ).map((r) => ({
      category: r.category,
      project: r.project,
      taskCount: r.n,
      target: promoteLegacyGroup(r.category ?? '', r.project ?? ''),
      final: '',
    }));
    for (const pair of sentinelPairs) {
      const exists = groups.some((g) => g.category === pair.category && g.project === pair.project);
      if (exists) continue;
      groups.push({
        category: pair.category,
        project: pair.project,
        taskCount: 0,
        target: promoteLegacyGroup(pair.category ?? '', pair.project ?? ''),
        final: '',
      });
    }

    // 3. Case-insensitive canonical spelling: most tasks wins, ties alphabetical.
    const spellings = new Map<string, Map<string, number>>();
    for (const g of groups) {
      if (!g.target) continue;
      const lower = g.target.toLowerCase();
      const bySpelling = spellings.get(lower) ?? new Map<string, number>();
      bySpelling.set(g.target, (bySpelling.get(g.target) ?? 0) + g.taskCount);
      spellings.set(lower, bySpelling);
    }
    const canonical = new Map<string, string>();
    for (const [lower, bySpelling] of spellings) {
      const best = [...bySpelling.entries()].sort(
        (a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0),
      )[0][0];
      canonical.set(lower, best);
    }
    for (const g of groups) {
      g.final = g.target ? (canonical.get(g.target.toLowerCase()) ?? g.target) : '';
    }

    // 4. Rewrite tasks.project. Null-safe WHERE (`IS`) because project was nullable.
    const updateGroup = handle.prepare(
      `UPDATE tasks SET project = @project WHERE category IS @category AND project IS @old`,
    );
    for (const g of groups) {
      if ((g.project ?? '') === g.final) continue;
      updateGroup.run({ project: g.final, category: g.category, old: g.project });
    }

    // 5. Populate task_projects.
    let legacyCatSources = new Map<string, string>(); // lower(category) → source
    let catOrder: string[] = [];
    try {
      const rows = handle
        .prepare(
          `SELECT name, source FROM task_categories
            ORDER BY (order_index IS NULL), order_index, name`,
        )
        .all() as { name: string; source: string | null }[];
      catOrder = rows.map((r) => r.name);
      legacyCatSources = new Map(rows.map((r) => [r.name.trim().toLowerCase(), r.source || 'local']));
    } catch {
      // No task_categories table (very old or hand-made DB) — everything is local.
    }

    // Contributors per canonical project.
    const contributors = new Map<string, LegacyGroup[]>(); // lower(final) → groups
    for (const g of groups) {
      if (!g.final) continue;
      const key = g.final.toLowerCase();
      const list = contributors.get(key) ?? [];
      list.push(g);
      contributors.set(key, list);
    }

    // order_index: old category order expanded, projects alphabetical within a
    // category, first appearance wins.
    const orderedKeys: string[] = [];
    const seen = new Set<string>();
    const catsInOrder = [
      ...catOrder,
      ...[...new Set(groups.map((g) => (g.category ?? '').trim()))]
        .filter((c) => !catOrder.some((k) => k.trim().toLowerCase() === c.toLowerCase()))
        .sort(),
    ];
    for (const cat of catsInOrder) {
      const names = [
        ...new Set(
          groups
            .filter((g) => g.final && (g.category ?? '').trim().toLowerCase() === cat.trim().toLowerCase())
            .map((g) => g.final),
        ),
      ].sort();
      for (const name of names) {
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        orderedKeys.push(key);
      }
    }
    for (const key of [...contributors.keys()].sort()) {
      if (!seen.has(key)) { seen.add(key); orderedKeys.push(key); }
    }

    const insertProject = handle.prepare(
      `INSERT INTO task_projects (name, source, order_index, metadata)
       VALUES (@name, @source, @order_index, @metadata)
       ON CONFLICT(name) DO NOTHING`,
    );

    // Minority-source normalization (mirrors task-manager's migrateTaskSource).
    // The registry row carries ONE claim, and pushTask hard-refuses any task whose
    // project's row names a different source — so after the majority-weighted pick
    // above, every task in that project with a losing source would be permanently
    // unpushable. Adopt the winning claim and drop the stale remote identity
    // (`ext` / `external_url` / `sync_error`) so the next sync tick re-creates a
    // twin in the right place instead of PATCHing a twin in the wrong list.
    //
    // LOCAL tasks are exempt: a local task parked in a provider project is a
    // deliberate never-sync state (quick-start tasks live like this), not an
    // unpushable orphan. Promoting it here would re-open the duplicate-import
    // loop this exemption exists to close. NULL source counts as local.
    const selectMinority = handle.prepare(
      `SELECT id, source FROM tasks WHERE project = @name COLLATE NOCASE AND source IS NOT @source
         AND source IS NOT NULL AND source != 'local'`,
    );
    const normalizeMinority = handle.prepare(
      `UPDATE tasks SET source = @source, ext = NULL, sync_error = NULL, updated_at = @now,
         payload = CASE WHEN payload IS NOT NULL AND json_valid(payload)
                        THEN json_remove(payload, '$.external_url') ELSE payload END
        WHERE id = @id`,
    );
    const nowIso = new Date().toISOString();
    let normalizedMinorityTotal = 0;

    const perProject: Record<string, unknown>[] = [];
    orderedKeys.forEach((key, index) => {
      const groupsForProject = contributors.get(key);
      if (!groupsForProject || groupsForProject.length === 0) return;
      const name = groupsForProject[0].final;
      const taskCount = groupsForProject.reduce((sum, g) => sum + g.taskCount, 0);

      // Source inheritance: majority-weighted by task count (see
      // pickMajoritySource — shared with the JSON→SQLite importer).
      const providerWeights = new Map<string, number>();
      for (const g of groupsForProject) {
        const src = legacyCatSources.get((g.category ?? '').trim().toLowerCase()) ?? 'local';
        if (!src || src === 'local') continue;
        providerWeights.set(src, (providerWeights.get(src) ?? 0) + g.taskCount);
      }
      const source = pickMajoritySource(providerWeights, name);

      // Metadata: category-level sentinels form the base, project-level ones
      // override (mirrors the retired getProjectMetadata resolution chain).
      const base: Record<string, unknown> = {};
      const overlay: Record<string, unknown> = {};
      for (const g of groupsForProject) {
        const cat = (g.category ?? '').trim().toLowerCase();
        const fromCat = catMeta.get(cat);
        if (fromCat) mergeFirstWins(base, fromCat, `${name}<-category:${cat}`);
        const fromProj = projMeta.get(`${cat}\u0000${(g.project ?? '').trim().toLowerCase()}`);
        if (fromProj) mergeFirstWins(overlay, fromProj, `${name}<-project:${cat}/${g.project ?? ''}`);
      }
      const metadata: Record<string, unknown> = { ...base, ...overlay };

      const legacyCats = [
        ...new Set(groupsForProject.map((g) => (g.category ?? '').trim()).filter(Boolean)),
      ].sort();
      if (legacyCats.length === 1) metadata.legacy_category = legacyCats[0];
      else if (legacyCats.length > 1) metadata.legacy_category = legacyCats;

      // remote_list alias: keep pushing into the MS To-Do list the account
      // already has ("Cat / Proj"), instead of forking a new one named after the
      // project. Only ms-todo encodes the grouping into the remote list name.
      if (source === 'ms-todo') {
        const owned = groupsForProject
          .filter((g) => (legacyCatSources.get((g.category ?? '').trim().toLowerCase()) ?? 'local') === source)
          .sort((a, b) => b.taskCount - a.taskCount);
        const pick = owned[0];
        if (pick) {
          const oldList = legacyListName((pick.category ?? '').trim(), (pick.project ?? '').trim());
          if (oldList && oldList !== name) metadata.remote_list = oldList;
          if (owned.length > 1) {
            log.task.warn('task-db v5: ambiguous remote list for merged project', {
              project: name,
              picked: oldList,
              candidates: owned.length,
            });
          }
        }
      }

      insertProject.run({
        name,
        source,
        order_index: index,
        metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null,
      });

      // Adopt the winning claim on every task the pick left behind.
      const minority = selectMinority.all({ name, source }) as { id: string; source: string | null }[];
      const minorityBySource: Record<string, number> = {};
      for (const row of minority) {
        normalizeMinority.run({ id: row.id, source, now: nowIso });
        const from = row.source ?? 'local';
        minorityBySource[from] = (minorityBySource[from] ?? 0) + 1;
      }
      if (minority.length > 0) {
        log.task.warn('task-db v5: normalized minority-source tasks onto the project claim', {
          project: name, source, tasks: minority.length, from: minorityBySource,
        });
        normalizedMinorityTotal += minority.length;
      }

      perProject.push({
        project: name,
        source,
        tasks: taskCount,
        from: groupsForProject.map((g) => `${g.category ?? ''}/${g.project ?? ''}`),
        remote_list: metadata.remote_list,
        ...(minority.length > 0
          ? { normalized_minority: minority.length, normalized_from: minorityBySource }
          : {}),
      });
    });

    const inboxCount = groups.filter((g) => !g.final).reduce((sum, g) => sum + g.taskCount, 0);

    // 5b. Provider-sourced tasks that landed in Inbox ('') — the degenerate
    //     "Quick Start under a provider-claimed category" shape. Inbox has NO
    //     registry row and can never be claimed, so the model's invariant is
    //     "a provider task requires a non-empty project" (addTaskFull and
    //     validateProjectSource both enforce it). Leaving them provider-sourced
    //     would mean pushTask refuses them forever AND every read sees a state
    //     the create path would reject. Reset to local + clear the remote
    //     identity, so they are honest local Inbox tasks.
    const inboxProviderRows = handle
      .prepare(
        `SELECT id, source FROM tasks
          WHERE (project IS NULL OR project = '') AND source IS NOT NULL AND source != 'local'`,
      )
      .all() as { id: string; source: string }[];
    const inboxProviderBySource: Record<string, number> = {};
    if (inboxProviderRows.length > 0) {
      const toLocal = handle.prepare(
        `UPDATE tasks SET source = 'local', ext = NULL, sync_error = NULL, updated_at = @now,
           payload = CASE WHEN payload IS NOT NULL AND json_valid(payload)
                          THEN json_remove(payload, '$.external_url') ELSE payload END
          WHERE id = @id`,
      );
      for (const row of inboxProviderRows) {
        toLocal.run({ id: row.id, now: nowIso });
        inboxProviderBySource[row.source] = (inboxProviderBySource[row.source] ?? 0) + 1;
      }
      log.task.warn('task-db v5: reset provider-sourced Inbox tasks to local', {
        tasks: inboxProviderRows.length, from: inboxProviderBySource,
      });
    }

    // 6. Drop the category column. Index MUST go first — SQLite refuses to drop
    //    an indexed column.
    //    Requires SQLite >= 3.35 for ALTER TABLE ... DROP COLUMN (added 2021-03).
    //    bun:sqlite carries its own SQLite on Linux, and on macOS src/lib/sqlite.ts
    //    loads the upstream build in vendor/sqlite (3.53.4 at time of writing), so
    //    the system's sqlite3 version is irrelevant; a switch to the system's
    //    library must re-check this.
    handle.exec(`DROP INDEX IF EXISTS tasks_category_project;`);
    handle.exec(`ALTER TABLE tasks DROP COLUMN category;`);
    handle.exec(`DROP TABLE IF EXISTS task_categories;`);

    return {
      perProject,
      inboxCount,
      sentinels: sentinels.length,
      normalizedMinority: normalizedMinorityTotal,
      inboxProviderReset: inboxProviderRows.length,
      inboxProviderResetFrom: inboxProviderBySource,
    };
  })();

  log.task.info('task-db v5: category removed — project is now the only grouping layer', {
    projects: summary.perProject.length,
    inboxTasks: summary.inboxCount,
    sentinelsAbsorbed: summary.sentinels,
    normalizedMinoritySourceTasks: summary.normalizedMinority,
    inboxProviderTasksResetToLocal: summary.inboxProviderReset,
    inboxProviderResetFrom: summary.inboxProviderResetFrom,
    perProject: summary.perProject,
  });
}

// ── v6: read-marker rename ─────────────────────────────────────────────────

/**
 * v5 → v6: fold the retired `needs_attention` marker into `unread`.
 *
 * The marker never had a column — it lives inside the `payload` JSON blob — so
 * this is JSON surgery, not an ALTER TABLE. Two statements, in this order:
 *
 *   1. Carry `true` forward as `unread: true`, but only where `unread` isn't
 *      already set (a task written after the rename is already correct and its
 *      value wins).
 *   2. Delete the retired key from every row. `false` is dropped rather than
 *      copied: absent means read, so `unread: false` would be pure noise.
 *
 * `updated_at` is deliberately NOT touched. The marker is viewer state, not task
 * content — bumping it would reshuffle every updated_at-sorted list on upgrade.
 */
function migrateReadMarkerToUnread(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const carried = handle
      .prepare(
        `UPDATE tasks SET payload = json_set(payload, '$.unread', json('true'))
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.needs_attention') IN (1, 'true')
            AND json_extract(payload, '$.unread') IS NULL`,
      )
      .run().changes;
    const cleared = handle
      .prepare(
        `UPDATE tasks SET payload = json_remove(payload, '$.needs_attention')
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.needs_attention') IS NOT NULL`,
      )
      .run().changes;
    return { carried, cleared };
  })();

  if (summary.cleared > 0) {
    log.task.info('task-db v6: read marker renamed needs_attention → unread', summary);
  }
}

// ── v7: 7 phases → 5 ───────────────────────────────────────────────────────

/**
 * Collapse the lifecycle to TODO → IN_PROGRESS → AGENT_COMPLETE → COMPLETE,
 * plus WAIT for blocked/needs-a-look work.
 *
 * `AWAIT_HUMAN_ACTION` → `WAIT`: same meaning, honest name (it always covered
 * "errored / blocked / someone should look", not "a human must perform an
 * action"). 99 live tasks sat in it when this shipped, so it is a rename, not
 * a drop.
 *
 * `HUMAN_VERIFIED` / `POST_WORK_COMPLETED` → `AGENT_COMPLETE`: both are
 * deleted. Measured on the author's install, ZERO of 3525 tasks had ever
 * reached either one — they modelled a human-approval ceremony the product
 * never actually performed. Landing on AGENT_COMPLETE (not COMPLETE) is the
 * conservative direction: it keeps the row in the active list where its owner
 * can see it, instead of silently declaring work finished.
 *
 * Phase lives in TWO places — the indexed `phase` column and `$.phase` inside
 * the payload JSON. Both are rewritten in one transaction; migrating only the
 * column would leave every read (which hydrates from payload) still seeing the
 * old value. `updated_at` is left alone: renaming a phase is not a task edit,
 * and bumping it would reshuffle every updated_at-sorted list on upgrade.
 */
function migratePhasesToFive(handle: DatabaseType): void {
  const RENAMES: Array<[string, string]> = [
    ['AWAIT_HUMAN_ACTION', 'WAIT'],
    ['HUMAN_VERIFIED', 'AGENT_COMPLETE'],
    ['POST_WORK_COMPLETED', 'AGENT_COMPLETE'],
  ];

  const summary = handle.transaction(() => {
    const counts: Record<string, number> = {};
    for (const [from, to] of RENAMES) {
      const column = handle
        .prepare(`UPDATE tasks SET phase = ? WHERE phase = ?`)
        .run(to, from).changes;
      const payload = handle
        .prepare(
          `UPDATE tasks SET payload = json_set(payload, '$.phase', ?)
            WHERE payload IS NOT NULL AND json_valid(payload)
              AND json_extract(payload, '$.phase') = ?`,
        )
        .run(to, from).changes;
      if (column > 0 || payload > 0) counts[from] = Math.max(column, payload);
    }
    return counts;
  })();

  if (Object.keys(summary).length > 0) {
    log.task.info('task-db v7: 7-phase lifecycle collapsed to 5', summary);
  }
}

/**
 * v7 → v8: `WAIT` → `TODO`. The WAIT phase is deleted: a blocked/parked task
 * is just a TODO (row stays visible and actionable); deliberate parking is
 * the 'wait' PIN TIER's job, which is orthogonal to phase. TODO (not
 * AGENT_COMPLETE) is the right landing: WAIT rows were "waiting on something
 * external", i.e. work not yet done — sending them to AGENT_COMPLETE would
 * flag them all red+unread on upgrade. Same dual-write shape as v7: the
 * indexed `phase` column and `$.phase` in the payload move in one transaction.
 * `updated_at` untouched (a rename is not an edit); `unread` untouched (WAIT
 * rows were unread=true, and their "look at me" claim is still honest until
 * the human opens them).
 */
function migrateWaitToTodo(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const column = handle
      .prepare(`UPDATE tasks SET phase = 'TODO' WHERE phase = 'WAIT'`)
      .run().changes;
    const payload = handle
      .prepare(
        `UPDATE tasks SET payload = json_set(payload, '$.phase', 'TODO')
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.phase') = 'WAIT'`,
      )
      .run().changes;
    return { migrated: Math.max(column, payload) };
  })();

  if (summary.migrated > 0) {
    log.task.info('task-db v8: WAIT phase removed — rows moved to TODO', summary);
  }
}

// ── v11: AGENT_COMPLETE → NEED_ACTION ────────────────────────────────────────

/**
 * v10 → v11: rename `AGENT_COMPLETE` to `NEED_ACTION`. Nothing about the state
 * changes — same position in the lifecycle, same red row, same unread dot. Only
 * the name, because the old one described the AGENT's side of the handoff
 * ("the agent finished") and every reader took that as "done", which is the
 * opposite of what the state means: the work is parked until the HUMAN does
 * something (look at it, answer a permission prompt, approve a plan, mark it
 * COMPLETE). Naming it after the required action makes the task list readable
 * without a legend, for humans and for agents deciding what to surface.
 *
 * Same dual-write shape as v7/v8: the indexed `phase` column and `$.phase` in
 * the payload move in one transaction, because reads hydrate from the payload
 * and a column-only rewrite would leave every read seeing the old value.
 * `updated_at` untouched (a rename is not an edit — bumping it would reshuffle
 * every updated_at-sorted list on upgrade). `unread` untouched: those rows are
 * genuinely still unread and their "look at me" claim is unchanged.
 */
function migrateAgentCompleteToNeedAction(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const column = handle
      .prepare(`UPDATE tasks SET phase = 'NEED_ACTION' WHERE phase = 'AGENT_COMPLETE'`)
      .run().changes;
    const payload = handle
      .prepare(
        `UPDATE tasks SET payload = json_set(payload, '$.phase', 'NEED_ACTION')
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.phase') = 'AGENT_COMPLETE'`,
      )
      .run().changes;
    return { migrated: Math.max(column, payload) };
  })();

  if (summary.migrated > 0) {
    log.task.info('task-db v11: AGENT_COMPLETE renamed to NEED_ACTION', summary);
  }
}

// ── v12: the `waiting` record → the WAITING phase ────────────────────────────

/**
 * Before 0.5.2 a task "snoozed until something happens" stayed TODO and carried
 * a `waiting` payload record (condition, routine_id, since, until, woke_at). The
 * phase now says it: a LIVE record (no woke_at) on an open task becomes
 * `phase = 'WAITING'`, with `wait_until` taken from the record's backstop when it
 * had one; an ended record just goes. Same dual write as v7/v8/v11 (the indexed
 * column and `$.phase` in the payload), then the key is removed from every
 * payload so nothing can read it again (it is also a RETIRED_TASK_KEYS entry).
 * `unread` is cleared on the rows that move: Waiting has no red dot.
 * `updated_at` untouched (a rename is not an edit).
 */
function migrateWaitingRecordsToPhase(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const live = `payload IS NOT NULL AND json_valid(payload)
      AND json_type(payload, '$.waiting') = 'object'
      AND json_extract(payload, '$.waiting.woke_at') IS NULL
      AND phase != 'COMPLETE'`;
    const withUntil = handle
      .prepare(
        `UPDATE tasks SET payload = json_set(payload, '$.wait_until', json_extract(payload, '$.waiting.until'))
          WHERE ${live} AND json_type(payload, '$.waiting.until') = 'text'`,
      )
      .run().changes;
    const moved = handle
      .prepare(
        `UPDATE tasks SET phase = 'WAITING',
            payload = json_set(json_remove(payload, '$.unread'), '$.phase', 'WAITING')
          WHERE ${live}`,
      )
      .run().changes;
    const dropped = handle
      .prepare(
        `UPDATE tasks SET payload = json_remove(payload, '$.waiting')
          WHERE payload IS NOT NULL AND json_valid(payload) AND json_type(payload, '$.waiting') IS NOT NULL`,
      )
      .run().changes;
    return { moved, withUntil, dropped };
  })();

  if (summary.dropped > 0) {
    log.task.info('task-db v12: waiting records folded into the WAITING phase', summary);
  }
}

// ── v13: the Backlog pin tier → Parked ───────────────────────────────────────

/**
 * The board keeps three built-in tiers (Focus, Satellite, Parked). Backlog
 * ("someday work you still want pinned", 2026-08 to 2026-10) is gone, and what
 * it held is what Parked holds, so every row filed there moves to `wait` with
 * its pin order kept. `updated_at` is left alone on purpose: nothing about the
 * task changed, and bumping it would push a board-only field to every sync
 * plugin and float the row in Recent. The payload copy is rewritten too, in
 * case a row written before `focus_tier` had a column still carries one there.
 * Rows arriving after this (an older replica, a plugin pull, a phone that has
 * not updated) are folded on read and on write by rowToTask / taskToRow.
 */
function migrateBacklogTierToWait(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const column = handle
      .prepare(`UPDATE tasks SET focus_tier = 'wait' WHERE focus_tier = 'backlog'`)
      .run().changes;
    const payload = handle
      .prepare(
        `UPDATE tasks SET payload = json_set(payload, '$.focus_tier', 'wait')
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.focus_tier') = 'backlog'`,
      )
      .run().changes;
    return { migrated: Math.max(column, payload) };
  })();

  if (summary.migrated > 0) {
    log.task.info('task-db v13: Backlog tier retired, rows moved to Parked', summary);
  }
}

// ── v10: virtual groups → per-project folders ────────────────────────────────

/**
 * Backfill the folder model onto the legacy group data. Three steps, all in one
 * transaction: (1) add the project/parent_id columns (fresh DBs already have
 * them from SCHEMA_SQL — sniff first); (2) give every group with live members a
 * project = the majority project of its members (case-insensitive; ties go to
 * the first member) and evict minority members (a folder belongs to exactly one
 * project — measured on real data this touches 3 of 59 groups); (3) drop
 * registry rows with zero live members — they were invisible before (listing
 * derived from membership) and must not resurrect as visible empty folders.
 */
function migrateGroupsToFolders(handle: DatabaseType): void {
  const summary = handle.transaction(() => {
    const cols = handle.prepare(`PRAGMA table_info(task_groups)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === 'project')) {
      handle.exec(`ALTER TABLE task_groups ADD COLUMN project TEXT NOT NULL DEFAULT '';`);
    }
    if (!cols.some((c) => c.name === 'parent_id')) {
      handle.exec(`ALTER TABLE task_groups ADD COLUMN parent_id TEXT;`);
    }

    const rows = handle
      .prepare(
        `SELECT id, COALESCE(project, '') AS project, title,
                json_extract(payload, '$.group_id') AS gid
           FROM tasks
          WHERE payload IS NOT NULL AND json_valid(payload)
            AND json_extract(payload, '$.group_id') IS NOT NULL`,
      )
      .all() as { id: string; project: string; title: string; gid: string }[];

    const byGid = new Map<string, { id: string; project: string; title: string }[]>();
    for (const r of rows) {
      if (!byGid.has(r.gid)) byGid.set(r.gid, []);
      byGid.get(r.gid)!.push(r);
    }

    const setProject = handle.prepare(`UPDATE task_groups SET project = ? WHERE id = ?`);
    // Registry rows are lazily backfilled at runtime, so a membership-derived
    // group may have no row yet — mint one so the folder survives the cutover.
    const insertRow = handle.prepare(
      `INSERT OR IGNORE INTO task_groups (id, label, hidden, project) VALUES (?, ?, 0, ?)`,
    );
    const clearMembership = handle.prepare(
      `UPDATE tasks SET payload = json_remove(payload, '$.group_id') WHERE id = ?`,
    );

    let folders = 0;
    let evicted = 0;
    for (const [gid, members] of byGid) {
      const counts = new Map<string, number>();
      for (const m of members) {
        const key = m.project.toLowerCase();
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      let winnerKey = members[0].project.toLowerCase();
      let best = 0;
      for (const m of members) {
        const key = m.project.toLowerCase();
        const c = counts.get(key)!;
        if (c > best) { best = c; winnerKey = key; }
      }
      const winner = members.find((m) => m.project.toLowerCase() === winnerKey)!.project;
      insertRow.run(gid, members[0].title || gid, winner);
      setProject.run(winner, gid);
      folders += 1;
      for (const m of members) {
        if (m.project.toLowerCase() !== winnerKey) {
          clearMembership.run(m.id);
          evicted += 1;
        }
      }
    }

    const dropped = handle
      .prepare(
        `DELETE FROM task_groups WHERE id NOT IN (
           SELECT DISTINCT json_extract(payload, '$.group_id') FROM tasks
            WHERE payload IS NOT NULL AND json_valid(payload)
              AND json_extract(payload, '$.group_id') IS NOT NULL)`,
      )
      .run().changes;
    return { folders, evicted, dropped };
  })();

  if (summary.folders > 0 || summary.evicted > 0 || summary.dropped > 0) {
    log.task.info('task-db v10: groups migrated to per-project folders', summary);
  }
}

// ── Row repairs (idempotent, at every open, or a server's start) ───────────
// Deliberately NOT numbered one-time migrations: their WHERE clauses match
// nothing once repaired, a schema bump would lock the last-known-good build a
// failed deploy rolls back to out of this database, and a row an older build
// (or another door) writes later is repaired at the next open all the same.
// Each finds its rows with a scan of the whole table: in a server that scan
// runs on a worker (repairOwedRows), and only the rows it names are read again
// and rewritten on the loop.

/**
 * Decode the base36 millisecond timestamp that generateId() embeds before the
 * dash. Returns an ISO string, or null when the prefix doesn't decode to a
 * plausible time (imported/foreign ids). Exported for the migration test.
 */
export function timestampFromTaskId(id: string): string | null {
  const prefix = id.split('-')[0];
  if (!prefix || !/^[0-9a-z]+$/.test(prefix)) return null;
  const ms = parseInt(prefix, 36);
  // Plausibility window: 2020-01-01 .. 2100-01-01. Outside it the prefix is
  // not one of ours (e.g. an imported id that happens to parse).
  if (!Number.isFinite(ms) || ms < 1577836800000 || ms > 4102444800000) return null;
  return new Date(ms).toISOString();
}

/** Rows whose timestamps the LWW threshold needs repaired (backfillNullTimestamps). */
const NULL_TIMESTAMPS_WHERE = `created_at IS NULL OR created_at = ''
             OR updated_at IS NULL OR updated_at = ''
             OR ((_synced_at IS NULL OR _synced_at = '') AND source != 'local')`;
/** Rows whose stored tags are not all key:value (normalizeStoredTags). Touches no row already in form. */
const UNNORMAL_TAGS_WHERE = `tags IS NOT NULL AND json_valid(tags) AND json_type(tags) = 'array'
            AND EXISTS (SELECT 1 FROM json_each(tasks.tags)
                         WHERE json_each.type != 'text' OR instr(json_each.value, ':') < 2
                            OR json_each.value != trim(json_each.value) OR instr(json_each.value, '  ') > 0
                            OR substr(json_each.value, 1, instr(json_each.value, ':') - 1) GLOB '*[^a-z0-9._-]*'
                            OR substr(json_each.value, 1, instr(json_each.value, ':') - 1) IN ('created', 'updated'))`;

/**
 * The rows one transaction of the deferred repairs rewrites, under the lock taken for it alone,
 * before the loop runs again (repairOwedRows). 2026-12-13, 1,551 rows owed on a store of 8,853
 * (tests/core/task-store-leader-boot-budget.test.ts): 63 batches in 361 to 766 ms, the longest
 * lock hold 18 to 32 ms (one hold of 272 to 424 ms over the whole rewrite before); a batch's loop CPU 7.7 to 14.3 ms for the first (the path's first run), at most 4.1 ms
 * for each after it.
 */
export const REPAIR_BATCH_ROWS = 25;

/**
 * Every column of a task row, its length in bytes: reading it on the worker pulls each record's
 * overflow pages, which a rewrite on the loop reads again, into the OS cache.
 */
const ROW_BYTES = [...EXPLICIT_TASK_COLUMNS, 'payload'].map((c) => `COALESCE(LENGTH(CAST(${c} AS BLOB)), 0)`).join(' + ');
/**
 * The indexes the rewrite reads or writes, each read whole on the worker for the same reason: the
 * id index, which finds each row again (its pages fetched from storage held one batch of 50 rows
 * 80 KB over, cold, 2026-12-13), and the timestamp indexes, where each new entry lands.
 */
const REWRITE_INDEX_WARMUP = [
  ['sqlite_autoindex_tasks_1', 'id'], ['tasks_updated_at', 'updated_at'], ['tasks_created_at_id', 'created_at, id'],
  ['tasks_updated_at_id', 'updated_at, id'], ['tasks_phase_updated_at_id', 'phase, updated_at, id'],
].map(([index, cols]) => ({ sql: `SELECT COUNT(*) AS n FROM (SELECT ${cols} FROM tasks INDEXED BY ${index} ORDER BY ${cols})`, emptyOnError: true as boolean, ifTable: undefined as string | undefined }))
  // The change log's ends: each rewritten row's trigger appends an entry at its last page and trims
  // from its first (taskChangeLogStatements). Cold, the first batch fetched that page on the loop
  // (4 KB, tests/core/task-store-repair-warmup.test.ts, 2026-12-16).
  .concat({ sql: `SELECT MIN(seq) AS low, MAX(seq) AS high FROM ${TASK_CHANGE_LOG_TABLE}`, emptyOnError: true, ifTable: TASK_CHANGE_LOG_TABLE });

/**
 * The freelist trunk pages readFreelistTrunks reads at most, a bound on a chain that loops in a
 * corrupt file. The rewrite reads the first trunk, and the next only once the first lists no free
 * page (each lists about 1,000): 1,551 rows re-laid on the measured store used one, then grew the file.
 */
const FREELIST_TRUNKS_READ = 8;
const SQLITE_FILE_MAGIC = 'SQLite format 3\0';

/**
 * The file's freelist trunk pages, read on the thread pool (an async read, never the loop thread)
 * after the warm-up's SQL reads. A rewritten record that changes size gets a new overflow chain, so
 * the first batch reads the freelist's first trunk page to allocate and to free pages, and no SQL
 * read of the rows or the indexes reads a free page. 2026-12-15, the measured store, the first
 * batch's only fetches from storage on the loop (pages seen entering the OS cache, mincore): with
 * the WAL under the threshold (tests/core/task-store-leader-boot-budget.test.ts) the trunk itself,
 * cold, 4 KB; with the WAL over it (-wal.test.ts) the warm-up's readahead had cached the trunk, and
 * the loop's read of it set off the kernel's next readahead window, 5 pages, 20 KB (CI's slow tier
 * fetched 84 KB in a batch there, its pages not measured). So the read matters even for a page
 * already cached: it is the first touch, and it is off the loop. Read from the database file: with
 * a WAL left behind (its truncation before the open was busy) a newer copy of these pages may be in
 * the WAL, which the rewrite reads and this does not warm.
 */
async function readFreelistTrunks(file: string): Promise<void> {
  const fh = await fs.promises.open(file, 'r');
  try {
    const header = Buffer.alloc(100);
    if ((await fh.read(header, 0, 100, 0)).bytesRead < 100 || header.toString('latin1', 0, 16) !== SQLITE_FILE_MAGIC) return;
    const raw = header.readUInt16BE(16);
    const pageSize = raw === 1 ? 65_536 : raw;
    if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) return;
    const page = Buffer.alloc(pageSize);
    let trunk = header.readUInt32BE(32);
    for (let n = 0; trunk > 0 && n < FREELIST_TRUNKS_READ; n++) {
      if ((await fh.read(page, 0, pageSize, (trunk - 1) * pageSize)).bytesRead < 4) return;
      trunk = page.readUInt32BE(0);
    }
  } finally {
    await fh.close();
  }
}

/** Run `fn` under the task store's write lock (this process's and the cross-process file lock): task-manager.ts. */
export type RepairLock = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * The row repairs a server's first open left owed (openOffLoop), or null when none are: the rows
 * each needs, found by one read of a snapshot on a worker thread; only when it found some, a second
 * read there of those rows' records and of the indexes the rewrite touches, so their pages are in
 * the OS cache (optional: when it fails the rewrite reads them on the loop). Then each of those
 * rows is read again by id with its repair's predicate and rewritten as it is now,
 * REPAIR_BATCH_ROWS to a transaction, each transaction under the write lock taken for it alone,
 * with a turn of the loop between two. A row repaired or written since the scan (by a hook between
 * two batches, say) is judged again and left as it is, so batches need no common hold. With
 * nothing found no lock is taken. Called once per start (task-manager.ts ensureInit runs one init
 * at a time). Owed until it succeeds: a failure leaves the rest to the next start (rowRepairsLeft).
 */
export async function repairOwedRows(lock: RepairLock): Promise<{ timestamps: number; tags: number } | null> {
  if (!rowRepairsOwed) return null;
  const handle = getDb();
  if (!handle) return null;
  repairStats.scans += 1;
  const scannedAt = performance.now();
  const [stampRows, tagRows] = await readOffThread(handle, [
    { sql: `SELECT id FROM tasks WHERE ${NULL_TIMESTAMPS_WHERE}` },
    { sql: `SELECT id FROM tasks WHERE ${UNNORMAL_TAGS_WHERE}` },
  ], { deadlineMs: START_WORKER_DEADLINE_MS });
  const scanMs = Math.round(performance.now() - scannedAt);
  const ids = (rows: readonly Record<string, unknown>[] | undefined) => (rows ?? []).map((r) => String(r.id));
  const found = { timestamps: ids(stampRows), tags: ids(tagRows) };
  // Repaired meanwhile, by a reopen in place.
  if (!rowRepairsOwed) return null;
  repairsLeft = { timestamps: found.timestamps.length, tags: found.tags.length };
  if (found.timestamps.length === 0 && found.tags.length === 0) {
    rowRepairsOwed = false;
    return { timestamps: 0, tags: 0 };
  }
  try {
    await readOffThread(handle, [
      { sql: `SELECT SUM(${ROW_BYTES}) AS bytes FROM tasks WHERE (${NULL_TIMESTAMPS_WHERE}) OR (${UNNORMAL_TAGS_WHERE})` },
      ...REWRITE_INDEX_WARMUP,
    ], { deadlineMs: START_WORKER_DEADLINE_MS });
  } catch (err) {
    log.task.warn('task-db: the row repairs\' warm-up read failed off the loop; the rewrite reads its pages on the loop', { error: err instanceof Error ? err.message : String(err) });
  }
  // After the SQL reads, whose readahead may have cached a trunk without touching it (readFreelistTrunks).
  try {
    await readFreelistTrunks(TASK_DB_PATH);
  } catch (err) {
    log.task.warn('task-db: the freelist trunk read before the row repairs failed off the loop; the rewrite reads it on the loop', { error: err instanceof Error ? err.message : String(err) });
  }
  repairStats.rewrites += 1;
  // Its commits never checkpoint on the loop: a commit that crosses wal_autocheckpoint (1,000 pages)
  // copies the WAL into the file inside it, and the rewrite of 1,551 rows wrote 16 MB of WAL on the
  // measured store (2026-12-13). The frames move on a worker once it is done, before SQLite's own
  // checkpoint is back.
  const paused = handle.walCheckpointPages === null;
  if (paused) handle.walCheckpointsOffLoop(true);
  const timing = { batches: 0, longestHoldMs: 0 };
  const rewriteFrom = performance.now();
  /** The handle closed (a stop, a wiped file) or the repairs done by a reopen meanwhile: the rewrite stops. */
  const gone = () => !rowRepairsOwed || db !== handle;
  /**
   * One batch under the lock taken for it, its hold timed; a turn of the loop before every batch but
   * the first. Null once gone, before the lock is asked for (its section would reopen the file, and a
   * reopen repairs in place, on the loop) and again inside it.
   */
  const batch = async <T>(fix: () => T): Promise<T | null> => {
    if (timing.batches > 0) await new Promise((resolve) => setImmediate(resolve));
    if (gone()) return null;
    timing.batches += 1;
    return lock(async () => {
      if (gone()) return null;
      const heldFrom = performance.now();
      try { return fix(); } finally { timing.longestHoldMs = Math.max(timing.longestHoldMs, performance.now() - heldFrom); }
    });
  };
  const timed = () => ({ scanMs, batches: timing.batches, rewriteMs: Math.round(performance.now() - rewriteFrom), longestHoldMs: Math.round(timing.longestHoldMs) });
  const stamps = emptyBackfill();
  const tags = emptyTagRewrite();
  let stopped = false;
  try {
    try {
      for (let at = 0; at < found.timestamps.length && !stopped; at += REPAIR_BATCH_ROWS) {
        const slice = found.timestamps.slice(at, at + REPAIR_BATCH_ROWS);
        const done = await batch(() => backfillTimestampRows(handle, slice));
        if (done === null) { stopped = true; break; }
        addBackfill(stamps, done);
        repairsLeft.timestamps = Math.max(0, found.timestamps.length - at - REPAIR_BATCH_ROWS);
      }
    } finally {
      // What committed is logged, whatever comes after it.
      if (stamps.rows > 0) log.task.info('task-db: backfilled NULL timestamps (LWW threshold repair)', { ...stamps, ...timed() });
    }
    try {
      for (let at = 0; at < found.tags.length && !stopped; at += REPAIR_BATCH_ROWS) {
        const slice = found.tags.slice(at, at + REPAIR_BATCH_ROWS);
        const done = await batch(() => normalizeTagRows(handle, slice));
        if (done === null) { stopped = true; break; }
        addTagRewrite(tags, done);
        repairsLeft.tags = Math.max(0, found.tags.length - at - REPAIR_BATCH_ROWS);
      }
    } finally {
      if (tags.rewritten > 0) log.task.info('task-db: stored tags normalized', { ...tags, ...timed() });
    }
    if (stopped) return null;
    rowRepairsOwed = false;
    return { timestamps: stamps.rows, tags: tags.rewritten };
  } finally {
    if (paused) afterRewrite = checkpointAfterRewrite(handle).finally(() => { afterRewrite = null; });
  }
}

/** Checkpoints after the deferred rewrite: tries, and the time between two (another connection may hold the WAL's end). */
const REWRITE_CHECKPOINT_TRIES = 5;
const REWRITE_CHECKPOINT_GAP_MS = 1_000;

/**
 * After the deferred rewrite: its WAL frames into the file on a worker (PASSIVE: it waits for no
 * reader or writer), again until every frame is in, then SQLite's own checkpoint back. Back too
 * soon, the next commit on the loop to cross the threshold would copy what is left.
 * When the server's checkpointer takes the file meanwhile (sqlite-wal-checkpoint.ts), it stays off.
 */
async function checkpointAfterRewrite(live: DatabaseType): Promise<void> {
  try {
    const { checkpointOffThread } = await import('./sqlite-wal-checkpoint.js');
    // Until the server's checkpointer has the file, or this handle is closed (a reopen checkpoints its own).
    for (let tries = 1; tries <= REWRITE_CHECKPOINT_TRIES && !walCheckpointsOffLoopOn() && db === live; tries++) {
      const result = await checkpointOffThread(TASK_DB_PATH, 60_000, 'PASSIVE');
      if (!result.ok) {
        log.task.warn('task-db: the WAL checkpoint after the row repairs failed off the loop; SQLite checkpoints at its next commit', { error: result.message });
        break;
      }
      if ((result.checkpointed ?? 0) >= (result.log ?? 0)) break;
      await new Promise((resolve) => setTimeout(resolve, REWRITE_CHECKPOINT_GAP_MS));
    }
  } catch (err) {
    log.task.warn('task-db: the WAL checkpoint after the row repairs failed off the loop; SQLite checkpoints at its next commit', { error: String(err) });
  } finally {
    if (!walCheckpointsOffLoopOn()) live.walCheckpointsOffLoop(false);
  }
}

/** What the deferred repairs left to rewrite, by repair (null: their scan never ran): for a failure's log line. */
export function rowRepairsLeft(): { owed: boolean; timestamps: number | null; tags: number | null } {
  return { owed: rowRepairsOwed, ...repairsLeft };
}

type BackfillSummary = { rows: number; createdFixed: number; updatedFixed: number; syncedFixed: number };
const emptyBackfill = (): BackfillSummary => ({ rows: 0, createdFixed: 0, updatedFixed: 0, syncedFixed: 0 });
function addBackfill(into: BackfillSummary, more: BackfillSummary): void {
  into.rows += more.rows; into.createdFixed += more.createdFixed; into.updatedFixed += more.updatedFixed; into.syncedFixed += more.syncedFixed;
}
function logBackfill(summary: BackfillSummary): void {
  if (summary.rows > 0) log.task.info('task-db: backfilled NULL timestamps (LWW threshold repair)', summary);
}

/**
 * Backfill NULL timestamps. Bulk sync paths historically inserted rows with
 * NULL created_at/updated_at/_synced_at, which zeroes the reconciler's
 * Last-Write-Wins threshold (max(_syncedAt, updated_at)) and made those rows
 * re-update every cycle forever (2026-08-20: 28 identical `updated 1197`
 * cycles; 1,551 NULL-created_at rows). Seeds created_at from the base36
 * timestamp inside the task id, falling back to updated_at, then now.
 * At the open (every process but a server's start): one scan and one transaction. The rows fixed.
 */
function backfillNullTimestamps(handle: DatabaseType): number {
  const summary = backfillTimestampRows(handle, null);
  logBackfill(summary);
  return summary.rows;
}

/** One transaction of the timestamp backfill: `ids` each judged again as it is now, or (null) the rows a scan here finds. */
function backfillTimestampRows(handle: DatabaseType, ids: readonly string[] | null): BackfillSummary {
  if (ids?.length === 0) return emptyBackfill();
  // Not a tail call: the frame stays on the stack, so the loop budget's ledger names this caller.
  const done = handle.transaction(() => {
    const summary = emptyBackfill();
    type Row = { id: string; created_at: string | null; updated_at: string | null; _synced_at: string | null; source: string | null };
    const COLS = 'SELECT id, created_at, updated_at, _synced_at, source FROM tasks';
    const read = ids ? handle.prepare(`${COLS} WHERE id = ? AND (${NULL_TIMESTAMPS_WHERE})`) : null;
    const rows = read
      ? ids!.map((id) => read.get(id) as Row | undefined).filter((r): r is Row => r !== undefined)
      : handle.prepare(`${COLS} WHERE ${NULL_TIMESTAMPS_WHERE}`).all() as Row[];
    const upd = handle.prepare(
      `UPDATE tasks SET created_at = @created_at, updated_at = @updated_at, _synced_at = @_synced_at WHERE id = @id`,
    );
    const nowIso = new Date().toISOString();
    for (const row of rows) {
      const fromId = timestampFromTaskId(row.id);
      const created = row.created_at || fromId || row.updated_at || nowIso;
      const updated = row.updated_at || created;
      // Synced rows (non-local source) with no _synced_at: stamp it equal to
      // updated_at so the LWW threshold reflects "as of now, believed in sync".
      // A genuinely newer remote edit still wins (remoteTime > threshold).
      const synced = row.source && row.source !== 'local'
        ? (row._synced_at || updated)
        : row._synced_at;
      if (!row.created_at) summary.createdFixed++;
      if (!row.updated_at) summary.updatedFixed++;
      if (synced !== row._synced_at) summary.syncedFixed++;
      upd.run({ id: row.id, created_at: created, updated_at: updated, _synced_at: synced ?? null });
    }
    summary.rows = rows.length;
    return summary;
  })();
  return done;
}

/** A few rewrites by name in the summary line: the rest are counted, not listed. */
const TAG_REWRITES_LISTED = 10;
type TagRewriteSummary = { candidates: number; rewritten: number; examples: { id: string; before: unknown[]; after: string[] }[] };
const emptyTagRewrite = (): TagRewriteSummary => ({ candidates: 0, rewritten: 0, examples: [] });
function addTagRewrite(into: TagRewriteSummary, more: TagRewriteSummary): void {
  into.candidates += more.candidates;
  into.rewritten += more.rewritten;
  into.examples.push(...more.examples.slice(0, Math.max(0, TAG_REWRITES_LISTED - into.examples.length)));
}
function logTagRewrite(summary: TagRewriteSummary): void {
  if (summary.rewritten > 0) log.task.info('task-db: stored tags normalized', summary);
}

/**
 * Every tag is key:value (tag-model.ts): a plain word is stored as `label:<word>`. Rewrites the
 * rows an older build left otherwise, on every open, like the timestamp repair above: a schema
 * bump would lock the last-known-good build a failed deploy rolls back to out of this database.
 * The candidate scan is one SQL pass that touches no row already in form; `updated_at` is left
 * alone (nobody edited the task), and the rewrites are logged in one line (the first few by id).
 * At the open (every process but a server's start): one scan and one transaction. The rows rewritten.
 */
export function normalizeStoredTags(handle: DatabaseType): number {
  const summary = normalizeTagRows(handle, null);
  logTagRewrite(summary);
  return summary.rewritten;
}

/** One transaction of the tag repair: `ids` each judged again as it is now, or (null) the rows a scan here finds. */
function normalizeTagRows(handle: DatabaseType, ids: readonly string[] | null): TagRewriteSummary {
  if (ids?.length === 0) return emptyTagRewrite();
  // Not a tail call (see backfillTimestampRows).
  const done = handle.transaction(() => {
    type Row = { id: string; tags: string };
    const read = ids ? handle.prepare(`SELECT id, tags FROM tasks WHERE id = ? AND (${UNNORMAL_TAGS_WHERE})`) : null;
    const rows = read
      ? ids!.map((id) => read.get(id) as Row | undefined).filter((r): r is Row => r !== undefined)
      : handle.prepare(`SELECT id, tags FROM tasks WHERE ${UNNORMAL_TAGS_WHERE}`).all() as Row[];
    const upd = handle.prepare(`UPDATE tasks SET tags = @tags WHERE id = @id`);
    const summary = emptyTagRewrite();
    summary.candidates = rows.length;
    for (const row of rows) {
      const before = JSON.parse(row.tags) as unknown[];
      if (tagsAreNormal(before)) continue;
      const after = normalizeTags(before);
      upd.run({ id: row.id, tags: after.length ? JSON.stringify(after) : null });
      summary.rewritten++;
      if (summary.examples.length < TAG_REWRITES_LISTED) summary.examples.push({ id: row.id, before, after });
    }
    return summary;
  })();
  return done;
}

// ── Dynamic ext-index management ───────────────────────────────────────────
// Plugins declare their ext-id indexes via PluginApi.registerExtIndex; the
// integration loader calls ensureExtIndexes(specs) after all plugins finish
// loading. CREATE INDEX IF NOT EXISTS is idempotent so this is safe to run
// on every server start.

const SAFE_IDENT = /^[a-z0-9_]+$/;

function sanitizeIdent(s: string): string {
  // Replace anything that isn't [a-z0-9_] with '_'. Both source ids (e.g.
  // 'ms-todo') and path keys go through this so the resulting index name
  // is always SQL-safe. Round-tripping ambiguity (two source ids collapsing
  // to the same sanitized form) is acceptable here — it would just mean
  // an extra IF NOT EXISTS no-op, not a security issue.
  return s.toLowerCase().replace(/[^a-z0-9_]/g, '_');
}

/**
 * Open SQLite indexes declared by plugins. Idempotent — uses
 * `CREATE INDEX IF NOT EXISTS` so calling this on every server start is fine.
 *
 * Index naming: `idx_tasks_ext_<sanitized_source>_<sanitized_path_key>`.
 * Each index is partial (`WHERE source = '<source>'`) so it stays tight to
 * just the rows owned by that plugin.
 *
 * The `json_extract` path comes straight from the plugin spec. We validate
 * it loosely (must start with `$.` or `$[`) at the PluginApi layer; SQLite
 * itself will reject malformed paths at index-create time, surfacing the
 * error before the plugin runs any queries.
 */
export function ensureExtIndexes(specs: Iterable<ExtIndexSpec>): void {
  const handle = getDb();
  if (!handle) {
    throw new Error('ensureExtIndexes: task-db is not open');
  }
  extIndexUniquenessGaps.length = 0;
  for (const spec of specs) {
    const safeSource = sanitizeIdent(spec.source);
    // Escape the SQL string literal for the WHERE clause. We can't
    // parameterize partial-index predicates in SQLite, so quote-doubling
    // is the only option. Single quotes are the only metachar we need to
    // worry about.
    const sourceLiteral = spec.source.replace(/'/g, "''");
    for (const [i, p] of spec.paths.entries()) {
      if (!SAFE_IDENT.test(p.key)) {
        throw new Error(`ensureExtIndexes: path key "${p.key}" must match /^[a-z0-9_]+$/`);
      }
      // paths[0] is the primary identity path — UNIQUE unless opted out.
      const wantUnique = p.unique ?? i === 0;
      const indexName = `idx_tasks_ext_${safeSource}_${p.key}`;
      // p.json was validated at registration time; we still wrap it as a
      // SQL string literal (json_extract accepts a string arg).
      const jsonLiteral = p.json.replace(/'/g, "''");
      const create = (unique: boolean): void => {
        handle.exec(
          `CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS "${indexName}" ` +
          `ON tasks(json_extract(ext, '${jsonLiteral}')) ` +
          `WHERE source = '${sourceLiteral}';`,
        );
      };

      if (!wantUnique) {
        create(false);
        continue;
      }

      // `CREATE UNIQUE INDEX IF NOT EXISTS` is a NO-OP when a non-unique index
      // of that name already exists (every DB created before this change has
      // one), so the old index has to go first. Dropping is safe: it is
      // recreated on the very next statement, inside the same open.
      if (indexExists(handle, indexName) && !indexIsUnique(handle, indexName)) {
        handle.exec(`DROP INDEX IF EXISTS "${indexName}";`);
      }
      try {
        create(true);
      } catch (err) {
        // A pre-existing duplicate blocks the constraint. Boot must NOT die over
        // it (a dark server is worse than an unenforced index), but the violation
        // list is itself the bug report: log every offending group loudly, fall
        // back to the plain index, and record the gap so /api/config can show it.
        const violations = listExtIdViolations(spec.source, p.json);
        log.task.error('ext-id UNIQUE index blocked by existing duplicates', {
          source: spec.source, path: p.json, indexName,
          groups: violations.length,
          error: err instanceof Error ? err.message : String(err),
        });
        for (const v of violations) {
          log.task.error('ext-id duplicate group (two local tasks own one remote id)', {
            source: spec.source, remoteId: v.remoteId, taskIds: v.taskIds,
          });
        }
        extIndexUniquenessGaps.push({
          source: spec.source, path: p.json, groups: violations.length,
        });
        create(false);
      }
    }
  }
}

/** Does an index of this name exist on the tasks table? */
function indexExists(handle: DatabaseType, indexName: string): boolean {
  const row = handle
    .prepare("SELECT 1 AS n FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(indexName) as { n: number } | undefined;
  return !!row;
}

/** Is the named index UNIQUE? (PRAGMA index_list exposes the flag directly.) */
function indexIsUnique(handle: DatabaseType, indexName: string): boolean {
  const rows = handle.pragma('index_list(tasks)') as Array<{ name: string; unique: number }>;
  return rows.some((r) => r.name === indexName && r.unique === 1);
}

/**
 * Sources whose primary ext-id index could NOT be opened UNIQUE because the
 * table already holds duplicates. Empty = the invariant is enforced by the DB
 * for every loaded sync plugin. Surfaced on GET /api/config so a degraded state
 * is visible instead of silent.
 */
const extIndexUniquenessGaps: Array<{ source: string; path: string; groups: number }> = [];

export function getExtIndexUniquenessGaps(): ReadonlyArray<{ source: string; path: string; groups: number }> {
  return extIndexUniquenessGaps;
}

/**
 * Every remote id under `jsonPath` that MORE THAN ONE task of `source` holds.
 * The query the UNIQUE index would reject, run explicitly so the failure can be
 * reported as data rather than as an opaque SQLITE_CONSTRAINT. Also the repair
 * script's health check (see scripts/repair-remote-id-duplicates.mjs).
 */
export function listExtIdViolations(
  source: string,
  jsonPath: string,
): Array<{ remoteId: string; taskIds: string[] }> {
  const handle = getDb();
  if (!handle) return [];
  const rows = handle
    .prepare(
      `SELECT json_extract(ext, ?) AS remote_id, group_concat(id) AS ids, COUNT(*) AS n
         FROM tasks
        WHERE source = ? AND json_extract(ext, ?) IS NOT NULL
        GROUP BY remote_id
        HAVING n > 1
        ORDER BY remote_id`,
    )
    .all(jsonPath, source, jsonPath) as Array<{ remote_id: string; ids: string; n: number }>;
  return rows.map((r) => ({ remoteId: r.remote_id, taskIds: (r.ids ?? '').split(',') }));
}

