/**
 * session-db.ts — SQLite foundation for the sessions store.
 *
 * Mirrors task-db.ts exactly in layout and semantics. Owns the singleton
 * SQLite connection (src/lib/sqlite.ts) for `sessions.sqlite`, schema initialization
 * (WAL + busy_timeout=5000 + NORMAL sync + wal_checkpoint(TRUNCATE) on open),
 * and the row↔SessionRecord (de)serialization helpers that the rest of the
 * sessions rewrite (session-tracker router, one-shot migration, bulk APIs)
 * builds on.
 *
 * Do NOT add business logic here. This file is the storage primitive only.
 * Liveness checks, triage filtering, status-history ring-buffer trimming, and
 * all other session semantics stay in session-tracker.ts on top of these
 * helpers.
 */

import Database, { type Database as DatabaseType, walStartingOver } from '../lib/sqlite.js';
import { keepMasked } from './credential-originals.js';
import fs from 'node:fs';
import path from 'node:path';
import { AsyncLocalStorage } from 'node:async_hooks';
import { WALNUT_HOME } from '../constants.js';
import { log } from '../logging/index.js';
import { guardCopyHandle, openApplyConnection } from '../replica/copy-guard.js';
import { isHostReplica } from './server-role.js';
import { mergeLeaderCopy, rowOwnedHere } from './sessions/session-row-owner.js';
import { claimStart, isClaimed, releaseClaim } from './sessions/starting-claims.js';
import { prepared } from '../lib/sqlite-prepared.js';
import { fileWipedInTest, reopenIfWiped } from '../lib/sqlite-wiped.js';
import { ensureLateIndexes, hasIndex, type LateIndex } from '../lib/sqlite-late-index.js';
import { keptReader, readFallback, readOffThread, ReaderClosedError, type KeptReader, type ReadQuery } from '../lib/sqlite-read-worker.js';
import { OVERVIEW_HOST_LATE_INDEX } from './sessions/host-overviews.js';
import { lateIndexReport } from './late-index-report.js';
import type { SessionPromptRef, SessionRecord } from './types.js';
import {
  BLANK_CHARS_SQL, HAS_PROMPT_TEXT, PROMPT_KEYS, SPLIT_PROMPT_ROW, STRIP_PROMPT_ROW, forgetPromptHashes, promptChangesOf, promptRefOf, promptSha256, promptsOf, standingRef, textRefsColumnOf,
  textRefsOf, withPromptStubs, withPromptTexts, type PromptChanges, type PromptKey, type SessionPrompts,
} from './session-prompts.js';
import { callerSite, enterCallLabel, leaveCallLabel, lookForHolders } from './blocking-calls.js';
import { copyCallerCounter } from './observability/memory-ledger.js';
import { LEAD_MIN_BYTES, paddedPayload, type StoredPayload } from './session-payload-layout.js';
import { textSerial, varintBytes } from '../lib/sqlite-row-pad.js';
import { noteStoreOpenFailure } from '../lib/store-open-failures.js';
import { walLeftAtOpen } from './sqlite-wal-checkpoint.js';
import { shareToldTexts } from './told-texts.js';

/** SQLite file path. Sits next to the legacy sessions.json in WALNUT_HOME. */
export const SESSION_DB_PATH = path.join(WALNUT_HOME, 'sessions.sqlite');

/** How long a write waits for another connection's write lock in all (ms): the shared connection's busy_timeout. */
const BUSY_TIMEOUT_MS = 5_000;

/**
 * Columns that map directly onto a `SessionRecord` field.
 *
 * The SessionRecord `claudeSessionId` (camelCase) is stored as
 * `claude_session_id` (snake) and serves as PRIMARY KEY — same aliasing
 * pattern as `_syncedAt` / `_synced_at` in task-db.ts.
 *
 * Keep this list in sync with the schema below and the SessionRecord type in
 * types.ts. Any SessionRecord key not in this set is packed into `payload` on
 * write and merged back onto the record on read — that's the future-proof
 * fallback; we only add a dedicated column when we want to query or index
 * on that field.
 *
 * Not persisted here (by design):
 *   - `hostname`: resolved at runtime from config.hosts for display tooltips
 *   - `pendingPermission`, `status_history`: structured objects → payload
 */
const EXPLICIT_SESSION_COLUMNS = [
  'claude_session_id',
  'task_id',
  'project',
  'process_status',
  'mode',
  'provider',
  'type',
  'activity',
  'last_status_change',
  'started_at',
  'last_active_at',
  'message_count',
  'cwd',
  'host',
  'title',
  'description',
  'pid',
  'output_file',
  'plan_file',
  'plan_completed',
  'from_plan_session_id',
  'forked_from_session_id',
  'human_note',
  'model',
  'cli_model',
  'archived',
  'archive_reason',
  'plan_content',
  'error_message',
  'status_reason',
  'status_changed_by',
  'status_revision',
  'status_updated_at',
] as const;

/**
 * camelCase SessionRecord key ↔ snake_case column name. Used by both
 * `sessionToRow` and `rowToSession` so the mapping lives in exactly one place.
 *
 * Any SessionRecord key NOT in this map (and not `hostname`, which we never
 * persist) spills into `payload`. Any new scalar field added to SessionRecord
 * falls through to payload by default — add an entry here + a column below
 * only when we need to query/index on it.
 */
const FIELD_TO_COLUMN: Record<string, string> = {
  claudeSessionId: 'claude_session_id',
  taskId: 'task_id',
  project: 'project',
  process_status: 'process_status',
  mode: 'mode',
  provider: 'provider',
  type: 'type',
  activity: 'activity',
  last_status_change: 'last_status_change',
  startedAt: 'started_at',
  lastActiveAt: 'last_active_at',
  messageCount: 'message_count',
  cwd: 'cwd',
  host: 'host',
  title: 'title',
  description: 'description',
  pid: 'pid',
  outputFile: 'output_file',
  planFile: 'plan_file',
  planCompleted: 'plan_completed',
  fromPlanSessionId: 'from_plan_session_id',
  forkedFromSessionId: 'forked_from_session_id',
  human_note: 'human_note',
  model: 'model',
  cliModel: 'cli_model',
  archived: 'archived',
  archive_reason: 'archive_reason',
  planContent: 'plan_content',
  errorMessage: 'error_message',
  status_reason: 'status_reason',
  status_changed_by: 'status_changed_by',
  statusRevision: 'status_revision',
  statusUpdatedAt: 'status_updated_at',
};

const COLUMN_TO_FIELD: Record<string, string> = Object.fromEntries(
  Object.entries(FIELD_TO_COLUMN).map(([k, v]) => [v, k]),
);

/** Boolean columns — stored as INTEGER 0/1 in SQLite. */
const BOOLEAN_COLUMNS = new Set<string>(['plan_completed', 'archived']);

/** Explicit SessionRecord keys covered by a dedicated column. Built from FIELD_TO_COLUMN. */
const EXPLICIT_SESSION_KEYS = new Set<string>(Object.keys(FIELD_TO_COLUMN));

/**
 * Runtime-only keys that MUST NOT be persisted. `hostname` is resolved from
 * config.hosts on each read in session-tracker; persisting it would just bake
 * in a stale display name.
 */
const NON_PERSISTED_KEYS = new Set<string>(['hostname']);

// ── Singleton ──────────────────────────────────────────────────────────────
let db: DatabaseType | null = null;
let initAttempted = false;
// Rethrown on every call after a failed open — see task-db.ts for rationale
// (silent null degrades every caller to an uninformative "null.prepare").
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
 * Pragmas mirror task-db.ts and usage/tracker.ts:
 *   - journal_mode=WAL          → readers don't block the single writer.
 *   - busy_timeout=5000         → retry for 5s on writer contention.
 *   - synchronous=NORMAL        → fsync only at checkpoint time. Session
 *                                 metadata is re-derivable from the JSONL
 *                                 stream + live processes on crash, so the
 *                                 tiny durability reduction is fine.
 *   - foreign_keys=ON           → future-proof for child tables.
 *
 * Also runs `wal_checkpoint(TRUNCATE)` on open to stop the WAL growing
 * unboundedly between restarts (same problem tasks.sqlite-wal hit at 80 MB).
 */
export function getDb(): DatabaseType | null {
  if (db) {
    const live = reopenIfWiped(SESSION_DB_PATH, db, openShared, closeShared);
    if (live !== db) {
      // A wipe is a close for every write called before it (sessionStoreEpoch), counted once per handle.
      if (wipeCounted !== db) closes += 1;
      wipeCounted = null;
      db = live;
      generation += 1;
    }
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
    log.session.error('session-db open failed', { path: SESSION_DB_PATH, err: String(err) });
    noteStoreOpenFailure('sessions', SESSION_DB_PATH, err);
    throw err;
  }
}

// ── Which rows of the sessions table this connection changed ────────────────
//
// The session store's write lock patches the rows a section changed into its cached snapshot
// (session-tracker.ts withWriteLock). It used to compare SQLite's count of changed session rows
// with the distinct ids the section's helpers named, so a section that wrote one row twice (a host
// channel batch with two changes of one session) read as a change nobody named and dropped the
// whole snapshot: about 50 full scans of 7.7k rows in the first 10 minutes after a start
// (2026-11-25). Before that it counted every table of the file (1,314 scans in 21 minutes,
// 2026-11-23). Now temp triggers record the id of every row this connection inserts, updates or
// deletes, and the lock patches exactly those: a writer that names nothing (a bulk UPDATE) is
// patched too, and a rolled-back write leaves no id behind (the temp table is in the transaction).
// Another connection's commit is the data_version check's. A trigger body never meets a conflict
// (NOT EXISTS, not OR IGNORE: the outer statement's conflict policy would override a trigger's own),
// and names its table unqualified: SQLite before 3.53 (the macOS system library,
// WALNUT_SQLITE_LIBRARY=system) refuses `temp.` there, and the store would not open.
const recordingHandles = new WeakSet<DatabaseType>();

function recordChangedSessionRows(handle: DatabaseType): void {
  // A rowid table's TEXT PRIMARY KEY may hold NULL, the recorder's key may not: a row with no id
  // is no row of the snapshot (rowToSession keys by it), so it is not recorded, and its write never fails.
  const note = (id: string) => `INSERT INTO session_rows_changed (sid) SELECT ${id} WHERE ${id} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM session_rows_changed WHERE sid = ${id});`;
  handle.exec(`
    CREATE TEMP TABLE IF NOT EXISTS session_rows_changed (sid TEXT PRIMARY KEY) WITHOUT ROWID;
    CREATE TEMP TRIGGER IF NOT EXISTS session_rows_changed_insert AFTER INSERT ON main.sessions WHEN NEW.claude_session_id IS NOT NULL BEGIN ${note('NEW.claude_session_id')} END;
    CREATE TEMP TRIGGER IF NOT EXISTS session_rows_changed_update AFTER UPDATE ON main.sessions WHEN OLD.claude_session_id IS NOT NULL OR NEW.claude_session_id IS NOT NULL BEGIN ${note('OLD.claude_session_id')} ${note('NEW.claude_session_id')} END;
    CREATE TEMP TRIGGER IF NOT EXISTS session_rows_changed_delete AFTER DELETE ON main.sessions WHEN OLD.claude_session_id IS NOT NULL BEGIN ${note('OLD.claude_session_id')} END;
  `);
  recordingHandles.add(handle);
}

/**
 * The ids of the session rows `handle` changed since the last call, forgotten as they are read; null
 * when it does not record them (a host replica's read-only shared handle) or the record cannot be
 * read (its temp table gone): the caller then drops what it cannot trust, never fails.
 * Call it outside a transaction: inside one, its rows are not stored yet.
 */
export function takeChangedSessionRows(handle: DatabaseType): string[] | null {
  if (!recordingHandles.has(handle)) return null;
  try {
    const ids = prepared(handle, 'SELECT sid FROM temp.session_rows_changed', 'pluck').all() as string[];
    if (ids.length > 0) prepared(handle, 'DELETE FROM temp.session_rows_changed').run();
    return ids;
  } catch (err) {
    log.session.warn('session-db: the changed-rows record could not be read', { err: String(err) });
    return null;
  }
}

/** Open and initialize the shared handle (getDb, and a test's reopen after a wipe). */
function openShared(): DatabaseType {
  fs.mkdirSync(path.dirname(SESSION_DB_PATH), { recursive: true });
  const handle = new Database(SESSION_DB_PATH);
  try {
    handle.pragma('journal_mode = WAL');
    handle.pragma('busy_timeout = 5000');
    // See task-db.ts for the wal_autocheckpoint rationale — on-stop/on-compact
    // hook child processes hold their own handles and never hit the explicit
    // wal_checkpoint below.
    handle.pragma('wal_autocheckpoint = 1000');
    handle.pragma('synchronous = NORMAL');
    handle.pragma('foreign_keys = ON');

    initSessionSchema(handle, SESSION_DB_PATH);
    // A host replica's file is the Mac's rows, kept by the follower apply
    // connection (sessions kind, replication/kinds/sessions.ts): its own data
    // fixes and WAL truncation would change the copy behind its hashes, so it
    // adds missing columns only (task-db.ts does the same).
    const copy = isHostReplica();
    ensureSessionStatusColumns(handle, undefined, { backfill: !copy });
    // After the column it names (an older file gets it just above).
    // Host learning reads the overview index on the leader's own store only; a copy never does.
    if (!copy) ensureLateIndexes(handle, [TEXT_ROWS_LATE_INDEX, STATUS_BACKFILL_LATE_INDEX, OVERVIEW_HOST_LATE_INDEX], { report: lateIndexReport(SESSION_DB_PATH) });

    // Truncate the WAL on open (see task-db.ts:128 — same rationale).
    let checkpoint: unknown = null;
    if (!copy && !walLeftAtOpen(SESSION_DB_PATH)) {
      try {
        checkpoint = handle.pragma('wal_checkpoint(TRUNCATE)');
      } catch (err) {
        log.session.warn('session-db: WAL checkpoint on open failed', { err: String(err) });
      }
    }

    if (!copy) recordChangedSessionRows(handle);
    // A host replica's copy reads only; its one writer is the apply connection (replica/copy-guard.ts).
    guardCopyHandle(handle, 'sessions');
    log.session.info('session-db opened', { path: SESSION_DB_PATH });
    log.session.info('session-db: WAL checkpoint on open', { result: checkpoint });
    return handle;
  } catch (err) {
    try { handle.close(); } catch { /* the open failed anyway */ }
    throw err;
  }
}

/** Close a shared handle a test's wipe replaced, with the apply connection on its file. */
function closeShared(old: DatabaseType): void {
  forgetOwnRowGuard();
  if (applyHandle) {
    try { applyHandle.close(); } catch { /* replaced anyway */ }
    applyHandle = null;
  }
  old.close();
}

/**
 * The follower apply connection of this store on a host replica (replica/copy-guard.ts): the one
 * connection of this process that writes the file there. The copy's applies and a host's own rows
 * (ownRowWriter) both go through it, and it records the rows it changes, so the store's snapshot
 * (session-tracker.ts) patches them in and judges its version by this connection's data_version:
 * only a commit from outside the process moves that.
 *
 * Why one: with the shared handle read only and two writers beside it, every write of the
 * process was a foreign commit to the snapshot, and the next reader scanned every row again. On
 * clouddev (2026-12-13) each own session's status write and each copy apply did that: 8,300 rows,
 * 243 ms of SQL and 123 ms of decode warm, 400 s of its loop in 15 hours.
 */
export function openCopyApplyConnection(): DatabaseType {
  getDb();
  const handle = openApplyConnection(SESSION_DB_PATH, 'sessions');
  try {
    // A REPLACE deletes the row it replaces: the delete triggers (own rows, changed rows) see it too.
    handle.pragma('recursive_triggers = ON');
    // A row each while a copy write runs (copyWrite): the own-row guard stands aside for it.
    handle.exec('CREATE TEMP TABLE IF NOT EXISTS copy_write_open (k INTEGER NOT NULL)');
    recordChangedSessionRows(handle);
  } catch (err) {
    try { handle.close(); } catch { /* the open failed anyway */ }
    throw err;
  }
  applyGeneration += 1;
  return handle;
}

let applyHandle: DatabaseType | null = null;
/** Bumped on every open of the apply connection: its data_version count starts again. */
let applyGeneration = 0;

/** The apply connection of a host replica, opened on first use. */
function copyWriter(): DatabaseType {
  return applyHandle ??= openCopyApplyConnection();
}

/** Copy writes running now (copyWrite, nested ones counted): putSessionRow compares their rows as stored. */
let copyWriteDepth = 0;

/**
 * Run `fn` inside the caller's transaction on the apply connection as the copy's writer: the
 * own-row guard (ownRowWriter's triggers) stands aside for its writes only. The mark is a row of a
 * TEMP table written inside the transaction, so a rollback takes it away too; each write takes
 * away only its own row, so a nested one leaves the outer one's mark.
 */
function copyWrite<T>(handle: DatabaseType, fn: () => T): T {
  const mark = Number(prepared(handle, 'INSERT INTO temp.copy_write_open (k) VALUES (1)').run().lastInsertRowid);
  copyWriteDepth += 1;
  try {
    return fn();
  } finally {
    copyWriteDepth -= 1;
    prepared(handle, 'DELETE FROM temp.copy_write_open WHERE rowid = ?').run(mark);
  }
}

/**
 * copyWrite in an IMMEDIATE transaction of its own (a savepoint inside an open one). Its BEGIN
 * IMMEDIATE waits for a held write lock inside SQLite (busy_timeout, the loop thread blocked).
 * The copy's rounds take the lock with the loop free instead (applySessionCopyInSlices,
 * copyWriteWhenFree); three callers still come here, known and left so: claimStartingRow,
 * handOwnRowBack and the stale-disown cleanup (ownRowsTheLeaderDisowns). Each is a write of one
 * row behind a synchronous API (a start's claim, a row given back, a sweep's drop), rare, and an
 * await there would change what its callers can rely on when it returns. (applySessionCopy, the
 * one-transaction write, comes here too; only tests call it.)
 */
function asCopyWriter<T>(handle: DatabaseType, fn: () => T): T {
  return handle.transaction(() => copyWrite(handle, fn)).immediate();
}

/** Tests: run `fn` as a copy write on a host replica's apply connection (a nested copy write, a read inside one). */
export function _asCopyWriterForTesting<T>(fn: (handle: DatabaseType) => T): T {
  const handle = copyWriter();
  return asCopyWriter(handle, () => fn(handle));
}

/**
 * The connection the store's snapshot is judged by (session-tracker.ts): the one that writes
 * the file in this process and records the rows it changes. A host replica's apply connection;
 * anywhere else the shared handle. Null when the store is not open.
 */
export function sessionSnapshotHandle(): DatabaseType | null {
  const shared = getDb();
  if (!shared) return null;
  return isHostReplica() ? copyWriter() : shared;
}

/**
 * The version a snapshot of the store is trusted at: which opens of its connections, and the
 * snapshot connection's `PRAGMA data_version`, which moves only when another connection commits.
 */
export function sessionSnapshotVersion(): string {
  const handle = sessionSnapshotHandle();
  if (!handle) return 'closed';
  return `${generation}:${handle === db ? 0 : applyGeneration}:${handle.pragma('data_version', { simple: true }) as number}`;
}

/**
 * The ids this store holds (the sessions copy's local keys). `exceptHost`: leave out the
 * sessions that run on that host (a host replica's own, which its purge keeps).
 */
export function sessionIdsInStore(opts: { exceptHost?: string } = {}): string[] {
  const handle = getDb();
  if (!handle) return [];
  if (opts.exceptHost) {
    return handle.prepare('SELECT claude_session_id FROM sessions WHERE host IS NULL OR host != ?').pluck().all(opts.exceptHost) as string[];
  }
  return handle.prepare('SELECT claude_session_id FROM sessions').pluck().all() as string[];
}

/**
 * The ids of the rows host `hostKey` runs and judges itself (sessions/session-row-owner.ts
 * judgedByHost, rowOwnedHere on that host): host `hostKey`, `judge: 'host'` (kept in the payload),
 * found in SQL without reading a row whole. `handle`: a transaction's own connection.
 *
 * Answered by the judged rows' own index (JUDGED_HOST_LATE_INDEX): its few hundred entries and their
 * rows' cells, no payload (0.5 ms on that store). A file whose index is not built yet (the first
 * minutes after an upgrade, a build that failed) is read by the statement before it, whose `instr`
 * passes over payloads with no judge mark: on clouddev's store 4,981 rows and 37.6 MB for 872 ids,
 * 72 ms of CPU warm and 3.2 s cold, on every round of the sessions copy (about twice a minute),
 * 450 s of its loop in 15 hours (2026-12-13).
 */
export function ownSessionIdsInStore(hostKey: string, handle: DatabaseType | null = getDb()): string[] {
  if (!handle || !hostKey) return [];
  // Not a tail call: the loop budget's ledger names this function as the statement's caller.
  const ids = prepared(handle, ownSessionIdsSql(hasIndex(handle, JUDGED_HOST_INDEX)), 'pluck').all(hostKey) as string[];
  return ids;
}

/** The statement ownSessionIdsInStore runs, with the judged rows' index on the file or without it. */
export function ownSessionIdsSql(indexed: boolean): string {
  return indexed
    ? `SELECT claude_session_id FROM sessions WHERE host = ? AND ${JUDGED_ROW}`
    : `SELECT claude_session_id FROM sessions WHERE host = ? AND instr(payload, '"judge"') > 0 AND ${JUDGED_ROW}`;
}

/**
 * Whether the row at `r` (a table alias, or '' for the row itself) is judged by its host: its
 * payload says `judge: 'host'`. The one SQL definition of it, for the judged rows' index, the
 * queries the planner answers from that index (the same term, as written here), the own-row
 * guard's triggers, the copy's owner check and the judge lookup (sessionJudgeInStore). One term,
 * 0 or 1, so a malformed or NULL payload never reaches json_extract whatever order SQLite takes
 * the terms in.
 */
export function judgedRowSql(r = ''): string {
  const p = r ? `${r}.payload` : 'payload';
  return `coalesce(CASE WHEN json_valid(${p}) THEN json_extract(${p}, '$.judge') END = 'host', 0)`;
}
const JUDGED_ROW = judgedRowSql();
export const JUDGED_HOST_INDEX = 'sessions_judged_host';
/**
 * The judged rows by host (added 2026-12-13): a few hundred entries, built after the open on every
 * handle of a sessions file, a host replica's copy too (it changes no row). An older build keeps it
 * up to date on its own writes and never reads it.
 */
const JUDGED_HOST_LATE_INDEX: LateIndex = {
  name: JUDGED_HOST_INDEX,
  table: 'sessions',
  sql: `CREATE INDEX IF NOT EXISTS ${JUDGED_HOST_INDEX} ON sessions(host, claude_session_id) WHERE ${JUDGED_ROW}`,
  warm: 'SELECT max(length(payload)) FROM sessions NOT INDEXED',
};

/**
 * The session channel's position for one host (core/session-channel/channel.ts): the fact log
 * and the last record of it this leader applied. Written only by session-tracker's
 * applyHostChannelBatch, in the same transaction as the records' rows, so the position and the
 * rows it stands for never part. It lives in sessions.sqlite: it moves with the leader's data.
 */
export function loadChannelCursor(hostId: string): { logId: string; seq: number } | null {
  const handle = getDb();
  if (!handle || !hostId) return null;
  const row = handle.prepare('SELECT log_id, seq FROM session_channel_cursor WHERE host_id = ?').get(hostId) as { log_id: string; seq: number } | undefined;
  return row ? { logId: row.log_id, seq: Number(row.seq) || 0 } : null;
}

/** Inside the caller's write transaction: the host's stored position (applyHostChannelBatch reads it there). */
export function readChannelCursor(handle: DatabaseType, hostId: string): { logId: string; seq: number } | null {
  const row = prepared(handle, 'SELECT log_id, seq FROM session_channel_cursor WHERE host_id = ?').get(hostId) as { log_id: string; seq: number } | undefined;
  return row ? { logId: row.log_id, seq: Number(row.seq) || 0 } : null;
}

/**
 * Inside the caller's write transaction: keep `cursor` as the host's position. Its row is changed
 * where it is: a REPLACE deletes the row and inserts it again, which writes the table's page and
 * the primary key's (2026-12-10, the live server: about 110 of these a minute, two pages each, 41%
 * of the frames of the sessions database's WAL).
 */
export function writeChannelCursor(handle: DatabaseType, hostId: string, cursor: { logId: string; seq: number }): void {
  const moved = prepared(handle, 'UPDATE session_channel_cursor SET log_id = ?, seq = ? WHERE host_id = ?').run(cursor.logId, cursor.seq, hostId);
  if (Number(moved.changes ?? 0) > 0) return;
  prepared(handle, 'INSERT OR REPLACE INTO session_channel_cursor (host_id, log_id, seq) VALUES (?, ?, ?)').run(hostId, cursor.logId, cursor.seq);
}

/** Has any host's channel ever applied here? False: no row of this store is a host's (judge-of.ts's fast path). */
export function anyChannelCursor(): boolean {
  const handle = getDb();
  if (!handle) return false;
  return handle.prepare('SELECT 1 FROM session_channel_cursor LIMIT 1').pluck().get() !== undefined;
}

/**
 * Who judges one session, without decoding its record: its host column and whether its payload
 * says `judge: 'host'` (judgedRowSql, after a substring test for the key, so only a payload that
 * names a judge is parsed). Null: no such row.
 */
export function sessionJudgeInStore(claudeSessionId: string, handle: DatabaseType | null = getDb()): { host: string | null; judgedByHost: boolean } | null {
  if (!handle) return null;
  const row = prepared(handle,
    `SELECT host, CASE WHEN instr(coalesce(payload, ''), '"judge"') > 0 THEN ${JUDGED_ROW} ELSE 0 END AS judged FROM sessions WHERE claude_session_id = ?`,
  ).get(claudeSessionId) as { host: string | null; judged: number } | undefined;
  return row ? { host: row.host, judgedByHost: row.judged === 1 } : null;
}

/**
 * A session's task and engine, and an ACP session's runtime id, without decoding its whole record
 * (a host-judged session's proxy; the runtime probe of a hand-over, host-handover.ts cliOnHost).
 */
export function sessionTaskAndEngineInStore(claudeSessionId: string): { taskId: string | null; engine: string | null; acpRuntimeId: string | null } | null {
  const handle = getDb();
  if (!handle) return null;
  const row = handle.prepare(
    `SELECT task_id, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.engine') END AS engine, CASE WHEN json_valid(payload) THEN json_extract(payload, '$.acpRuntimeId') END AS runtime FROM sessions WHERE claude_session_id = ?`,
  ).get(claudeSessionId) as { task_id: string | null; engine: string | null; runtime: unknown } | undefined;
  return row ? { taskId: row.task_id, engine: row.engine, acpRuntimeId: typeof row.runtime === 'string' && row.runtime ? row.runtime : null } : null;
}

/**
 * Every host-judged ACP session's runtime id (judge-of.ts seedHostJudgedRuntimes, once at the leader
 * side's boot): only rows with a host, whose payload says `judge: 'host'` and names a runtime, are parsed.
 */
export async function hostJudgedRuntimesInStore(): Promise<Array<{ sid: string; host: string; runtimeId: string }>> {
  // Every row with a host has its payload read: off the loop (readSessionRowsOffLoop). Through the
  // judged rows' index it would still read the payloads of every judged row (clouddev's copy, cold:
  // 913 rows, 37.6 MB, 4.8 s), so no read of it fits the loop.
  const rows = await readSessionRowsOffLoop(
    `SELECT claude_session_id AS sid, host, json_extract(payload, '$.acpRuntimeId') AS runtimeId FROM sessions
      WHERE host IS NOT NULL AND host <> '' AND instr(coalesce(payload, ''), '"judge":"host"') > 0
        AND instr(payload, '"acpRuntimeId"') > 0 AND json_valid(payload)`,
  ) as Array<{ sid: string; host: string; runtimeId: unknown }>;
  return rows.filter((r): r is { sid: string; host: string; runtimeId: string } => typeof r.runtimeId === 'string' && r.runtimeId !== '');
}

/** Every session id and ACP runtime id in the store, without decoding records (the ephemeral session gate's copied set). */
export function sessionIdentitiesInStore(): string[] {
  const handle = getDb();
  if (!handle) throw new Error('sessions store unavailable');
  return handle.prepare(
    `SELECT claude_session_id FROM sessions UNION
     SELECT json_extract(payload, '$.acpRuntimeId') FROM sessions WHERE instr(payload, '"acpRuntimeId"') > 0 AND json_valid(payload)`,
  ).pluck().all().filter((id): id is string => typeof id === 'string' && id !== '');
}

/**
 * Own rows this host removed (a rename's old id, a drop). The leader's copy may still name one as
 * this host's until it applies the channel's record of it: such a row is never stored again
 * (applySessionCopy). A seed the leader hands this host for a start (its row marked this host's
 * before the host ever had it) is not among them and comes down as usual. A host that runs its
 * sessions keeps the list on disk next to its fact log (session-channel/gone-rows.ts, installed by
 * host-boot.ts); without one (tests) it is kept in memory for an hour.
 */
const ownRowsGone = new Map<string, number>()
const OWN_GONE_TTL_MS = 60 * 60_000
const OWN_GONE_MAX = 5_000
let ownGoneStore: { note(sid: string): void; has(sid: string): boolean } | null = null

/** The persisted list of removed own rows (host-boot.ts), or null. */
export function setOwnRowsGoneStore(store: { note(sid: string): void; has(sid: string): boolean } | null): void {
  ownGoneStore = store
}

/** The host removed its own row `sid` (port onRename / onDrop, session-channel/host-boot.ts). */
export function noteOwnRowGone(sid: string, now = Date.now()): void {
  if (!sid) return
  if (ownGoneStore) { ownGoneStore.note(sid); return }
  ownRowsGone.delete(sid)
  if (ownRowsGone.size >= OWN_GONE_MAX) ownRowsGone.delete(ownRowsGone.keys().next().value!)
  ownRowsGone.set(sid, now)
}

function ownRowGoneLately(sid: string, now = Date.now()): boolean {
  if (ownGoneStore) return ownGoneStore.has(sid)
  const at = ownRowsGone.get(sid)
  if (at === undefined) return false
  if (now - at > OWN_GONE_TTL_MS) { ownRowsGone.delete(sid); return false }
  return true
}

/** What one copy write did: own rows it kept, rows it skipped, and leader versions it kept as disowns. */
interface CopyApplied { keptOwn: number; skippedOwn: number; disowned: number }
type CopyChange = { rows?: readonly SessionRecord[]; removeIds?: readonly string[]; ownHost?: string };

/**
 * The sessions copy's write (replication/kinds/sessions.ts): removed ids out, then rows in as they
 * came (putSessionRow: every column of a new row, the columns that differ of a stored one), one
 * transaction. On a host replica it runs on the apply connection, the one writer of the file in
 * this process (copyWriter), as a copy write (copyWrite); the store's snapshot patches the rows it
 * records. Off a host replica (tests) it uses the shared handle. The copy's rounds write through
 * applySessionCopyInSlices.
 */
export function applySessionCopy(change: CopyChange): { keptOwn: number; skippedOwn: number } {
  const shared = getDb();
  if (!shared) throw new Error('session-db: applySessionCopy() called before database was successfully opened');
  const handle = isHostReplica() ? copyWriter() : shared;
  const r = handle === shared ? handle.transaction(() => applyCopyIn(handle, change)).immediate() : asCopyWriter(handle, () => applyCopyIn(handle, change));
  return settledCopy(r);
}

function settledCopy(r: CopyApplied): { keptOwn: number; skippedOwn: number } {
  if (r.disowned > 0) try { disownNotice?.(); } catch { /* the sweep runs on its own clock too */ }
  return { keptOwn: r.keptOwn, skippedOwn: r.skippedOwn };
}

/** The copy write itself, inside the caller's transaction on `handle`. */
function applyCopyIn(handle: DatabaseType, change: CopyChange): CopyApplied {
  const del = handle.prepare('DELETE FROM sessions WHERE claude_session_id = ?');
  const get = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?');
  // This host's own rows (judged here, sessions/session-row-owner.ts): never removed by the copy,
  // and only their leader fields take the leader's values. Read and written in one write
  // transaction, so a write of this host's own between the read and the write cannot be lost.
  const own = (change.ownHost ?? '').trim();
  const ownRow = (id: string): SessionRecord | null => {
    if (!own) return null;
    // Its host column and judge mark first, by the one SQL definition (judgedRowSql), parsed in
    // SQLite: most rows of a put are the leader's, and only an own row is decoded.
    // A CASE, not AND: a result column does not stop at a false host, and the payload of every
    // row of the put would be parsed.
    if (prepared(handle, `SELECT CASE WHEN host = ? THEN ${JUDGED_ROW} ELSE 0 END FROM sessions WHERE claude_session_id = ?`, 'pluck').get(own, id) !== 1) return null;
    const raw = get.get(id) as Record<string, any> | undefined;
    if (!raw) return null;
    const rec = decodeSessionRow(raw);
    return rowOwnedHere(rec, own) ? rec : null;
  };
  let keptOwn = 0;
  let skippedOwn = 0;
  let disowned = 0;
  for (const id of change.removeIds ?? []) {
    if (ownRow(id)) { keptOwn++; continue; }
    deleteSessionPrompts(handle, id);
    del.run(id);
    forgetLeaderDisown(handle, id);
  }
  for (const r of change.rows ?? []) {
    const sid = r.claudeSessionId;
    const mine = ownRow(sid);
    // A row the leader holds as this host's own that this host removed (it renamed or dropped
    // it, and the leader has not applied that yet): never stored again, or it would read as an
    // own row and come back to the leader as a session born again.
    if (!mine && own && rowOwnedHere(r, own) && ownRowGoneLately(sid)) { skippedOwn++; continue; }
    // A session a start handed this host (starting-claims.ts): any copy of its row, even one from
    // before the leader marked it this host's, comes down as this host's, so the own-row writer
    // takes the session's first writes whatever order the copy and the start arrive in.
    const claimed = !mine && own && isClaimed(sid) && claimable(r, own);
    // Only a claim (a start or a resume this host took) or this host's own writer makes a row its
    // own: a copy that names the row this host's before either (a hand-over whose answer is still
    // out, the host never got it) stays the leader's copy here, so no send is taken for it and no
    // CLI of it resumed without the claim's checks.
    // A copy never carries a prompt (replication drops them): an own row keeps the ones it has.
    putSessionRow(handle, mine ? mergeLeaderCopy(mine, r) : claimed ? claimedCopy(r, own) : own && rowOwnedHere(r, own) ? { ...r, judge: undefined } : r);
    // The row is this host's here while the leader's version says it is not: kept, so the host
    // can give the row back to it once no session of this host holds it (stranded-own-rows.ts).
    if ((mine || claimed) && !rowOwnedHere(r, own)) { noteLeaderDisown(handle, r); disowned++; }
    else forgetLeaderDisown(handle, sid);
  }
  return { keptOwn, skippedOwn, disowned };
}

/** Rows of a copy put one transaction of the sliced apply takes, and removed ids. */
export const COPY_SLICE_ROWS = 8;
export const COPY_SLICE_REMOVES = 25;

/**
 * applySessionCopy in slices, the loop free between them: one transaction of up to
 * COPY_SLICE_ROWS rows (or COPY_SLICE_REMOVES removed ids) at a time. A put is up to 256 KB of
 * rows; each row is read (its own-row check) and written with its prompt state, so a whole put in
 * one transaction held a host's loop 10 to 40 ms on clouddev's rows (2026-12-13), more under load.
 *
 * - Each slice takes the write lock as the leader's sections do (whenFree): tried at once, else
 *   waited for with the loop free, never inside SQLite's busy wait on the loop thread.
 * - Each slice checks every row's owner in its own transaction (`ownHost`): a start that claims a
 *   row between two slices keeps it.
 * - The rows go in first, then the removed ids: a rename (its old id removed, its new row put)
 *   never leaves a reader between two slices with neither id. An id both removed and put is
 *   removed in its row's slice, just before the row, as one transaction does it.
 * - The rows are separate sessions, and the copy's bookkeeping (its hashes) follows only once every
 *   slice is in: a reader between two slices sees some rows of the put new and some not yet, as it
 *   would between two puts, and a stop between slices leaves rows the next round sends again.
 */
export async function applySessionCopyInSlices(change: CopyChange): Promise<{ keptOwn: number; skippedOwn: number }> {
  const rows = change.rows ?? [];
  const removed = new Set(change.removeIds ?? []);
  let keptOwn = 0;
  let skippedOwn = 0;
  let first = true;
  const step = async (part: { rows?: readonly SessionRecord[]; removeIds?: readonly string[] }): Promise<void> => {
    if (!first) await new Promise<void>((resolve) => setImmediate(resolve));
    first = false;
    const r = await copyWriteWhenFree({ ...part, ownHost: change.ownHost });
    keptOwn += r.keptOwn;
    skippedOwn += r.skippedOwn;
  };
  for (let i = 0; i < rows.length; i += COPY_SLICE_ROWS) {
    const slice = rows.slice(i, i + COPY_SLICE_ROWS);
    const again = slice.map((r) => r.claudeSessionId).filter((id) => removed.delete(id));
    await step({ rows: slice, ...(again.length > 0 ? { removeIds: again } : {}) });
  }
  const removeIds = [...removed];
  for (let i = 0; i < removeIds.length; i += COPY_SLICE_REMOVES) await step({ removeIds: removeIds.slice(i, i + COPY_SLICE_REMOVES) });
  return { keptOwn, skippedOwn };
}

/** One copy write, its write lock taken with the loop free (whenFree). */
async function copyWriteWhenFree(change: CopyChange): Promise<{ keptOwn: number; skippedOwn: number }> {
  const handleNow = (): DatabaseType => {
    const shared = openForWrite();
    return isHostReplica() ? copyWriter() : shared;
  };
  const run = (h: DatabaseType): CopyApplied => (h === db ? applyCopyIn(h, change) : copyWrite(h, () => applyCopyIn(h, change)));
  const pending = whenFree('session-db.copy-write', handleNow, run, sessionStoreEpoch());
  return settledCopy(pending instanceof Promise ? await pending : pending);
}

/** A copied row as this host's own (host = its key, judge 'host'): the leader's mark, before its copy says it. */
function claimedCopy(r: SessionRecord, hostKey: string): SessionRecord {
  return { ...r, host: hostKey, judge: 'host' };
}

/** A start may claim only a row of no host or of this one: the leader hands a seed only to its own host (handSeedToHost). */
function claimable(r: Pick<SessionRecord, 'host'>, hostKey: string): boolean {
  return !r.host || r.host === hostKey;
}

// ── The leader's version of an own row that says it is not this host's ──
//
// The host's copy merges the leader's copy of an own row (mergeLeaderCopy) and so loses what the
// leader says of the row's owner: a start that failed (takeSeedBack on the leader), a host that
// stopped between a start's claim and its answer, a claim of a row the leader never marked. Each
// leaves a row this host holds as its own while no session here runs it. The leader's latest
// version of such a row is kept here, on disk with the copy, until the row is the leader's again
// or the leader's copy names it this host's (stranded-own-rows.ts reads it).

let disownNotice: (() => void) | null = null;

/** Called after a copy kept a leader version that disowns an own row (host-boot.ts: the sweep runs soon). */
export function setLeaderDisownNotice(fn: (() => void) | null): void {
  disownNotice = fn;
}

function noteLeaderDisown(handle: DatabaseType, leader: SessionRecord): void {
  prepared(handle, 'INSERT OR REPLACE INTO session_leader_disowns (claude_session_id, row, at) VALUES (?, ?, ?)')
    .run(leader.claudeSessionId, JSON.stringify(leader), Date.now());
}

function forgetLeaderDisown(handle: DatabaseType, sid: string): void {
  prepared(handle, 'DELETE FROM session_leader_disowns WHERE claude_session_id = ?').run(sid);
}

/**
 * The own rows of this host whose leader version says they are not this host's: each with that
 * version (`leader`, and `key` to hand it back with). A kept version whose row is no longer this
 * host's own goes.
 */
export function ownRowsTheLeaderDisowns(): Array<{ row: SessionRecord; leader: SessionRecord; key: string; at: number }> {
  const hostKey = ownRowHostKey();
  if (!hostKey) return [];
  const handle = copyWriter();
  const kept = handle.prepare('SELECT claude_session_id AS sid, row, at FROM session_leader_disowns').all() as Array<{ sid: string; row: string; at: number }>;
  if (kept.length === 0) return [];
  const get = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?');
  const out: Array<{ row: SessionRecord; leader: SessionRecord; key: string; at: number }> = [];
  const stale: string[] = [];
  for (const k of kept) {
    const raw = get.get(k.sid) as Record<string, any> | undefined;
    const row = raw ? decodeSessionRow(raw) : null;
    let leader: SessionRecord | null = null;
    try { leader = JSON.parse(k.row) as SessionRecord; } catch { /* unreadable: dropped below */ }
    if (!row || !leader || !rowOwnedHere(row, hostKey) || rowOwnedHere(leader, hostKey)) { stale.push(k.sid); continue; }
    out.push({ row, leader, key: k.row, at: Number(k.at) || 0 });
  }
  if (stale.length > 0) asCopyWriter(handle, () => { for (const sid of stale) forgetLeaderDisown(handle, sid); });
  return out;
}

/**
 * Give an own row back to the leader: the leader's version `key` (ownRowsTheLeaderDisowns) becomes
 * the row, in one transaction that checks first that the row is still this host's own, that no
 * newer leader version came, and that no start claimed the session since. False: it did not.
 */
export function handOwnRowBack(sid: string, key: string): boolean {
  const hostKey = ownRowHostKey();
  if (!hostKey || !sid) return false;
  const handle = copyWriter();
  return asCopyWriter(handle, () => {
    if (isClaimed(sid)) return false;
    const now = handle.prepare('SELECT row FROM session_leader_disowns WHERE claude_session_id = ?').pluck().get(sid) as string | undefined;
    if (now !== key) return false;
    const raw = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(sid) as Record<string, any> | undefined;
    if (!raw || !rowOwnedHere(decodeSessionRow(raw), hostKey)) return false;
    // The leader's version: no prompt (a copy never holds one), so the row's own go with it.
    putSessionRow(handle, JSON.parse(key) as SessionRecord, { appliedAppendSystemPrompt: null, systemPrompt: null });
    forgetLeaderDisown(handle, sid);
    return true;
  });
}

/**
 * A start the leader handed this host names `sid` (session-channel/host-routes.ts): the session is
 * this host's from its first write. A copy of its row already here that is not this host's yet (an
 * older version of the leader's seed) becomes this host's now, on the copy's own connection, so the
 * own-row writer takes the runner's first write of it; a copy that comes later does the same
 * (applySessionCopy). The leader's version it adopted is kept (noteLeaderDisown), so a start that
 * ends without a session gives the row back as the leader has it now. A row of another host is
 * never claimed. Nothing to do off a host that runs its sessions. `leaderRow`: the leader's row a
 * resume gives, taken over a copy here that is not this host's own (its cwd, mode, model and last
 * stop resume it); a row this host owns keeps its own fields and takes only the leader's.
 */
export function claimStartingRow(sid: string, leaderRow?: SessionRecord): void {
  const key = ownRowHostKey();
  if (!key || !sid) return;
  const handle = copyWriter();
  asCopyWriter(handle, () => {
    const raw = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(sid) as Record<string, any> | undefined;
    // A resume names the leader's row (host-routes.ts resume), as the leader had it the moment it
    // handed it over: newer than any copy here (a copy round may not have brought its last stop yet,
    // and the runtime fences the resume with that stop's id).
    // A row this host owns already keeps every field of its own; only the leader's fields follow.
    const here = raw ? decodeSessionRow(raw) : null;
    const given = leaderRow?.claudeSessionId === sid ? { ...leaderRow, judge: undefined } : null;
    if (here && rowOwnedHere(here, key)) {
      claimStart(sid);
      if (given) putSessionRow(handle, mergeLeaderCopy(here, given));
      return;
    }
    const rec = given ?? here;
    if (rec && !claimable(rec, key)) {
      log.session.warn('host start: the row a start names is another host\'s; not claimed', { sessionId: sid, host: rec.host });
      return;
    }
    claimStart(sid);
    if (!rec || rowOwnedHere(rec, key)) return;
    // The leader's row a resume gives is whole (host-resume.ts): its prompts come down with it.
    putSessionRow(handle, claimedCopy(rec, key), rec === given ? promptChangesOf(given, { whole: true }) : {});
    // The leader's version as the leader holds it: a resume's row it marked this host's is no
    // disown (the stranded sweep must not hand it back); a copy from before its mark is one.
    if (leaderRow && given && rowOwnedHere(leaderRow, key)) forgetLeaderDisown(handle, sid);
    else noteLeaderDisown(handle, rec);
  });
}

/**
 * The start of `sid` ended without a session here: the claim goes. A row it made this host's goes
 * back to the leader's version through the sweep of rows the leader disowns (stranded-own-rows.ts),
 * which checks first that no session here holds it.
 */
export function releaseStartingRow(sid: string): void {
  releaseClaim(sid);
}

// ── The cloud companion's copy of the Mac's sessions (stage 2c of
// docs/plan/walnut-companion-unified-replica.md): its own file under the copy store,
// never the box's live registry, which holds the sessions the box runs itself. ──

let companionCopy: { path: string; handle: DatabaseType } | null = null;

function companionCopyHandle(dbPath: string): DatabaseType {
  if (companionCopy && companionCopy.path === dbPath) return companionCopy.handle;
  if (companionCopy) { try { companionCopy.handle.close(); } catch { /* reopened below */ } }
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const handle = new Database(dbPath);
  handle.pragma('journal_mode = WAL');
  handle.pragma('busy_timeout = 5000');
  handle.pragma('synchronous = NORMAL');
  initSessionSchema(handle, dbPath);
  // The Mac's rows as they came: missing columns only, no data fixes.
  ensureSessionStatusColumns(handle, undefined, { backfill: false });
  companionCopy = { path: dbPath, handle };
  return handle;
}

/** The ids the companion's sessions copy at `dbPath` holds. */
export function companionSessionCopyIds(dbPath: string): string[] {
  return companionCopyHandle(dbPath).prepare('SELECT claude_session_id FROM sessions').pluck().all() as string[];
}

/**
 * The rows a list can show, kept parsed in memory (the copy is the Mac's whole store,
 * 5,000 rows and 18 MB of JSON measured, so a list never parses it per request): not
 * archived, and live or active in the last 30 days (the list's own window is 14).
 */
const COPY_LIST_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
let copyRows: { path: string; rows: Map<string, SessionRecord> } | null = null;
let copyRowsLoad: Promise<Map<string, SessionRecord>> | null = null;
/** Bumped when the copy is closed: a parse begun before that installs nothing. */
let copyGen = 0;
/** Writes that landed while the rows were being parsed: applied to them once parsed. */
let copyRowsPending: Array<{ rows?: readonly SessionRecord[]; removeIds?: readonly string[] }> = [];

function listableCopyRow(r: SessionRecord, now: number): boolean {
  if (r.archived) return false;
  if (r.process_status !== 'stopped' && r.process_status !== 'error') return true;
  const at = Date.parse(r.lastActiveAt ?? r.startedAt);
  return Number.isFinite(at) && at >= now - COPY_LIST_WINDOW_MS;
}

function applyToCopyRows(rows: Map<string, SessionRecord>, change: { rows?: readonly SessionRecord[]; removeIds?: readonly string[] }): void {
  const now = Date.now();
  for (const id of change.removeIds ?? []) rows.delete(id);
  for (const r of change.rows ?? []) {
    if (listableCopyRow(r, now)) rows.set(r.claudeSessionId, r);
    else rows.delete(r.claudeSessionId);
  }
}

async function loadCopyRows(dbPath: string): Promise<Map<string, SessionRecord>> {
  const gen = copyGen;
  const cutoff = new Date(Date.now() - COPY_LIST_WINDOW_MS).toISOString();
  // This read holds every write before it: only the ones from here on are pending.
  copyRowsPending = [];
  // One read of the raw rows (strings), then the JSON parsed in slices between turns of the loop.
  const raw = companionCopyHandle(dbPath)
    .prepare("SELECT * FROM sessions WHERE coalesce(archived, 0) = 0 AND (coalesce(process_status, '') NOT IN ('stopped', 'error') OR coalesce(nullif(last_active_at, ''), started_at) >= ?)")
    .all(cutoff) as Array<Record<string, unknown>>;
  const rows = new Map<string, SessionRecord>();
  for (let i = 0; i < raw.length; i++) {
    const r = decodeSessionRow(raw[i]!);
    rows.set(r.claudeSessionId, r);
    if (i % 50 === 49) await new Promise((done) => setImmediate(done));
  }
  if (gen !== copyGen) return rows;
  for (const change of copyRowsPending) applyToCopyRows(rows, change);
  copyRowsPending = [];
  copyRows = { path: dbPath, rows };
  return rows;
}

/** The companion's sessions copy's one write: rows in as they came, removed ids out, one transaction. */
export function applyCompanionSessionCopy(dbPath: string, change: { rows?: readonly SessionRecord[]; removeIds?: readonly string[] }): void {
  const handle = companionCopyHandle(dbPath);
  const del = handle.prepare('DELETE FROM sessions WHERE claude_session_id = ?');
  handle.transaction(() => {
    for (const id of change.removeIds ?? []) { deleteSessionPrompts(handle, id); del.run(id); }
    for (const r of change.rows ?? []) putSessionRow(handle, r);
  })();
  copyWrites++;
  // The parsed rows follow the file only once it is written.
  if (copyRows && copyRows.path === dbPath) applyToCopyRows(copyRows.rows, change);
  else if (copyRowsLoad) copyRowsPending.push(change);
}

/** The sessions of the companion's copy at `dbPath` a list can show (see COPY_LIST_WINDOW_MS). */
export async function readCompanionSessionCopy(dbPath: string): Promise<SessionRecord[]> {
  if (copyRows && copyRows.path === dbPath) return [...copyRows.rows.values()];
  if (!fs.existsSync(dbPath)) return [];
  if (!copyRowsLoad) {
    const load = loadCopyRows(dbPath).finally(() => { if (copyRowsLoad === load) copyRowsLoad = null; });
    copyRowsLoad = load;
  }
  return [...(await copyRowsLoad).values()];
}

/** Whose a session is and where it runs: what a kept task's sessions are found by (replication/host-private.ts). */
export type SessionPlaceRow = Pick<SessionRecord, 'claudeSessionId' | 'taskId'> & Partial<Pick<SessionRecord, 'host' | 'archived' | 'provider' | 'type' | 'legacyTaskId'>>;

/** Rows one turn of the loop reads for companionSessionPlaces: their payloads are parsed by SQLite (under 5 ms). */
const PLACES_PAGE = 200;
let copyPlaces: { path: string; writes: number; rows: SessionPlaceRow[] } | null = null;
/** Bumped by every write of the copy: the places read before it are read again. */
let copyWrites = 0;

/**
 * Every row of the companion's sessions copy at `dbPath`, archived and long stopped ones too, as its
 * place alone. Read in pages with the loop free between, and kept until the copy is written.
 */
export async function companionSessionPlaces(dbPath: string): Promise<SessionPlaceRow[]> {
  if (copyPlaces && copyPlaces.path === dbPath && copyPlaces.writes === copyWrites) return copyPlaces.rows;
  if (!fs.existsSync(dbPath)) return [];
  const writes = copyWrites;
  const rows: SessionPlaceRow[] = [];
  const pageAfter = companionCopyHandle(dbPath)
    .prepare(`SELECT claude_session_id AS id, task_id, host, coalesce(archived, 0) AS archived, provider,
      type, json_extract(payload, '$.legacyTaskId') AS legacy
      FROM sessions WHERE claude_session_id > ? ORDER BY claude_session_id LIMIT ${PLACES_PAGE}`);
  let after = '';
  for (;;) {
    const page = pageAfter.all(after) as Array<{ id: string; task_id: string | null; host: string | null; archived: number; provider: string | null; type: string | null; legacy: string | null }>;
    for (const r of page) {
      rows.push({
        claudeSessionId: r.id, taskId: r.task_id ?? '', ...(r.host ? { host: r.host } : {}), ...(r.archived ? { archived: true } : {}),
        ...(r.provider ? { provider: r.provider as SessionRecord['provider'] } : {}), ...(r.type ? { type: r.type as SessionRecord['type'] } : {}), ...(r.legacy ? { legacyTaskId: r.legacy } : {}),
      });
    }
    if (page.length < PLACES_PAGE) break;
    after = page[page.length - 1]!.id;
    await new Promise((done) => setImmediate(done));
  }
  // A write that landed meanwhile may be missing: this answer is as of the read, and the next one reads again.
  copyPlaces = { path: dbPath, writes, rows };
  return rows;
}

/** Every session of one task in the companion's copy at `dbPath`, archived and long stopped ones too. */
export function companionTaskSessions(dbPath: string, taskId: string): SessionRecord[] {
  if (!fs.existsSync(dbPath)) return [];
  const rows = companionCopyHandle(dbPath).prepare('SELECT * FROM sessions WHERE task_id = ?').all(taskId) as Array<Record<string, unknown>>;
  return rows.map((r) => decodeSessionRow(r));
}

/** Close the companion's sessions copy and forget its parsed rows (the next read opens and parses it again). */
export function closeCompanionSessionCopy(): void {
  copyGen++;
  if (companionCopy) {
    try { companionCopy.handle.close(); } catch { /* closing anyway */ }
    companionCopy = null;
  }
  copyRows = null;
  copyRowsLoad = null;
  copyRowsPending = [];
  copyPlaces = null;
}

/** Bumped by every closeDb and every wipe of the file (getDb's reopenIfWiped replace): the store epoch (sessionStoreEpoch). */
let closes = 0;
/** Bumped by closeDb only: a close counts the sections waiting for the lock as given up (countClosedWaits). */
let dbCloses = 0;
/** The handle whose file's wipe `closes` counted already (sessionStoreEpoch saw it before getDb replaced it). */
let wipeCounted: DatabaseType | null = null;

/**
 * The store epoch: which open of the store a write called now belongs to. It moves at closeDb and
 * at a wipe of the file under an open handle (a test's removal of the data home: reopenIfWiped
 * replaces the handle). A write notes it when it is called (session-tracker.ts withWriteLock, or
 * transactionWhenFree for a section called outside it) and is refused by name, never run in the
 * store opened after, once it moved (assertSessionStoreEpoch): a write queued before a close either
 * committed before it or is rejected. Never opens the store: a wipe is seen by the file's absence,
 * and only in a test process (sqlite-wiped.ts fileWipedInTest; production never wipes its home
 * under a live server, and its server path never calls closeDb, so the epoch never moves there).
 */
export function sessionStoreEpoch(): number {
  if (db && wipeCounted !== db && fileWipedInTest(SESSION_DB_PATH)) {
    wipeCounted = db;
    closes += 1;
  }
  return closes;
}

/** A write refused because the store closed (or was wiped, or the tracker reset) after it was called. */
export class SessionStoreClosedError extends Error {
  readonly code = 'SESSION_DB_CLOSED';
  constructor(readonly label: string, detail: string, readonly site: string | null = null) {
    super(`session-db: ${detail} (${label})`);
    this.name = 'SessionStoreClosedError';
  }
}

/** The rejection of a write whose store closed after its call: logged with its label and, when traced, where it was called. */
export function storeClosedError(label: string, detail: string, site: string | null = null): SessionStoreClosedError {
  log.session.info('session-db: a write called before the store closed was refused', { label, detail, ...(site ? { site } : {}) });
  return new SessionStoreClosedError(label, detail, site);
}

/** Throws the write's rejection when the store epoch moved since `epoch`. */
export function assertSessionStoreEpoch(epoch: number, label: string, detail = 'the store closed after this write was called'): void {
  if (sessionStoreEpoch() !== epoch) throw storeClosedError(label, detail, sectionSite.getStore()?.site ?? null);
}

/**
 * The epoch (and the traced call site) of the tracker's write a section runs for: a section the
 * write's body calls after its own awaits checks the epoch the write noted at its call, not the one
 * of the moment it reaches its BEGIN.
 */
const sectionSite = new AsyncLocalStorage<{ epoch: number; site: string | null }>();
export function runInSessionStoreEpoch<T>(epoch: number, site: string | null, fn: () => T): T {
  return sectionSite.run({ epoch, site }, fn);
}
/** What a closeDb stops first (session-prompt-jobs.ts: its armed pass, and a pass under way before its next batch). */
const onClose = new Set<() => void>();
export function onSessionDbClose(fn: () => void): void { onClose.add(fn); }

/** Tests: whether a connection of the store is open (the shared handle or the apply connection). */
export function _sessionDbOpenForTesting(): boolean {
  return db !== null || applyHandle !== null;
}

/**
 * Close the handle. Safe to call when already closed or never opened.
 * Intended for test teardown and graceful shutdown.
 */
export function closeDb(): void {
  closes += 1;
  // Only closeDb (a wipe moves the epoch too): what the write-sections counts read (countClosedWaits).
  dbCloses += 1;
  wipeCounted = null;
  // The sections since the last line, a clean stop's last minutes: the writes this close makes give
  // up counted in it (they give up only on their next try, after it).
  countClosedWaits();
  reportWriteSections();
  for (const fn of onClose) fn();
  // Its reads waiting answer from the store if it is open again by then, else fail (readRepeatedSessionRowsOffLoop).
  offLoopReader?.reader.close();
  offLoopReader = null;
  closeCompanionSessionCopy();
  forgetOwnRowGuard();
  if (applyHandle) {
    try { applyHandle.close(); } catch (err) { log.session.warn('session-db apply connection close error', { err: String(err) }); }
    applyHandle = null;
  }
  if (db) {
    try { db.close(); } catch (err) { log.session.warn('session-db close error', { err: String(err) }); }
    db = null;
  }
  initAttempted = false;
  initError = null;
  // A new open keeps each prompt where it is again, until its own gate answers.
  promptPayloadMode = 'keep';
  forgetPromptHashes();
}

/**
 * Run `fn` inside a single SQLite transaction.
 *
 * Same semantics as task-db.ts: `better-sqlite3` is synchronous by design; do
 * not `await` inside the transaction — that breaks commit boundaries.
 */
export function transaction<T>(fn: (db: DatabaseType) => T): T {
  const handle = getDb();
  if (!handle) {
    throw new Error('session-db: transaction() called before database was successfully opened');
  }
  const tx = handle.transaction(fn);
  return tx(handle);
}

/** A wait this long or longer is logged (ms). */
const LOCK_WAIT_LOG_MS = 100;
const LOCK_RETRY_MAX_MS = 25;
/** Since boot: sections that waited, their total and longest wait, those that gave up, and every refused try. */
const lockWaitStats = { waits: 0, waitedMs: 0, maxMs: 0, gaveUp: 0, retries: 0 };
let lockBudgetMs = BUSY_TIMEOUT_MS;
/** Tests: a shorter budget than busy_timeout's 5 s (null restores it). */
export function _setSessionLockBudgetForTesting(ms: number | null): void { lockBudgetMs = ms ?? BUSY_TIMEOUT_MS; }
/** What the write sections waited for the lock since boot. */
export function sessionLockWaitStats(): Readonly<typeof lockWaitStats> { return { ...lockWaitStats }; }

function isBusy(err: unknown): boolean {
  return /^SQLITE_BUSY/.test(String((err as { code?: unknown } | null)?.code ?? ''));
}

/** BEGIN IMMEDIATE without SQLite's own wait: false when another connection holds the write lock. */
function tryBeginImmediate(handle: DatabaseType): boolean {
  handle.pragma('busy_timeout = 0');
  try {
    handle.exec('BEGIN IMMEDIATE');
    return true;
  } catch (err) {
    if (isBusy(err)) return false;
    throw err;
  } finally {
    handle.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
  }
}

/**
 * Run `fn` in one IMMEDIATE transaction, waiting for the write lock with the
 * event loop free. SQLite's own wait (busy_timeout) blocks the calling thread
 * for as long as another connection holds the lock: on the Mac a 1.5 s hold
 * kept the server's loop thread 1.5 s inside one INSERT, 0.1 ms of it on the
 * CPU (2026-11-20). Here a held lock is tried again after 1, 2, 4 ... 25 ms
 * within the same 5 s budget, then fails with the same SQLITE_BUSY. The lock is
 * taken before `fn` runs, so a retry never repeats any of its work, and `fn`
 * stays synchronous: no await inside it.
 *
 * `label` names the caller ('area.what', a literal: tests/core/session-write-labels.test.ts).
 * Every call the section makes carries it in the blocking-call ledger, so a stall line names the
 * writer: the stack cannot, bun drops the frames of calls in tail position (`return whenFree(...)`).
 */
export function transactionWhenFree<T>(label: string, fn: (db: DatabaseType) => T): T | Promise<T> {
  // A caller built before the label came first (a plugin bundle is not type checked): its section
  // runs as it did, under UNLABELLED_SECTION, rather than throwing on every write. Said once.
  if (typeof label === 'function') {
    fn = label as unknown as (db: DatabaseType) => T;
    label = UNLABELLED_SECTION;
    if (!saidUnlabelled) {
      saidUnlabelled = true;
      log.session.warn('session-db: a write section was called without its label', { site: callerSite(new Error().stack) });
    }
  }
  // The epoch of the write this section belongs to, checked before anything here opens the store.
  const epoch = sectionSite.getStore()?.epoch ?? sessionStoreEpoch();
  assertSessionStoreEpoch(epoch, label);
  const handle = openForWrite();
  // A host replica's copy is query_only (BEGIN IMMEDIATE is refused there): its sections only
  // read, except a host that runs its sessions, whose sections write its own rows through the
  // own-row writer (below), which refuses any other row. Own rows turned off during a wait: the
  // shared handle, which refuses the write. The own-row writer's first use puts its guard on the
  // connection (ownRowWriter), inside the section too.
  if (isHostReplica()) {
    return inLabelledSection(label, () => ownRowWriter()
      ? whenFree(label, () => ownRowWriter() ?? openForWrite(), fn, epoch)
      : countedStatements(sectionSlot(label), handle, runsTwiceWhenAsked(label, fn, epoch)));
  }
  return whenFree(label, openForWrite, fn, epoch);
}

/**
 * Tests only: every write section's `fn` runs twice in its transaction, the first pass rolled back
 * through a savepoint, as a section the session writer runs again after a conflict will (a fn must
 * give the same result run again on the rows it finds: no flag, list or event of the first pass may
 * outlive it). `between` runs after the rollback and before the second pass, on the section's
 * connection: another process's write that came in between. Null: one pass, as in production.
 * What the stage 2 writer must know when it runs a section again is listed in the header of
 * tests/core/session-section-rerun.test.ts, items a to e.
 */
export interface SectionRerun { between?: (label: string, db: DatabaseType) => void }
/**
 * Kept on globalThis under this key, not in this module: a test file that resets its modules
 * (vi.resetModules) and imports the store again gets a new copy of this module, which must see the
 * switch too. Only _setSectionRerunForTesting and the tests' setup file set it
 * (tests/core/session-section-rerun.test.ts checks that nothing else in src/ names the key).
 */
const SECTION_RERUN_KEY = Symbol.for('walnut.test.section-rerun');
export function _setSectionRerunForTesting(opts: SectionRerun | null): void {
  (globalThis as Record<symbol, unknown>)[SECTION_RERUN_KEY] = opts;
}

function runsTwiceWhenAsked<T>(label: string, fn: (db: DatabaseType) => T, epoch: number): (db: DatabaseType) => T {
  const rerun = (globalThis as Record<symbol, unknown>)[SECTION_RERUN_KEY] as SectionRerun | null | undefined;
  if (!rerun) return fn;
  return (db) => {
    // The row-write counts go back with the first pass's rows: they count what the store kept.
    const counted = { ...writeStats };
    db.exec('SAVEPOINT section_first_pass');
    try {
      fn(db);
    } catch {
      // The second pass answers, its throw included.
    }
    db.exec('ROLLBACK TO section_first_pass');
    db.exec('RELEASE section_first_pass');
    Object.assign(writeStats, counted);
    rerun.between?.(label, db);
    // The second pass is a pass too: never run once the store closed or was wiped between them.
    assertSessionStoreEpoch(epoch, label);
    return fn(db);
  };
}

/** The label of a section whose caller passed none (an old call shape, transactionWhenFree(fn)). */
export const UNLABELLED_SECTION = 'unlabelled';
let saidUnlabelled = false;

// ── Write sections counted per label ──
//
// Every section, per label: how many ran, the loop time of their statements, BEGIN and COMMIT, and
// the time they waited for the lock off the loop (a wait is turns of the loop, not loop time), as
// one log line of totals every WRITE_SECTIONS_REPORT_MS (and at closeDb). Uncapped: every label
// that ran is on the line, and every section of it is in its numbers. A section costs a few clock
// reads and additions into numbers kept per label: nothing is allocated per section.

/**
 * Every label a section passes in src/ (the literal labels tests/core/session-write-labels.test.ts
 * reads), so each has its numbers from the start; tests/core/session-write-sections.test.ts holds
 * this list equal to them. A label not listed (a plugin's) gets its numbers when it first runs.
 */
export const WRITE_SECTION_LABELS: readonly string[] = [
  'handed-sessions.in-store', 'handed-sessions.prune', 'held-lines.write', 'held-lines.write-now',
  'prompt-jobs.pass-batch', 'prompt-jobs.pass-marker', 'prompt-jobs.served-version', 'prompt-jobs.sweep-orphans',
  'session-db.copy-write',
  'tracker.accept-acp-prompt', 'tracker.apply-host-channel-batch', 'tracker.batch-update', 'tracker.complete-task-sessions',
  'tracker.create-record', 'tracker.delete-records', 'tracker.import-record', 'tracker.rename-session-id', 'tracker.retask-rows',
  'tracker.rollback-acp-id-migration', 'tracker.scrub-inherited-pids', 'tracker.stage-acp-id-migration', 'tracker.update-conditionally',
  'tracker.update-record',
  UNLABELLED_SECTION,
];
/** One line of totals this often (ms). */
export const WRITE_SECTIONS_REPORT_MS = 10 * 60_000;

// The numbers of a label, at its slot: sections; statement ms (the section's own work, its
// transaction or savepoint included) and the longest; BEGIN IMMEDIATE ms (every try); COMMIT ms and
// the longest; waits that got the lock and their ms (off the loop); waits given up because the lock
// stayed held past the budget (contention) and because the store closed; sections run inside a
// caller's transaction (a savepoint, no BEGIN or COMMIT of their own) and their statement ms.
//
// stmtMs is inclusive: a section's statements take in every section nested in them, which counts its
// own statements under its own label too (and in nestedMs). A label's numbers are right on their own;
// a total over labels takes stmtMs - nestedMs, or the nested work is counted twice.
const S_N = 0, S_STMT_MS = 1, S_STMT_MAX_MS = 2, S_BEGIN_MS = 3, S_COMMIT_MS = 4, S_COMMIT_MAX_MS = 5;
const S_LOCK_WAITS = 6, S_LOCK_WAIT_MS = 7, S_GAVE_UP_BUSY = 8, S_GAVE_UP_CLOSED = 9, S_NESTED = 10, S_NESTED_MS = 11, S_FIELDS = 12;
const sectionLabels: string[] = [...WRITE_SECTION_LABELS];
const sectionIndex = new Map<string, number>(sectionLabels.map((l, i) => [l, i * S_FIELDS]));
let sectionCounts = new Float64Array(sectionLabels.length * S_FIELDS);
/**
 * Per label, the sections waiting for the lock now that no close has counted yet: kept apart from the
 * numbers (a line starts those again; a wait goes on). closeDb counts them as given up (countClosedWaits).
 */
let sectionsWaiting = new Float64Array(sectionLabels.length);
let sectionsSince = performance.now();
let sectionsTimer: ReturnType<typeof setInterval> | null = null;

/** The slot of `label`'s numbers; a label not listed gets one the first time it runs. */
function sectionSlot(label: string): number {
  if (sectionsTimer === null) {
    sectionsTimer = setInterval(reportWriteSections, WRITE_SECTIONS_REPORT_MS);
    sectionsTimer.unref?.();
  }
  let at = sectionIndex.get(label);
  if (at === undefined) {
    at = sectionLabels.length * S_FIELDS;
    sectionLabels.push(label);
    sectionIndex.set(label, at);
    const grown = new Float64Array(sectionLabels.length * S_FIELDS);
    grown.set(sectionCounts);
    sectionCounts = grown;
    const waiting = new Float64Array(sectionLabels.length);
    waiting.set(sectionsWaiting);
    sectionsWaiting = waiting;
  }
  sectionCounts[at + S_N] += 1;
  return at;
}

/** BEGIN IMMEDIATE (tryBeginImmediate), its time counted to the section at `at`. */
function countedBegin(at: number, handle: DatabaseType): boolean {
  const start = performance.now();
  try {
    return tryBeginImmediate(handle);
  } finally {
    sectionCounts[at + S_BEGIN_MS] += performance.now() - start;
  }
}

/**
 * `fn` in handle.transaction, its time counted to the section at `at` as its statements: inside
 * runLocked's BEGIN, or a section with none of its own (in a caller's transaction, a replica's read).
 */
function countedStatements<T>(at: number, handle: DatabaseType, fn: (db: DatabaseType) => T, nested = false): T {
  const start = performance.now();
  try {
    return handle.transaction(fn)(handle);
  } finally {
    const ms = performance.now() - start;
    sectionCounts[at + S_STMT_MS] += ms;
    if (ms > sectionCounts[at + S_STMT_MAX_MS]) sectionCounts[at + S_STMT_MAX_MS] = ms;
    if (nested) sectionCounts[at + S_NESTED_MS] += ms;
  }
}

/** A close: every section waiting for the lock gives up on its next try, counted now so it is on the close's line. */
function countClosedWaits(): void {
  for (let i = 0; i < sectionsWaiting.length; i++) {
    if (sectionsWaiting[i] === 0) continue;
    sectionCounts[i * S_FIELDS + S_GAVE_UP_CLOSED] += sectionsWaiting[i];
    sectionsWaiting[i] = 0;
  }
}

/** Whether any number of the label at `at` moved since the last line (a wait that ended after it moves no n). */
function sectionMoved(at: number): boolean {
  for (let k = 0; k < S_FIELDS; k++) if (sectionCounts[at + k] !== 0) return true;
  return false;
}

/** Ms to the microsecond: a section's statements often take less than 0.1 ms. */
const micro = (ms: number): number => Math.round(ms * 1000) / 1000;

/**
 * The line of totals since the last one, then the numbers start again: every label any of whose
 * numbers moved (a section that started before the last line and ended after it moves its own, not
 * n). pid: another process that opens the store (a CLI command) writes its lines to the same day's
 * file, and a reader sums per process.
 */
function reportWriteSections(): void {
  const now = performance.now();
  const sections: Array<Record<string, string | number>> = [];
  for (let i = 0; i < sectionLabels.length; i++) {
    const at = i * S_FIELDS;
    if (!sectionMoved(at)) continue;
    const c = sectionCounts;
    sections.push({
      label: sectionLabels[i], n: c[at + S_N], stmtMs: micro(c[at + S_STMT_MS]), stmtMaxMs: micro(c[at + S_STMT_MAX_MS]),
      beginMs: micro(c[at + S_BEGIN_MS]), commitMs: micro(c[at + S_COMMIT_MS]), commitMaxMs: micro(c[at + S_COMMIT_MAX_MS]),
      lockWaits: c[at + S_LOCK_WAITS], lockWaitMs: micro(c[at + S_LOCK_WAIT_MS]),
      gaveUpBusy: c[at + S_GAVE_UP_BUSY], gaveUpClosed: c[at + S_GAVE_UP_CLOSED],
      nested: c[at + S_NESTED], nestedMs: micro(c[at + S_NESTED_MS]),
    });
  }
  const perMs = Math.round(now - sectionsSince);
  sectionsSince = now;
  if (sections.length === 0) return;
  sectionCounts.fill(0);
  log.session.info('session-db: write sections', { pid: process.pid, perMs, sections });
}

/** Tests: the line of totals now, as the timer writes it. */
export function _reportWriteSectionsForTesting(): void { reportWriteSections(); }
/** Tests: the numbers start again, with no line. */
export function _resetWriteSectionsForTesting(): void {
  sectionCounts.fill(0);
  sectionsSince = performance.now();
}

/**
 * `run` as the ledger's section `label` (blocking-calls.ts enterCallLabel): its calls carry the label.
 * The ledger's caller sites leave this frame out by its name (blocking-calls.ts SECTION_FRAMES).
 */
function inLabelledSection<T>(label: string, run: () => T): T {
  const outer = enterCallLabel(label);
  try {
    return run();
  } finally {
    leaveCallLabel(outer);
  }
}

/**
 * Run `fn` in one IMMEDIATE transaction on the connection `handleNow` names, its write lock taken
 * with the loop free. Inside a caller's transaction the lock is held already: a savepoint, as
 * transaction() does. Free now (the usual case): it runs and commits before this returns, with no
 * extra turn of the loop, so a caller's order of events is what it was with transaction(). Held:
 * tried again after a wait (waitForLockThenRun), on the connection `handleNow` names then.
 */
function whenFree<T>(label: string, handleNow: () => DatabaseType, fn: (db: DatabaseType) => T, epoch: number): T | Promise<T> {
  fn = runsTwiceWhenAsked(label, fn, epoch);
  const at = sectionSlot(label);
  return inLabelledSection(label, () => {
    assertSessionStoreEpoch(epoch, label);
    const handle = handleNow();
    if (handle.inTransaction) {
      sectionCounts[at + S_NESTED] += 1;
      return countedStatements(at, handle, fn, true);
    }
    if (countedBegin(at, handle)) return runLocked(handle, fn, at);
    return waitForLockThenRun(label, handleNow, fn, at, epoch);
  });
}

// ── A host's own rows (sessions/session-row-owner.ts rowOwnedHere) ──
//
// A host replica's sessions.sqlite is the leader's copy, read only (copy-guard.ts). A host that
// runs and judges its sessions writes its own rows there, through the apply connection (the one
// writer of the file in this process), whose TEMP triggers refuse every write of a row that is not
// this host's (host = its key, judge 'host'), before and after the write, so the copy's other rows
// stay the leader's. Only a copy write (copyWrite: applySessionCopy, a start's claim, a row given
// back) passes them.

/** What a write of another row is refused with. */
export const NOT_OWN_ROW = 'session-db: this host writes only its own session rows';

/** The host whose own rows may be written, and the connection its guard triggers are on now (null: none yet). */
let ownRows: { hostKey: string; guarded: DatabaseType | null } | null = null;

/** Turn the own-row writer on for `hostKey` (a host whose service runs its sessions), or off (null). */
export function allowOwnRowWrites(hostKey: string | null): void {
  const key = (hostKey ?? '').trim();
  ownRows = key ? { hostKey: key, guarded: ownRows?.hostKey === key ? ownRows.guarded : null } : null;
}

/** The apply connection closes (closeShared, closeDb): the next own-row write puts the guard on the new one. */
function forgetOwnRowGuard(): void {
  if (ownRows) ownRows.guarded = null;
}

/**
 * The connection a host's own rows are written through: the apply connection (copyWriter, the
 * one writer of the file in this process), with TEMP triggers that refuse any write of a row not
 * this host's, before and after the write, except inside a copy write (copyWrite). The host key
 * is a TEMP row the triggers read, so a new key needs no new triggers.
 */
function ownRowWriter(): DatabaseType | null {
  if (!ownRows || !isHostReplica()) return null;
  const h = copyWriter();
  if (ownRows.guarded === h) return h;
  h.exec('CREATE TEMP TABLE IF NOT EXISTS own_host (k TEXT NOT NULL); DELETE FROM temp.own_host;');
  h.prepare('INSERT INTO temp.own_host (k) VALUES (?)').run(ownRows.hostKey);
  const own = (r: string) => `(${r}.host = (SELECT k FROM temp.own_host) AND ${judgedRowSql(r)})`;
  const guarded = 'NOT EXISTS (SELECT 1 FROM temp.copy_write_open) AND';
  const refuse = `SELECT RAISE(ABORT, '${NOT_OWN_ROW}');`;
  // A stored row of this host is updated where it is (putSessionRow): the update trigger reads the row as stored.
  h.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS own_rows_insert BEFORE INSERT ON main.sessions WHEN ${guarded} NOT ${own('NEW')} BEGIN ${refuse} END;
    CREATE TEMP TRIGGER IF NOT EXISTS own_rows_update BEFORE UPDATE ON main.sessions WHEN ${guarded} NOT (${own('OLD')} AND ${own('NEW')}) BEGIN ${refuse} END;
    CREATE TEMP TRIGGER IF NOT EXISTS own_rows_delete BEFORE DELETE ON main.sessions WHEN ${guarded} NOT ${own('OLD')} BEGIN ${refuse} END;
  `);
  // A prompt row is its session's: only an own row's (putSessionRow writes the row first, and a
  // delete takes the prompts before the row).
  const ownPrompt = (r: string) => `EXISTS (SELECT 1 FROM sessions s WHERE s.claude_session_id = ${r}.claude_session_id AND ${own('s')})`;
  h.exec(`
    CREATE TEMP TRIGGER IF NOT EXISTS own_prompts_insert BEFORE INSERT ON main.session_prompts WHEN ${guarded} NOT ${ownPrompt('NEW')} BEGIN ${refuse} END;
    CREATE TEMP TRIGGER IF NOT EXISTS own_prompts_update BEFORE UPDATE ON main.session_prompts WHEN ${guarded} NOT (${ownPrompt('OLD')} AND ${ownPrompt('NEW')}) BEGIN ${refuse} END;
    CREATE TEMP TRIGGER IF NOT EXISTS own_prompts_delete BEFORE DELETE ON main.session_prompts WHEN ${guarded} NOT ${ownPrompt('OLD')} BEGIN ${refuse} END;
  `);
  ownRows.guarded = h;
  return h;
}

/** The host key whose rows the own-row writer writes, or null (off, or not a host replica). */
export function ownRowHostKey(): string | null {
  return ownRows && isHostReplica() ? ownRows.hostKey : null;
}

/** The handle this process's session writes go through now (the own-row writer on a host that runs its sessions). */
export function sessionWriteHandle(): DatabaseType | null {
  return (isHostReplica() ? ownRowWriter() : null) ?? getDb();
}

function openForWrite(): DatabaseType {
  const handle = getDb();
  if (!handle) throw new Error('session-db: transactionWhenFree() called before database was successfully opened');
  return handle;
}

/** `fn` in the transaction BEGIN IMMEDIATE just opened on `handle`, then COMMIT (ROLLBACK on a throw). */
function runLocked<T>(handle: DatabaseType, fn: (db: DatabaseType) => T, at: number): T {
  try {
    const value = countedStatements(at, handle, fn);
    const start = performance.now();
    try {
      handle.exec('COMMIT');
    } finally {
      const ms = performance.now() - start;
      sectionCounts[at + S_COMMIT_MS] += ms;
      if (ms > sectionCounts[at + S_COMMIT_MAX_MS]) sectionCounts[at + S_COMMIT_MAX_MS] = ms;
    }
    return value;
  } catch (err) {
    if (handle.inTransaction) {
      try { handle.exec('ROLLBACK'); } catch { /* the error below is the one to report */ }
    }
    throw err;
  }
}

async function waitForLockThenRun<T>(label: string, handleNow: () => DatabaseType, fn: (db: DatabaseType) => T, at: number, epoch: number): Promise<T> {
  const start = performance.now();
  const closesAtStart = dbCloses;
  let tries = 1;
  let delay = 1;
  let looked = false;
  // The budget is for another writer's hold. While this process's own worker syncs the WAL's new header
  // (sqlite-wal-checkpoint.ts startOver, 4.8 s once), the wait is the disk's: the commit itself had it before.
  let budgetFrom = start;
  lockWaitStats.retries += 1;
  const waitingAt = at / S_FIELDS;
  sectionsWaiting[waitingAt] += 1;
  try {
    for (;;) {
      const waited = performance.now() - start;
      if (walStartingOver(SESSION_DB_PATH)) budgetFrom = performance.now();
      const spent = performance.now() - budgetFrom;
      // While the lock is still held: which processes have the store open (at most once a minute).
      if (!looked && waited >= LOCK_WAIT_LOG_MS) {
        looked = true;
        lookForHolders(SESSION_DB_PATH, 'BEGIN IMMEDIATE', waited);
      }
      if (spent >= lockBudgetMs) {
        lockWaitStats.gaveUp += 1;
        sectionCounts[at + S_GAVE_UP_BUSY] += 1;
        log.session.warn('session-db: write gave up waiting for the lock', { waitedMs: Math.round(waited), tries });
        throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      }
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(delay, lockBudgetMs - spent)));
      delay = Math.min(delay * 2, LOCK_RETRY_MAX_MS);
      // The store closed during the wait (a shutdown, a test's teardown) or its file was wiped: give
      // up, never open it again behind the close and commit there, which would leave its handles open
      // after it, or put this write into the store opened after.
      if (sessionStoreEpoch() !== epoch) {
        // A closeDb counted it as given up (countClosedWaits), on its line; a wipe is counted here.
        if (dbCloses === closesAtStart) sectionCounts[at + S_GAVE_UP_CLOSED] += 1;
        lockWaitStats.gaveUp += 1;
        log.session.info('session-db: a write waiting for the lock gave up, the store closed', { tries });
        throw storeClosedError(label, 'the store closed while this write waited for the lock', sectionSite.getStore()?.site ?? null);
      }
      const handle = handleNow();
      if (inLabelledSection(label, () => countedBegin(at, handle))) {
        const total = performance.now() - start;
        lockWaitStats.waits += 1;
        lockWaitStats.waitedMs += total;
        if (total > lockWaitStats.maxMs) lockWaitStats.maxMs = total;
        sectionCounts[at + S_LOCK_WAITS] += 1;
        sectionCounts[at + S_LOCK_WAIT_MS] += total;
        if (total >= LOCK_WAIT_LOG_MS) log.session.info('session-db: write waited for the lock', { waitedMs: Math.round(total), tries });
        return inLabelledSection(label, () => runLocked(handle, fn, at));
      }
      tries += 1;
      lockWaitStats.retries += 1;
    }
  } finally {
    // A close since the wait began counted it already (countClosedWaits).
    if (dbCloses === closesAtStart) sectionsWaiting[waitingAt] -= 1;
  }
}

/**
 * Idempotently add/backfill the versioned status projection columns.
 * Kept explicit because CREATE TABLE IF NOT EXISTS never alters old tables.
 */
export function ensureSessionStatusColumns(
  handle: DatabaseType,
  now = new Date().toISOString(),
  opts: { backfill?: boolean } = {},
): void {
  const columns = handle.pragma('table_info(sessions)') as Array<{ name: string }>;
  const names = new Set(columns.map((column) => column.name));
  const migrate = handle.transaction(() => {
    if (!names.has('status_revision')) {
      handle.exec(
        'ALTER TABLE sessions ADD COLUMN status_revision INTEGER NOT NULL DEFAULT 1',
      );
    }
    if (!names.has('status_updated_at')) {
      handle.exec('ALTER TABLE sessions ADD COLUMN status_updated_at TEXT');
    }
    // The stubs of the prompt texts the payload holds (session-prompts.ts textRefsColumnOf). A build
    // before the split never names it, so its write leaves it NULL: "measure the payload".
    if (!names.has(PROMPT_TEXT_REFS_COLUMN)) {
      handle.exec(`ALTER TABLE sessions ADD COLUMN ${PROMPT_TEXT_REFS_COLUMN} TEXT`);
    }
    if (opts.backfill === false) return;
    // The added columns sit after the payload in each record, so a scan for them reads every
    // payload: two full scans on every start (170 to 360 ms each on the Mac's 7.9k rows under
    // memory pressure, 2026-11-30, about 48 starts a day). The partial index lists the rows that
    // need the backfill (a build before the columns wrote them since): none, and nothing is read.
    if (!statusBackfillNeeded(handle)) return;
    statusBackfillStats.runs += 1;
    handle.prepare(`
      UPDATE sessions
      SET status_revision = 1
      WHERE status_revision IS NULL OR status_revision < 1
    `).run();
    handle.prepare(`
      UPDATE sessions
      SET status_updated_at = COALESCE(
        NULLIF(status_updated_at, ''),
        NULLIF(last_status_change, ''),
        NULLIF(last_active_at, ''),
        NULLIF(started_at, ''),
        ?
      )
      WHERE status_updated_at IS NULL OR status_updated_at = ''
    `).run(now);
  });
  migrate();
}

/**
 * The rows the status backfill fixes; its partial index lists them without reading a payload.
 * coalesce, not IS NULL: the planner drops `IS NULL` on the NOT NULL column, and the query would
 * then no longer match the index's own expression (INDEXED BY finds no plan).
 */
const STATUS_BACKFILL_ROW = "coalesce(status_revision, 0) < 1 OR coalesce(status_updated_at, '') = ''";
export const STATUS_BACKFILL_INDEX = 'sessions_status_backfill_rows';
const STATUS_BACKFILL_LATE_INDEX: LateIndex = {
  name: STATUS_BACKFILL_INDEX,
  table: 'sessions',
  sql: `CREATE INDEX IF NOT EXISTS ${STATUS_BACKFILL_INDEX} ON sessions(claude_session_id) WHERE ${STATUS_BACKFILL_ROW}`,
  warm: `SELECT count(*) FROM sessions NOT INDEXED WHERE ${STATUS_BACKFILL_ROW}`,
};
const statusBackfillStats = { runs: 0, skipped: 0 };
/** How often the open's status backfill ran its UPDATEs, and how often its index said none was due. */
export function statusBackfillRuns(): Readonly<typeof statusBackfillStats> { return { ...statusBackfillStats }; }

/** Whether a row needs the status backfill: true when the index is not there yet (the old full pass). */
function statusBackfillNeeded(handle: DatabaseType): boolean {
  if (!hasIndex(handle, STATUS_BACKFILL_INDEX)) return true;
  try {
    const due = handle.prepare(`SELECT 1 FROM sessions INDEXED BY ${STATUS_BACKFILL_INDEX} WHERE ${STATUS_BACKFILL_ROW} LIMIT 1`).get();
    if (!due) statusBackfillStats.skipped += 1;
    return !!due;
  } catch {
    return true; // dropped by hand since hasIndex saw it: the full pass is always right
  }
}

// ── (De)serialization ──────────────────────────────────────────────────────
//
// A row is one record in two places: its columns and `payload` here, and its two prompt texts in
// `session_prompts` (session-prompts.ts says why). A payload comes in two shapes, told row by row:
// an old shape holds a text (every build before the split wrote it so, and release A still does),
// a new shape holds only the text's stub. While a payload holds a text it is the newest one (a build
// before the split may have written it after the table's), so every reader prefers it.

/** The payload JSON of a row as an object, or {} (an unreadable one is logged and read as empty). */
function payloadOf(row: Record<string, any>): Record<string, any> {
  if (row.payload == null || row.payload === '') return {};
  try {
    const parsed = JSON.parse(row.payload);
    // A fresh object of its own (the callers build the record on it): no copy.
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { shareToldTexts(parsed); return parsed; }
  } catch (err) {
    log.session.warn('rowToSession: payload JSON parse failed', { claudeSessionId: row.claude_session_id, err: String(err) });
  }
  return {};
}

/** The record of a row's columns over its parsed payload (columns win), with the required fallbacks. */
function recordOf(row: Record<string, any>, payload: Record<string, any>): SessionRecord {
  const record: Record<string, any> = payload;
  for (const col of EXPLICIT_SESSION_COLUMNS) {
    const val = row[col];
    if (val === undefined || val === null) continue;
    const field = COLUMN_TO_FIELD[col];
    if (!field) continue; // defensive — should never hit
    record[field] = BOOLEAN_COLUMNS.has(col) ? val === 1 || val === true : val;
  }
  // Required-field fallbacks — the DB may have NULL where SessionRecord expects a value
  // (pre-migration or partially written rows). Match the JSON-load defaults.
  if (typeof record.messageCount !== 'number') record.messageCount = 0;
  if (typeof record.startedAt !== 'string' || !record.startedAt) record.startedAt = record.lastActiveAt ?? new Date().toISOString();
  if (typeof record.lastActiveAt !== 'string' || !record.lastActiveAt) record.lastActiveAt = record.startedAt;
  return record as SessionRecord;
}

/**
 * The stubs of the texts the cache scan took out of a row's payload (sessionCacheRowsSql), else
 * none: from the row's `prompt_text_refs` column, or for a row a build before the split wrote, from
 * the sizes the scan measured.
 */
function scanStubsOf(row: Record<string, any>, inPayload: SessionPrompts): { appliedAppendSystemPrompt?: SessionPromptRef; systemPrompt?: SessionPromptRef } {
  if (row.cache_scan !== 1) return {};
  const column = row[PROMPT_TEXT_REFS_COLUMN];
  if (typeof column === 'string') {
    // The column names the texts the payload held; those the scan took out are not in it now.
    if (column === '{}' || (inPayload.appliedAppendSystemPrompt !== undefined && inPayload.systemPrompt !== undefined)) return {};
    const refs = textRefsOf(column);
    return {
      ...(inPayload.appliedAppendSystemPrompt === undefined && refs.appliedAppendSystemPrompt ? { appliedAppendSystemPrompt: refs.appliedAppendSystemPrompt } : {}),
      ...(inPayload.systemPrompt === undefined && refs.systemPrompt ? { systemPrompt: refs.systemPrompt } : {}),
    };
  }
  const out: { appliedAppendSystemPrompt?: SessionPromptRef; systemPrompt?: SessionPromptRef } = {};
  if (typeof row.aasp_bytes === 'number') out.appliedAppendSystemPrompt = { bytes: row.aasp_bytes };
  if (typeof row.persona_bytes === 'number') out.systemPrompt = { bytes: row.persona_bytes, blank: row.persona_blank === 1 };
  return out;
}

/**
 * The stub record of a row (the session store cache, a writer's read in its transaction): no text,
 * a stub of each text present. Reads nothing else: an old-shape payload's text makes its stub here
 * (a stub an older build kept beside a text it changed is stale; no hash, the text is beside it),
 * and the cache scan's row, whose texts SQLite took out, gets its stubs from the scan. A payload
 * stub stands for a text only when it was not written beside it (standingRef).
 */
export function decodeSessionRow(row: Record<string, any>, out?: { stored?: StoredPromptState }): SessionRecord {
  const payload = payloadOf(row);
  const prompts = promptsOf(payload);
  const scanned = scanStubsOf(row, prompts);
  const refs = {
    appliedAppendSystemPrompt: scanned.appliedAppendSystemPrompt ?? (prompts.appliedAppendSystemPrompt === undefined ? standingRef(payload.appliedAppendSystemPromptRef) : undefined),
    systemPrompt: scanned.systemPrompt ?? (prompts.systemPrompt === undefined ? standingRef(payload.profile?.systemPromptRef) : undefined),
  };
  // A writer that read this whole row in its transaction hands this on to putSessionRow, which
  // then reads nothing again (a status write's second read of both texts, 0.1 to 0.3 ms).
  if (out && row.cache_scan !== 1) out.stored = storedStateOf(prompts, payload);
  // The common row once stripped, or with no prompt: no text, and each stub it has is the one it
  // keeps. The payload is the record as it is (the full scan decodes every row this way).
  if (prompts.appliedAppendSystemPrompt === undefined && prompts.systemPrompt === undefined
    && refs.appliedAppendSystemPrompt === payload.appliedAppendSystemPromptRef && refs.systemPrompt === payload.profile?.systemPromptRef) {
    return recordOf(row, payload);
  }
  // A text still in the payload: its stub (no hash, see promptRefOf). A stub alone: as stored.
  return recordOf(row, withPromptStubs(payload, prompts, refs, false));
}

/**
 * The whole record of a row, as every build read it: both texts and no stub. A new-shape row's
 * texts come from `session_prompts` on `handle` (two primary-key reads); an old-shape row's from its
 * payload. A stub whose text is missing from the table stays, so a writer that builds on this record
 * keeps the stored text (promptChangesOf) instead of clearing it.
 */
export function rowToSession(row: Record<string, any>): SessionRecord {
  return wholeRecordOf(row, null);
}

/** rowToSession, its prompt table read on `handle` (a transaction's, another file's). */
export function rowToSessionIn(handle: DatabaseType, row: Record<string, any>): SessionRecord {
  return wholeRecordOf(row, handle);
}

/**
 * The prompt texts record decodes read, by the table's own sha256 of each (session_prompts.sha256,
 * written with its body): a decode of a row whose texts are unchanged reads two short hashes and
 * hands back the strings it read before, instead of reading every text again as a new string.
 * 2026-12-06: the Mac server read 354 MB of prompt texts in ten minutes (14,041 reads, about 25 KB
 * each: the memory ledger's wire meter), most of it the same texts for the same sessions on every
 * lookup. A hash names one text, so the cache is right for any file and any session; it holds at
 * most PROMPT_TEXT_CACHE_CHARS characters, the least recently used going first.
 */
export const PROMPT_TEXT_CACHE_CHARS = 8 * 1024 * 1024;
const promptTexts = new Map<string, string>();
let promptTextChars = 0;
const promptTextStats = { hits: 0, reads: 0 };

function keepPromptText(sha: string, body: string): void {
  if (body.length > PROMPT_TEXT_CACHE_CHARS / 8) return;
  const had = promptTexts.get(sha);
  if (had !== undefined) { promptTexts.delete(sha); promptTextChars -= had.length; }
  promptTexts.set(sha, body);
  promptTextChars += body.length;
  while (promptTextChars > PROMPT_TEXT_CACHE_CHARS) {
    const oldest = promptTexts.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    promptTextChars -= promptTexts.get(oldest)!.length;
    promptTexts.delete(oldest);
  }
}

/** tablePrompts for a record decode: the texts by their hashes, read from the table only when not held. */
function decodePrompts(handle: DatabaseType, sid: string): SessionPrompts {
  const hashes = prepared(handle, 'SELECT field, sha256 FROM session_prompts WHERE claude_session_id = ?').all(sid) as Array<{ field: string; sha256: unknown }>;
  const out: SessionPrompts = {};
  let missing = false;
  for (const r of hashes) {
    const k = KEY_OF[r.field];
    if (!k) continue;
    const text = typeof r.sha256 === 'string' ? promptTexts.get(r.sha256) : undefined;
    if (text === undefined) { missing = true; break; }
    // Most recently used last.
    promptTexts.delete(r.sha256 as string);
    promptTexts.set(r.sha256 as string, text);
    out[k] = text;
  }
  if (!missing) { promptTextStats.hits++; return out; }
  promptTextStats.reads++;
  const rows = prepared(handle, 'SELECT field, body, sha256 FROM session_prompts WHERE claude_session_id = ?').all(sid) as Array<{ field: string; body: unknown; sha256: unknown }>;
  const read: SessionPrompts = {};
  for (const r of rows) {
    const k = KEY_OF[r.field];
    if (!k || typeof r.body !== 'string') continue;
    read[k] = r.body;
    // Kept only under the hash of this very body: a row whose hash column a past write left stale is never a key.
    if (typeof r.sha256 === 'string' && r.sha256 && promptSha256(r.body) === r.sha256) keepPromptText(r.sha256, r.body);
  }
  return read;
}

/** The decode cache's size and use (the memory ledger reads it). */
export function promptTextCacheStats(): { entries: number; chars: number; hits: number; reads: number } {
  return { entries: promptTexts.size, chars: promptTextChars, ...promptTextStats };
}

export function _resetPromptTextCacheForTesting(): void {
  promptTexts.clear();
  promptTextChars = 0;
  promptTextStats.hits = 0;
  promptTextStats.reads = 0;
}

/**
 * Who decodes a whole record with its prompt texts (rowToSession and the like): the callers ride the
 * `memory sample` line as `promptDecodesBy`. 2026-12-06: about 12,500 such decodes in ten minutes on the
 * Mac, across thousands of sessions, more than the text cache holds; most callers likely need no text.
 */
const notePromptDecode = copyCallerCounter('promptDecodes', 16, 6);

function wholeRecordOf(row: Record<string, any>, handle: DatabaseType | null): SessionRecord {
  const payload = payloadOf(row);
  const inPayload = promptsOf(payload);
  // A stub written beside its text and found without it: cleared by a build before the split, so
  // the table's copy is stale and is not read back (standingRef).
  const wantAasp = inPayload.appliedAppendSystemPrompt === undefined && !!standingRef(payload.appliedAppendSystemPromptRef);
  const wantPersona = inPayload.systemPrompt === undefined && !!standingRef(payload.profile?.systemPromptRef);
  if (!wantAasp && !wantPersona) return recordOf(row, withPromptTexts(payload, inPayload));
  const db = handle ?? getDb();
  if (db) notePromptDecode();
  const table = db && typeof row.claude_session_id === 'string' ? decodePrompts(db, row.claude_session_id) : {};
  const prompts = { ...inPayload };
  if (wantAasp && table.appliedAppendSystemPrompt !== undefined) prompts.appliedAppendSystemPrompt = table.appliedAppendSystemPrompt;
  if (wantPersona && table.systemPrompt !== undefined) prompts.systemPrompt = table.systemPrompt;
  const whole = withPromptTexts(payload, prompts);
  // A stub the table has no text for: kept (see above).
  if (wantAasp && prompts.appliedAppendSystemPrompt === undefined) whole.appliedAppendSystemPromptRef = payload.appliedAppendSystemPromptRef;
  if (wantPersona && prompts.systemPrompt === undefined && whole.profile) whole.profile = { ...whole.profile, systemPromptRef: payload.profile.systemPromptRef };
  return recordOf(row, whole);
}

/**
 * The row of a record: its columns and a payload with the stubs of `prompts`, and beside each stub
 * of a prompt `shape` names its text too (a build before the split reads it there): 'both' names
 * every prompt, 'stubs' none, a list the ones it names (putSessionRow: payloadKeepsText). The
 * record's own texts and stubs are ignored: the caller says what the stored prompts are. `shape`
 * 'texts' is the shape before the split (texts, no stub): the down migration's.
 */
function encodeSessionRow(
  session: Partial<SessionRecord>, prompts: SessionPrompts, refs: StoredPromptState['refs'] = {},
  shape: 'stubs' | 'both' | 'texts' | readonly PromptKey[] = promptPayloadMode === 'stubs' ? 'stubs' : 'both',
): Record<string, any> {
  const row: Record<string, any> = {};
  for (const [field, col] of Object.entries(FIELD_TO_COLUMN)) {
    if (!(field in session)) continue;
    const val = (session as Record<string, any>)[field];
    if (val === undefined) continue;
    row[col] = BOOLEAN_COLUMNS.has(col) ? (val ? 1 : 0) : val;
  }
  // The texts the payload keeps (beside their stubs) and the ones only their stub stands for.
  const kept: SessionPrompts = {};
  const stubbed: SessionPrompts = {};
  if (shape !== 'texts') {
    const keeps = shape === 'both' ? PROMPT_KEYS : shape === 'stubs' ? [] : shape;
    for (const k of PROMPT_KEYS) if (prompts[k] !== undefined) (keeps.includes(k) ? kept : stubbed)[k] = prompts[k];
  }
  // A stub alone is what a comparison reads, with its hash. A stub beside its text needs no hash and
  // says it sits there (`inline`, see standingRef).
  const shaped = shape === 'texts' ? withPromptTexts(session, prompts) : withPromptStubs(session, stubbed, refs);
  if (shape === 'texts') {
    // A stub whose text the table lacks stays: the row still reads as split, and the checks say so.
    if (prompts.appliedAppendSystemPrompt === undefined && session.appliedAppendSystemPromptRef) shaped.appliedAppendSystemPromptRef = session.appliedAppendSystemPromptRef;
    if (prompts.systemPrompt === undefined && session.profile?.systemPromptRef && shaped.profile) shaped.profile = { ...shaped.profile, systemPromptRef: session.profile.systemPromptRef };
  }
  const inlineRef = (text: string, persona: boolean): SessionPromptRef => ({ ...promptRefOf(text, persona, false), inline: true });
  if (kept.appliedAppendSystemPrompt !== undefined) {
    (shaped as Partial<SessionRecord>).appliedAppendSystemPromptRef = inlineRef(kept.appliedAppendSystemPrompt, false);
    (shaped as Partial<SessionRecord>).appliedAppendSystemPrompt = kept.appliedAppendSystemPrompt;
  }
  if (kept.systemPrompt !== undefined && shaped.profile) {
    shaped.profile = { ...shaped.profile, systemPromptRef: inlineRef(kept.systemPrompt, true), systemPrompt: kept.systemPrompt };
  }
  const payload: Record<string, any> = {};
  let hasPayload = false;
  for (const key of Object.keys(shaped)) {
    if (EXPLICIT_SESSION_KEYS.has(key) || NON_PERSISTED_KEYS.has(key)) continue;
    const val = (shaped as Record<string, any>)[key];
    if (val === undefined) continue;
    payload[key] = val;
    hasPayload = true;
  }
  // In the record's key order (session-payload-layout.ts); putSessionRow adds the spaces around it.
  if (hasPayload) row.payload = JSON.stringify(payload);
  else if ('payload' in session) row.payload = null; // explicit clear request
  // The stubs of the texts this payload holds, for the cache scan (none in release B's shape).
  row[PROMPT_TEXT_REFS_COLUMN] = textRefsColumnOf(shape === 'texts' ? prompts : kept, !!shaped.profile);
  // Full legacy records may reach the writer without the versioned fields: safe initial values
  // instead of NULL (status_revision is NOT NULL).
  if (typeof session.claudeSessionId === 'string') {
    if (row.status_revision === undefined) row.status_revision = 1;
    if (row.status_updated_at === undefined) {
      row.status_updated_at = session.last_status_change ?? session.lastActiveAt ?? session.startedAt ?? new Date().toISOString();
    }
  }
  return row;
}

/**
 * The row of a whole record, its own texts as its prompts (a fixture's or a script's raw row: the
 * store's own writes go through putSessionRow, which also writes `session_prompts`).
 */
export function sessionToRow(session: Partial<SessionRecord>): Record<string, any> {
  return encodeSessionRow(session, promptsOf(session));
}

// Re-export the column list so callers can build prepared statements without
// duplicating the ordering.
export const SESSION_COLUMNS: readonly string[] = EXPLICIT_SESSION_COLUMNS;

// ── The prompt table ───────────────────────────────────────────────────────

/**
 * Where a write leaves each prompt's text: in the payload too (release A's shape, which every build
 * reads) or only in `session_prompts`, its stub in the payload. Set by the strip gate
 * (session-prompt-gate.ts), which the leader asks once per open, past the boot burst:
 *
 *   - 'keep': each open starts here, the gate not asked yet. A prompt stays where it is: a text its
 *     payload holds stays there, a stripped one stays stripped, a new row's texts go in its payload.
 *     Stripping here would strip every live row by its next status write, the rows whose persona a
 *     downgraded build needs first; putting a stripped text back would undo an earlier open's strip
 *     on every row this window writes (before 2026-11-27 it did: a host's rows, written every few
 *     seconds and replayed at each restart, came back whole after every boot, and that boot's strip
 *     pass moved them again). Neither shape is less readable after the write than before it.
 *   - 'texts': the gate is closed (a build this home can go back to may not read the split): every
 *     text in its payload, a stripped one carried back from the table, as release A did.
 *   - 'stubs': the gate opened: only the stubs, and the strip pass moves the rest.
 *
 * It holds for the rest of the open; closeDb starts the next one at 'keep'.
 */
let promptPayloadMode: 'keep' | 'texts' | 'stubs' = 'keep';
/** May a write of this open leave a prompt text in a payload? (false once the gate opened) */
export function promptTextsInPayload(): boolean { return promptPayloadMode !== 'stubs'; }
/** The gate opened: writes from now on leave only the stubs in a payload (until the store closes). */
export function letPromptTextsLeavePayload(): void { promptPayloadMode = 'stubs'; }
/** The gate is closed: writes from now on keep every text in its payload too (until the store closes). */
export function keepPromptTextsInPayload(): void { promptPayloadMode = 'texts'; }

/**
 * The one rule of where a write leaves prompt `k`'s text (promptPayloadMode): in the payload too,
 * or only in the table. `stripped`: the row as stored has `k` only as a stub that stands for the
 * table's text.
 */
function payloadKeepsText(stripped: boolean): boolean {
  return promptPayloadMode === 'texts' || (promptPayloadMode === 'keep' && !stripped);
}

/** The column with the stubs of the texts a row's payload holds (session-prompts.ts textRefsColumnOf). */
export const PROMPT_TEXT_REFS_COLUMN = 'prompt_text_refs';
const textRefsColumnOn = new WeakMap<DatabaseType, boolean>();
/** Does this handle's sessions table have it? (a fixture's own table may not; the store's always does) */
function hasTextRefsColumn(handle: DatabaseType): boolean {
  let has = textRefsColumnOn.get(handle);
  if (has === undefined) {
    has = (handle.pragma('table_info(sessions)') as Array<{ name: string }>).some((c) => c.name === PROMPT_TEXT_REFS_COLUMN);
    textRefsColumnOn.set(handle, has);
  }
  return has;
}

/** The table's field names of the two texts. */
const FIELD_OF: Record<PromptKey, string> = { appliedAppendSystemPrompt: 'appliedAppendSystemPrompt', systemPrompt: 'profile.systemPrompt' };
const KEY_OF: Record<string, PromptKey> = { appliedAppendSystemPrompt: 'appliedAppendSystemPrompt', 'profile.systemPrompt': 'systemPrompt' };

/** Each text the table keeps for `sid`. */
function tablePrompts(handle: DatabaseType, sid: string): SessionPrompts {
  const rows = prepared(handle, 'SELECT field, body FROM session_prompts WHERE claude_session_id = ?').all(sid) as Array<{ field: string; body: string }>;
  const out: SessionPrompts = {};
  for (const r of rows) {
    const k = KEY_OF[r.field];
    if (k && typeof r.body === 'string') out[k] = r.body;
  }
  return out;
}


/** What a row holds of its prompts now: each text its payload holds, the stub of each it does not, and whether it has a profile. */
export interface StoredPromptState {
  texts: SessionPrompts;
  refs: { appliedAppendSystemPrompt?: SessionPromptRef; systemPrompt?: SessionPromptRef };
  /** A stub written beside its text, found without it: cleared by a build before the split (its table row is stale). */
  cleared: PromptKey[];
  row: boolean;
}

/** A row's stored prompt state from its parsed payload (its texts, the stubs that stand for one, the cleared ones). */
function storedStateOf(texts: SessionPrompts, payload: Record<string, any>): StoredPromptState {
  const out: StoredPromptState = { texts: { ...texts }, refs: {}, cleared: [], row: true };
  const take = (k: PromptKey, ref: unknown) => {
    if (texts[k] !== undefined) return;
    const standing = standingRef(ref);
    if (standing) out.refs[k] = standing;
    else if (ref && typeof ref === 'object') out.cleared.push(k);
  };
  take('appliedAppendSystemPrompt', payload.appliedAppendSystemPromptRef);
  take('systemPrompt', payload.profile?.systemPromptRef);
  return out;
}

function storedPromptState(handle: DatabaseType, sid: string): StoredPromptState {
  // One parse in SQLite and one in JS: the four values as one JSON array (a writer reads this on
  // every write, so not one json_valid and json_extract per value).
  const r = prepared(handle, `SELECT 1 AS here, CASE WHEN instr(payload, 'ystemPrompt') > 0 AND json_valid(payload)
      THEN json_extract(payload, '$.appliedAppendSystemPrompt', '$.profile.systemPrompt', '$.appliedAppendSystemPromptRef', '$.profile.systemPromptRef') END AS v
    FROM sessions WHERE claude_session_id = ?`).get(sid) as { here: number; v: string | null } | undefined;
  const out: StoredPromptState = { texts: {}, refs: {}, cleared: [], row: !!r };
  if (!r?.v) return out;
  let a: unknown, p: unknown, ar: unknown, pr: unknown;
  try { [a, p, ar, pr] = JSON.parse(r.v) as unknown[]; } catch { return out; }
  const take = (k: PromptKey, text: unknown, ref: unknown) => {
    if (typeof text === 'string') { out.texts[k] = text; return; }
    const standing = standingRef(ref);
    if (standing) out.refs[k] = standing;
    else if (ref && typeof ref === 'object') out.cleared.push(k);
  };
  take('appliedAppendSystemPrompt', a, ar);
  take('systemPrompt', p, pr);
  return out;
}

/**
 * Both prompts of `sid` as stored, inside or outside a transaction on `handle`: a payload's text
 * where it holds one (it is the newer, see above), else the table's.
 */
export function readSessionPrompts(handle: DatabaseType, sid: string): SessionPrompts {
  const state = storedPromptState(handle, sid);
  if (!state.row) return {};
  const out: SessionPrompts = { ...state.texts };
  // The table only for a stub that stands for its text (never one a build before the split cleared).
  if (PROMPT_KEYS.some((k) => out[k] === undefined && state.refs[k])) {
    const table = tablePrompts(handle, sid);
    for (const k of PROMPT_KEYS) if (out[k] === undefined && state.refs[k] && table[k] !== undefined) out[k] = table[k];
  }
  return out;
}

/** What the writes of this process cost since it started (the `memory sample` line's sessionStore note). */
// columnsResized: updates in which a column other than the payload changed the size it takes in the row
// (a text's bytes, an integer's width, a value that became NULL or came back), which the payload's
// spaces make up for (session-payload-layout.ts). payloadResized: payload writes that did not keep the
// row's size: their share of rowsUpdated is the share of updates the in-place rewrite does not reach.
const writeStats = { writes: 0, writeMs: 0, writeMaxMs: 0, payloadBytesWritten: 0, promptRowsWritten: 0, shadowMismatches: 0, rowsSame: 0, rowsUpdated: 0, payloadResized: 0, columnsResized: 0 };
export function sessionRowWriteStats(): Readonly<typeof writeStats> { return { ...writeStats }; }
export function _resetSessionRowWriteStatsForTesting(): void { for (const k of Object.keys(writeStats) as (keyof typeof writeStats)[]) writeStats[k] = 0; }

/**
 * The one writer of a session row (every INSERT, REPLACE and whole-row UPDATE of `sessions` is this
 * one), and of its prompt rows, in the caller's transaction on `handle`. `changes` names the
 * prompts the caller sets or clears; every other prompt stays as stored (`from`: the row to read it
 * from, a rename's or a copy's old id). A prompt row is written only when its text differs from the
 * stored one. A persona needs a profile: a record without one has none. A row stored as this write
 * would leave it is not written again, and a stored row that differs is changed where it is, in the
 * columns that differ (columnsThatDiffer): only a row not stored yet is inserted. False: the write
 * changed nothing (neither the row nor a prompt row).
 */
export function putSessionRow(
  handle: DatabaseType, session: SessionRecord, changes: PromptChanges = {},
  opts: { from?: string; insert?: boolean; stored?: StoredPromptState } = {},
): boolean {
  const t0 = performance.now();
  // A code or a password never names a session, whoever wrote the title (credential-text.ts). The
  // record itself takes the masked title, so what the writer returns and broadcasts agrees with the row.
  // Its original is kept for a better rule (credential-originals.ts).
  if (session.title) session.title = keepMasked({ kind: 'session', key: session.claudeSessionId, field: 'title' }, session.title, 'written');
  const sid = session.claudeSessionId;
  const source = opts.from ?? sid;
  // `stored`: the writer's own read of this row in this transaction (decodeSessionRow's `out`).
  const stored = (!opts.from && opts.stored) || storedPromptState(handle, source);
  // Each prompt after this write (`after`: its text; `refs`: a stub whose text this write does not
  // read), the ones whose text the payload keeps (`kept`), and the table writes it takes.
  const after: SessionPrompts = {};
  const refs: StoredPromptState['refs'] = {};
  const kept: PromptKey[] = [];
  const sets: SessionPrompts = {};
  const clears: PromptKey[] = [];
  let table: SessionPrompts | null = null;
  const fromTable = (k: PromptKey): string | undefined => (table ??= tablePrompts(handle, source))[k];
  for (const k of PROMPT_KEYS) {
    const c = changes[k];
    if (k === 'systemPrompt' && !session.profile) {
      // A persona lives in its profile: a record without one has none.
      if (c != null || stored.texts.systemPrompt !== undefined || stored.refs.systemPrompt) clears.push(k);
      continue;
    }
    if (c === null) { clears.push(k); continue; }
    const inPayload = payloadKeepsText(stored.texts[k] === undefined && !!stored.refs[k]);
    if (inPayload) kept.push(k);
    if (typeof c === 'string') { after[k] = c; sets[k] = c; continue; }
    // Cleared by a build before the split: its stale table row goes too.
    if (stored.cleared.includes(k)) { clears.push(k); continue; }
    const text = stored.texts[k];
    if (text !== undefined) {
      after[k] = text;
      // A text only an old-shape payload holds moves into the table when the payload stops holding
      // it (release B), and goes with the row to its new id.
      if (!inPayload || opts.from) sets[k] = text;
      continue;
    }
    if (!stored.refs[k]) continue;
    // A new-shape row: a closed gate carries the table's text into the payload; a move takes it along.
    const t = inPayload || opts.from ? fromTable(k) : undefined;
    if (t === undefined) { refs[k] = stored.refs[k]; continue; }
    if (inPayload) after[k] = t;
    else refs[k] = stored.refs[k];
    if (opts.from) sets[k] = t;
  }
  const row = encodeSessionRow(session, after, refs, kept);
  const cols = [...EXPLICIT_SESSION_COLUMNS, 'payload', ...(hasTextRefsColumn(handle) ? [PROMPT_TEXT_REFS_COLUMN] : [])];
  const bound: Record<string, unknown> = {};
  for (const c of cols) bound[c] = row[c] === undefined ? null : row[c];
  const names = cols.join(', ');
  const values = cols.map((c) => '@' + c).join(', ');
  // A row stored as this write would leave it is left alone; one that differs is updated in the
  // columns that differ; one not stored (or one this writer may not compare) takes the whole row.
  const compared = opts.insert ? null : columnsThatDiffer(handle, cols, bound, session);
  const differ = compared?.differ ?? null;
  const same = differ?.length === 0;
  // A payload this write stores keeps its place and the row its size when it fits, also when it is
  // another column that changed its size (session-payload-layout.ts).
  const sizes = compared && differ!.length > 0 ? columnSizesOf(cols, bound) : null;
  const resized = sizes !== null && sizes !== compared!.columnSizes;
  if (resized) writeStats.columnsResized += 1;
  if (typeof bound.payload === 'string' && (differ === null || differ.includes('payload') || resized)) {
    const stored = compared?.payload ?? null;
    const shift = resized ? columnBytesOf(sizes!) - columnBytesOf(compared!.columnSizes) : 0;
    const named = differ === null || differ.includes('payload');
    if (named || (shift !== 0 && stored !== null && stored.bytes >= LEAD_MIN_BYTES)) {
      bound.payload = paddedPayload(bound.payload, stored, shift);
      if (!named) differ!.push('payload');
      if (stored && Buffer.byteLength(bound.payload as string, 'utf8') !== stored.bytes - shift) writeStats.payloadResized += 1;
    }
  }
  let updated = false;
  if (differ?.length) {
    // One statement per set of columns that differ, the least lately used let go (a Map keeps the order its keys were set in).
    let kept = updateStatements.get(handle);
    if (!kept) updateStatements.set(handle, kept = new Map());
    const key = differ.join(',');
    let stmt = kept.get(key);
    if (stmt) kept.delete(key);
    else {
      stmt = handle.prepare(`UPDATE sessions SET ${differ.map((c) => `${c} = @${c}`).join(', ')} WHERE claude_session_id = @claude_session_id`);
      if (kept.size >= UPDATE_STATEMENTS_MAX) kept.delete(kept.keys().next().value as string);
    }
    kept.set(key, stmt);
    const changedValues: Record<string, unknown> = { claude_session_id: bound.claude_session_id };
    for (const c of differ) changedValues[c] = bound[c];
    // No row took it (it cannot be: the compare just read it): the whole row is written below.
    updated = Number(stmt.run(changedValues).changes ?? 0) > 0;
  }
  if (!same && !updated) handle.prepare(opts.insert ? `INSERT INTO sessions (${names}) VALUES (${values})` : `INSERT OR REPLACE INTO sessions (${names}) VALUES (${values})`).run(bound);
  // After the row: a host's own-row triggers on the prompt table ask that the row is its own.
  let promptRows = 0;
  for (const k of clears) {
    promptRows += Number(prepared(handle, 'DELETE FROM session_prompts WHERE claude_session_id = ? AND field = ?').run(sid, FIELD_OF[k]).changes ?? 0);
  }
  for (const k of PROMPT_KEYS) {
    const text = sets[k];
    if (text === undefined) continue;
    if (!writePromptRow(handle, sid, k, text)) continue;
    promptRows += 1;
    if (kept.includes(k)) shadowCheck(handle, sid, k);
  }
  writeStats.promptRowsWritten += promptRows;
  // A write that changed nothing is not one: counted apart, with none of the payload's bytes.
  if (same && promptRows === 0) { writeStats.rowsSame += 1; return false; }
  const ms = performance.now() - t0;
  writeStats.writes += 1;
  writeStats.writeMs += ms;
  if (ms > writeStats.writeMaxMs) writeStats.writeMaxMs = ms;
  if (updated) writeStats.rowsUpdated += 1;
  // The payload's bytes count only when the statement wrote it: an update of other columns leaves it where it is.
  if (!same && (!updated || differ!.includes('payload'))) writeStats.payloadBytesWritten += typeof bound.payload === 'string' ? Buffer.byteLength(bound.payload, 'utf8') : 0;
  return true;
}

/**
 * The columns in which `sid`'s stored row differs from the values this write binds (every explicit
 * column, the payload's text, the stubs column): none when the write would put the same row back.
 * Null: no row is stored, or this writer may not compare it (below): the whole row is written.
 *
 * Why (2026-12-09): the live server wrote 89 GiB to disk in a day, its files no larger.
 * sessions.sqlite took 50 MiB of it in ten minutes: 2,087 row writes of a 27 KB payload each, most
 * of them a host's facts merged into a row they did not change (1,430 facts in those ten minutes).
 * A REPLACE deletes the row and inserts it again, so each one rewrote the payload's overflow
 * pages and every index entry of the row for nothing. 2026-12-10: the writes that did change the
 * row were still REPLACEs, 16 pages each for a 24 KB payload; an UPDATE of the columns that differ
 * keeps the row's place, leaves the index entries of the other columns alone, leaves the payload's
 * pages alone when it is not one of them, and when it is and keeps its length writes only the
 * pages whose bytes changed (2 to 9 pages a write).
 *
 * One primary-key seek that compares inside SQLite (the stored payload never becomes a JS string:
 * the store's reads are bounded, tests/core/session-store-prompt-readers.test.ts), against the row
 * as it is NOW on `handle`, never a row the caller read earlier: two writes of one id in a
 * transaction (A to B, then back to A) must both be made. On a host's own-row writer, outside a
 * copy write, only a row of that host is compared: a write of any other row still reaches the
 * REPLACE, whose triggers refuse it as before (and a row of another owner written as this host's
 * is refused by the UPDATE's own trigger, on the row as stored). A copy write (copyWrite, the
 * guard aside) compares every row: the leader's rows of a put are updated in place, or left alone.
 *
 * What an UPDATE leaves that a REPLACE did not: the row's rowid; a column of an older table that
 * no build names any more (a REPLACE set it NULL, nothing reads it); and the one-session-per-task
 * triggers run only when `task_id` or `archive_reason` is one of the columns written, which are
 * the two columns their rule reads (sessions/one-session-per-task.ts).
 */
function columnsThatDiffer(
  handle: DatabaseType, cols: readonly string[], bound: Record<string, unknown>, session: SessionRecord,
): { differ: string[]; payload: StoredPayload | null; columnSizes: string } | null {
  // The own-row guard would refuse another row's UPDATE: the whole row goes in, and its triggers say
  // no. A copy write (the guard aside) compares like any other writer.
  if (copyWriteDepth === 0 && ownRows?.guarded === handle && !(bound.host === ownRows.hostKey && session.judge === 'host')) return null;
  const key = cols.join(',');
  let sql = differSql.get(key);
  if (!sql) {
    // `IS`: a NULL equals a NULL. The id by `=`, so the seek is the primary key's. The payload is
    // compared without the spaces around it (session-payload-layout.ts), and its stored byte length
    // and the spaces in front come along, for the padding of the text that replaces it.
    const same = (c: string) => (c === 'payload' ? `trim(payload, ' ') IS @payload AS payload` : `${c} IS @${c} AS ${c}`);
    sql = `SELECT ${cols.filter((c) => c !== 'claude_session_id').map(same).join(', ')},
        CASE WHEN typeof(payload) = 'text' THEN length(CAST(payload AS BLOB)) END AS ${STORED_PAYLOAD_BYTES},
        CASE WHEN typeof(payload) = 'text' THEN max(instr(payload, '{') - 1, 0) END AS ${STORED_PAYLOAD_LEAD},
        ${cols.filter((c) => !UNSIZED_COLUMNS.has(c)).map(storedSizeSql).join(` || ',' || `)} AS ${STORED_COLUMN_BYTES}
      FROM sessions WHERE claude_session_id = @claude_session_id`;
    differSql.set(key, sql);
  }
  const equal = prepared(handle, sql).get(bound) as Record<string, unknown> | undefined;
  if (!equal) return null;
  const stored = equal[STORED_PAYLOAD_BYTES];
  return {
    differ: Object.keys(equal).filter((c) => c !== STORED_PAYLOAD_BYTES && c !== STORED_PAYLOAD_LEAD && c !== STORED_COLUMN_BYTES && Number(equal[c]) !== 1),
    payload: typeof stored === 'number' || typeof stored === 'bigint' ? { bytes: Number(stored), lead: Number(equal[STORED_PAYLOAD_LEAD]) } : null,
    columnSizes: String(equal[STORED_COLUMN_BYTES] ?? ''),
  };
}
/** The names columnsThatDiffer gives the stored payload's byte length, the spaces in front of it and its other columns' sizes (no columns of the table). */
const STORED_PAYLOAD_BYTES = 'stored_payload_bytes__';
const STORED_PAYLOAD_LEAD = 'stored_payload_lead__';
const STORED_COLUMN_BYTES = 'stored_column_bytes__';
/** Not in the column sum: the id never changes, the payload is measured on its own. */
const UNSIZED_COLUMNS = new Set(['claude_session_id', 'payload']);
/**
 * The size a stored value takes in SQLite's record format: a text's or blob's bytes, an integer's
 * width (0 for 0 and 1, then 1, 2, 3, 4, 6 or 8 bytes), 8 for a real, and `n` for NULL (which takes
 * none, but a NULL that becomes 0 still changes the header). One per column, comma-separated.
 */
function storedSizeSql(c: string): string {
  return `CASE typeof(${c}) WHEN 'null' THEN 'n' WHEN 'text' THEN length(CAST(${c} AS BLOB)) WHEN 'blob' THEN length(${c}) WHEN 'real' THEN 8
    ELSE CASE WHEN ${c} BETWEEN 0 AND 1 THEN 0 WHEN ${c} BETWEEN -128 AND 127 THEN 1 WHEN ${c} BETWEEN -32768 AND 32767 THEN 2
      WHEN ${c} BETWEEN -8388608 AND 8388607 THEN 3 WHEN ${c} BETWEEN -2147483648 AND 2147483647 THEN 4
      WHEN ${c} BETWEEN -140737488355328 AND 140737488355327 THEN 6 ELSE 8 END END`;
}
/** storedSizeSql of the values a write binds, in JS (a column's affinity aside: only the stat reads it). */
function columnSizesOf(cols: readonly string[], bound: Record<string, unknown>): string {
  const out: Array<string | number> = [];
  for (const c of cols) {
    if (UNSIZED_COLUMNS.has(c)) continue;
    const v = bound[c];
    if (v === null || v === undefined) out.push('n');
    else if (typeof v === 'string') out.push(Buffer.byteLength(v, 'utf8'));
    else if (typeof v === 'bigint' || (typeof v === 'number' && Number.isInteger(v))) {
      const n = Number(v);
      out.push(n >= 0 && n <= 1 ? 0 : n >= -128 && n <= 127 ? 1 : n >= -32768 && n <= 32767 ? 2 : n >= -8388608 && n <= 8388607 ? 3
        : n >= -2147483648 && n <= 2147483647 ? 4 : n >= -140737488355328 && n <= 140737488355327 ? 6 : 8);
    } else if (typeof v === 'number') out.push(8);
    else if (typeof v === 'boolean') out.push(0);
    else out.push(Buffer.isBuffer(v) || v instanceof Uint8Array ? v.byteLength : 'n');
  }
  return out.join(',');
}
/** The bytes of those columns in the row, their part of its header included (a size over 57 is a text's). */
function columnBytesOf(sizes: string): number {
  let bytes = 0;
  for (const size of sizes.split(',')) {
    const n = size === 'n' ? 0 : Number(size);
    bytes += n + varintBytes(n > 57 ? textSerial(n) : 0);
  }
  return bytes;
}
/** columnsThatDiffer's statement text per column list (two at most: with the stubs column, and a fixture's table without it). */
const differSql = new Map<string, string>();

/** The most UPDATE statements putSessionRow keeps per connection, one per set of columns that differ (a turn's, a status change's, a title's: a few dozen in practice). */
const UPDATE_STATEMENTS_MAX = 64;
const updateStatements = new WeakMap<DatabaseType, Map<string, import('../lib/sqlite.js').Statement>>();

/** Keep `text` as `sid`'s prompt `k`, unless the table holds it already (its hash). True: written. */
function writePromptRow(handle: DatabaseType, sid: string, k: PromptKey, text: string): boolean {
  const sha = promptSha256(text);
  if (prepared(handle, 'SELECT sha256 FROM session_prompts WHERE claude_session_id = ? AND field = ?', 'pluck').get(sid, FIELD_OF[k]) === sha) return false;
  prepared(handle, 'INSERT OR REPLACE INTO session_prompts (claude_session_id, field, body, sha256, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(sid, FIELD_OF[k], text, sha, new Date().toISOString());
  return true;
}

/** Release A's check after a prompt write: the table's text is the payload's. A mismatch is logged (zero over A's day gates B). */
function shadowCheck(handle: DatabaseType, sid: string, k: PromptKey): void {
  const path = k === 'appliedAppendSystemPrompt' ? '$.appliedAppendSystemPrompt' : '$.profile.systemPrompt';
  const r = prepared(handle, `SELECT (SELECT body FROM session_prompts WHERE claude_session_id = ?1 AND field = ?2) AS body,
      (SELECT CASE WHEN json_valid(payload) THEN json_extract(payload, ?3) END FROM sessions WHERE claude_session_id = ?1) AS text`)
    .get(sid, FIELD_OF[k], path) as { body: unknown; text: unknown } | undefined;
  if (r && r.body === r.text) return;
  writeStats.shadowMismatches += 1;
  log.session.warn('session prompts: the table and the payload differ after a prompt write', {
    sessionId: sid, field: FIELD_OF[k],
    tableBytes: typeof r?.body === 'string' ? Buffer.byteLength(r.body) : null, payloadBytes: typeof r?.text === 'string' ? Buffer.byteLength(r.text) : null,
  });
}

/** Delete `sid`'s prompt rows (with its row, in the same transaction, before the row goes: a host's triggers ask for its row). */
export function deleteSessionPrompts(handle: DatabaseType, sid: string): void {
  prepared(handle, 'DELETE FROM session_prompts WHERE claude_session_id = ?').run(sid);
}

/**
 * The sessions whose prompt rows outlived their session row, read off the loop thread: the
 * anti-join reads the whole prompt table (a leader's start on a cold file of the user's size,
 * 2026-12-14: 16 MB read, 12.8 MB of it from storage, 1.3 s on the loop as one DELETE). It reads
 * their texts too, so the pages the loop's DELETE frees are in the OS cache when it runs (without:
 * up to 244 KB from storage a batch of 25 sessions in the leader's start guard).
 */
export async function orphanPromptSessionIdsOffLoop(): Promise<string[]> {
  const rows = await readMaintenanceRowsOffLoop('the sweep', 'SELECT claude_session_id AS sid, sum(length(body)) AS chars FROM session_prompts WHERE claude_session_id NOT IN (SELECT claude_session_id FROM sessions) GROUP BY claude_session_id');
  return rows.map((r) => String(r.sid));
}

/** The prompt rows of `sids`, each session's only while its session row is still gone (one may be back since the read). */
export function sweepSessionPromptsOf(handle: DatabaseType, sids: readonly string[]): number {
  const del = prepared(handle, 'DELETE FROM session_prompts WHERE claude_session_id = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE claude_session_id = ?)');
  let n = 0;
  for (const sid of sids) n += Number(del.run(sid, sid).changes ?? 0);
  return n;
}

/**
 * The rowids of the rows a refs pass fills (fillTextRefsBatch), read off the loop thread: no index
 * names them, so finding them reads every row (12 MB on a leader's start of the user's size,
 * 2026-12-14, in the pass's first batch on the loop). None once a store was filled.
 */
export async function textRefsRowidsOffLoop(): Promise<number[]> {
  const handle = getDb();
  if (!handle || !hasTextRefsColumn(handle)) return [];
  const rows = await readMaintenanceRowsOffLoop('the refs fill', `SELECT rowid AS rid FROM sessions WHERE ${PROMPT_TEXT_REFS_COLUMN} IS NULL ORDER BY rowid`);
  return rows.map((r) => Number(r.rid));
}

/**
 * The rowids of the rows a strip pass moves (a text at its own path in the payload, STRIP_PROMPT_ROW)
 * or an unsplit pass gives their texts back (a stub only the table has a text for), read off the
 * loop thread, in order: no index names them, so finding them reads every row's payload. A store
 * already stripped has none, and its pass then runs no batch: the first batch's search for them read
 * every payload on the loop, under the session write lock, at each leader's store open
 * (promptBatch, a cold file: hundreds of ms). The batch asks the same test again.
 */
export async function promptPassRowidsOffLoop(kind: 'strip' | 'unsplit'): Promise<number[]> {
  if (!getDb()) return [];
  const rows = await readMaintenanceRowsOffLoop(`the ${kind} pass`, `SELECT rowid AS rid FROM sessions WHERE ${promptPassRow(kind)} ORDER BY rowid`);
  return rows.map((r) => Number(r.rid));
}

/** The rows a strip or an unsplit pass changes: its list's test and its batch's. */
function promptPassRow(kind: 'strip' | 'unsplit'): string {
  return kind === 'strip' ? STRIP_PROMPT_ROW : SPLIT_PROMPT_ROW;
}

/** Tests: the message every maintenance read off the loop fails with (null: they read). */
let maintenanceReadFailure: string | null = null;
export function _failMaintenanceReadsForTesting(message: string | null): void {
  maintenanceReadFailure = message;
}

/**
 * The rows of a maintenance pass's statement (the rows a fill, a strip or an unsplit changes, the
 * sessions a sweep frees), read on a worker thread, with no read on the loop when the worker fails
 * or is late (readSessionRowsOffLoop has one): each such statement reads every row, the cost the read
 * is off the loop for. It throws instead: the pass is given up for this open (armPromptJob logs it)
 * and the next open's tries again.
 */
async function readMaintenanceRowsOffLoop(pass: string, sql: string): Promise<Record<string, any>[]> {
  const handle = getDb();
  if (!handle) return [];
  try {
    if (maintenanceReadFailure !== null) throw new Error(maintenanceReadFailure);
    return ((await readOffThread(handle, [{ sql }])) as Record<string, any>[][])[0] ?? [];
  } catch (err) {
    throw new Error(`${pass}: its read off the loop thread failed, so it waits for the next open: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** The marker a finished strip pass leaves (diagnostics and the rollback check; no reader gates on it). */
export const PROMPT_SPLIT_MARKER = 'prompt-split-v1';

/** One batch of a strip pass: what it did and where the next one starts. */
export interface PromptBatch { ids: string[]; lastRowid: number; done: boolean; rows: number; bytesMoved: number }

/**
 * One strip batch, in the caller's transaction on `handle`: the next rows of `only` (the rowids
 * promptPassRowidsOffLoop('strip') read) after `afterRowid` whose payload still holds a text, each
 * written as the new shape (its texts in the table, the stubs in its payload), until `maxRows` or
 * `budgetMs`. A row whose text-like match was not a prompt is passed by, and so is one stripped since.
 */
export function stripPromptBatch(handle: DatabaseType, only: readonly number[], afterRowid: number, maxRows = 25, budgetMs = 15): PromptBatch {
  return promptBatch(handle, only, afterRowid, maxRows, budgetMs, 'strip');
}

/**
 * One batch of the down migration (`walnut sessions-prompts unsplit`): the next rows whose payload
 * has a stub without its text get the table's text back in their payload, the old shape any build
 * reads. The table is kept.
 */
export function unsplitPromptBatch(handle: DatabaseType, only: readonly number[], afterRowid: number, maxRows = 25, budgetMs = 15): PromptBatch {
  return promptBatch(handle, only, afterRowid, maxRows, budgetMs, 'unsplit');
}

function promptBatch(handle: DatabaseType, only: readonly number[], afterRowid: number, maxRows: number, budgetMs: number, kind: 'strip' | 'unsplit'): PromptBatch {
  const t0 = performance.now();
  const out: PromptBatch = { ids: [], lastRowid: afterRowid, done: true, rows: 0, bytesMoved: 0 };
  // Each row looked up by its rowid, never a search over the rows between them; the test is asked
  // again, so a row another write moved since the read is passed by.
  const pick = only.filter((r) => r > afterRowid).slice(0, maxRows);
  if (pick.length === 0) return out;
  const where = promptPassRow(kind);
  const rows = prepared(handle, `SELECT rowid AS rid, * FROM sessions WHERE rowid IN (${pick.map(() => '?').join(', ')}) AND (${where}) ORDER BY rowid`).all(...pick) as Array<Record<string, any>>;
  let cut = false;
  for (const raw of rows) {
    out.lastRowid = Number(raw.rid);
    const sid = String(raw.claude_session_id);
    const before = typeof raw.payload === 'string' ? raw.payload : '';
    // The strip's row as stored: the texts its payload holds, and the stub of each text it does not
    // (a row a build before the split wrote one text into after a strip keeps the other only in the
    // table: that stub must stay, or nothing reads the table's text again).
    const parsed = kind === 'strip' ? payloadOf(raw) : null;
    const stored = parsed ? storedStateOf(promptsOf(parsed), parsed) : null;
    const prompts = stored ? stored.texts : readSessionPrompts(handle, sid);
    // Matched on a text-like string that is no prompt: nothing to move, the cursor passes it.
    if (kind === 'strip' && prompts.appliedAppendSystemPrompt === undefined && prompts.systemPrompt === undefined) continue;
    const record = decodeSessionRow(raw);
    const row = encodeSessionRow(record, prompts, stored?.refs ?? {}, kind === 'unsplit' ? 'texts' : 'stubs');
    // Its new size, with the headroom every row write leaves (session-payload-layout.ts).
    if (typeof row.payload === 'string') row.payload = paddedPayload(row.payload, null);
    if (hasTextRefsColumn(handle)) {
      prepared(handle, `UPDATE sessions SET payload = ?, ${PROMPT_TEXT_REFS_COLUMN} = ? WHERE claude_session_id = ?`).run(row.payload ?? null, row[PROMPT_TEXT_REFS_COLUMN], sid);
    } else prepared(handle, 'UPDATE sessions SET payload = ? WHERE claude_session_id = ?').run(row.payload ?? null, sid);
    if (kind === 'strip') for (const k of PROMPT_KEYS) if (prompts[k] !== undefined) writePromptRow(handle, sid, k, prompts[k]!);
    // A text a build before the split cleared beside its inline stub: its table row is stale.
    for (const k of stored?.cleared ?? []) prepared(handle, 'DELETE FROM session_prompts WHERE claude_session_id = ? AND field = ?').run(sid, FIELD_OF[k]);
    out.ids.push(sid);
    out.rows += 1;
    out.bytesMoved += Math.abs(Buffer.byteLength(before, 'utf8') - Buffer.byteLength(String(row.payload ?? ''), 'utf8'));
    if (performance.now() - t0 >= budgetMs) { cut = raw !== rows[rows.length - 1]; break; }
  }
  // The whole pick handled (moved, passed by, or moved since): the next batch starts after it.
  if (!cut) out.lastRowid = pick[pick.length - 1]!;
  out.done = !only.some((r) => r > out.lastRowid);
  return out;
}

/**
 * One batch of the column fill: the next rows whose `prompt_text_refs` is NULL (every row before
 * release A's first pass, and a row a build before the split wrote since) get the stubs of the texts
 * their payload holds, measured by SQLite (no text reaches JS). Only that column changes.
 */
export function fillTextRefsBatch(handle: DatabaseType, only: readonly number[], afterRowid: number, maxRows = 25, budgetMs = 15): PromptBatch {
  const t0 = performance.now();
  const out: PromptBatch = { ids: [], lastRowid: afterRowid, done: true, rows: 0, bytesMoved: 0 };
  if (!hasTextRefsColumn(handle)) return out;
  // `only`: the rowids to fill, as read off the loop (textRefsRowidsOffLoop), in order: each looked up
  // by its rowid, never a scan over the rows between them. One filled since is passed by.
  const pick = only.filter((r) => r > afterRowid).slice(0, maxRows);
  if (pick.length === 0) return out;
  const rows = prepared(handle, `SELECT rid, claude_session_id, has_profile, ${TEXT_SIZE_COLUMNS} FROM (
      SELECT rowid AS rid, claude_session_id, payload, coalesce(${HAS_PROMPT_TEXT} AND json_valid(payload), 0) AS g,
        coalesce(CASE WHEN json_valid(payload) THEN json_type(payload, '$.profile') = 'object' END, 0) AS has_profile
      FROM sessions WHERE rowid IN (${pick.map(() => '?').join(', ')}) AND ${PROMPT_TEXT_REFS_COLUMN} IS NULL ORDER BY rowid LIMIT ? OFFSET 0)`)
    .all(...pick, maxRows) as Array<Record<string, any>>;
  const set = prepared(handle, `UPDATE sessions SET ${PROMPT_TEXT_REFS_COLUMN} = ? WHERE claude_session_id = ? AND ${PROMPT_TEXT_REFS_COLUMN} IS NULL`);
  let cut = false;
  for (const r of rows) {
    out.lastRowid = Number(r.rid);
    const refs: Record<string, SessionPromptRef> = {};
    if (typeof r.aasp_bytes === 'number') refs.appliedAppendSystemPrompt = { bytes: r.aasp_bytes };
    if (typeof r.persona_bytes === 'number' && r.has_profile === 1) refs.systemPrompt = { bytes: r.persona_bytes, blank: r.persona_blank === 1 };
    set.run(JSON.stringify(refs), String(r.claude_session_id));
    out.ids.push(String(r.claude_session_id));
    out.rows += 1;
    if (performance.now() - t0 >= budgetMs) { cut = out.rows < rows.length; break; }
  }
  // The whole pick handled (its rows filled, or filled since): the next batch starts after it.
  if (!cut) out.lastRowid = pick[pick.length - 1]!;
  out.done = !only.some((r) => r > out.lastRowid);
  return out;
}

/**
 * After something rewrote prompt texts in place (the leader switch's path rewrite,
 * leader/switch/home-paths.ts): each prompt row's hash, each payload stub's size and hash, and
 * each row's `prompt_text_refs` made to match the texts again. Only what differs changes, so a
 * second run changes nothing. It reads every prompt and every row with one: for an offline home
 * (no server on it), run only when a text changed. Returns the rows changed.
 */
export function refreshPromptStubsIn(handle: DatabaseType, changedTables?: ReadonlySet<string>): number {
  // `changedTables`: the tables the caller changed; nothing to do unless one holds a prompt text.
  if (changedTables && !changedTables.has('sessions') && !changedTables.has('session_prompts')) return 0;
  const has = (t: string) => !!handle.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  if (!has('sessions')) return 0;
  let n = 0;
  const table = new Map<string, SessionPrompts>();
  if (has('session_prompts')) {
    const setSha = handle.prepare('UPDATE session_prompts SET sha256 = ? WHERE claude_session_id = ? AND field = ?');
    for (const r of handle.prepare('SELECT claude_session_id AS sid, field, body, sha256 FROM session_prompts').all() as Array<{ sid: string; field: string; body: unknown; sha256: unknown }>) {
      const k = KEY_OF[r.field];
      if (!k || typeof r.body !== 'string') continue;
      const sha = promptSha256(r.body);
      if (sha !== r.sha256) n += Number(setSha.run(sha, r.sid, r.field).changes ?? 0);
      if (!table.has(r.sid)) table.set(r.sid, {});
      table.get(r.sid)![k] = r.body;
    }
  }
  const column = hasTextRefsColumn(handle);
  const rows = handle.prepare(`SELECT claude_session_id AS sid, payload${column ? `, ${PROMPT_TEXT_REFS_COLUMN} AS refs` : ''}
    FROM sessions WHERE instr(payload, 'ystemPrompt') > 0 AND json_valid(payload)`).all() as Array<{ sid: string; payload: string; refs?: unknown }>;
  // json_set changes the stub only (a payload's other values keep their text, big numbers included).
  const setRef = handle.prepare('UPDATE sessions SET payload = json_set(payload, ?, json(?)) WHERE claude_session_id = ?');
  const setColumn = column ? handle.prepare(`UPDATE sessions SET ${PROMPT_TEXT_REFS_COLUMN} = ? WHERE claude_session_id = ?`) : null;
  for (const r of rows) {
    let p: Record<string, any>;
    try { p = JSON.parse(r.payload); } catch { continue; }
    const texts = promptsOf(p as SessionRecord);
    let changed = false;
    for (const k of PROMPT_KEYS) {
      const persona = k === 'systemPrompt';
      const ref = persona ? p.profile?.systemPromptRef : p.appliedAppendSystemPromptRef;
      if (!ref || typeof ref !== 'object') continue;
      // A stub beside its text (inline) follows that text; a stub that stands for the table's, the table's.
      const text = ref.inline ? texts[k] : texts[k] === undefined && standingRef(ref) ? table.get(r.sid)?.[k] : undefined;
      if (text === undefined) continue;
      const want = { ...ref, ...promptRefOf(text, persona, typeof ref.sha256 === 'string') };
      if (JSON.stringify(want) === JSON.stringify(ref)) continue;
      setRef.run(persona ? '$.profile.systemPromptRef' : '$.appliedAppendSystemPromptRef', JSON.stringify(want), r.sid);
      changed = true;
    }
    if (setColumn && typeof r.refs === 'string' && r.refs !== '{}') {
      const want = textRefsColumnOf(texts, !!p.profile && typeof p.profile === 'object');
      if (want !== r.refs) { setColumn.run(want, r.sid); changed = true; }
    }
    if (changed) n += 1;
  }
  return n;
}

/** Set or remove the strip marker (end of a strip pass; unsplit removes it). */
export function setPromptSplitMarker(handle: DatabaseType, on: boolean): void {
  handle.exec('CREATE TABLE IF NOT EXISTS session_migrations (id TEXT PRIMARY KEY)');
  if (on) prepared(handle, 'INSERT OR IGNORE INTO session_migrations (id) VALUES (?)').run(PROMPT_SPLIT_MARKER);
  else prepared(handle, 'DELETE FROM session_migrations WHERE id = ?').run(PROMPT_SPLIT_MARKER);
}

/**
 * The record fields a status snapshot reads (session-tracker.ts toSessionStatusSnapshot), and the
 * rows that hold only them: their columns, and a payload SQLite cut down to the few payload fields
 * among them. A full row of a busy session carries tens of KB of bookkeeping (what it was told, its
 * hints, its status history); the 100 most recent rows on the Mac (2026-12-11) came to 2.5 MB, and
 * the web client asks for that many on every list refresh (17 times in the two minutes after one
 * wake). A field added to the snapshot is added here too: tests/core/session-status-snapshot-rows.test.ts
 * fails until it is.
 */
export const STATUS_SNAPSHOT_FIELDS = [
  'claudeSessionId', 'taskId', 'process_status', 'activity', 'mode', 'planCompleted', 'archived', 'errorMessage',
  'provider', 'engine', 'pendingPermission', 'statusRevision', 'statusUpdatedAt', 'last_status_change', 'lastActiveAt', 'startedAt',
] as const;
export type StatusSnapshotField = typeof STATUS_SNAPSHOT_FIELDS[number];

export function statusSnapshotRows(handle: DatabaseType, ids: readonly string[]): Record<string, any>[] {
  const columns = STATUS_SNAPSHOT_FIELDS.flatMap((f) => (FIELD_TO_COLUMN[f] ? [FIELD_TO_COLUMN[f]] : []));
  const inPayload = STATUS_SNAPSHOT_FIELDS.filter((f) => !FIELD_TO_COLUMN[f]);
  // Each name goes into the SQL text as a literal and a JSON path.
  if (inPayload.some((f) => !/^[A-Za-z_]\w*$/.test(f))) throw new Error('statusSnapshotRows: a payload field name that is not a plain identifier');
  // json_patch onto {} drops a member whose value is null, as a field missing from the payload is.
  const payload = `CASE WHEN json_valid(payload) THEN json_patch('{}', json_object(${inPayload.map((f) => `'${f}', payload -> '$.${f}'`).join(', ')})) END AS payload`;
  return handle.prepare(`SELECT ${columns.join(', ')}, ${payload} FROM sessions WHERE claude_session_id IN (${ids.map(() => '?').join(', ')})`)
    .all(...ids) as Record<string, any>[];
}

/**
 * The store cache's full scan of session rows (session-tracker.ts loadStoreRows): the columns, and a
 * payload SQLite already took both prompt texts out of, with their stubs from the row's
 * `prompt_text_refs` column (or, for a row a build before the split wrote, each text's size and a
 * persona's blankness measured here), so no text ever reaches JS through the scan. On the Mac
 * (2026-11-25, 7.7k rows) the payloads came to 75 MB, 59 MB of it these two texts. `lead`: extra
 * columns first; `from`: what follows the table name (an INDEXED BY). sessionCacheRows says when
 * every row goes through this and when only the few that may hold a text do.
 */
export function sessionCacheRowsSql(lead = '', from = ''): string {
  // A row release A or later wrote says in its own column whether its payload holds a text, so it
  // costs no instr, and its stubs come from the column. Only a NULL column (a build before the split
  // wrote the row, and the fill pass has not reached it) is tested and measured: one instr, then the
  // parses. On the Mac's rows (2026-11-26, 7.7k) the measuring cost 50 ms a scan, the column none.
  const known = `${PROMPT_TEXT_REFS_COLUMN} IS NOT NULL`;
  const remove = `json_remove(payload, '$.appliedAppendSystemPrompt', '$.profile.systemPrompt')`;
  const sizes = TEXT_SIZE_COLUMNS.replaceAll('WHEN g ', () => `WHEN ${PROMPT_TEXT_REFS_COLUMN} IS NULL AND ${HAS_PROMPT_TEXT} AND json_valid(payload) `);
  return `SELECT ${lead}${EXPLICIT_SESSION_COLUMNS.join(', ')},
      CASE WHEN ${known} THEN CASE WHEN ${PROMPT_TEXT_REFS_COLUMN} <> '{}' AND json_valid(payload) THEN ${remove} ELSE payload END
        WHEN ${HAS_PROMPT_TEXT} AND json_valid(payload) THEN ${remove} ELSE payload END AS payload,
      1 AS cache_scan, ${PROMPT_TEXT_REFS_COLUMN}, ${sizes}
    FROM sessions ${from}`;
}

/**
 * The rows whose payload may hold a prompt text: a NULL `prompt_text_refs` (a build before the split
 * wrote the row) or one that names a text (release A's shape, or a write before this open's gate
 * opened). `{}` says the payload holds none. Its partial index lists them without reading a payload.
 */
const TEXT_ROW = `coalesce(${PROMPT_TEXT_REFS_COLUMN}, '') <> '{}'`;
export const TEXT_ROWS_INDEX = 'sessions_prompt_text_rows';
const TEXT_ROWS_LATE_INDEX: LateIndex = {
  name: TEXT_ROWS_INDEX,
  table: 'sessions',
  sql: `CREATE INDEX IF NOT EXISTS ${TEXT_ROWS_INDEX} ON sessions(claude_session_id) WHERE ${TEXT_ROW}`,
  warm: `SELECT count(*) FROM sessions NOT INDEXED WHERE ${TEXT_ROW}`,
};
/**
 * Up to this many such rows, the scan splits in two: every other row's columns and payload as they
 * are, and these few through the guarded SQL (sessionCacheRowsSql), found by the index. More of
 * them (before the strip ran) and the guarded SQL reads every row, as one query.
 */
export const PLAIN_SCAN_MAX_TEXT_ROWS = 50;
const scanStats = { plain: 0, guarded: 0 };
export function sessionScanStats(): Readonly<typeof scanStats> { return { ...scanStats }; }

/**
 * The rows of the store cache's full scan (session-tracker.ts loadStoreRows), in rowid order, none
 * with a prompt text: decodeSessionRow makes each a record with only the stubs. Once the strip has
 * run (release B) almost no row holds a text, so almost every row is read plain, with no CASE, no
 * measured sizes and no JSON function; the few that may hold one (a NULL column: a build before the
 * split wrote it since; or a column naming a text) are listed by the partial index without reading
 * a payload, and SQLite takes their texts out. Before that (or before the index is built), the
 * guarded SQL reads every row.
 */
export function sessionCacheRows(handle: DatabaseType): Record<string, any>[] {
  // hasIndex remembers an index it once saw: one dropped since (by hand) fails its INDEXED BY, and
  // the guarded scan below reads every row instead.
  if (hasIndex(handle, TEXT_ROWS_INDEX)) {
    try {
      const n = Number(prepared(handle, `SELECT count(*) FROM sessions INDEXED BY ${TEXT_ROWS_INDEX} WHERE ${TEXT_ROW}`, 'pluck').get() ?? 0);
      if (n <= PLAIN_SCAN_MAX_TEXT_ROWS) {
        const plain = prepared(handle, plainRowsSql()).all() as Record<string, any>[];
        const guarded = n === 0 ? [] : prepared(handle, textRowsSql()).all() as Record<string, any>[];
        scanStats.plain += 1;
        return guarded.length === 0 ? plain : mergeByRowid(plain, guarded);
      }
    } catch (err) {
      log.session.warn('session store scan: the text-rows index could not be used', { err: String(err) });
    }
  }
  scanStats.guarded += 1;
  return prepared(handle, sessionCacheRowsSql()).all() as Record<string, any>[];
}

/** The rows that hold no prompt text, as stored (the text-rows index's other side). */
function plainRowsSql(): string {
  return `SELECT rowid AS scan_rowid, ${EXPLICIT_SESSION_COLUMNS.join(', ')}, payload FROM sessions WHERE NOT (${TEXT_ROW}) ORDER BY rowid`;
}

/** The rows that may hold a text, through the guarded SQL, found by the text-rows index (never a pass over every payload). */
function textRowsSql(): string {
  return `${sessionCacheRowsSql('rowid AS scan_rowid, ', `INDEXED BY ${TEXT_ROWS_INDEX}`)} WHERE ${TEXT_ROW} ORDER BY rowid`;
}

/**
 * The same rows as sessionCacheRows, as statements a worker thread runs (sqlite-read-worker.ts
 * readOffThread), and how their answers become one list. With the text-rows index: every other row
 * plain, and the few that may hold a text through the guarded SQL, merged in rowid order. Without it:
 * the guarded SQL over every row. No count first: it only chose the cheaper plan for the loop.
 */
export function sessionCacheReadQueries(handle: DatabaseType): { queries: ReadQuery[]; rowsOf: (answers: ReadonlyArray<readonly unknown[]>) => Record<string, any>[] } {
  if (hasIndex(handle, TEXT_ROWS_INDEX)) {
    return {
      queries: [{ sql: plainRowsSql() }, { sql: textRowsSql() }],
      rowsOf: ([plain = [], guarded = []]) => (guarded.length === 0 ? plain : mergeByRowid(plain as Record<string, any>[], guarded as Record<string, any>[])) as Record<string, any>[],
    };
  }
  return { queries: [{ sql: sessionCacheRowsSql() }], rowsOf: ([rows = []]) => rows as Record<string, any>[] };
}

const offLoopFallback = readFallback();
const keptReadFallback = readFallback();

/**
 * The worker the store's reads repeated every few seconds go to, kept between reads (the sessions
 * search on every debounced keystroke, the fleet's open counts every 5 s): a worker started and a file opened per read is
 * about 20 ms each (sqlite-read-worker.ts). One per handle, ended at closeDb. A start's one-off reads
 * of thousands of rows never queue on it (readSessionRowsOffLoop): one late read fails every read
 * waiting on a kept reader and sends its reads to the loop for its cooldown.
 */
let offLoopReader: { handle: DatabaseType; reader: KeptReader } | null = null;
function storeReader(handle: DatabaseType): KeptReader {
  if (offLoopReader?.handle !== handle) {
    offLoopReader?.reader.close();
    offLoopReader = { handle, reader: keptReader(handle) };
  }
  return offLoopReader.reader;
}

/**
 * The statements read on the loop, on the store's handle as it is now: one reopened while a worker
 * read is the one to read. A store closed meanwhile (closeDb: a stop, a test's teardown) is never
 * opened again for it: the read fails.
 */
function readSessionQueriesHere(queries: readonly ReadQuery[]): Record<string, any>[][] {
  // Never opened for it (db null: closed); a handle whose file was replaced is swapped (reopenIfWiped).
  const live = db ? getDb() : null;
  if (!live) throw new Error('sessions store closed while its read was off the loop');
  return live.transaction(() => queries.map((q) => live.prepare(q.sql).all(...(q.args ?? [])) as Record<string, any>[]))();
}

/**
 * The rows of one read-only statement of the store, read on a worker thread of its own
 * (sqlite-read-worker.ts readOffThread) from one snapshot of the file: for a read a server's start or
 * a pass makes once, and awaits, that reads rows by the thousand or their payloads (2026-12-14, a
 * leader's start on a cold file of the user's size: the boot heal of stale prompts, the
 * one-session-per-task split, the host-judged runtimes and the open sessions per host each read 4 to
 * 31 MB on the loop). A worker that fails or is late reads it here instead (readFallback), said at
 * most every ten minutes. Rows as stored: no record decode.
 */
export async function readSessionRowsOffLoop(sql: string, args: readonly unknown[] = [], opts: { deadlineMs?: number } = {}): Promise<Record<string, any>[]> {
  return (await readSessionQueriesOffLoop([{ sql, args }], opts))[0] ?? [];
}

/** readSessionRowsOffLoop for several statements, all from one snapshot. `deadlineMs`: past it the worker's read is given up and the statements read here. */
export async function readSessionQueriesOffLoop(queries: readonly ReadQuery[], opts: { deadlineMs?: number } = {}): Promise<Record<string, any>[][]> {
  const handle = getDb();
  if (!handle) return queries.map(() => []);
  return offLoopFallback.run(
    async () => (await readOffThread(handle, queries, opts.deadlineMs !== undefined ? { deadlineMs: opts.deadlineMs } : {})) as Record<string, any>[][],
    () => readSessionQueriesHere(queries),
    (error, failures) => log.session.warn('session store: a read off the loop thread failed; read on the loop', { error, failures }),
  );
}

/** A read repeated every few seconds (the sessions search, the fleet's open counts), on the store's kept reader; else as readSessionRowsOffLoop. */
export async function readRepeatedSessionRowsOffLoop(sql: string, args: readonly unknown[] = []): Promise<Record<string, any>[]> {
  const handle = getDb();
  if (!handle) return [];
  const queries = [{ sql, args }];
  try {
    return (await keptReadFallback.run(
      async () => (await storeReader(handle).read(queries)) as Record<string, any>[][],
      () => readSessionQueriesHere(queries),
      (error, failures) => log.session.warn('session store: a kept read off the loop thread failed; read on the loop', { error, failures }),
    ))[0] ?? [];
  } catch (err) {
    // The reader was closed while the read waited (closeDb): the store as it is now answers, if it is open.
    if (err instanceof ReaderClosedError && db) return readSessionQueriesHere(queries)[0] ?? [];
    throw err;
  }
}

/**
 * The sessions copy's local keys (replication/kinds/sessions.ts localKeys) on a host replica: every
 * id the store holds and the ids of the rows host `ownHost` judges (ownSessionIdsInStore's), read off
 * the loop from one snapshot, once a copy round. On clouddev's store, cold: the ids 52 to 65 ms and
 * 436 KB from storage; the own ids 6 to 11 ms with the judged rows' index and 3.9 to 4.1 s, 51 MB
 * from storage, on a file without it (the first minutes after an upgrade).
 */
export async function sessionCopyKeysOffLoop(ownHost: string): Promise<{ all: string[]; own: string[] }> {
  const handle = getDb();
  if (!handle) return { all: [], own: [] };
  const queries: ReadQuery[] = [{ sql: 'SELECT claude_session_id FROM sessions' }];
  if (ownHost) queries.push({ sql: ownSessionIdsSql(hasIndex(handle, JUDGED_HOST_INDEX)), args: [ownHost] });
  const [all = [], own = []] = await readSessionQueriesOffLoop(queries);
  return { all: all.map((r) => r.claude_session_id as string), own: own.map((r) => r.claude_session_id as string) };
}

/** Two lists in rowid order (scan_rowid) as one. */
function mergeByRowid(a: Record<string, any>[], b: Record<string, any>[]): Record<string, any>[] {
  const out: Record<string, any>[] = new Array(a.length + b.length);
  let i = 0, j = 0, k = 0;
  while (i < a.length && j < b.length) out[k++] = a[i].scan_rowid <= b[j].scan_rowid ? a[i++] : b[j++];
  while (i < a.length) out[k++] = a[i++];
  while (j < b.length) out[k++] = b[j++];
  return out;
}

/**
 * Each text's UTF-8 size and the persona's blankness (the same characters as isBlankText), for a
 * select whose rows have `payload` and the guard `g`.
 */
// Each JSON function behind its own CASE WHEN g (g: the payload is JSON): json_type fails the whole
// statement on a payload that is not, and SQLite does not promise which side of an AND it evaluates
// first; a CASE evaluates its THEN only once its WHEN is true.
const TEXT_SIZE_COLUMNS = [
  `CASE WHEN g THEN (CASE WHEN json_type(payload, '$.appliedAppendSystemPrompt') = 'text' THEN length(CAST(json_extract(payload, '$.appliedAppendSystemPrompt') AS BLOB)) END) END AS aasp_bytes`,
  `CASE WHEN g THEN (CASE WHEN json_type(payload, '$.profile.systemPrompt') = 'text' THEN length(CAST(json_extract(payload, '$.profile.systemPrompt') AS BLOB)) END) END AS persona_bytes`,
  `CASE WHEN g THEN (CASE WHEN json_type(payload, '$.profile.systemPrompt') = 'text' THEN trim(json_extract(payload, '$.profile.systemPrompt'), ${BLANK_CHARS_SQL}) = '' END) END AS persona_blank`,
].join(', ');

/**
 * The payload fields a query filters sessions by, each with its own partial
 * index (SCHEMA_SQL). A query uses that index only when its WHERE names the
 * same expression AND `json_valid(payload)` (the index's own condition, which
 * also keeps a malformed payload from raising on every write); without it the
 * query parses every payload in the table (7.7k rows, 75 MB on the Mac,
 * 50-150 ms of held loop each time, 2026-11-25).
 */
export const PAYLOAD_LANE = "json_extract(payload, '$.lane')";
export const PAYLOAD_STOP_REQUEST_STATE = "json_extract(payload, '$.stopRequest.state')";
export const PAYLOAD_TASK_COMPLETE_STOP_STATE = "json_extract(payload, '$.taskCompleteStop.state')";
export const PAYLOAD_WORK_LEFT_AT = "json_extract(payload, '$.workLeft.at')";

/**
 * The index of each payload field above, built after the open (sqlite-late-index.ts): only the rows
 * that have the field (every query of one names a value, `=` or a range, which says the field is
 * there, so the planner still takes it). SQLite rewrites a row's entry in every index on the payload
 * at each write of the payload, the same key or not: the first indexes (2026-11-25, every row with a
 * valid payload, mostly NULL keys) cost three pages of every payload write for nothing (2026-12-17,
 * session-payload-layout.ts says why that mattered). An older build keeps these up to date on its own
 * writes, never reads them, and builds its own again, which the next open here drops.
 */
const PAYLOAD_LATE_INDEXES: LateIndex[] = ([
  ['sessions_payload_lane_set', PAYLOAD_LANE, 'sessions_payload_lane'],
  ['sessions_payload_stop_request_set', PAYLOAD_STOP_REQUEST_STATE, 'sessions_payload_stop_request'],
  ['sessions_payload_task_complete_stop_set', PAYLOAD_TASK_COMPLETE_STOP_STATE, 'sessions_payload_task_complete_stop'],
  ['sessions_payload_work_left_set', PAYLOAD_WORK_LEFT_AT, null],
] as const).map(([name, expr, old]) => ({
  name,
  table: 'sessions',
  sql: `CREATE INDEX IF NOT EXISTS ${name} ON sessions(${expr}) WHERE json_valid(payload) AND ${expr} IS NOT NULL`,
  warm: 'SELECT max(length(payload)) FROM sessions NOT INDEXED',
  ...(old ? { replaces: [old] } : {}),
}));

/**
 * The prompt texts' hashes by session (added 2026-12-14), so a record decode's lookup of them
 * (decodePrompts) reads the index and never a text: in the table the hash sits after the body, and
 * reaching it walked the body's overflow pages, 23 pages fetched from storage per lookup on a cold
 * start (a leader's start of the user's size: 102 lookups at a quarter of the loop budget or more).
 * An older build keeps it up to date on its own writes and never reads it.
 */
const PROMPT_HASHES_LATE_INDEX: LateIndex = {
  name: 'session_prompts_hashes',
  table: 'session_prompts',
  sql: 'CREATE INDEX IF NOT EXISTS session_prompts_hashes ON session_prompts(claude_session_id, field, sha256)',
  warm: 'SELECT max(length(sha256)) FROM session_prompts NOT INDEXED',
};

/** SCHEMA_SQL and the indexes built after it, on every handle that opens a sessions file. */
function initSessionSchema(handle: DatabaseType, file: string): void {
  handle.exec(SCHEMA_SQL);
  ensureLateIndexes(handle, [...PAYLOAD_LATE_INDEXES, JUDGED_HOST_LATE_INDEX, PROMPT_HASHES_LATE_INDEX], { report: lateIndexReport(file) });
}

// ── Schema ─────────────────────────────────────────────────────────────────
// Idempotent. Safe to run on every open — matches the pattern in
// task-db.ts and notes-index.ts.
const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS sessions (
    claude_session_id TEXT PRIMARY KEY,
    task_id TEXT,
    project TEXT,
    process_status TEXT,
    mode TEXT,
    provider TEXT,
    type TEXT,
    activity TEXT,
    last_status_change TEXT,
    started_at TEXT,
    last_active_at TEXT,
    message_count INTEGER DEFAULT 0,
    cwd TEXT,
    host TEXT,
    title TEXT,
    description TEXT,
    pid INTEGER,
    output_file TEXT,
    plan_file TEXT,
    plan_completed INTEGER DEFAULT 0,
    from_plan_session_id TEXT,
    forked_from_session_id TEXT,
    human_note TEXT,
    model TEXT,
    cli_model TEXT,
    archived INTEGER DEFAULT 0,
    archive_reason TEXT,
    plan_content TEXT,
    error_message TEXT,
    status_reason TEXT,
    status_changed_by TEXT,
    status_revision INTEGER NOT NULL DEFAULT 1,
    status_updated_at TEXT,
    payload TEXT
  );
  CREATE INDEX IF NOT EXISTS sessions_task_id ON sessions(task_id);
  CREATE INDEX IF NOT EXISTS sessions_host ON sessions(host);
  CREATE INDEX IF NOT EXISTS sessions_process_status ON sessions(process_status);
  CREATE INDEX IF NOT EXISTS sessions_updated_at ON sessions(last_active_at);
  CREATE INDEX IF NOT EXISTS sessions_last_status_change ON sessions(last_status_change);
  -- A session's two prompt texts, one row each (session-prompts.ts): its row keeps only their stubs.
  -- No foreign key: a REPLACE of the session row would delete them through a cascade.
  CREATE TABLE IF NOT EXISTS session_prompts (
    claude_session_id TEXT NOT NULL,
    field TEXT NOT NULL CHECK (field IN ('appliedAppendSystemPrompt', 'profile.systemPrompt')),
    body TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (claude_session_id, field)
  );
  CREATE TABLE IF NOT EXISTS session_channel_cursor (
    host_id TEXT,
    log_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    PRIMARY KEY(host_id)
  );
  CREATE TABLE IF NOT EXISTS session_leader_drops (
    claude_session_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_leader_disowns (
    claude_session_id TEXT PRIMARY KEY,
    row TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_host_handovers (
    claude_session_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    since INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_turn_ends (
    claude_session_id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    edge TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  -- The starts a leader handed its hosts (session-channel/handed-sessions.ts): sid NULL while the host names it.
  CREATE TABLE IF NOT EXISTS session_host_hands (
    id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    sid TEXT,
    task_id TEXT NOT NULL DEFAULT '',
    at INTEGER NOT NULL,
    until INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_host_hands_sid ON session_host_hands(sid);
  -- The queue rows a leader handed its hosts' sessions (session-channel/handed-sessions.ts): a host's
  -- fact names only these ids of its session.
  CREATE TABLE IF NOT EXISTS session_host_lines (
    id TEXT PRIMARY KEY,
    sid TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  -- His lines a host still holds for a session it runs (org/host-held-lines.ts): the per-message
  -- fence of his thread messages at that host's turn ends. Written before each hand-over. \`gone\`:
  -- when the host said it started or let go of the row (session-channel/held-gone.ts), a mark kept a
  -- day so the same row handed again is never held again; NULL while the host holds it.
  CREATE TABLE IF NOT EXISTS session_host_held (
    id TEXT PRIMARY KEY,
    sid TEXT NOT NULL,
    thread TEXT NOT NULL,
    at TEXT NOT NULL,
    kept INTEGER NOT NULL,
    gone INTEGER
  );
`;
