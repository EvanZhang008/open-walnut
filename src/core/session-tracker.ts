import path from 'node:path';
import { startWalOverOffLoop } from './sqlite-wal-checkpoint.js';
import { inServerProcess, markServerProcess } from '../lib/server-process.js';
import fs from 'node:fs/promises';
import { SESSIONS_DIR, WALNUT_HOME } from '../constants.js';
import { isSessionProcessAlive } from '../utils/session-liveness.js';
import { mapLimit } from '../utils/map-limit.js';
import { LIVENESS_PROBE_CONCURRENCY } from './sessions/liveness-concurrency.js';
import { log } from '../logging/index.js';
import { isQuietTurn } from './sessions/quiet-turn.js';
import { turnEvidenceAt } from './sessions/turn-evidence.js';
import { acpPromptOverPersonEnd, endedByPerson, endedOnPurpose, endedSince, isEndedProcessEcho, isEndedStatus, type EndedPidRow, type RowAtDecision } from './sessions/ended-since.js';
import { endStamp } from './sessions/end-cause.js';
import { countHostOverviews, hostsWithOverviews, newestHostOverviews, type HostSessionLine } from './sessions/host-overviews.js';
import type {
  AcpSessionCapabilities,
  SessionSummary,
  SessionRecord,
  SessionMode,
  SessionType,
  TaskPhase,
  ProcessStatus,
  StatusTransition,
  SessionStatusSnapshot,
} from './types.js';
import {
  PROMPT_TEXT_REFS_COLUMN, PROMPT_TEXT_CACHE_CHARS, promptTextCacheStats, type StoredPromptState, getDb, readRepeatedSessionRowsOffLoop, readSessionRowsOffLoop, rowToSession, rowToSessionIn, decodeSessionRow, putSessionRow, readSessionPrompts, deleteSessionPrompts, sessionCacheRows, sessionScanStats, sessionWriteHandle, statusSnapshotRows, type StatusSnapshotField,
  ownRowHostKey, SESSION_DB_PATH, sessionSnapshotHandle, sessionSnapshotVersion, transactionWhenFree, readChannelCursor, writeChannelCursor, takeChangedSessionRows, sessionRowWriteStats, ownSessionIdsInStore,
  PAYLOAD_LANE, PAYLOAD_STOP_REQUEST_STATE, PAYLOAD_TASK_COMPLETE_STOP_STATE, PAYLOAD_WORK_LEFT_AT,
  sessionStoreEpoch, storeClosedError, runInSessionStoreEpoch,
} from './session-db.js';
import { assignToTail } from './session-payload-layout.js';
import { normalizeHostKey } from './host-key.js';
import { BLANK_CHARS_SQL, promptChangesOf, promptChangesSetting, promptRefOf, promptsOf, promptStubOf, standingRef, type PromptChanges, type SessionPrompts } from './session-prompts.js';
import { runSessionMigrationIfNeeded } from './session-db-migration.js';
import { armPromptJob, disarmPromptJob } from './session-prompt-jobs.js';
import { isFollower, isHostReplica } from './server-role.js';
import { processActionsRefused, refuseProcessAction } from './sessions/replica-process-guard.js';
import { bus, EventNames, type EmitOptions } from './event-bus.js';
import type { SessionStatusChangedEvent } from './event-types.js';
import { projectOrInbox } from './inbox-project.js';
// Snapshot enforce-mode legacy-writer gate. session-snapshot-gate has ZERO
// imports (deliberately — this file is imported by nearly everything, so the
// gate lives in a leaf module to avoid a tracker ↔ snapshot-apply cycle).
import {
  getSnapshotStatusMode,
  isSnapshotCovered,
  isLegacyGatedStatusWrite,
  isUnstampedStatusWrite,
  noteSuppressedStatusWrite,
  noteSuppressedErrorReason,
  putBoundedEntry,
} from './session-snapshot-gate.js';
// Also a zero-import leaf — see the file header for why classification cannot
// live in a prose match.
import { classifyStatusReasonKind, isRescuableStoppedRecord } from './session-error-kind.js';
import { SELF_COMPLETE_STOP_MAX_MS, stopWhenTurnEnds } from './sessions/self-complete-stop.js';
import { completionAskPending, hostCompleteStopState, stopHostRunForCompletion, type HostCompletionStop } from './sessions/host-judged-complete.js';
import { liveAcpSessionIds, noteStopUndelivered, recheckUndeliveredHosts, unreachableOwnerHosts } from './sessions/task-complete-stop.js';
import { hostNamedOtherTask, hostTasksChanged } from './sessions/host-task-told.js';
import { assertTaskSessionFree, otherTaskSessionId } from './sessions/one-session-per-task.js';
import { engineCaps, isAcpEngine, resolveEngine } from './agents/engine-registry.js';
import { CLOUD_BOX_DEFAULT_IDLE_LIMIT, CLOUD_BOX_DEFAULT_LIMIT, CLOUD_BOX_HOST_ALIAS } from './hosts/cloud-box-host.js';
import { NeedsLeaderError } from './replication/needs-leader.js';
import { foldTurnSpeed } from './sessions/speed-totals.js';
import { cliHostOf, execHostOf, isWritingAsHost, judgedByHost, mergeHostFacts, ownedPartOf, rowOwnedHere, thisHostKey, writingAsHost } from './sessions/session-row-owner.js';
import { FACT_INLINE_CAP } from './session-channel/fact-log.js';
import { readOffThread } from '../lib/sqlite-read-worker.js';
import { decodeSessionRowsInSlices, readSessionRowsOffThread, SESSION_LOAD_DEADLINE_MS } from './session-store-load.js';
import { leaderToldAtBoundary, toldIntoLeaderCopies } from './sessions/told-copies.js';
import { judgedHereRecords } from './sessions/judge-of.js';
import { clearLeaderDrops, leaderDroppedIn, noteLeaderDrop } from './session-channel/leader-drops.js';
import { noteTurnEndIn, type HostTurnEnd } from './session-channel/turn-ends.js';
import { noteHeldGoneIn } from './session-channel/held-gone.js';
import { clearHandOverMarkIn } from './session-channel/handover-marks.js';
import { handForNewSession, handedTo, hostOwns, mayRenameInto, settleHandsOf, startInFlightFor, useHand } from './session-channel/handed-sessions.js';
import { noteDroppedRecords } from './session-channel/dropped-records.js';
import { oneDaemonNow } from './session-channel/revoked-hosts.js';
import { holdRefusedSessions, noteRefusedSessions } from './session-channel/refused-sessions.js';
import { _resetRowsSnapshotForTesting, noteSnapshotApplied, orphanedRow, planSnapshot, snapshotIsStale } from './session-channel/rows-snapshot.js';
import { hasOwnRowListener, noteSessionRowWritten } from './session-channel/row-hook.js';
import { prepared } from '../lib/sqlite-prepared.js';
import { auditSessionRecords } from './session-audit.js';
import { clearWholeRecords, forgetWholeRecords, heldWholeRecord, holdWholeRecord, wholeRecordStats, _resetWholeRecordsForTesting } from './session-whole-records.js';
import { OrgError } from './org/org-store.js';
import { hasUnstoredRows, unstoredSessions } from './unstored-rows.js';
import { copyCallerCounter, registerBurstContext, registerMemoryHolder, registerSampleNote, sampledStringChars } from './observability/memory-ledger.js';
import type { MaskedStore } from './credential-originals.js';
import { sameStreamEpoch } from '../providers/stream-epoch-core.js';
import { keepStoreWork } from '../lib/kept-work.js';
import { withoutStandingLines } from './hints/standing-lines.js';
import { noteStoreWorkStart } from '../lib/store-open-failures.js';
import {
  assertOutsideHistoryImport, assertSessionHistoryWrite, isHistoryRefusal, sessionHistoryWriteNeedsCheck,
  taskDbHandle, type SessionHistoryFields,
} from './router/history-write.js';

let sessionInitialized = false;

async function ensureSessionInit(): Promise<void> {
  noteStoreWorkStart('sessions');
  if (sessionInitialized) return;
  getDb();
  // A host replica's session store is a copy (replica/copy-guard.ts): no migration writes it.
  if (!isHostReplica()) await runSessionMigrationIfNeeded();
  sessionInitialized = true;
  // The prompt split's pass, past the boot burst (session-prompt-jobs.ts): the leader's only.
  armPromptJob();
}

// ── Whole-store read cache ────────────────────────────────────────────────
// readStore() runs a whole-table SELECT + rows.map(rowToSession) over the
// WHOLE table (5000+ rows) on EVERY call. The single scan is ~30-45ms, but it
// is re-run uncached on every concurrent request AND multiple times per page
// render (e.g. /api/tasks calls listSessions() a second time to enrich). On a
// single event loop each scan is an uninterruptible synchronous span, so N
// concurrent reads serialize head-of-line — the root cause of the simultaneous
// 15s HTTP timeouts under load.
//
// Fix: cache the mapped SessionRecord[] and serve it until the next write.
// Invalidation is a single hook in withWriteLock's finally (below) — EVERY
// mutation funnels through that lock, so we never enumerate writers. This is a
// cache of the LOCAL sqlite (in-process source of truth), NOT remote daemon
// state, so it does not reintroduce the "cache remote truth" anti-pattern;
// live PID/daemon liveness is computed OUTSIDE this cache by callers
// (enrichWithLiveStatus) and stays fresh. Env-gated for instant prod revert.
const STORE_CACHE_ENABLED = process.env.WALNUT_STORE_CACHE !== '0';
let sessionStoreCache: SessionRecord[] | null = null;
let sessionStoreCacheDataVersion: string | null = null;
// Every session row (7.2k on the maintainer's board, 2026-11-20), so it grows with use.
registerMemoryHolder({
  name: 'session-tracker.store',
  budgetBytes: 160 * 1024 * 1024,
  read: () => ({ entries: sessionStoreCache?.length ?? 0, chars: sampledStringChars(sessionStoreCache) }),
});
// The prompt texts record decodes hand out again by their hashes (session-db.ts decodePrompts).
registerMemoryHolder({
  name: 'session-db.prompt-texts',
  budgetBytes: 2 * PROMPT_TEXT_CACHE_CHARS,
  read: () => { const s = promptTextCacheStats(); return { entries: s.entries, chars: s.chars }; },
});

/**
 * The version a snapshot is trusted at: which open of the database (a reopened
 * handle starts its own `data_version` count, so a match across opens means
 * nothing) and `PRAGMA data_version`, which moves when another connection commits.
 * Judged on the connection that writes the file in this process (session-db.ts
 * sessionSnapshotHandle: a host replica's apply connection), so this process's own
 * writes never move it; their rows are patched in instead.
 */
function storeVersion(): string {
  return sessionSnapshotVersion();
}

/** Drop the cached whole-store snapshot. Called from withWriteLock.finally. */
function invalidateSessionStoreCache(): void {
  // A load off the loop that is under way cannot take what this drop stands for: it reads again.
  storeDrops += 1;
  sessionStoreCache = null;
  sessionStoreCacheDataVersion = null;
  sessionStoreGen += 1;
  rowsByHost = null;
  replicaRows = null;
  clearWholeRecords();
}

/** Moves on every change of the cached snapshot: a memo key over sessionRowsForReplica's rows. */
let sessionStoreGen = 0;
export function sessionStoreGeneration(): number { return sessionStoreGen; }
/**
 * The generation as of now: a commit of another connection (an on-stop hook) is taken in first, so
 * an equal answer means the same session rows as at the earlier answer. Null when no generation
 * tells (rows beyond the store are installed, a host replica's): read the rows.
 */
export async function sessionStoreGenerationNow(): Promise<number | null> {
  await loadStoreRows();
  return extraInstalled() ? null : sessionStoreGen;
}

// ── Write-through: a row write patches the cache instead of dropping it ──
//
// Dropping the snapshot on every write meant the NEXT reader rebuilt it with a
// full `SELECT *` + rowToSession over the whole table: 5.6k rows (5.5k of them
// stopped for good), ~250ms idle and over 1s on a loaded machine, on the event
// loop. With ~30 live sessions each writing status every few seconds and
// /api/sessions/status polling in between, that rebuild ran several times a
// minute and was 12% of all main-thread CPU on the live server (2026-09-29).
//
// SQLite itself records which session rows the store's connection changed
// (session-db.ts takeChangedSessionRows), so the lock knows exactly which rows a
// section changed, whichever statement wrote them. After the section it re-reads
// those rows and swaps them into the snapshot; a section that ends inside an open
// transaction, a connection that records nothing, or a foreign commit (`PRAGMA
// data_version` moved: the on-stop hook writes through its own connection) still
// takes the drop. The ids the writers note (noteSessionRowTouched) feed the row hook
// (announceWrittenRows) and are patched as well.
let touchedSessionIds: Set<string> | null = null;

function noteSessionRowTouched(claudeSessionId: string): void {
  touchedSessionIds?.add(claudeSessionId);
}

/** Rows of any table this connection has changed since it opened: SQLite's own counter. */
function totalChanges(db: NonNullable<ReturnType<typeof getDb>>): number {
  return prepared(db, 'SELECT total_changes() AS n', 'pluck').get() as number;
}

// ── The prompt texts stay in SQLite ────────────────────────────────────────
//
// Two texts are most of a row: the spawn prompt (`appliedAppendSystemPrompt`, ~22 KB) and a lane's
// persona (`profile.systemPrompt`, up to 57 KB); 59 of the Mac's 76 MB of payload (2026-11-25). No
// cached record holds either, whatever its status: a cached row carries their stubs
// (session-prompts.ts), which answer "has one", "is it blank" and "did it change". Everything that
// needs a text reads its row whole (getSessionByClaudeId and the other single-row reads), and a list
// reader that needs one takes its record through withPromptFields. Writers read their row in their
// own transaction as a stub and name the prompts they change (promptChangesOf).
// Ratchets: tests/core/session-store-prompt-readers.test.ts.

/**
 * The record with its prompt texts: itself when it holds no stub (no prompt, or already whole),
 * else its row read whole. For a reader that took the record from a list (listSessions and the
 * like) and needs `appliedAppendSystemPrompt` or `profile.systemPrompt`.
 */
export function withPromptFields(record: SessionRecord): SessionRecord {
  if (!record.appliedAppendSystemPromptRef && !record.profile?.systemPromptRef) return record;
  return getSessionByClaudeIdSync(record.claudeSessionId) ?? record;
}

/** Store-shape counters for tests and the daily loop check. */
const sessionStoreStats = {
  fullScans: 0, externalScans: 0, scanMs: 0, patchedRows: 0, cloneReads: 0, viewReads: 0, clonedRows: 0,
  // Why a current snapshot was dropped (each drop costs the next reader a full scan): a section
  // wrote through a connection that records no changed rows, a section
  // ended inside an open transaction, or another connection committed (seen by a write's patch; a
  // read's rescan counts as externalScans).
  dropUnnamed: 0, dropOpenTx: 0, dropForeign: 0,
  // Reads that found rows the store's writer changed outside a locked section: on a leader none should;
  // on a host replica each is a copy put (its apply writes no section).
  unlockedWrites: 0,
  // A server's loads (fullScans counts both kinds): read on a worker and applied, read there and
  // found stale (read again), and read in place on the loop.
  offThreadLoads: 0, offThreadStale: 0, inPlaceLoads: 0,
};
// What the store's reads cost, on every `memory sample` and `memory burst` line: a full scan reads
// and parses every row (about 7.4k), and the CPU profiles of the 22 GB climb on 2026-11-23 had
// loadStoreRows at 9 s of a 30 s window. externalScans: another connection committed (a hook).
// The row writes' own cost (session-db.ts putSessionRow): the prompt split's numbers, its release A day the baseline.
registerSampleNote('sessionStore', () => {
  const w = sessionRowWriteStats();
  const sc = sessionScanStats();
  const h = wholeRecordStats();
  return  `scans=${sessionStoreStats.fullScans} plainScans=${sc.plain} external=${sessionStoreStats.externalScans} scanMs=${Math.round(sessionStoreStats.scanMs)} clonedRows=${sessionStoreStats.clonedRows} drops=unnamed:${sessionStoreStats.dropUnnamed},openTx:${sessionStoreStats.dropOpenTx},foreign:${sessionStoreStats.dropForeign} unlocked=${sessionStoreStats.unlockedWrites}`
    + ` writes=${w.writes} updatedRows=${w.rowsUpdated} sameRows=${w.rowsSame} writeMs=${Math.round(w.writeMs)} writeMaxMs=${Math.round(w.writeMaxMs)} payloadBytesWritten=${w.payloadBytesWritten} payloadResized=${w.payloadResized} columnsResized=${w.columnsResized} promptRowsWritten=${w.promptRowsWritten} promptShadowMismatches=${w.shadowMismatches}`
    + ` wholeHeld=${h.entries} wholeHits=${h.hits} wholeMisses=${h.misses} wholeForgotten=${h.forgotten} wholeCleared=${h.cleared}`;
});
registerBurstContext('sessionStore', () => ({ ...sessionStoreStats, scanMs: Math.round(sessionStoreStats.scanMs) }));
export function _sessionStoreStatsForTesting(): Readonly<typeof sessionStoreStats> { return { ...sessionStoreStats }; }
/** Forget the cached snapshot (the next reader scans), leaving init and the connection alone. */
export function _dropSessionStoreCacheForTesting(): void { invalidateSessionStoreCache(); }

/**
 * Each cached record's place, by session id, kept from one patch to the next while the cache is
 * the same array of the same length (a patch keeps it so, as it writes in place and pushes): a
 * host's rows send patches it once a batch, hundreds of times a send, and a new map of every
 * record each time was O(cache) of the loop per batch (review of the rows parts, S3).
 */
let cacheIndex: { of: SessionRecord[]; at: Map<string, number> } | null = null;
function cacheIndexOf(cache: SessionRecord[], again = false): Map<string, number> {
  if (!again && cacheIndex?.of === cache && cacheIndex.at.size === cache.length) return cacheIndex.at;
  cacheIndex = { of: cache, at: new Map(cache.map((s, i) => [s.claudeSessionId, i])) };
  return cacheIndex.at;
}

function patchSessionCacheRows(ids: ReadonlySet<string>): void {
  forgetWholeRecords(ids);
  const db = getDb();
  if (db && STORE_CACHE_ENABLED && sessionStoreCache === null && offThreadLoad !== null) {
    // No snapshot yet, its rows on a worker: they are patched in once it is applied.
    for (const id of ids) offThreadLoad.patch.add(id);
    return;
  }
  if (!db || !STORE_CACHE_ENABLED || sessionStoreCache === null) {
    invalidateSessionStoreCache();
    return;
  }
  if (ids.size === 0) return;
  if (storeVersion() !== sessionStoreCacheDataVersion) {
    sessionStoreStats.dropForeign += 1;
    invalidateSessionStoreCache();
    return;
  }
  const wanted = [...ids];
  let at = cacheIndexOf(sessionStoreCache);
  const removed = new Set<string>();
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    // The rows this process just wrote, read whole: their writer read each into JS in its own
    // transaction already, and one JSON.parse costs less than SQLite's parse and rewrite of a live
    // row's payload (the scan SQL made each status write 0.2 ms slower on the Mac's copy).
    // decodeSessionRow drops the texts, so the cached record is the scan's.
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE claude_session_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as Record<string, any>[];
    const present = new Map(rows.map((r) => [r.claude_session_id as string, r]));
    for (const id of chunk) {
      const row = present.get(id);
      if (!row) { removed.add(id); continue; }
      const record = decodeSessionRow(row);
      let index = at.get(id);
      // A reader that reordered the array it was handed: the places are read again.
      if (index !== undefined && sessionStoreCache[index]?.claudeSessionId !== id) { at = cacheIndexOf(sessionStoreCache, true); index = at.get(id); }
      if (index === undefined) {
        at.set(id, sessionStoreCache.length);
        sessionStoreCache.push(record);
      } else {
        sessionStoreCache[index] = record;
      }
      sessionStoreStats.patchedRows += 1;
    }
  }
  if (removed.size > 0) sessionStoreCache = sessionStoreCache.filter((s) => !removed.has(s.claudeSessionId));
  sessionStoreGen += 1;
  rowsByHost = null;
  replicaRows = null;
}

/**
 * The row hook (session-channel/row-hook.ts): every row a committed section wrote, as stored now,
 * read back only while something listens (a host that runs its sessions). A deleted row is not
 * announced. Every write statement of this store notes its row (noteSessionRowTouched), so this
 * is every write path; tests/core/session-channel/row-hook-ratchet.test.ts keeps it so.
 */
function announceWrittenRows(ids: ReadonlySet<string>): void {
  if (!hasOwnRowListener()) return;
  const db = getDb();
  if (!db) return;
  const wanted = [...ids];
  for (let i = 0; i < wanted.length; i += 500) {
    const chunk = wanted.slice(i, i + 500);
    const rows = db
      .prepare(`SELECT * FROM sessions WHERE claude_session_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as Record<string, any>[];
    // Whole, prompts included: the host's emitter diffs whole rows, and a prompt it never saw would
    // read as removed and be cleared on the leader (the channel's rows stay as they always were).
    for (const row of rows) noteSessionRowWritten(rowToSession(row));
  }
}

/** Reset module-level state for test isolation. */
export function _resetSessionTrackerForTesting(): void {
  // A write called before the reset and still queued behind the lock is refused when its body
  // comes (withWriteLock): it never runs against the state set up after the reset.
  trackerResets += 1;
  sessionInitialized = false;
  disarmPromptJob();
  rowsByHost = null;
  replicaRows = null;
  sessionStoreCache = null;
  sessionStoreCacheDataVersion = null;
  sessionStoreGen += 1;
  storeDrops += 1;
  serverMode = false;
  offThreadLoad = null;
  _resetWholeRecordsForTesting();
  touchedSessionIds = null;
  for (const key of Object.keys(sessionStoreStats) as (keyof typeof sessionStoreStats)[]) sessionStoreStats[key] = 0;
  _resetRowsSnapshotForTesting();
  // What this process learnt of the host rows' spawn prompts (applyHostChannelBatch).
  cutPromptResynced.clear();
  spawnPromptNotCut.clear();
}

const MAX_STATUS_HISTORY = 10;

type SessionRecordUpdates = Partial<
  Omit<SessionRecord, 'claudeSessionId' | 'statusRevision' | 'statusUpdatedAt'>
>;

type CanonicalStatusProjection = Omit<
  SessionStatusSnapshot,
  'sessionId' | 'statusRevision' | 'statusUpdatedAt'
>;

function searchContentProjection(record: SessionRecord): string {
  // Keep this list aligned with the session serializer in
  // src/core/search/serializers.ts. Status, activity, PID, usage, and transport
  // fields deliberately do not reindex.
  return JSON.stringify([
    record.title,
    record.description,
    record.summary,
    record.planContent,
    record.project,
    record.cwd,
    record.host,
    record.taskId,
    record.outputFile,
  ]);
}

function canonicalStatusProjection(
  record: Pick<
    SessionRecord,
    | 'process_status'
    | 'activity'
    | 'mode'
    | 'planCompleted'
    | 'archived'
    | 'errorMessage'
    | 'provider'
    | 'engine'
    | 'taskId'
    | 'pendingPermission'
  >,
): CanonicalStatusProjection {
  return {
    process_status: record.process_status ?? 'stopped',
    activity: record.activity ?? null,
    mode: record.mode ?? 'default',
    planCompleted: record.planCompleted ?? false,
    archived: record.archived ?? false,
    errorMessage: record.errorMessage ?? null,
    // Rides every status snapshot so LIST surfaces (task pills, iOS) can show
    // the red Waiting state — previously only the session panel saw it.
    pendingPermissionTool: record.pendingPermission
      ? (record.pendingPermission.toolName ?? 'unknown') : null,
    provider: record.provider ?? 'cli',
    engine: resolveEngine(record.engine),
    taskId: record.taskId || null,
  };
}

function normalizedStatusRevision(record: Pick<SessionRecord, 'statusRevision'>): number {
  return Number.isInteger(record.statusRevision) && record.statusRevision! > 0
    ? record.statusRevision!
    : 1;
}

function normalizedStatusUpdatedAt(
  record: Pick<
    SessionRecord,
    'statusUpdatedAt' | 'last_status_change' | 'lastActiveAt' | 'startedAt'
  >,
): string {
  return record.statusUpdatedAt
    || record.last_status_change
    || record.lastActiveAt
    || record.startedAt
    || new Date().toISOString();
}

function statusProjectionEquals(
  left: CanonicalStatusProjection,
  right: CanonicalStatusProjection,
): boolean {
  return left.process_status === right.process_status
    && left.activity === right.activity
    && left.mode === right.mode
    && left.planCompleted === right.planCompleted
    && left.archived === right.archived
    && left.errorMessage === right.errorMessage
    && left.provider === right.provider
    && left.engine === right.engine
    && left.taskId === right.taskId
    // A pendingPermission set/clear must bump statusRevision — it is what
    // flips the list pills red; without this the revision stays flat and
    // versioned consumers drop the change as a duplicate.
    && left.pendingPermissionTool === right.pendingPermissionTool;
}

function initializeStatusVersion(record: SessionRecord, now?: string): void {
  record.statusRevision = normalizedStatusRevision(record);
  record.statusUpdatedAt = record.statusUpdatedAt
    || now
    || normalizedStatusUpdatedAt(record);
}

function withoutStatusVersionOverrides(
  updates: SessionRecordUpdates,
): SessionRecordUpdates {
  if (!('statusRevision' in updates) && !('statusUpdatedAt' in updates)) {
    return updates;
  }
  const sanitized = { ...updates } as Partial<SessionRecord>;
  delete sanitized.statusRevision;
  delete sanitized.statusUpdatedAt;
  return sanitized;
}

function commitStatusVersion(
  record: SessionRecord,
  before: CanonicalStatusProjection,
  now: string,
): void {
  const currentRevision = normalizedStatusRevision(record);
  if (statusProjectionEquals(before, canonicalStatusProjection(record))) {
    record.statusRevision = currentRevision;
    record.statusUpdatedAt = normalizedStatusUpdatedAt(record);
    return;
  }
  record.statusRevision = currentRevision + 1;
  record.statusUpdatedAt = now;
}

/** Convert a durable record into the complete public status contract. */
// Typed by STATUS_SNAPSHOT_FIELDS: statusSnapshotRows reads only those fields, so a read of any
// other field here (or in a helper this calls) fails the type check until the list names it.
export function toSessionStatusSnapshot(record: Pick<SessionRecord, StatusSnapshotField>): SessionStatusSnapshot {
  return {
    sessionId: record.claudeSessionId,
    ...canonicalStatusProjection(record),
    statusRevision: normalizedStatusRevision(record),
    statusUpdatedAt: normalizedStatusUpdatedAt(record),
  };
}

/**
 * Publish one complete committed snapshot while retaining additive legacy data.
 * Callers must pass the SessionRecord returned by the successful write.
 */
export function emitSessionStatusChanged(
  record: SessionRecord,
  legacyFields: Partial<SessionStatusChangedEvent> = {},
  _destinations: string[] = ['*'],
  options: EmitOptions = {},
): void {
  const status = toSessionStatusSnapshot(record);
  const data: SessionStatusChangedEvent = {
    ...legacyFields,
    // Additive, outside the status snapshot: what an open panel would otherwise read the record or
    // its recovery state again for (2026-12-13). The model the CLI's init wrote,
    // always (null: none yet, a quick start before init), so a panel tells this build's "none yet"
    // from an older host's event, which has no field and still gets a record read (model-backfill.ts).
    // The stop request's state only when there is one (a record's stop request is never removed,
    // only its state moves): a stop asked, withdrawn or failed on another device changes it with no
    // status change.
    model: record.model || null,
    ...(record.stopRequest ? { stopRequestState: record.stopRequest.state } : {}),
    ...(record.fromPlanSessionId
      ? { fromPlanSessionId: record.fromPlanSessionId }
      : {}),
    ...(record.forkedFromSessionId
      ? { forkedFromSessionId: record.forkedFromSessionId }
      : {}),
    ...status,
    status,
  };
  // Status is a global convergence signal consumed by the web UI, health
  // monitor, hooks, and projections. Keep routing centralized so a caller
  // cannot accidentally publish a revision to only one subscriber.
  bus.emit(EventNames.SESSION_STATUS_CHANGED, data, ['*'], options);
}

// ── Triage detection ──

/** Agent IDs that are high-volume triage housekeeping — hidden from session UI. */
export const TRIAGE_AGENTS = new Set(['turn-complete-triage', 'message-send-triage']);

/**
 * Known triage agent display names (the `name` field from AgentDefinition).
 * Embedded session titles use format "{agentDef.name}: {task.slice(0,80)}",
 * so we match the prefix before the first colon against these patterns.
 */
const TRIAGE_NAME_PATTERNS = new Set([
  'Turn Complete Triage (onTurnComplete)',
  'Message Send Triage (onMessageSend)',
  // Legacy names from earlier agent definitions
  'Session Triage',
  'Turn Complete Triage',
  'Message Send Triage',
]);

/**
 * Returns true if a session record represents a triage subagent run (auto-triggered,
 * high-frequency). These should be hidden from the user-facing session list.
 *
 * Uses the `type` field (set at creation or by migration). Falls back to title-prefix
 * heuristic only for records that haven't been through migration yet (shouldn't happen
 * in normal operation — migration runs on DB open).
 */
export function isTriageSession(s: SessionRecord): boolean {
  if (s.type) return s.type === 'triage';
  if (s.provider !== 'embedded') return false;
  const prefix = s.title?.split(':')[0]?.trim() ?? '';
  return TRIAGE_AGENTS.has(prefix) || TRIAGE_NAME_PATTERNS.has(prefix);
}

/**
 * Environment sessions: system-created background sessions that never occupy a
 * user session slot. Includes triage, hook, cron, and embedded subagent runs.
 * CLI/SDK subagent sessions (user-created) are NOT environment sessions.
 */
export function isEnvironmentSession(s: SessionRecord): boolean {
  if (s.type === 'triage' || s.type === 'hook' || s.type === 'cron') return true;
  if (s.type === 'subagent' && s.provider === 'embedded') return true;
  return isTriageSession(s); // legacy fallback for untyped records
}

/**
 * Lane sessions back a persistent UI conversation surface rather than being a
 * user-launched "session", so the default session lists hide them (a caller that
 * genuinely wants them opts in). Deliberately SEPARATE from
 * isEnvironmentSession: the retention reaper purges environment records after 30
 * days and a lane session must outlive that — that's why `lane` is its own
 * field instead of a SessionType value.
 */
export function isLaneSession(s: SessionRecord): boolean {
  return typeof s.lane === 'string' && s.lane.length > 0;
}

/** The default session-list visibility rule: neither an environment session nor
 *  a lane-bound one. One predicate so every surface filters identically. */
export function isListableSession(s: SessionRecord): boolean {
  return !isEnvironmentSession(s) && !isLaneSession(s);
}

/**
 * Who asks for a copy of the whole store, and who copies single rows (memory-ledger.ts
 * copyCallerCounter). A whole copy comes a few times a minute, each of every row, so each is
 * named; single rows come by the hundred thousand an hour (2026-12-06: 400k in 25 minutes beside
 * 35 whole copies), so one in 512 is.
 */
const noteSessionCopy = copyCallerCounter('sessionCopies', 1);
const noteRowClone = copyCallerCounter('sessionRowClones', 512);

/**
 * Read the whole session store. Served from an in-process cache that survives
 * until the next write (invalidated in withWriteLock.finally).
 *
 * Returns per-call ISOLATED shallow clones, never the canonical cached objects.
 * This is deliberate and systemic rather than per-caller: several readers either
 * sort the array in place (getRecentSessions) or mutate record fields in place
 * (the /api/sessions route's enrichWithLiveStatus flips process_status), and
 * handing out shared references would poison the cache for every later reader.
 * Cloning the whole table is ~0.5-1ms — it still skips the expensive part the
 * cache exists to avoid: the `SELECT *` + rowToSession per-row JSON.parse of
 * spill columns (~30-45ms). One clone site = zero per-caller mutation audits.
 *
 * ⚠️ DESIGN DEBT — `SELECT *` over the WHOLE table is itself the wrong shape.
 * It's a leftover from when this store was a sessions.json file (read whole
 * file → JSON.parse → filter in JS). After the SQLite migration the access
 * pattern was kept verbatim, so callers still pull all ~5000+ rows and filter
 * in JS — e.g. getActiveSessionsByHost() scans the full table to return the
 * ~4 'running' rows (99.9% of the work is thrown away). The CORRECT fix is to
 * push predicates into SQL with indexes (`WHERE process_status='running'`,
 * `WHERE task_id=?`, GROUP BY host) per call site instead of materializing the
 * whole table. This cache is a deliberate, low-risk STOPGAP: it kills the
 * acute pain (every concurrent request re-running the scan and head-of-line
 * blocking the event loop) without touching dozens of JS-filter call sites on
 * a live, multi-agent-edited server. The residual cold-miss cost (~45ms first
 * scan, ~189ms for tasks) is the unfixed root design showing through. Tracked
 * for a proper storage-access rewrite — see the approved SQLite-migration plan
 * in project memory (task_storage_root_cause_and_sqlite_plan).
 */
async function readStore(): Promise<{ sessions: SessionRecord[] }> {
  // Before the await: the frames above are the readers that asked.
  noteSessionCopy();
  const sessions = await loadStoreRows();
  if (!STORE_CACHE_ENABLED) return { sessions };
  sessionStoreStats.cloneReads += 1;
  sessionStoreStats.clonedRows += sessions.length;
  return { sessions: sessions.map((s) => ({ ...s })) };
}

/**
 * The canonical cached rows themselves, for helpers that filter before they
 * return. Never hand the array to a caller, and hand a record out only read only
 * (sessionStoreView, listSessionsForTasks, listNonTerminalSessions): any other helper clones what it returns
 * (cloneSession). Never sort or mutate in place. Collect what you need before
 * any await: a write patches this array in place. Every filtered helper used to
 * pay readStore()'s clone of all ~5.6k rows to keep a few dozen.
 */
async function readStoreView(): Promise<readonly SessionRecord[]> {
  sessionStoreStats.viewReads += 1;
  return loadStoreRows();
}

/**
 * One isolated record copy, the same shape readStore's clone hands out: for a reader of the store's
 * own rows (sessionRowsWhere) that hands one out. Call it directly, never through .map(cloneSession):
 * the sessionRowClones note names the frames above it, and a map would name every caller `map`.
 */
export function cloneSession(s: Readonly<SessionRecord>): SessionRecord {
  sessionStoreStats.clonedRows += 1;
  noteRowClone();
  return { ...s };
}

/**
 * Rows the store's writer (session-db.ts sessionSnapshotHandle) committed that no section patched
 * in yet, patched in before a read trusts the snapshot: such a write leaves data_version alone, so
 * nothing else would tell. On a leader no writer should write outside a section (the enumeration
 * in tests/core/session-store-boot-writers.test.ts keeps it so); on a host replica each copy slice
 * does. While a section is open too: what it committed is stored, and a section that awaits
 * between its transactions would otherwise hide a copy slice that landed meanwhile until it
 * settles (its settle still patches the rows it named). Not inside an open transaction: those rows
 * are not stored yet. A record that cannot be read, or a patch that fails once the ids are taken,
 * drops the snapshot: those rows would stay stale with nothing left to tell.
 */
function catchUpUnlockedWrites(): void {
  if (sessionStoreCache === null) return;
  const writer = sessionSnapshotHandle();
  if (!writer || writer.inTransaction) return;
  const ids = takeChangedSessionRows(writer);
  if (ids === null) { invalidateSessionStoreCache(); return; }
  if (ids.length === 0) return;
  sessionStoreStats.unlockedWrites += 1;
  try {
    patchSessionCacheRows(new Set(ids));
  } catch (err) {
    invalidateSessionStoreCache();
    throw err;
  }
}

/** The cached snapshot when it describes the database now (no scan), else null. */
function currentStoreSnapshot(): readonly SessionRecord[] | null {
  if (!STORE_CACHE_ENABLED || sessionStoreCache === null) return null;
  catchUpUnlockedWrites();
  return sessionStoreCache !== null && storeVersion() === sessionStoreCacheDataVersion ? sessionStoreCache : null;
}

/**
 * A copy of one session's record as the whole-store snapshot holds it, when the snapshot describes
 * the database now (every locked write patches its rows in before the lock is released), without
 * reading the row. Null when there is no current snapshot or it has no such row (a deleted or
 * renamed session). For a writer that must not publish a state older than the row's
 * (claude-code-session.ts, the turn-end status commit).
 */
export function heldSessionRecord(claudeSessionId: string): SessionRecord | null {
  if (currentStoreSnapshot() === null) return null;
  const cache = sessionStoreCache!;
  let index = cacheIndexOf(cache).get(claudeSessionId);
  // A reader that reordered the array it was handed: the places are read again.
  if (index !== undefined && cache[index]?.claudeSessionId !== claudeSessionId) index = cacheIndexOf(cache, true).get(claudeSessionId);
  const record = index === undefined ? undefined : cache[index];
  return record?.claudeSessionId === claudeSessionId ? { ...record } : null;
}

/**
 * The store version a single-row read may take a held whole record at (session-whole-records.ts):
 * the snapshot's, while it is current and no section of this process is between its writes and
 * their patch. Else null: read the row.
 */
function wholeReadVersion(db: NonNullable<ReturnType<typeof getDb>>): string | null {
  // The writer's transaction too: on a host replica it is the apply connection, not `db`.
  if (touchedSessionIds !== null || db.inTransaction || sessionSnapshotHandle()?.inTransaction) return null;
  return currentStoreSnapshot() !== null ? sessionStoreCacheDataVersion : null;
}

/** A task with more sessions than this reads them in one statement, held nowhere (the Inbox's hundreds). */
const WHOLE_TASK_MAX = 16;

/**
 * Every session of a task, whole, in the order `WHERE task_id = ?` gives: the ids from the index
 * (a few short strings), each record held or read once.
 */
function wholeSessionsForTask(db: NonNullable<ReturnType<typeof getDb>>, taskId: string): SessionRecord[] {
  const version = wholeReadVersion(db);
  if (version !== null) {
    const ids = prepared(db, 'SELECT claude_session_id FROM sessions WHERE task_id = ?', 'pluck').all(taskId) as string[];
    if (ids.length <= WHOLE_TASK_MAX) {
      const one = prepared(db, 'SELECT * FROM sessions WHERE claude_session_id = ?');
      const out: SessionRecord[] = [];
      for (const id of ids) {
        const held = heldWholeRecord(id, version);
        if (held) { out.push(held); continue; }
        const row = one.get(id) as Record<string, any> | undefined;
        if (row) out.push(holdWholeRecord(rowToSession(row), version));
      }
      return out;
    }
  }
  const rows = db.prepare('SELECT * FROM sessions WHERE task_id = ?').all(taskId) as Record<string, any>[];
  return rows.map(rowToSession);
}

/** The cached snapshot while it is current, else a fresh scan that re-seeds it. */
async function loadStoreRows(): Promise<SessionRecord[]> {
  await ensureSessionInit();
  if (!STORE_CACHE_ENABLED) {
    const db = getDb();
    if (!db) {
      throw new Error('readStore: SQLite handle is null');
    }
    const rows = db.prepare('SELECT * FROM sessions').all() as Record<string, any>[];
    // Uncached, every read is a new snapshot, of the same stub records the cache holds.
    sessionStoreGen += 1;
    return rows.map((r) => decodeSessionRow(r));
  }
  const db = getDb();
  if (!db) {
    throw new Error('readStore: SQLite handle is null');
  }
  catchUpUnlockedWrites();
  // A server reads the rows on a worker (enterSessionStoreServerMode): every reader waits for the one
  // load. A commit of another connection right after it lands means one more; past that, in place.
  for (let join = 0; serverMode && join < 2 && !snapshotCurrent(); join++) {
    const live = getDb();
    if (!live) break;
    const load = offThreadLoad ?? startOffThreadLoad(live);
    await load.done;
    catchUpUnlockedWrites();
    // A load that failed or gave up (its deadline, rows it cannot name) would only do so again: the
    // reader scans in place now (the next load tries the worker).
    if (load.failed) break;
  }
  if (!snapshotCurrent()) {
    // The handle again: one reopened while the reader waited is the store's now.
    const live = getDb();
    if (!live) throw new Error('readStore: SQLite handle is null');
    // An on-stop hook writes through a separate SQLite connection: externalScans.
    if (sessionStoreCache !== null) sessionStoreStats.externalScans += 1;
    scanInPlace(live);
  }
  return sessionStoreCache!;
}

/** The snapshot is loaded and no other connection committed since. */
function snapshotCurrent(): boolean {
  return sessionStoreCache !== null && sessionStoreCacheDataVersion === storeVersion();
}

/** The full scan on the loop thread, applied. Read again if another connection's commit raced it, so the rows and version always describe one state. */
function scanInPlace(db: NonNullable<ReturnType<typeof getDb>>): void {
  const scanStart = performance.now();
  let before: string;
  let rows: Record<string, any>[];
  let after: string;
  // What the writer recorded so far is in the scan: patching it again would only re-read rows.
  const writer = sessionSnapshotHandle();
  if (writer && !writer.inTransaction) takeChangedSessionRows(writer);
  do {
    before = storeVersion();
    rows = sessionCacheRows(db);
    after = storeVersion();
  } while (before !== after);
  sessionStoreCache = rows.map((r) => decodeSessionRow(r));
  sessionStoreCacheDataVersion = after;
  sessionStoreGen += 1;
  sessionStoreStats.fullScans += 1;
  sessionStoreStats.inPlaceLoads += 1;
  sessionStoreStats.scanMs += performance.now() - scanStart;
}

// ── A server's loads: the rows read off the loop thread ──
//
// 2026-12-13, clouddev's restart: the store's one full scan held its loop 3,729 ms (8,317 rows, its
// file cold: on a copy 4.6 to 5.6 s for 0.5 s of CPU), and the Mac's 398 ms at +3 s. In a server
// every full load (the first, and each after another connection's commit) reads its rows on a
// worker thread (session-store-load.ts) and decodes them in slices. The worker's snapshot is the
// store's when no other connection committed since the read began (the snapshot connection's
// version did not move). Rows this process writes meanwhile are not in that test (its own commits
// leave data_version alone) and need none: their ids are known (the section's settle, the writer's
// record) and are patched in after the apply, read as stored then, whichever side of the worker's
// snapshot they landed. A drop that names no rows (invalidateSessionStoreCache), another
// connection's commit or too many rows to patch reads again; past SESSION_LOAD_DEADLINE_MS of
// reads the first reader scans in place, its pages in the OS cache by then.

/** WALNUT_SESSION_LOAD_OFF_LOOP=0: every load in place, as before (an instant revert). */
const LOAD_OFF_LOOP = process.env.WALNUT_SESSION_LOAD_OFF_LOOP !== '0';
/** enterSessionStoreServerMode was called (a server's start), or this is a plugin's own copy of the module in a server: full loads go through a worker. */
let serverMode = LOAD_OFF_LOOP && STORE_CACHE_ENABLED && inServerProcess();
/** Drops of the snapshot (invalidateSessionStoreCache): one during a worker's read means read again. */
let storeDrops = 0;
/** The load under way: the rows written meanwhile, patched in after it is applied. `failed`: it gave up, and its readers scan in place. */
interface OffThreadLoad { done: Promise<void>; patch: Set<string>; failed: boolean }
let offThreadLoad: OffThreadLoad | null = null;
/** More rows than this written during a read (a copy round on a host replica): read again rather than patch them on the loop. */
const LOAD_PATCH_MAX = 100;

/** A server's start (server.ts): from here every full load of the store reads its rows off the loop thread. */
export function enterSessionStoreServerMode(): void {
  markServerProcess();
  if (LOAD_OFF_LOOP && STORE_CACHE_ENABLED) serverMode = true;
  // Not on a host replica: its apply connection's writes wait for the lock inside SQLite, on the loop, and
  // give up after 5 s (asCopyWriter), where a slow disk's sync could outlast them.
  if (isHostReplica()) return;
  startWalOverOffLoop(SESSION_DB_PATH, { version: storeVersion, sameRows: snapshotHoldsAt });
}

/**
 * No row changed between the two store versions (the checkpoint worker's empty commit alone moved it):
 * a snapshot current at `from` is current at `to`. One stale before it, or dropped or loaded again
 * meanwhile, is at another version and is left as it is. The held whole records go by the version too:
 * the next lookup finds them at the old one and reads those few again.
 */
function snapshotHoldsAt(from: string, to: string): void {
  if (sessionStoreCache !== null && sessionStoreCacheDataVersion === from) sessionStoreCacheDataVersion = to;
}

function startOffThreadLoad(db: NonNullable<ReturnType<typeof getDb>>): OffThreadLoad {
  const load: OffThreadLoad = { done: Promise.resolve(), patch: new Set<string>(), failed: false };
  const external = sessionStoreCache !== null;
  // A stale snapshot goes now, as the task store's boot load drops its own: while the worker reads,
  // this process's writes then go to the load's patch, where on a stale snapshot each would be a
  // foreign drop (patchSessionCacheRows) and cost the load its read.
  if (external) invalidateSessionStoreCache();
  // Set before the load's first step, which checks it is still the store's load.
  offThreadLoad = load;
  load.done = loadOffThread(db, load, external).catch((err) => {
    load.failed = true;
    log.session.warn('session store load off the loop thread failed; the reader loads in place', { error: err instanceof Error ? err.message : String(err) });
  }).finally(() => { if (offThreadLoad === load) offThreadLoad = null; });
  return load;
}

async function loadOffThread(db: NonNullable<ReturnType<typeof getDb>>, load: OffThreadLoad, external: boolean): Promise<void> {
  const startedAt = Date.now();
  const reads: number[] = [];
  for (;;) {
    if (getDb() !== db || offThreadLoad !== load) return;
    // What the writer recorded so far is committed, so in the read.
    const writer = sessionSnapshotHandle();
    if (writer && !writer.inTransaction) takeChangedSessionRows(writer);
    load.patch.clear();
    const version = storeVersion();
    const drops = storeDrops;
    const readAt = Date.now();
    // The worker's own deadline is what is left of the load's: a load gives up once, whatever its reads.
    const rows = await readSessionRowsOffThread(db, Math.max(1, SESSION_LOAD_DEADLINE_MS - (readAt - startedAt)));
    const records = await decodeSessionRowsInSlices(rows);
    reads.push(Date.now() - readAt);
    // Checked and applied in one step: nothing runs between.
    if (getDb() !== db || offThreadLoad !== load || snapshotCurrent()) return;
    const w = sessionSnapshotHandle();
    const late = w && !w.inTransaction ? takeChangedSessionRows(w) : null;
    if (late === null) {
      // The rows the writer changed meanwhile cannot be named now (a transaction open on it, a
      // connection that records none): another read would end the same way. In place, as before.
      load.failed = true;
      log.session.warn('session store load: the rows written during the read off the loop cannot be named; the reader loads in place', { reads: reads.length, readMs: reads, inTransaction: !!w?.inTransaction });
      return;
    }
    for (const id of late) load.patch.add(id);
    const holds = storeVersion() === version && storeDrops === drops && load.patch.size <= LOAD_PATCH_MAX;
    if (holds) {
      sessionStoreCache = records;
      sessionStoreCacheDataVersion = version;
      sessionStoreGen += 1;
      const patch = new Set(load.patch);
      load.patch.clear();
      try {
        if (patch.size > 0) patchSessionCacheRows(patch);
      } catch (err) {
        // A snapshot that misses rows written meanwhile is not the store's: dropped, and its readers
        // load again (off the loop, as any load whose read went stale).
        invalidateSessionStoreCache();
        log.session.warn('session store load: patching the rows written during the read failed; dropped', { error: err instanceof Error ? err.message : String(err), rows: patch.size });
        return;
      }
      // Counted once applied whole: a load dropped above counts nothing.
      sessionStoreStats.fullScans += 1;
      sessionStoreStats.offThreadLoads += 1;
      if (external) sessionStoreStats.externalScans += 1;
      sessionStoreStats.scanMs += Date.now() - startedAt;
      log.session.info('session store loaded off the loop thread', { rows: records.length, reads: reads.length, readMs: reads, patched: patch.size, ms: Date.now() - startedAt });
      return;
    }
    sessionStoreStats.offThreadStale += 1;
    if (Date.now() - startedAt >= SESSION_LOAD_DEADLINE_MS) {
      load.failed = true;
      log.session.warn('session store load: a commit landed under every read off the loop; the reader loads in place', { reads: reads.length, readMs: reads, rows: rows.length });
      return;
    }
  }
}

// ── Write lock: serializes read-modify-write operations in-process ────────
// Prevents concurrent callers (session runner, health monitor, reconciler,
// hooks, REST) from overwriting each other's changes via stale snapshots.
// Across processes SQLite's write lock serializes: every section takes it with
// session-db's transactionWhenFree, which waits for it with the loop free. It
// answers a value when the lock was free and a promise only when it waited, so a
// section awaits it only then (`if (lockWait instanceof Promise) await lockWait`)
// and a free lock keeps the order of events callers had with a plain transaction.
let writeLock: Promise<void> = Promise.resolve();
/** Bumped by _resetSessionTrackerForTesting: with the store epoch, what a write notes at its call. */
let trackerResets = 0;
/**
 * Tests: each write keeps where it was called (named in its rejection when the store closed after
 * it), and each write that ran is told to `listener` with the session rows it changed: which writer
 * wrote a row late (the leftover row of tests/providers/turn-end-status-write.test.ts). Null: off.
 */
export interface SessionWriteTrace { label: string; site: string; rows: string[] }
let writeTrace: ((w: SessionWriteTrace) => void) | null = null;
export function _traceSessionWritesForTesting(listener: ((w: SessionWriteTrace) => void) | null): void { writeTrace = listener; }

/** The first frames of a write's call outside the store modules, for its rejection (traced writes only). */
function writeCallSite(): string {
  const frames = (new Error().stack ?? '').split('\n').slice(1).map((l) => l.trim())
    .filter((l) => l.startsWith('at ') && !/session-tracker\.ts|session-db\.ts|node_modules|\(native\)/.test(l));
  return frames.slice(0, 4).join(' < ');
}

/**
 * After a locked section: patch the rows it changed into the snapshot, or drop the snapshot when
 * that cannot be trusted. Returns how many rows of any table the section's connection changed.
 */
function settleSnapshot(db: ReturnType<typeof sessionWriteHandle>, touched: Set<string> | null, changesBefore: number): number {
  const total = db ? totalChanges(db) : 0;
  if (db?.inTransaction) {
    // Uncommitted rows would read as stored: never patch from inside a transaction. The rows it
    // recorded stay recorded, so the next section patches them too.
    if (sessionStoreCache !== null) sessionStoreStats.dropOpenTx += 1;
    invalidateSessionStoreCache();
    return total - changesBefore;
  }
  // Every session row the connection changed, by any statement, as SQLite recorded it: one row
  // written twice is one row, a bulk UPDATE names its rows, a rolled-back write none.
  const changed = db ? takeChangedSessionRows(db) : null;
  if (changed === null && touched !== null && total === changesBefore) {
    // A connection that records no rows (a host replica's read-only shared handle, whose sections
    // only read) and changed nothing in this section (a no-op update, a refused conditional write, a
    // read under the lock): the snapshot holds.
    patchSessionCacheRows(touched);
  } else if (changed === null || touched === null) {
    // It changed rows it cannot list.
    if (sessionStoreCache !== null) sessionStoreStats.dropUnnamed += 1;
    invalidateSessionStoreCache();
  } else {
    for (const id of touched) changed.push(id);
    patchSessionCacheRows(new Set(changed));
  }
  return total - changesBefore;
}

/**
 * A session write as it was called: its label, the store epoch and the tracker reset it is for, and
 * (traced) where it was called. Every writer that takes the write lock makes it as its first
 * statement, before its first await (ensureSessionInit, a snapshot read, an import), and hands it
 * to withWriteLock: a close, a wipe or the tracker's reset after the call and before the body
 * refuses the write by name, wherever the writer was waiting (tests/core/session-write-entry-ratchet.test.ts).
 */
export interface SessionWriteCall { readonly label: string; readonly epoch: number; readonly resets: number; readonly site: string | null; readonly trace: ((w: SessionWriteTrace) => void) | null }
function sessionWriteCall(label: string): SessionWriteCall {
  const trace = writeTrace;
  return { label, epoch: sessionStoreEpoch(), resets: trackerResets, site: trace ? writeCallSite() : null, trace };
}

function withWriteLock<T>(call: SessionWriteCall, fn: () => Promise<T>): Promise<T> {
  // The store this write is for: the one open at its call (sessionWriteCall). A close, a wipe or the
  // tracker's reset since refuses it by name before its body starts; it never opens the store opened
  // after (session-db.ts sessionStoreEpoch). Its sections check the same epoch before each pass
  // (transactionWhenFree).
  const { label, epoch, resets, site, trace } = call;
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => { resolve = r; });
  // Kept work until it ends, whoever started it (task-manager.ts withWriteLockNow).
  void keepStoreWork(writeLock);
  // Bring the whole-store read cache up to date after EVERY locked mutation.
  // Every writer (create/update/batch/conditional/rename/complete/delete/link)
  // funnels through this lock, and SQLite records which session rows the section
  // changed, so the lock patches exactly those (see the write-through note at the
  // cache decl; tests/core/session-store-boot-writers.test.ts lists every writer).
  // A section that threw is brought up to date the same way: what it rolled back was never
  // patched in (patching happens only here), so re-reading the rows it named gives the stored
  // state either way. It used to drop the snapshot, which cost the next reader a full scan of
  // every row (7.7k, 76 MB of payload; 100 to 500 ms on the Mac's loop) for a write that
  // changed nothing. Either happens BEFORE the lock releases so the next reader sees the
  // committed rows.
  let touched: Set<string> | null = null;
  let changesBefore = 0;
  let writeHandle: ReturnType<typeof sessionWriteHandle> = null;
  let started = false;
  // The store closed while the body ran: what it did is the old store's, and the old handle may be closed.
  const storeMoved = () => sessionStoreEpoch() !== epoch || trackerResets !== resets;
  return prev
    .then(() => {
      // Before anything here opens the store (sessionWriteHandle does).
      if (sessionStoreEpoch() !== epoch) throw storeClosedError(label, 'the store closed after this write was called', site);
      if (trackerResets !== resets) throw storeClosedError(label, 'the session tracker was reset after this write was called', site);
      started = true;
      touched = new Set<string>();
      touchedSessionIds = touched;
      // The connection the section writes through (a host's own-row writer, else the shared one).
      writeHandle = sessionWriteHandle();
      changesBefore = writeHandle ? totalChanges(writeHandle) : 0;
      return runInSessionStoreEpoch(epoch, site, fn);
    })
    .then(
      (value) => {
        if (storeMoved()) { invalidateSessionStoreCache(); return value; }
        const changed = settleSnapshot(writeHandle, touched, changesBefore);
        if (changed > 0) noteSessionStoreWrite();
        if (touched !== null && touched.size > 0) announceWrittenRows(touched);
        if (trace && touched !== null && touched.size > 0) trace({ label, site: site ?? '', rows: [...touched] });
        return value;
      },
      (err) => {
        // Refused before it began: nothing of it to settle.
        if (!started) throw err;
        // The section's own error is the one to report: a failing settle only drops the snapshot.
        if (storeMoved()) { invalidateSessionStoreCache(); throw err; }
        try { settleSnapshot(writeHandle, touched, changesBefore); } catch { invalidateSessionStoreCache(); }
        throw err;
      },
    )
    .finally(() => {
      touchedSessionIds = null;
      resolve!();
    });
}

/**
 * Returns true when every field in `updates` already equals the current value on `session`.
 * Scalars compared with ===; `status_history` compared by JSON (array). Unknown field
 * types fall back to JSON equality. Used by updateSessionRecord* to skip redundant writes.
 *
 * No-op guard. Originally added after a daemon/remote-session bug where the
 * CLI replayed identical init/model/pid updates ~9 times per resume. Each
 * replay took the in-process + cross-process lock, starving /api/sessions/:id
 * readers (60s+ timeouts observed). Skipping identical updates entirely cuts
 * this to zero churn on the happy path.
 * Exported for a writer that decides from a record it already holds whether a write of its own
 * would change anything (claude-code-session.ts, the turn-end status commit).
 */
export function isNoOpUpdate(
  record: SessionRecord,
  updates: Partial<Omit<SessionRecord, 'claudeSessionId'>>,
  // The texts of the row the writer read (decodeSessionRow's `out`): a set of the text it holds is
  // no change (release A's stubs beside a text carry no hash to compare with).
  stored?: SessionPrompts,
): boolean {
  const session = stored && ('appliedAppendSystemPrompt' in updates || 'profile' in updates) ? withStoredTexts(record, stored) : record;
  for (const key of Object.keys(updates) as (keyof typeof updates)[]) {
    const next = updates[key];
    const curr = (session as unknown as Record<string, unknown>)[key as string];
    // A writer's own record is a stub (no prompt text): a text compares with its stub.
    if (key === 'appliedAppendSystemPrompt') {
      if (!sameSpawnPrompt(next as string | undefined, session)) return false;
      continue;
    }
    if (key === 'profile') {
      if (JSON.stringify(promptStubOf({ profile: next as SessionRecord['profile'] }).profile) !== JSON.stringify(promptStubOf({ profile: session.profile }).profile)) return false;
      continue;
    }
    if (next === curr) continue;
    if (next == null && curr == null) continue;
    if (typeof next === 'object' || typeof curr === 'object') {
      if (JSON.stringify(next) !== JSON.stringify(curr)) return false;
      continue;
    }
    return false;
  }
  return true;
}

/** `record` with the texts its row holds in place of their stubs (for comparing only). */
function withStoredTexts(record: SessionRecord, stored: SessionPrompts): SessionRecord {
  const out: SessionRecord = { ...record };
  if (stored.appliedAppendSystemPrompt !== undefined) {
    out.appliedAppendSystemPrompt = stored.appliedAppendSystemPrompt;
    delete out.appliedAppendSystemPromptRef;
  }
  if (stored.systemPrompt !== undefined && record.profile) {
    const { systemPromptRef: _ref, ...rest } = record.profile;
    out.profile = { ...rest, systemPrompt: stored.systemPrompt };
  }
  return out;
}

/** Is `next` (a patch's spawn prompt; undefined clears it) the one `session` holds, as text or stub? */
function sameSpawnPrompt(next: string | null | undefined, session: SessionRecord): boolean {
  const text = session.appliedAppendSystemPrompt;
  const ref = session.appliedAppendSystemPromptRef;
  if (next == null) return text === undefined && !ref;
  if (text !== undefined) return text === next;
  return !!ref?.sha256 && ref.sha256 === promptRefOf(next, false).sha256;
}

// --- Store writes, for the leader's sessions copy (replication/kinds/sessions.ts) ---
const storeWriteListeners = new Set<() => void>();

function noteSessionStoreWrite(): void {
  for (const cb of storeWriteListeners) {
    try { cb(); } catch { /* one listener never stops the others */ }
  }
}

/** Called after every committed write of this process's session store. Returns the stop. */
export function onSessionStoreWrite(cb: () => void): () => void {
  storeWriteListeners.add(cb);
  return () => { storeWriteListeners.delete(cb); };
}

/**
 * Every row of the store as the canonical cached objects (the sessions copy
 * hashes each one once and keeps the hash against the object, which a write
 * replaces). READ ONLY: never mutate a row or the array.
 *
 * One list per state of the store, shared by every caller of it: a write patches the store's own
 * array in place and never this one, so it stays as it was over an await. Each ask copied the whole
 * list (thousands of rows), and a leader with fifty hosts asks for each of their rounds.
 */
export async function sessionRowsForReplica(): Promise<readonly SessionRecord[]> {
  const rows = await readStoreView();
  if (replicaRows?.of !== rows || replicaRows.gen !== sessionStoreGen) replicaRows = { of: rows, gen: sessionStoreGen, list: [...rows] };
  return replicaRows.list;
}
let replicaRows: { of: readonly SessionRecord[]; gen: number; list: readonly SessionRecord[] } | null = null;

/** The store's rows by host (normalizeHostKey), made once per state of the snapshot and dropped when a write changes it. */
let rowsByHost: { of: readonly SessionRecord[]; gen: number; by: Map<string, SessionRecord[]> } | null = null;
let rowsByHostMade = 0;
export function _rowsByHostMadeForTesting(): number { return rowsByHostMade; }

/**
 * The rows of sessionRowsForReplica whose host is one of `hostKeys` (normalizeHostKey), under its
 * rule: READ ONLY. For work done once per host (host-slice.ts): a push round serves every connected
 * host, and each walked all ~7.5k rows to keep its own few, up to 13% of the event loop while a
 * hundred hosts were joining or leaving.
 */
export async function sessionRowsOnHosts(hostKeys: Iterable<string>): Promise<SessionRecord[]> {
  const rows = await readStoreView();
  // A write patches the list in place or replaces it, and moves the generation either way.
  if (rowsByHost?.of !== rows || rowsByHost.gen !== sessionStoreGen) {
    const by = new Map<string, SessionRecord[]>();
    for (const s of rows) {
      const key = normalizeHostKey(s.host);
      const list = by.get(key);
      if (list) list.push(s); else by.set(key, [s]);
    }
    rowsByHost = { of: rows, gen: sessionStoreGen, by };
    rowsByHostMade += 1;
  }
  const { by } = rowsByHost;
  return [...new Set(hostKeys)].flatMap((key) => by.get(key) ?? []);
}

/**
 * List all tracked sessions. readStore() already returns isolated shallow
 * clones, so callers may freely sort/mutate the result.
 */
// ── Sessions a host replica started while the Mac is away (WP12) ──
// Not in the sessions copy until the Mac adopts them and copies them back; the
// replica installs their rows (replica/ask-launch.ts). A copy row of the same id
// wins. Nothing installs this on the Mac or the companion.
let awaySessionRows: (() => SessionRecord[]) | null = null;
export function installAwaySessions(fn: (() => SessionRecord[]) | null): void {
  awaySessionRows = fn;
}
// What a host replica knows now of the sessions that run on it, laid over the rows it reads while its
// leader is away (replica/away-live-rows.ts): the same object where it knows nothing. Never installed
// on the Mac or the companion.
let liveSessionRow: ((row: SessionRecord) => SessionRecord) | null = null;
export function installLiveSessionRows(fn: ((row: SessionRecord) => SessionRecord) | null): void {
  liveSessionRow = fn;
}
function liveRow(row: SessionRecord): SessionRecord {
  if (!liveSessionRow) return row;
  try { return liveSessionRow(row); } catch { return row; }
}
function awayRows(): SessionRecord[] {
  if (!awaySessionRows) return [];
  try { return awaySessionRows().map(liveRow); } catch { return []; }
}
// Sessions a host's Walnut service with no copy reads from its slice (core/unstored-rows.ts): its
// stored rows, as a sessions copy would hold them. Never an away start: awaySessionsOfTask reads
// only the rows above.
/** Rows beyond the store are installed: started here, or read from the slice. */
function extraInstalled(): boolean {
  return awaySessionRows !== null || hasUnstoredRows();
}
function extraRows(): SessionRecord[] {
  const away = awayRows();
  const slice = unstoredSessions();
  if (!slice.length) return away;
  const have = new Set(away.map((r) => r.claudeSessionId));
  return away.concat(slice.filter((r) => !have.has(r.claudeSessionId)));
}
function withAway(stored: SessionRecord[], keep: (s: SessionRecord) => boolean = () => true): SessionRecord[] {
  const rows = liveSessionRow ? stored.map(liveRow) : stored;
  const extra = extraRows();
  if (!extra.length) return rows;
  const have = new Set(rows.map((r) => r.claudeSessionId));
  return rows.concat(extra.filter((r) => !have.has(r.claudeSessionId) && keep(r)).map((r) => ({ ...r })));
}

/**
 * The sessions a host replica started alone for `taskId` that its sessions copy does not hold
 * yet (copies, never the installed rows): what its reader fold links to the task
 * (offline-merge/task-row-fold.ts foldAwayStart). Empty on the Mac and the companion.
 */
export function awaySessionsOfTask(taskId: string): SessionRecord[] {
  if (!awaySessionRows || !taskId) return [];
  const mine = awayRows().filter((r) => r.taskId === taskId);
  if (!mine.length) return [];
  const db = getDb();
  const held = db ? db.prepare('SELECT 1 FROM sessions WHERE claude_session_id = ?') : null;
  return mine.filter((r) => !held?.get(r.claudeSessionId)).map((r) => ({ ...r }));
}

/** The session store's masked title, for credential-originals.ts to redo when the rule changes. */
export const sessionMaskedStore: MaskedStore = {
  kind: 'session',
  fields: { title: 'written' },
  async *scan() {
    for (const s of (await readStore()).sessions) if (s.title) yield { key: s.claudeSessionId, field: 'title', live: s.title };
  },
  async write(key, _field, expected, next) {
    return !!(await updateSessionRecordConditionally(key, { title: next }, (c) => c.title === expected, { preserveLastActiveAt: true }));
  },
};

export async function listSessions(): Promise<SessionRecord[]> {
  const store = await readStore();
  return extraInstalled() ? withAway(store.sessions) : store.sessions;
}

/**
 * Every session, as the store holds it (with a host replica's sessions started alone), for a
 * reader that builds its own rows from them: never edit or keep a record, and go over it in one
 * synchronous pass (a write may patch the list while the reader awaits). 2026-11-24 on the Mac: the session
 * projection export copied all ~9.4k records every 10 s through listSessions, about 1M copies in
 * the ten minutes after a restart.
 */
export async function sessionStoreView(): Promise<readonly SessionRecord[]> {
  const view = await readStoreView();
  return extraInstalled() ? withAway(view as SessionRecord[]) : view;
}

/**
 * The sessions `keep` takes, each a copy of its own (as listSessions hands out), the rest never
 * copied. For a reader that wants a few rows of the store: listSessions copies every row (8.2k on
 * the Mac), and on 2026-12-09 its callers made about 200k copies in 31 minutes after a restart, most
 * of them for a reconnect's or a sweep's handful. `keep` sees the store's own row: read it, never edit it.
 */
export async function listSessionsWhere(keep: (s: Readonly<SessionRecord>) => boolean): Promise<SessionRecord[]> {
  const out: SessionRecord[] = [];
  for (const s of await sessionRowsWhere(keep)) out.push(cloneSession(s));
  return out;
}

/**
 * The sessions `keep` takes (a host replica's sessions started alone included), in store order: the
 * store's own rows, read only, in an array of the caller's, none copied. A write replaces a row and
 * never edits one (patchSessionCacheRows), so the rows stay as they were read across the caller's
 * awaits. For a reader that reads fields of many rows and hands out few: copy each row it hands out
 * (cloneSession). 2026-12-15 on the Mac: a send's target lookup and every search copied all ~8.5k rows.
 */
export async function sessionRowsWhere(keep: (s: Readonly<SessionRecord>) => boolean): Promise<ReadonlyArray<Readonly<SessionRecord>>> {
  const view = await readStoreView();
  const out: SessionRecord[] = [];
  for (const stored of view) { const s = liveRow(stored); if (keep(s)) out.push(s); }
  return extraInstalled() ? withAway(out, keep) : out;
}


/**
 * The sessions linked to one of `taskIds` through their taskId, plus any session named in
 * `sessionIds`, in store order: the store's own rows, read only, in an array of the caller's.
 * A write replaces a row and never edits one (patchSessionCacheRows), so a row handed out here
 * stays as it was read across the caller's awaits. Never edit one: what a caller changes is the
 * next reader's row too (the Readonly type refuses such a write). Every caller reads fields and
 * keeps none of the rows; a copy per row was most of the session store's garbage (2026-12-06 on
 * the Mac: 1.45M session row copies an hour, about 1.15M of them from here, mostly through the
 * status passes in user-status-sync.ts). Nested objects (activity, pendingPermission) were shared
 * by the old shallow copy too: never edit those either.
 */
export async function listSessionsForTasks(
  taskIds: ReadonlySet<string>,
  sessionIds: ReadonlySet<string> = new Set(),
): Promise<ReadonlyArray<Readonly<SessionRecord>>> {
  return sessionRowsWhere((s) => (!!s.taskId && taskIds.has(s.taskId)) || sessionIds.has(s.claudeSessionId));
}

/** The sessions whose stop waits for its host's confirmation: on `host`, or on every host. */
export async function listPendingSessionStops(host?: string): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) throw new Error('Session database is unavailable');
  // json_valid is the condition of the index on the state (session-db.ts): without it the query parses every payload.
  const where = `json_valid(payload) AND ${PAYLOAD_STOP_REQUEST_STATE} = 'pending'`;
  const rows = (host === undefined
    ? db.prepare(`SELECT * FROM sessions WHERE ${where}`).all()
    : db.prepare(`SELECT * FROM sessions WHERE ${where} AND COALESCE(host, '__local__') = ?`).all(host)) as Record<string, any>[];
  return rows.map(rowToSession);
}

/** The sessions on `host` whose task moved off it while it could not be reached (transfer/fetch-left-work.ts), oldest first. */
export async function listSessionsWithWorkLeft(host: string): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) throw new Error('Session database is unavailable');
  const rows = db.prepare(`SELECT * FROM sessions WHERE json_valid(payload) AND ${PAYLOAD_WORK_LEFT_AT} > '' AND COALESCE(NULLIF(host, ''), '__local__') = ? ORDER BY ${PAYLOAD_WORK_LEFT_AT}`)
    .all(host) as Record<string, any>[];
  return rows.map(rowToSession);
}

/** The sessions whose completed task's stop has not reached them yet (sessions/task-complete-stop.ts). */
export async function listTaskCompleteStops(filter: { state: 'turn_end' | 'undelivered'; host?: string }): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) throw new Error('Session database is unavailable');
  const where = `payload IS NOT NULL AND json_valid(payload) AND ${PAYLOAD_TASK_COMPLETE_STOP_STATE} = ?`;
  const rows = (filter.host === undefined
    ? db.prepare(`SELECT * FROM sessions WHERE ${where}`).all(filter.state)
    : db.prepare(`SELECT * FROM sessions WHERE ${where} AND COALESCE(NULLIF(host, ''), '__local__') = ?`).all(filter.state, filter.host)) as Record<string, any>[];
  return rows.map(rowToSession);
}

/**
 * The list reads of the sessions table that hand out stub records (decodeSessionRow: no prompt
 * text, its stub), like listSessions. Decoding them whole read both texts of every row from the
 * prompt table: 2026-12-06, a Mac boot's lane, status and ready-view lists read about 15,000 texts
 * (25 KB each) in its first half minute, and none of their readers reads a text. A reader that needs
 * one reads the single row (the prompt fields helper above). Guard: tests/core/session-prompts-decode-cache.test.ts.
 */
export const LIST_DECODES = ['listRecentSessionRecords', 'listRecentSessionsOnHost', 'listChatLaneSessions', 'getSessionStatusSnapshots'] as const;

/**
 * Bounded, index-backed most-recent-first read (`sessions_updated_at` index on
 * last_active_at). For request-path callers that only need a recent candidate
 * window (e.g. the sessions `?q=` search on every debounced keystroke) — a
 * keystroke must never materialize the whole table (the browser-pool-saturation
 * class fixed in c0320af). Isolated rows (each decode builds fresh objects).
 *
 * Read on a worker thread (in place if the worker fails), as listRecentSessionsOnHost below: 400 whole payloads are 1.2 MB of
 * pages, which the loop read past its budget on a cold store (tests/core/loop-sqlite-budget.test.ts).
 * The full load once warmed this connection's page cache before it; it reads on a worker now too.
 * `repeated`: a read made over and over (the search, on every debounced keystroke) goes to the
 * store's kept worker; any other (a list of up to 10,000 rows, the models route's 2,000) to a worker
 * of its own, so none queues the search behind it.
 */
export async function listRecentSessionRecords(limit: number, opts: { repeated?: boolean } = {}): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const bounded = Math.max(1, Math.min(Math.floor(limit), 10_000));
  const sql = 'SELECT * FROM sessions ORDER BY last_active_at DESC LIMIT ?';
  const rows = opts.repeated ? await readRepeatedSessionRowsOffLoop(sql, [bounded]) : await readSessionRowsOffLoop(sql, [bounded]);
  // Stub records, as listSessions hands out: no reader of this list reads a prompt text (LIST_DECODES).
  return rows.map((r) => decodeSessionRow(r as Record<string, any>));
}

/**
 * By the time index: else the plan takes the host's rows and sorts them, whole payloads and all
 * (tests/core/sqlite-covering-reads.test.ts).
 */
export function recentOnHostQuery(host: string, sinceIso: string): { sql: string; args: string[] } {
  const { where, args } = hostWhereArgs(host);
  return { sql: `SELECT * FROM sessions INDEXED BY sessions_updated_at WHERE last_active_at >= ? AND ${where} ORDER BY last_active_at DESC`, args: [sinceIso, ...args] };
}

/**
 * The sessions on one host active since `sinceIso`, most recent first (`__local__` = this Mac's,
 * which carry no host). The ready-view refresher's reconnect pass reads it
 * (history-ready-refresh.ts); index-backed on last_active_at. Isolated rows.
 *
 * Read on a worker thread (lib/sqlite-read-worker.ts): every host connects again after a wake, and
 * each read of a host's month of whole payloads held the loop thread 718 to 1,571 ms on the Mac
 * after its 2026-12-12 06:13Z wake from hibernate (the pages were on disk again): 16% of the samples
 * of that stall's kept profile, the largest share. Only the decode runs here.
 */
export async function listRecentSessionsOnHost(host: string, sinceIso: string): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const [rows] = await readOffThread(db, [recentOnHostQuery(host, sinceIso)]);
  return (rows ?? []).map((r) => decodeSessionRow(r as Record<string, any>));
}

export type { HostSessionLine } from './sessions/host-overviews.js';
const hostOverviewReads = { counts: 0, lines: 0 };
/** Tests: how many overview counts and line reads ran (host learning reads lines only when it regenerates). */
export function _hostOverviewReadsForTesting(): Readonly<typeof hostOverviewReads> { return { ...hostOverviewReads }; }

/** One host's rows (`__local__`: this Mac's, which carry no host), with positional arguments for a read on a worker thread. */
function hostWhereArgs(host: string): { where: string; args: string[] } {
  return host === '__local__'
    ? { where: "(host IS NULL OR host IN ('', '__local__'))", args: [] }
    : { where: 'host = ?', args: [host] };
}

/**
 * How many sessions on one host reported an overview (`__local__` = this Mac's). Index-backed; without
 * the index (before its late build), the scan of the host's payloads runs on a worker thread: after
 * the 2026-12-12 06:13Z wake it held the loop thread 1,120 to 1,526 ms.
 */
export async function hostSessionOverviewCount(host: string): Promise<number> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return 0;
  hostOverviewReads.counts += 1;
  return countHostOverviews(db, host);
}

/**
 * The sessions on one host that reported an overview: how many there are and the newest `limit` of
 * them, a few columns each (host-learning.ts). `count` skips the count (the caller has it).
 */
export async function hostSessionsWithOverview(host: string, limit: number, count?: number): Promise<{ count: number; sessions: HostSessionLine[] }> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return { count: 0, sessions: [] };
  const n = count ?? await hostSessionOverviewCount(host);
  hostOverviewReads.lines += 1;
  return { count: n, sessions: await newestHostOverviews(db, host, limit) };
}

/** Every host that has a session with an overview (`__local__` for this Mac). Index-backed, as the count. */
export async function hostsWithSessionOverviews(): Promise<string[]> {
  await ensureSessionInit();
  const db = getDb();
  return db ? await hostsWithOverviews(db) : [];
}

export interface SessionQueryOptions {
  query?: string;
  limit?: number;
  includeArchived?: boolean;
}

export interface SessionQueryResult {
  sessions: SessionRecord[];
  total: number;
  limit: number;
  hasMore: boolean;
}

const DEFAULT_SESSION_QUERY_LIMIT = 100;
const MAX_SESSION_QUERY_LIMIT = 500;

/**
 * Bounded recent-session query with full-store text matching. The result is
 * always newest-first except that an exact session ID is deterministically
 * rank 1, including when it falls outside the recent prefix.
 */
export async function querySessions(options: SessionQueryOptions = {}): Promise<SessionQueryResult> {
  const view = await readStoreView();
  const limit = Math.max(1, Math.min(
    Number.isFinite(options.limit) ? Math.floor(options.limit!) : DEFAULT_SESSION_QUERY_LIMIT,
    MAX_SESSION_QUERY_LIMIT,
  ));
  const query = options.query?.trim().toLowerCase() ?? '';
  const matching = view.filter((session) => {
    if (!options.includeArchived && session.archived) return false;
    if (!query) return true;
    return [
      session.claudeSessionId,
      session.acpRuntimeId,
      session.taskId,
      session.project,
      session.title,
      session.description,
      session.summary,
      session.recap,
      session.overview,
    ].some((value) => typeof value === 'string' && value.toLowerCase().includes(query));
  });
  matching.sort((a, b) => {
    const aExact = query && a.claudeSessionId.toLowerCase() === query ? 1 : 0;
    const bExact = query && b.claudeSessionId.toLowerCase() === query ? 1 : 0;
    if (aExact !== bExact) return bExact - aExact;
    const active = Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt);
    return active || a.claudeSessionId.localeCompare(b.claudeSessionId);
  });
  return {
    sessions: matching.slice(0, limit).map(cloneSession),
    total: matching.length,
    limit,
    hasMore: matching.length > limit,
  };
}

/**
 * A session that can no longer answer a prompt it asked: its CLI died (error) or was stopped
 * for good. A prompt never outlives its CLI, so a session moving here drops its pending one,
 * the record's copy and the feed's alike. The boot heal (healStalePendingPermissions) and the
 * feed's startup sweep (notifications/permission-expiry.ts) ask this same predicate, so a prompt
 * a stop kept for the rescue survives a server restart too.
 *
 * A stop drops its prompt only when the stop is final. A stop the rescue may still undo is a
 * claim about process death the host can refute (a liveness check on a host whose daemon was
 * away, a daemon's exit report, a stop with no stated cause): the CLI may be alive under its
 * daemon and still waiting, and when the rescue finds it the prompt comes back from the daemon
 * but a card expired meanwhile never reopens. So such a stop keeps its prompt, and the rescue's
 * own probe drops it once the host confirms the process gone (settleStoppedPrompt). Which stops
 * the rescue may undo is isRescuableStoppedRecord's rule, read here and not copied; an engine
 * the rescue cannot probe (its liveness is not read by session id) has no rescue to wait for.
 * A kept prompt that nothing settles by a probe (the host never comes back, or the record ages
 * out of the rescue's window) is dropped by settleUnrescuableStoppedPrompts, which the health
 * monitor runs every tick.
 */
export function cannotAnswerPrompts(
  s: Pick<SessionRecord, 'process_status' | 'engine' | 'errorKind' | 'status_reason' | 'errorMessage' | 'status_changed_by' | 'last_status_change'>,
  nowMs: number = Date.now(),
): boolean {
  if (s.process_status === 'error') return true;
  if (s.process_status !== 'stopped') return false;
  return !(engineCaps(s.engine).sidLivenessProbe && isRescuableStoppedRecord(s, nowMs));
}

/**
 * The host confirmed a stopped session's process gone (the rescue probe found nothing, or the
 * local check saw the pid dead): the stop is final, so the prompt it kept goes now, the
 * record's copy and the feed's card. `requestId` is the prompt the caller saw: a session that
 * was resumed and asked again since holds a newer prompt, which this does not touch. Does
 * nothing for a record that moved on (rescued, resumed) or holds no such prompt.
 */
export async function settleStoppedPrompt(claudeSessionId: string, requestId: string): Promise<boolean> {
  // Decided from the write's answer, never from a flag its predicate set: a section may run again,
  // and a second pass that refuses (the row moved off stopped meanwhile) must expire nothing. The
  // predicate passes only on a row holding the prompt, so an answer is a stopped row that held it: its
  // card goes. On a row another server owns (a host's row, read on the leader) the field is the host's,
  // dropped from the patch, and the row answers unchanged: the card goes all the same, since nothing
  // can answer the prompt and this server cannot clear the host's field. True when the row's field
  // was cleared too.
  const cleared = await updateSessionRecordConditionally(claudeSessionId, { pendingPermission: undefined } as never,
    (current) => current.process_status === 'stopped' && current.pendingPermission?.requestId === requestId);
  if (!cleared) return false;
  expirePermissionNotificationOnDeath(claudeSessionId, cleared.taskId, requestId);
  return cleared.pendingPermission?.requestId !== requestId;
}

/**
 * Drop the prompts that stopped sessions kept for a rescue that can no longer come: the record
 * aged out of the rescue's window (isRescuableStoppedRecord), which is also how a host that never
 * reconnects (retired, removed from Settings) ends, since nothing ever probes its rows again.
 * Reads the in-memory store view, so the health monitor can run it every tick. Each such prompt's
 * card goes; a host's row keeps its field (this server may not clear it), so its card is expired
 * again at each tick until the host's row moves on. Returns how many rows' fields it cleared.
 */
export async function settleUnrescuableStoppedPrompts(nowMs: number = Date.now()): Promise<number> {
  const view = await readStoreView();
  let dropped = 0;
  for (const s of view) {
    const asked = s.pendingPermission?.requestId;
    if (s.process_status !== 'stopped' || !asked || !cannotAnswerPrompts(s, nowMs)) continue;
    if (await settleStoppedPrompt(s.claudeSessionId, asked).catch(() => false)) dropped++;
  }
  return dropped;
}

/** A session is terminal if process_status is 'error' OR the task's phase is 'COMPLETE'. */
export function isTerminalSession(s: { process_status?: string }, taskPhase?: TaskPhase): boolean {
  return s.process_status === 'error' || taskPhase === 'COMPLETE';
}

/**
 * List sessions that are not in a terminal state (for health monitor), as the store's own rows,
 * read only (a write replaces a row, never edits it). Nearly every row is not terminal, and its
 * callers (the in-process turn count of the update gate, the budget sweep, idle compaction's
 * rebuild, the login-session check) read fields and keep none: a copy per row was the most
 * single-row copies of the server (2026-12-06: 35k in the first 31 s after a restart, the
 * sessionRowClonesBy note).
 */
export async function listNonTerminalSessions(): Promise<ReadonlyArray<Readonly<SessionRecord>>> {
  const view = await readStoreView();
  return view.filter((s) => !isTerminalSession(s) && !s.archived);
}

/** This machine's records whose process should be alive, by their status (sessions/live-sessions.ts). */
export async function listLocalLiveSessions(): Promise<SessionRecord[]> {
  const view = await readStoreView();
  return view.filter((s) => !execHostOf(s) && !s.archived && (s.process_status === 'running' || s.process_status === 'idle')).map(cloneSession);
}

/** Default session limits: local=7, any remote host=20. */
const DEFAULT_LOCAL_LIMIT = 7;
const DEFAULT_REMOTE_LIMIT = 20;

/** The running-session limit of a host ('local' or an alias): config first, then the defaults. */
export function activeSessionLimitFor(host: string | undefined | null, sessionLimits?: Record<string, number>): number {
  const key = host || 'local';
  return Math.max(1, sessionLimits?.[key]
    ?? (key === 'local' ? DEFAULT_LOCAL_LIMIT : key === CLOUD_BOX_HOST_ALIAS ? CLOUD_BOX_DEFAULT_LIMIT : DEFAULT_REMOTE_LIMIT));
}

/** How long one liveness scan may take (livenessOfAll): a host load's own probe waits as long. */
export const LIVENESS_SCAN_DEADLINE_MS = 4_000;

/** One running-session scan at a time per host filter: callers that ask meanwhile share it. */
const activeScans = new Map<string, Promise<Record<string, SessionRecord[]>>>();

/**
 * Each of `candidates` alive or not (isSessionProcessAlive), in order, LIVENESS_PROBE_CONCURRENCY
 * at once: every scan that judges many sessions' processes asks through here, never in a loop of
 * awaits (tests/core/session-liveness-scan-guard.test.ts). The whole scan answers within
 * `deadlineMs`: a session not answered by then reads alive, the state its record already says,
 * never a death, and no probe starts after it (on a link that answers in 3 s, 38 sessions in
 * waves of 8 took about 15 s, past a caller's own 10 s limit).
 */
export async function livenessOfAll(
  candidates: readonly SessionRecord[], deadlineMs = LIVENESS_SCAN_DEADLINE_MS,
): Promise<boolean[]> {
  const verdicts: Array<boolean | undefined> = new Array(candidates.length);
  let over = false;
  const work = mapLimit(candidates, LIVENESS_PROBE_CONCURRENCY, async (s, i) => {
    if (over) return;
    verdicts[i] = await isSessionProcessAlive(s);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = await Promise.race([
    work.then(() => false),
    new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), deadlineMs); timer.unref?.(); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
  if (late) {
    over = true;
    work.catch(() => { /* a probe that fails after the deadline changes nothing here */ });
    log.session.info('liveness scan: past its deadline, the sessions not answered keep their state', {
      sessions: candidates.length, unanswered: verdicts.filter((v) => v === undefined).length, deadlineMs,
    });
  }
  return candidates.map((_, i) => verdicts[i] ?? true);
}


/** Default idle session limits per host (Layer 2). */
const DEFAULT_LOCAL_IDLE_LIMIT = 30;
const DEFAULT_REMOTE_IDLE_LIMIT = 40;

/**
 * Get actively-processing sessions grouped by host.
 * Only counts sessions with process_status='running' (actively processing a turn).
 * Idle sessions (turn complete, waiting for input) are NOT included.
 * These are the sessions actually consuming API/compute resources.
 *
 * Side-effect: any stale records (process alive in DB but PID dead)
 * are asynchronously corrected to prevent future ghost-slot accumulation.
 */
export async function getActiveSessionsByHost(opts: { hosts?: readonly string[] } = {}): Promise<Record<string, SessionRecord[]>> {
  // `hosts`: only these hosts' sessions ('local' or an alias), so a start's admission on one host
  // does not wait on another host's link. Concurrent callers of the same scan share it: k scans
  // at once would put k times the probes on one link.
  const only = opts.hosts ? new Set(opts.hosts) : null;
  const key = only ? [...only].sort().join('\n') : '*';
  let scan = activeScans.get(key);
  if (!scan) {
    scan = scanActiveSessions(only).finally(() => activeScans.delete(key));
    activeScans.set(key, scan);
  }
  const result = await scan;
  return Object.fromEntries(Object.entries(result).map(([k, list]) => [k, list.slice()]));
}

async function scanActiveSessions(only: ReadonlySet<string> | null): Promise<Record<string, SessionRecord[]>> {
  // ⚠️ DESIGN DEBT (see readStore): this materializes ALL ~5000+ rows then keeps
  // only the ~4 'running' ones — 99.9% wasted. Correct shape is
  // `SELECT * FROM sessions WHERE process_status='running'` (indexed) + a
  // narrowed liveness check. Left as a full scan for now; the readStore cache
  // makes the repetition cheap but not free.
  const candidates = (await readStoreView()).filter((s) => {
    if (s.archived) return false;
    if (s.process_status !== 'running') return false;
    // Embedded/SDK sessions have no OS process — don't count toward host limits
    if (s.provider === 'embedded' || s.provider === 'sdk') return false;
    // Side threads are hidden asides of another session: they must not occupy a
    // capacity slot, and they must not be the reason a host is kept awake.
    // Prefix literal = SIDE_LANE_PREFIX (side-thread-fork.ts, which imports
    // this module — importing back would be circular).
    if (s.lane?.startsWith('side:')) return false;
    return !only || only.has(s.host || 'local');
  }).map(cloneSession);
  const result: Record<string, SessionRecord[]> = {};
  const staleIds: SessionRecord[] = [];
  const alive = await livenessOfAll(candidates);
  candidates.forEach((s, i) => {
    if (!alive[i]) {
      staleIds.push(s);
      return;
    }
    const key = s.host || 'local';
    (result[key] ??= []).push(s);
  });
  if (staleIds.length > 0) {
    fixStaleRecords(staleIds);
  }
  return result;
}

/**
 * Get all alive sessions grouped by host (both running and idle).
 * Includes idle sessions (turn complete, waiting for input).
 * Used for idle limit enforcement and diagnostics.
 *
 * Side-effect: any stale records (process alive in DB but PID dead)
 * are asynchronously corrected.
 */
export async function getAllAliveSessionsByHost(): Promise<Record<string, SessionRecord[]>> {
  const candidates = (await readStoreView()).filter((s) => {
    if (s.archived) return false;
    if (s.process_status === 'stopped' || (s.process_status === 'error' && s.pid == null)) return false;
    // Embedded/SDK sessions have no OS process: they don't count toward host limits
    if (s.provider === 'embedded' || s.provider === 'sdk') return false;
    return true;
  }).map(cloneSession);
  const result: Record<string, SessionRecord[]> = {};
  const staleIds: SessionRecord[] = [];
  const alive = await livenessOfAll(candidates);
  candidates.forEach((s, i) => {
    if (!alive[i]) {
      staleIds.push(s);
      return;
    }
    const key = s.host || 'local';
    (result[key] ??= []).push(s);
  });
  if (staleIds.length > 0) {
    fixStaleRecords(staleIds);
  }
  return result;
}

/**
 * When each stale record was last repaired (sid → ms). The callers run every few
 * seconds (the capacity check on every send, both alive-by-host reads), and a repair
 * does not always land at once: for a session the snapshot projection owns
 * (enforce mode), the gate drops this legacy write whole and only the host's own
 * snapshot can move the record. Without this map that drop repeated the repair, and
 * its warning, every 5 seconds until the projection caught up (157 lines in one
 * hour for one dead remote CLI, 2026-11-12).
 */
const staleRepairAt = new Map<string, { repairAt: number; warnAt: number; recheckAt: number }>();
/** Gap between repairs of one record: the cadence of the health monitor's pull. */
const STALE_REPAIR_GAP_MS = 30_000;
/** One warning per record this often: a new episode, or one that has not ended. */
const STALE_WARN_GAP_MS = 10 * 60_000;
/** Gap between host rechecks of one record. The first repair asks at once; after
 *  that the health monitor's own pull asks every 30s, and each recheck logs its
 *  outcome (a choked link logs a timeout warning), so a stale path asking on the
 *  repair cadence would bring the flood back in other words. */
const STALE_RECHECK_GAP_MS = 5 * 60_000;

/**
 * Asynchronously correct stale session records whose process has exited
 * but process_status is still 'running'. Fire-and-forget — callers
 * don't need to wait for this; the returned results already exclude
 * these sessions.
 *
 * At most one repair per record per 30s and one warning per 10 min; the rest is
 * debug. A record the snapshot projection owns is also re-checked against its host
 * (recheckSession: one getState over the pooled link, applied through
 * applySnapshot, the sanctioned writer), so it converges on the host's word
 * instead of waiting for the health monitor's next pull. The legacy write still
 * goes through the gate, which hands its reason to the projection.
 */
function fixStaleRecords(rows: SessionRecord[]): void {
  // A host replica repairs no copied row: its liveness is the Mac's label, and
  // its rows change only through the copy (sessions/replica-process-guard.ts).
  // The rows of sessions it runs itself are its own to repair.
  // Every caller funnels here (the limit check and both alive-by-host reads).
  // A session its host runs and judges is no row to repair here either: only its host writes it.
  const own = judgedHereRecords(rows.filter((r) => !processActionsRefused(r)));
  if (own.length < rows.length) refuseProcessAction('stale_repair');
  if (own.length === 0) return;
  const sessionIds = own.map((r) => r.claudeSessionId);
  const nowMs = Date.now();
  const ownedByProjection = getSnapshotStatusMode() === 'enforce';
  const warned: string[] = [];
  const quiet: string[] = [];
  const due: string[] = [];
  for (const id of sessionIds) {
    const last = staleRepairAt.get(id) ?? { repairAt: 0, warnAt: 0, recheckAt: 0 };
    if (nowMs - last.repairAt < STALE_REPAIR_GAP_MS) continue;
    const next = { ...last, repairAt: nowMs };
    if (nowMs - last.warnAt >= STALE_WARN_GAP_MS) { next.warnAt = nowMs; warned.push(id); } else quiet.push(id);
    if (ownedByProjection && isSnapshotCovered(id) && nowMs - last.recheckAt >= STALE_RECHECK_GAP_MS) {
      next.recheckAt = nowMs;
      recheckStaleRecord(id);
    }
    // Re-inserted so the cap evicts the record repaired longest ago, not the first seen.
    staleRepairAt.delete(id);
    putBoundedEntry(staleRepairAt, id, next, 500);
    due.push(id);
  }
  if (due.length === 0) return;
  if (warned.length > 0) log.session.warn('fixing stale records', { count: warned.length, ids: warned });
  if (quiet.length > 0) log.session.debug('fixing stale records again', { count: quiet.length, ids: quiet });
  const now = new Date(nowMs).toISOString();
  for (const id of due) {
    void keepStoreWork(updateSessionRecord(id, {
      process_status: 'stopped',
      last_status_change: now,
      status_reason: 'liveness_check_failed',
      status_changed_by: 'system',
    } as any)).catch((err) => {
      log.session.warn('failed to fix stale record', { sessionId: id, error: String(err) });
    });
  }
}

function recheckStaleRecord(sessionId: string): void {
  import('./sessions/session-lifecycle.js')
    .then(({ recheckSession }) => recheckSession(sessionId))
    .catch((err) => log.session.debug('stale record: host recheck failed', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    }));
}

/** Test hook: forget the repair cadence. */
export function _resetStaleRepairForTests(): void {
  staleRepairAt.clear();
}

export interface SessionLimitResult {
  allowed: boolean;
  /** Current active (running) count for this host */
  running: number;
  /** Configured active limit for this host */
  limit: number;
  /** The active sessions on this host (for diagnostics) */
  runningSessions: SessionRecord[];
  /** Total alive processes on this host (running + idle) */
  totalAlive?: number;
  /** Current idle count for this host */
  idleCount?: number;
  /** Configured idle limit for this host */
  maxIdle?: number;
  /** Sessions that were auto-evicted to stay under the idle limit */
  evicted?: SessionRecord[];
}

/**
 * Check whether a new session can be started on the given host.
 *
 * Two-tier limit:
 *   1. Processing limit (per-host, default local=7): only running sessions count.
 *      Idle sessions do NOT block new work.
 *   2. Idle limit (per-host, default local=30, remote=40): cap on idle processes.
 *      When exceeded, the oldest idle session is stopped through its daemon
 *      to make room. Does NOT block new sessions.
 *
 * @param host — host alias from config.hosts, or undefined/null for local.
 * @param sessionLimits — the config.session_limits object (may be undefined).
 * @param sessionConfig — the config.session object (may be undefined).
 */
export async function checkSessionLimit(
  host: string | undefined | null,
  sessionLimits?: Record<string, number>,
  sessionConfig?: { idle_timeout_minutes?: number; max_idle?: number },
): Promise<SessionLimitResult> {
  const key = host || 'local';
  // The cloud box is a small instance shared with the companion itself: its
  // defaults are the cloud-exec ones, not a dev box's (session_limits wins).
  const cloudBox = key === CLOUD_BOX_HOST_ALIAS;
  const rawLimit = sessionLimits?.[key]
    ?? (key === 'local' ? DEFAULT_LOCAL_LIMIT : cloudBox ? CLOUD_BOX_DEFAULT_LIMIT : DEFAULT_REMOTE_LIMIT);
  const limit = Math.max(1, rawLimit); // Floor at 1 to prevent zero/negative blocking all sessions

  // Idle limit: from config.session.max_idle, or per-host defaults
  const maxIdle = sessionConfig?.max_idle
    ?? (key === 'local' ? DEFAULT_LOCAL_IDLE_LIMIT : cloudBox ? CLOUD_BOX_DEFAULT_IDLE_LIMIT : DEFAULT_REMOTE_IDLE_LIMIT);

  // Single store read — avoids double-read race and double PID-liveness scan.
  const candidates = (await readStoreView()).filter((s) => {
    if (s.archived) return false;
    if (s.process_status === 'stopped') return false;
    if (s.process_status === 'error' && s.pid == null) return false;
    // Embedded/SDK sessions have no OS process: they don't count toward host limits
    if (s.provider === 'embedded' || s.provider === 'sdk') return false;
    // This host's sessions only: another host's are not probed for this host's limit.
    return (s.host || 'local') === key;
  }).map(cloneSession);
  const runningSessions: SessionRecord[] = [];
  const idleSessions: SessionRecord[] = [];
  const staleIds: SessionRecord[] = [];

  const alive = await livenessOfAll(candidates);
  for (const [i, s] of candidates.entries()) {
    if (!alive[i]) {
      staleIds.push(s);
      continue;
    }
    // Lane sessions back a persistent UI surface (a conversation lane), not a
    // user-launched unit of work: they never occupy a capacity slot and are never
    // a CAPACITY-eviction victim here. (The health monitor's idle TIMEOUT still
    // reaps an idle lane CLI by design — the record survives and the next message
    // cold-resumes it with its profile re-applied.) Placed AFTER the liveness
    // check so a dead lane CLI still gets its record repaired by fixStaleRecords.
    if (s.lane) continue;
    if (s.process_status === 'running') {
      runningSessions.push(s);
    } else if (s.process_status === 'idle' || s.process_status === 'error') {
      idleSessions.push(s);
    }
  }

  if (staleIds.length > 0) {
    fixStaleRecords(staleIds);
  }

  // Tier 2: idle limit — auto-evict oldest idle CLI sessions if exceeded
  const evicted: SessionRecord[] = [];

  // A host replica evicts no session: its idle rows are copies, their processes the Mac's
  // (sessions/replica-process-guard.ts). Refused here, before a victim is marked or a stop asked.
  if (maxIdle > 0 && idleSessions.length >= maxIdle && !refuseProcessAction('capacity_eviction')) {
    // Only evict CLI sessions (a daemon holds their process and can stop it).
    // SDK/embedded sessions have no process: evicting them frees nothing.
    // A session its host runs and judges counts toward its machine's limit, but only its host evicts it.
    const evictable = judgedHereRecords(idleSessions)
      .filter(s => s.provider !== 'sdk' && s.provider !== 'embedded')
      .sort((a, b) => a.lastActiveAt.localeCompare(b.lastActiveAt));

    const needToEvict = idleSessions.length - maxIdle + 1; // +1 to make room for one more
    const { stopThroughOwner } = await import('./sessions/owner-stop.js');
    for (const victim of evictable) {
      if (evicted.length >= needToEvict) break;
      log.session.warn('evicting idle session for capacity', { sessionId: victim.claudeSessionId, pid: victim.pid });
      // Mark first: an unmarked kill surfaces as a spurious "init failed" error toast.
      let undoTeardown: (() => void) | undefined;
      try {
        const { sessionRunner } = await import('../providers/claude-code-session.js');
        undoTeardown = sessionRunner.markExpectedTeardown(victim.claudeSessionId, 'capacity_eviction');
      } catch { /* runner unavailable: the stop is still correct */ }
      // The daemon that owns the CLI stops it, by sid; this server never signals
      // a pid it read from a record (it used to SIGINT victim.pid, on every host,
      // from the LOCAL machine). See sessions/owner-stop.ts. A refusal comes back
      // at once (cron supervision, another Walnut's session): keep that session
      // and try the next one. An accepted stop answers once the process has
      // exited, so after a short wait it counts as under way.
      const outcome = await firstAnswer(stopThroughOwner(victim, 'idle', 'capacity_eviction'), EVICTION_ANSWER_WAIT_MS);
      if (outcome === 'refused') {
        undoTeardown?.();
        log.session.info('idle eviction: the owning daemon kept the session', { sessionId: victim.claudeSessionId, host: victim.host });
        continue;
      }
      // 'stopped', 'pending' (being stopped), or 'unreachable'/'unknown': this
      // server can do nothing more now. A CLI left running is a bounded leak: the
      // row keeps its pid, so the orphan sweep asks its daemon again once it is
      // reachable, and the daemon's own idle reaper ends it regardless.
      await updateSessionRecord(victim.claudeSessionId, {
        process_status: 'stopped',
        activity: undefined,
        last_status_change: new Date().toISOString(),
        status_reason: 'idle_eviction',
        status_changed_by: 'system',
      } as any);
      evicted.push(victim);
    }
  }

  const allowed = runningSessions.length < limit;
  const totalAlive = runningSessions.length + idleSessions.length - evicted.length;
  log.session.info('session limit check', { host: key, running: runningSessions.length, limit, idle: idleSessions.length, maxIdle, allowed, totalAlive });

  return {
    allowed,
    running: runningSessions.length,
    limit,
    runningSessions,
    totalAlive,
    idleCount: idleSessions.length - evicted.length,
    maxIdle,
    evicted: evicted.length > 0 ? evicted : undefined,
  };
}

/**
 * Get a single session by Claude session ID.
 */
export async function getSessionByClaudeId(claudeSessionId: string): Promise<SessionRecord | null> {
  await ensureSessionInit();
  return getSessionByClaudeIdSync(claudeSessionId);
}

/**
 * A session row's status as it stands now, read at once and narrowly (one column, no payload): what a
 * runner reads when it decides a write it makes after awaits (sessions/ended-since.ts). Null when the
 * row does not exist or the store is not open.
 * A synchronous point read on the main thread: only for a decision made once per process event (the
 * init line's, a spawn's). Every other read goes through getSessionByClaudeId.
 */
export function readStatusSync(claudeSessionId: string): { process_status: SessionRecord['process_status'] } | null {
  const db = getDb();
  if (!db) return null;
  const row = prepared(db, 'SELECT process_status FROM sessions WHERE claude_session_id = ?')
    .get(claudeSessionId) as { process_status: SessionRecord['process_status'] } | undefined;
  return row ? { process_status: row.process_status } : null;
}

export function getSessionByClaudeIdSync(claudeSessionId: string): SessionRecord | null {
  const db = getDb();
  if (!db) return null;
  const version = wholeReadVersion(db);
  if (version !== null) {
    const held = heldWholeRecord(claudeSessionId, version);
    if (held) return liveRow(held);
  }
  const row = db.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(claudeSessionId) as
    | Record<string, any>
    | undefined;
  if (row) return liveRow(version !== null ? holdWholeRecord(rowToSession(row), version) : rowToSession(row));
  const away = extraInstalled() ? extraRows().find((r) => r.claudeSessionId === claudeSessionId) : undefined;
  return away ? { ...away } : null;
}

/**
 * Every tracked session id, as a Set. Deliberately id-ONLY (not rowToSession):
 * the external-session importer needs "does Walnut already know this id?" for
 * thousands of host transcripts, and the answer must not cost a whole-table
 * materialization. One indexed column scan, no payload JSON.parse.
 */
export async function listAllSessionIds(): Promise<Set<string>> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return new Set();
  const rows = db.prepare('SELECT claude_session_id FROM sessions').all() as
    Array<{ claude_session_id: string }>;
  return new Set(rows.map((r) => r.claude_session_id));
}

/**
 * The session bound to `lane`, or null. Newest-first so a lane that somehow holds
 * two records (a crash between mint and spawn) resolves to the live one rather
 * than a stale corpse.
 *
 * `lane` has no dedicated column — it spills into `payload` (see session-db.ts
 * FIELD_TO_COLUMN) — so this queries with `json_extract`. `json_valid` guard is
 * load-bearing: SQLite RAISES on malformed JSON rather than returning NULL, so a
 * single corrupt payload row would make every lane lookup throw (i.e. the Personal AI
 * could never find its own lane). Rows with NULL/empty payload can't match a
 * lane, so skipping them is free.
 */
export async function getSessionByLane(lane: string): Promise<SessionRecord | null> {
  if (!lane) return null;
  await ensureSessionInit();
  const db = getDb();
  if (!db) return null;
  // Archived rows are excluded: when a lane session dies unresumably its record
  // gets auto-archived (conversationLost), and matching it here would pin the
  // conversation to a permanently-dead session — skipping it lets the lane mint
  // a fresh one instead. started_at DESC (not last_active_at) so a corpse that
  // background writers keep touching can't out-rank a genuinely newer session.
  const row = db.prepare(`
    SELECT * FROM sessions
    WHERE payload IS NOT NULL AND payload != '' AND json_valid(payload)
      AND ${PAYLOAD_LANE} = ?
      AND (archived IS NULL OR archived = 0)
    ORDER BY started_at DESC
    LIMIT 1
  `).get(lane) as Record<string, any> | undefined;
  return row ? rowToSession(row) : null;
}

/**
 * EVERY session ever bound to `lane`, archived included, OLDEST FIRST.
 *
 * The companion to {@link getSessionByLane}, which deliberately answers "the one
 * live session to send to" and therefore hides archived rows. A reader of the
 * conversation's HISTORY needs the opposite: when a `--resume` fails with "No
 * conversation found" the record is auto-archived (claude-code-session.ts,
 * `remote_conversation_lost`) and the next turn mints a fresh lane, so the live
 * row holds only the turns since that break — everything the user said before it
 * lives in the archived session's transcript.
 *
 * started_at ASC is the ordering that makes an append-only assembly possible:
 * each lane's transcript is a closed segment, and a new segment can only ever be
 * appended after the ones before it.
 */
export async function listSessionsByLane(lane: string): Promise<SessionRecord[]> {
  if (!lane) return [];
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  // Same json_valid guard as getSessionByLane: SQLite RAISES on malformed JSON,
  // so one corrupt payload row would break every lane lookup.
  const rows = db.prepare(`
    SELECT * FROM sessions
    WHERE payload IS NOT NULL AND payload != '' AND json_valid(payload)
      AND ${PAYLOAD_LANE} = ?
    ORDER BY started_at ASC
  `).all(lane) as Array<Record<string, any>>;
  return rows.map(rowToSession);
}

/**
 * Every session bound to a Personal AI chat lane (`chat:<agent>:<conversation>`),
 * archived included, oldest first: ONE scan for a pass over all chats, where a
 * listSessionsByLane per conversation would scan the table once each. The
 * range reads the candidates from the lane index (LIKE cannot use an
 * expression index); LIKE stays the rule. It folds ASCII case, and every case
 * of 'chat:' sorts inside ['CHAT:', 'chat;'), so the range drops none.
 */
export async function listChatLaneSessions(): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const rows = db.prepare(`
    SELECT * FROM sessions
    WHERE payload IS NOT NULL AND payload != '' AND json_valid(payload)
      AND ${PAYLOAD_LANE} >= 'CHAT:' AND ${PAYLOAD_LANE} < 'chat;'
      AND ${PAYLOAD_LANE} LIKE 'chat:%'
    ORDER BY started_at ASC
  `).all() as Array<Record<string, any>>;
  return rows.map((r) => decodeSessionRow(r));
}

/**
 * Minimum prefix length accepted by {@link resolveSessionByIdOrPrefix}. 8 hex
 * chars (32 bits) is what the UI renders in its session-id chips and in
 * "Session <id> finished" notifications, so it is the shortest string a user can
 * plausibly have in hand. Shorter is refused rather than guessed at.
 */
export const SESSION_ID_MIN_PREFIX = 8;

export type SessionIdResolution =
  | { status: 'found'; session: SessionRecord; resolvedByPrefix: boolean }
  | { status: 'not-found' }
  | { status: 'ambiguous' };

/**
 * Resolve a session by exact id, or by a unique id PREFIX.
 *
 * Why prefixes are accepted at all: the UI displays only the first 8 chars of a
 * session id (chips, notification titles), so that truncated string inevitably
 * ends up in URLs and deep links — and an exact-match-only lookup answers 404
 * for an id the app itself put on screen. Same contract as a short git SHA:
 * unique prefix resolves, ambiguous prefix is an error rather than a guess.
 *
 * Callers MUST use `session.claudeSessionId` (the canonical id) for any
 * follow-up lookup — live-session maps are keyed by the full id, so passing the
 * prefix through would miss.
 */
export async function resolveSessionByIdOrPrefix(idOrPrefix: string): Promise<SessionIdResolution> {
  const exact = await getSessionByClaudeId(idOrPrefix);
  if (exact) return { status: 'found', session: exact, resolvedByPrefix: false };

  // Only hex + dashes, at least SESSION_ID_MIN_PREFIX chars, and shorter than a
  // full id (a full-length miss is a genuine 404, not a prefix). The charset
  // check also keeps LIKE wildcards ('%', '_') out of the pattern.
  const looksLikePrefix =
    idOrPrefix.length >= SESSION_ID_MIN_PREFIX &&
    idOrPrefix.length < 36 &&
    /^[0-9a-f-]+$/i.test(idOrPrefix);
  if (!looksLikePrefix) return { status: 'not-found' };

  if (!getDb()) return { status: 'not-found' };
  // LIMIT 2 — we only need to know "exactly one" vs "more than one".
  // LIKE folds case, so it seeks no range of the key's index: the ids are read on a worker (the
  // key's whole index; SELECT * on the loop read every row of the table for a prefix that matched
  // none or one, 20 MB a call on a store of the user's size). A request waits on it, so the worker
  // has PREFIX_READ_DEADLINE_MS; past it the same covering read runs here (1 ms warm, about 110 ms
  // cold). The one row it names is then read as it is now, on the store's handle as it is now.
  const ids = await readSessionRowsOffLoop(
    'SELECT claude_session_id FROM sessions WHERE claude_session_id LIKE ? ESCAPE \'\\\' LIMIT 2',
    [`${idOrPrefix}%`],
    { deadlineMs: PREFIX_READ_DEADLINE_MS },
  );

  if (ids.length === 0) return { status: 'not-found' };
  if (ids.length > 1) return { status: 'ambiguous' };
  const session = getSessionByClaudeIdSync(ids[0]!.claude_session_id);
  // Removed since the worker read it: no session by that prefix now.
  if (!session) return { status: 'not-found' };
  return { status: 'found', session, resolvedByPrefix: true };
}

/** How long the id prefix read of GET /api/sessions/:id waits for its worker (a cold read took 119 ms). */
export const PREFIX_READ_DEADLINE_MS = 2_000;

/** Bounded callers can hydrate full status snapshots without loading history rows. */
export async function getSessionStatusSnapshots(
  providerSessionIds: string[],
): Promise<Record<string, SessionStatusSnapshot>> {
  if (providerSessionIds.length === 0) return {};
  await ensureSessionInit();
  const db = getDb();
  if (!db) return {};
  const ids = [...new Set(providerSessionIds)];
  const rows = statusSnapshotRows(db, ids);
  const byId = new Map(
    rows.map((row) => {
      const record = decodeSessionRow(row);
      return [record.claudeSessionId, toSessionStatusSnapshot(record)] as const;
    }),
  );
  const statuses = Object.create(null) as Record<string, SessionStatusSnapshot>;
  for (const id of ids) {
    const status = byId.get(id);
    if (status) statuses[id] = status;
  }
  return statuses;
}

/**
 * Get all sessions linked to a task.
 */
export async function getSessionsForTask(taskId: string): Promise<SessionRecord[]> {
  await ensureSessionInit();
  return getSessionsForTaskSync(taskId);
}

/**
 * Sessions whose working folder is `dir` or inside it, whatever task they belong to
 * now (a deleted task's sessions are unlinked from it first). Matched on the folder's
 * last two path parts, so a host's other spelling of the same path (a symlinked or
 * mounted parent folder) still matches.
 *
 * The ids are found on a worker thread: a LIKE that starts with a wildcard can use no index, so it
 * reads every row of the table, whatever it finds. On the loop that stalls the server, for seconds
 * on a large store when the file is out of the OS cache.
 * The scan reads one snapshot and can take that long, and a record of
 * it may have changed meanwhile (a session resumed in the folder turns running), while the caller
 * decides a teardown on what it answers. So each id it found is read again here, by its key: every
 * record handed back, its prompt texts included, is the row as it is now, and one deleted meanwhile
 * is left out (a few rows, under 2 ms).
 */
export async function getSessionsInFolder(dir: string): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const tail = dir.replace(/\/+$/, '').split('/').filter(Boolean).slice(-2).join('/');
  if (!getDb() || !tail.includes('/')) return [];
  const esc = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
  const ids = await readSessionRowsOffLoop("SELECT claude_session_id FROM sessions WHERE cwd LIKE ? ESCAPE '\\' OR cwd LIKE ? ESCAPE '\\'",
    [`%/${esc(tail)}`, `%/${esc(tail)}/%`]);
  const out: SessionRecord[] = [];
  for (const { claude_session_id: id } of ids) {
    const now = getSessionByClaudeIdSync(id);
    if (now) out.push(now);
  }
  return out;
}

export function getSessionsForTaskSync(taskId: string): SessionRecord[] {
  const db = getDb();
  if (!db) return [];
  const found = wholeSessionsForTask(db, taskId);
  return extraInstalled() ? withAway(found, (r) => r.taskId === taskId) : found;
}

// ── Health-scan active-set queries (I1: periodic work = O(active), never O(history)) ──
// The health monitor used to consume listSessions() (whole table, ~6000 rows) every
// 30s tick; 99%+ of that was terminal records that can never change state on their
// own. These queries push the predicate into SQL so the tick's working set is the
// handful of rows that actually need watching. Predicate rationale:
//   - running/idle: ALWAYS included, no age window — a wedged record from weeks ago
//     is exactly what the reconcile safety net exists for.
//   - stopped/error within the recency window: needed by connection-lost recovery
//     and the orphan sweeps; a real orphan only appears near its death window.
const HEALTH_SCAN_RECENT_MS = 24 * 60 * 60 * 1000;
/**
 * The terminal rows changed since the cutoff (the one `?`), found by their time. The `+` keeps
 * SQLite off the status index: with no table statistics it prefers an equality over a range, and
 * 'stopped' is nearly every row (8,239 of clouddev's 8,317), so it read every row to keep about a
 * hundred: the Mac's orphan scan 282 ms 33 s after its start (2026-12-13); on a copy of clouddev's
 * store, cold, 1.3 s and 23.6 MB from storage, against 15 ms and 80 KB by time.
 * The health scan's snapshot path (listSessionsForHealthScan) states the same rule in JS: keep the two alike.
 * Plan test: tests/core/session-recent-terminal-plan.test.ts.
 */
const RECENT_TERMINAL_ROWS = `+process_status IN ('stopped', 'error') AND last_status_change >= ?`;

export async function listSessionsForTaskHandback(taskIds: string[]): Promise<SessionRecord[]> {
  if (!taskIds.length) return [];
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const sessions: SessionRecord[] = [];
  const ids = [...new Set(taskIds)];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const batch = ids.slice(offset, offset + 500);
    const rows = db.prepare(`
      SELECT * FROM sessions INDEXED BY sessions_task_id
      WHERE task_id IN (${batch.map(() => '?').join(',')})
        AND archived IS NOT 1 AND process_status IN ('stopped', 'error')
    `).all(...batch) as Record<string, any>[];
    sessions.push(...rows.map(rowToSession));
  }
  return sessions;
}

/**
 * Sessions open on each host by Walnut's own records (`local` for this Mac): a process
 * that is running or idle, not an embedded/SDK session, not a side thread. One indexed
 * read, no liveness probe: the fleet Overview's count when the host's own reading is old
 * (core/hosts/fleet.ts), so it is never a bare "?".
 */
export async function countOpenSessionsByHost(): Promise<Record<string, number>> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return {};
  // Off the loop: it reads the payload of every live row (3.8 MB on a leader's cold start, 2026-12-14),
  // on the store's kept worker (the fleet page asks every 5 s).
  const rows = await readRepeatedSessionRowsOffLoop(`
    SELECT COALESCE(NULLIF(host, ''), 'local') AS host, COUNT(*) AS n FROM sessions
    WHERE archived IS NOT 1 AND process_status IN ('running', 'idle')
      AND (provider IS NULL OR provider NOT IN ('embedded', 'sdk'))
      AND (payload IS NULL OR json_valid(payload) = 0 OR COALESCE(json_extract(payload, '$.lane'), '') NOT LIKE 'side:%')
    GROUP BY 1
  `) as Array<{ host: string; n: number }>;
  const out: Record<string, number> = {};
  for (const r of rows) out[r.host] = Number(r.n) || 0;
  return out;
}

/**
 * The health tick's active set. Served from the whole-store snapshot while it is current (the
 * same rows, filtered in memory, no SQLite): the SELECT below reads every live row's payload
 * (about 250 rows, 8 MB on the Mac with the live sessions' prompts) every 30 s, 100 to 580 ms
 * cold on the loop (2026-11-25). A snapshot that is not current, or one a running locked
 * section has not patched yet, is not used (and not rebuilt here: a full scan costs more than
 * this read): the SELECT answers then.
 */
export async function listSessionsForHealthScan(): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - HEALTH_SCAN_RECENT_MS).toISOString();
  // Not while a locked section runs: then it reads the rows as stored. (A section's commits leave
  // data_version alone; they reach the snapshot at the next read's catch-up, catchUpUnlockedWrites,
  // or when the lock releases. This path kept its older, stricter rule.)
  const snapshot = touchedSessionIds === null ? currentStoreSnapshot() : null;
  if (snapshot) {
    const out: SessionRecord[] = [];
    for (const s of snapshot) {
      // The SELECT's predicate, row for row: archived IS NOT 1, and a TEXT compare of the time.
      if (s.archived === true) continue;
      const status = s.process_status;
      const active = status === 'running' || status === 'idle'
        || ((status === 'stopped' || status === 'error') && typeof s.last_status_change === 'string' && s.last_status_change >= cutoff);
      if (active) out.push(cloneSession(s));
    }
    return out;
  }
  // archived IS NOT 1 (not `= 0`): rows created before the archived column
  // default — or via sessionToRow, which skips undefined fields — hold NULL.
  // `+process_status` in the terminal arm (RECENT_TERMINAL_ROWS): the recent rows by time.
  const rows = db.prepare(`
    SELECT * FROM sessions
    WHERE archived IS NOT 1 AND (
      process_status IN ('running', 'idle')
      OR (${RECENT_TERMINAL_ROWS})
    )
  `).all(cutoff) as Record<string, any>[];
  // The same stub records the snapshot path above hands out.
  return rows.map((r) => decodeSessionRow(r));
}

/**
 * One-shot startup heal (incident ab0054cd): clear pendingPermission left on
 * TERMINAL records. A permission request dies with its CLI process — the CLI
 * withdraws it (control_cancel_request) or it simply can't be answered once the
 * process is gone — but before the cancel handler existed nothing ever cleared
 * the persisted copy, so dead sessions kept a permanent amber "Waiting" badge
 * and an unanswerable card (28 such rows accumulated since June). Live
 * (running/idle) records are NOT touched here: their truth is the daemon's
 * pendingCtrl, reconciled on attach. Uses json_extract on the payload column
 * (pendingPermission lives in payload, not its own column).
 */
export async function healStalePendingPermissions(): Promise<number> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return 0;
  // remote_unreachable carve-out: that "error" is connectivity loss, not death —
  // the remote CLI may be alive and genuinely waiting on this prompt. Same
  // exception as the terminal-transition clear in applyUpdateToSession.
  // A stop the rescue may still undo keeps its prompt across the restart too: the rows are
  // narrowed here and judged by cannotAnswerPrompts below, the one rule for every drop.
  // Read off the loop: the test reads the payload of every ended row (10.7 MB on a leader's cold
  // start of the user's size, 2026-12-14). The few rows it finds are healed below, each in its write.
  const rows = await readSessionRowsOffLoop(`
    SELECT * FROM sessions
    WHERE process_status IN ('stopped', 'error')
      AND COALESCE(status_reason, '') != 'remote_unreachable'
      AND payload IS NOT NULL
      AND json_extract(payload, '$.pendingPermission') IS NOT NULL
  `);
  let healed = 0;
  for (const row of rows) {
    const record = rowToSession(row);
    if (!cannotAnswerPrompts(record)) continue;
    const requestId = record.pendingPermission?.requestId;
    try {
      // Judged again on the row as it stands: the read above is seconds old on a cold file, and a
      // session the rescue brought back meanwhile may hold a new prompt it can answer.
      const cleared = await updateSessionRecordConditionally(record.claudeSessionId, { pendingPermission: undefined },
        // The read's own rule again (remote_unreachable keeps its prompt), and a prompt still there.
        (current) => (current.status_reason ?? '') !== 'remote_unreachable' && current.pendingPermission != null
          && cannotAnswerPrompts(current) && current.pendingPermission.requestId === requestId);
      if (!cleared) continue;
      // Expire the notification half too. NO bus emit at boot: this runs before
      // any browser has connected (and a reload fetches GET /api/notifications
      // anyway), so an event would fan out to zero subscribers. The startup
      // reconcile in server.ts covers the inverse case — a notification whose
      // record was ALREADY healed by an earlier boot.
      expirePermissionNotificationOnDeath(
        record.claudeSessionId, record.taskId, requestId, { emitBusEvent: false },
      );
      healed++;
      log.session.info('healed stale pendingPermission on terminal session', {
        sessionId: record.claudeSessionId,
        requestId: record.pendingPermission?.requestId,
        toolName: record.pendingPermission?.toolName,
        process_status: record.process_status,
        receivedAt: record.pendingPermission?.receivedAt,
      });
    } catch (err) {
      log.session.warn('failed to heal stale pendingPermission', {
        sessionId: record.claudeSessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return healed;
}

/**
 * Terminal-but-with-pid records — candidates for the orphan process sweep.
 * Only recent ones: a genuinely leaked process is discovered within its death
 * window; anything older either was already handled or its PID was recycled.
 */
export async function listOrphanCandidates(): Promise<SessionRecord[]> {
  await ensureSessionInit();
  const db = getDb();
  if (!db) return [];
  const cutoff = new Date(Date.now() - HEALTH_SCAN_RECENT_MS).toISOString();
  const rows = db.prepare(`SELECT * FROM sessions WHERE pid IS NOT NULL AND ${RECENT_TERMINAL_ROWS}`).all(cutoff) as Record<string, any>[];
  // A session its host runs and judges is its host's to sweep (sessions/session-command-gate.ts).
  return judgedHereRecords(rows.map(rowToSession));
}

/** How long an idle eviction waits for the owning daemon's answer before counting the stop as under way. */
const EVICTION_ANSWER_WAIT_MS = 2_000;

/** `work`'s result, or 'pending' when it has not settled within `ms` (it keeps running). */
async function firstAnswer<T>(work: Promise<T>, ms: number): Promise<T | 'pending'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<'pending'>((resolve) => { timer = setTimeout(() => resolve('pending'), ms); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Existence probe (signal 0 delivers nothing). EPERM still means the pid exists. */
function pidExists(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  // A host replica probes nothing: a pid in its copy is a process on the Mac.
  if (refuseProcessAction('pid_probe')) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * EPHEMERAL SERVERS ONLY: clear every pid in the sessions store, before any
 * subsystem reads one. An ephemeral server runs over a snapshot of another
 * Walnut's data, so every pid in it names a process some other daemon spawned,
 * never one this server started. On 2026-09-26 a hand-copied production
 * sessions.sqlite gave an ephemeral server the pids of the user's live CLIs and
 * its orphan sweep killed them.
 *
 * Clear rather than refuse to start: a copied store is a legitimate way to get
 * realistic data into a UI test, and the rows (titles, history, statuses) stay
 * useful; only the pids are wrong for this server, and a null pid says exactly
 * "not a process this server started". `alive` counts the pids that still
 * answered, for the startup warning.
 *
 * The pid is cleared from the column AND from the row's payload JSON: rowToSession
 * starts from the payload and a NULL column does not override it, so a pid left
 * in the payload (a hand-edited or legacy row) would come straight back.
 *
 * Refuses to run on the production data dir (sessions/ephemeral-guard.ts): this
 * rewrites the store, which only an ephemeral server's own copy may take.
 */
export async function scrubInheritedSessionPids(
  isAlive: (pid: number) => boolean = pidExists,
  guard: { home?: string; productionHomes?: readonly string[] } = {},
): Promise<{ scrubbed: number; alive: number }> {
  const writeCall = sessionWriteCall('tracker.scrub-inherited-pids');
  const { assertEphemeralHomeIsNotProduction } = await import('./sessions/ephemeral-guard.js');
  assertEphemeralHomeIsNotProduction(guard.home ?? WALNUT_HOME, guard.productionHomes);
  await ensureSessionInit();
  const db = getDb();
  if (!db) return { scrubbed: 0, alive: 0 };
  // CASE, not AND: SQLite does not promise short-circuit evaluation, and
  // json_extract on a malformed payload throws.
  const payloadPid = "CASE WHEN json_valid(payload) THEN json_extract(payload, '$.pid') END";
  const holdsPid = `pid IS NOT NULL OR ${payloadPid} IS NOT NULL`;
  return withWriteLock(writeCall, async () => {
    const rows = db.prepare(`SELECT claude_session_id, pid, ${payloadPid} AS payload_pid FROM sessions WHERE ${holdsPid}`)
      .all() as Array<{ claude_session_id: string; pid: unknown; payload_pid: unknown }>;
    let alive = 0;
    for (const row of rows) {
      const pid = typeof row.pid === 'number' ? row.pid : row.payload_pid;
      if (typeof pid === 'number' && isAlive(pid)) alive++;
    }
    if (rows.length > 0) {
      const lockWait = transactionWhenFree('tracker.scrub-inherited-pids', (handle) => handle.prepare(
        `UPDATE sessions SET pid = NULL, payload = CASE WHEN ${payloadPid} IS NOT NULL THEN json_remove(payload, '$.pid') ELSE payload END WHERE ${holdsPid}`,
      ).run());
      for (const row of rows) noteSessionRowTouched(row.claude_session_id);
      if (lockWait instanceof Promise) await lockWait;
    }
    return { scrubbed: rows.length, alive };
  });
}

/**
 * Create a new session record.
 */
export async function createSessionRecord(
  claudeSessionId: string,
  taskId: string,
  project: string,
  cwd?: string,
  extra?: {
    pid?: number;
    outputFile?: string;
    title?: string;
    description?: string;
    mode?: SessionMode;
    modeChosen?: boolean;
    /** Present (undefined too): the mode is, or is no longer, what the launch settled (types.ts). */
    modeFromLaunch?: boolean;
    planFile?: string;
    planCompleted?: boolean;
    host?: string;
    provider?: import('./types.js').SessionProvider;
    type?: SessionType;
    fromPlanSessionId?: string;
    forkedFromSessionId?: string;
    /** Rewind bookkeeping: the parent message uuid this session resumed at. */
    rewoundAtMessageUuid?: string;
    /** With it: the parent's history row this session's inherited history ends at (types.ts). */
    rewoundAtRowId?: string;
    cliModel?: string;
    effort?: import('./types.js').SessionEffort;
    /** The model every Agent-tool subagent runs on (the engine split's `subagent_model`). */
    subagentModel?: string;
    /** Launch-config bundle re-applied on every cold resume (see SessionProfile). */
    profile?: import('./types.js').SessionProfile;
    /** Marks the session as lane-bound: skipped by capacity + default lists. */
    lane?: string;
    /** Spawn-time `--append-system-prompt` ('' = launched without one). Seeded
     *  on creation only; later changes go through updateSessionRecord. */
    appliedAppendSystemPrompt?: string;
    initialProcessStatus?: SessionRecord['process_status'];
    /** What the row said when the caller decided this persist, for one whose fields were read after
     *  an await (an init line's): a row another writer ended since keeps its end, so neither this pid
     *  nor the status a pid change resets lands (sessions/ended-since.ts). */
    decidedOn?: RowAtDecision;
    /** The caller has just found the process of `pid` alive (a turn end's own liveness check): the
     *  pid is a live process's, never read as the echo of a machine's end that cleared it
     *  (isEndedProcessEcho); a person's end keeps it as the echo (endedOnPurpose). */
    liveProcess?: boolean;
    /** Why the row starts in `initialProcessStatus` (e.g. 'awaiting_spawn' for a
     *  record seeded before its CLI process exists). */
    initialStatusReason?: import('./types.js').StatusReason;
    messageCount?: number;
    /** Started with no message: no transcript until its first one (SessionRecord.startedIdle). */
    startedIdle?: boolean;
    engine?: import('./types.js').SessionEngine;
    acpRuntimeId?: string;
    acpJournalPath?: string;
    acpCapabilities?: AcpSessionCapabilities;
    acpStartMode?: string;
    /** Run and judged by its host's own service (sessions/session-row-owner.ts). */
    judge?: 'host';
  },
): Promise<SessionRecord> {
  const writeCall = sessionWriteCall('tracker.create-record');
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('createSessionRecord: SQLite handle is null');
    }
    return transactionWhenFree('tracker.create-record', (handle) => {
      const now = new Date().toISOString();
      const row = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(claudeSessionId) as
        | Record<string, any>
        | undefined;

      if (row) {
        const existing = decodeSessionRow(row);
        // An end newer than the caller's decision (a person's stop), or the pid an end cleared named
        // again on the still-ended row (the runner's echo of the process it ended): neither written
        // back nor read as a new process (sessions/ended-since.ts).
        const pid = (extra?.decidedOn && endedSince(existing, extra.decidedOn))
          || (!(extra?.liveProcess && !endedOnPurpose(existing)) && isEndedProcessEcho(existing, extra?.pid))
          ? undefined : extra?.pid;
        initializeStatusVersion(existing);
        const beforeStatus = canonicalStatusProjection(existing);
        // Detect whether anything material would actually change. Remote daemon replays
        // and resume paths can re-invoke persistSessionRecord() 9× with identical values;
        // skipping the write avoids starving readers on the write lock.
        const spawnConfirmed = existing.status_reason === 'awaiting_spawn'
          && pid != null && !existing.archived && !existing.stopRequest
          && (existing.process_status === 'idle' || existing.process_status === 'running');
        let materialChange = spawnConfirmed;
        if (cwd && existing.cwd !== cwd) materialChange = true;
        if (pid != null && existing.pid !== pid) materialChange = true;
        if (extra?.outputFile && existing.outputFile !== extra.outputFile) materialChange = true;
        if (extra?.mode && existing.mode !== extra.mode) materialChange = true;
        if (extra?.planFile && existing.planFile !== extra.planFile) materialChange = true;
        if (extra?.planCompleted != null && existing.planCompleted !== extra.planCompleted) materialChange = true;
        if (extra?.host && existing.host !== extra.host) materialChange = true;
        if (extra?.fromPlanSessionId && existing.fromPlanSessionId !== extra.fromPlanSessionId) materialChange = true;
        if (extra?.forkedFromSessionId && existing.forkedFromSessionId !== extra.forkedFromSessionId) materialChange = true;
        if (extra?.rewoundAtMessageUuid && existing.rewoundAtMessageUuid !== extra.rewoundAtMessageUuid) materialChange = true;
        if (extra?.rewoundAtRowId && existing.rewoundAtRowId !== extra.rewoundAtRowId) materialChange = true;
        if (extra?.cliModel && existing.cliModel !== extra.cliModel) materialChange = true;
        if (extra?.effort && existing.effort !== extra.effort) materialChange = true;
        if (extra?.subagentModel && existing.subagentModel !== extra.subagentModel) materialChange = true;
        if (extra?.modeChosen && !existing.modeChosen) materialChange = true;
        if (extra && 'modeFromLaunch' in extra && existing.modeFromLaunch !== extra.modeFromLaunch) materialChange = true;
        // Lane: NEVER written from this path. The runner echoes its spawn-time
        // _lane through here on EVERY turn result, which is stale the moment a
        // side-thread standby is consumed (lane rename) or a thread is promoted
        // (lane cleared) — and "fill if missing" would resurrect a promoted
        // session's cleared lane. Every lane record is seeded with its lane at
        // creation; changes go through updateSessionRecord + sessionRunner.syncLane.
        // Profile: the RECORD is the source of truth for spawn-time config (the
        // resume path rebuilds args from record.profile). The runner echoes its
        // in-memory _profile through here at result time, which is stale the
        // moment personal-ai-lane's drift repair refreshes the record — so an
        // existing profile is write-once from this path: only fill a missing
        // one; changes go through updateSessionRecord.
        if (extra?.profile && existing.profile === undefined) materialChange = true;

        if (!materialChange) {
          return existing;
        }

        existing.lastActiveAt = now;
        existing.messageCount++;
        if (cwd) existing.cwd = cwd;
        if (pid != null) {
          // persistSessionRecord is called from the result handler to persist metadata
          // (title, mode, cliModel) that only becomes available at result time, not at spawn.
          // Only reset status when the PID actually CHANGES (new process started).
          // persistSessionRecord() is called from both the transport callback (new PID)
          // AND the result handler (same PID). Without this guard, the result handler's
          // call races with the session-runner's updateSessionRecord('agent_complete'),
          // and the createSessionRecord overwrites agent_complete → in_progress.
          const pidChanged = pid !== existing.pid;
          existing.pid = pid;
          // A live pid: a later end records afresh.
          delete (existing as EndedPidRow).endedPid;
          delete existing.endCause;
          if (spawnConfirmed) {
            // Snapshot intake excludes reservations until the confirmed PID releases them.
            existing.status_reason = 'session_started';
            existing.status_changed_by = 'session-runner';
            const status = existing.pendingPermission ? 'running' : extra?.initialProcessStatus ?? 'running';
            if (existing.process_status !== status) {
              existing.process_status = status;
              existing.last_status_change = now;
            }
          } else if (pidChanged && existing.status_reason !== 'awaiting_spawn') {
            if (existing.process_status !== 'running') {
              existing.process_status = 'running';
              existing.last_status_change = now;
            }
          }
        }
        if (extra?.outputFile) existing.outputFile = extra.outputFile;
        if (extra?.mode) existing.mode = extra.mode;
        if (extra?.modeChosen) existing.modeChosen = true;
        if (extra && 'modeFromLaunch' in extra) existing.modeFromLaunch = extra.modeFromLaunch;
        if (extra?.planFile) existing.planFile = extra.planFile;
        if (extra?.planCompleted != null) existing.planCompleted = extra.planCompleted;
        if (extra?.host) existing.host = extra.host;
        if (extra?.fromPlanSessionId) existing.fromPlanSessionId = extra.fromPlanSessionId;
        if (extra?.forkedFromSessionId) existing.forkedFromSessionId = extra.forkedFromSessionId;
        if (extra?.rewoundAtMessageUuid) existing.rewoundAtMessageUuid = extra.rewoundAtMessageUuid;
        if (extra?.rewoundAtRowId) existing.rewoundAtRowId = extra.rewoundAtRowId;
        if (extra?.cliModel) existing.cliModel = extra.cliModel;
        if (extra?.effort) existing.effort = extra.effort;
        if (extra?.subagentModel) existing.subagentModel = extra.subagentModel;
        // Write-once (see materialChange above): never clobber a record profile
        // with the runner's stale in-memory copy.
        const profileFilled = !!extra?.profile && existing.profile === undefined;
        if (profileFilled) existing.profile = extra.profile;

        commitStatusVersion(existing, beforeStatus, now);
        // The spawn prompt is a new record's only; the persona comes only with a profile filled here.
        writeSessionRowSqlite(handle, existing, profileFilled ? promptChangesOf({ profile: existing.profile }) : {});
        return existing;
      }

      // One session per task, for the task's whole life (sessions/one-session-per-task.ts).
      if (taskId) assertTaskSessionFree(handle, taskId, claudeSessionId);
      const record: SessionRecord = {
        claudeSessionId,
        taskId,
        // A task's session says its task's project: the Inbox by name, as the task does.
        project: taskId ? projectOrInbox(project) : project,
        // init-only spawns pass 'idle': the CLI initialized then parked on its
        // FIFO — no turn is running, and defaulting to 'running' left a
        // permanent Running badge until the first real turn ended.
        process_status: extra?.initialProcessStatus ?? 'running',
        mode: extra?.mode ?? 'default',
        // Named by nobody, the 'default' here is a placeholder until the launch settles it.
        ...(!extra?.mode || extra.modeFromLaunch ? { modeFromLaunch: true } : {}),
        ...(extra?.initialStatusReason ? { status_reason: extra.initialStatusReason } : {}),
        ...(extra?.startedIdle ? { startedIdle: true } : {}),
        last_status_change: now,
        startedAt: now,
        lastActiveAt: now,
        messageCount: extra?.messageCount ?? 1,
        ...(cwd ? { cwd } : {}),
        ...(extra?.pid != null ? { pid: extra.pid } : {}),
        ...(extra?.outputFile ? { outputFile: extra.outputFile } : {}),
        ...(extra?.title ? { title: extra.title } : {}),
        ...(extra?.description ? { description: extra.description } : {}),
        ...(extra?.planFile ? { planFile: extra.planFile } : {}),
        ...(extra?.planCompleted != null ? { planCompleted: extra.planCompleted } : {}),
        ...(extra?.host ? { host: extra.host } : {}),
        ...bornJudge(extra?.host, extra?.judge),
        ...(extra?.provider ? { provider: extra.provider } : {}),
        type: extra?.type ?? 'interactive',
        ...(extra?.fromPlanSessionId ? { fromPlanSessionId: extra.fromPlanSessionId } : {}),
        ...(extra?.forkedFromSessionId ? { forkedFromSessionId: extra.forkedFromSessionId } : {}),
        ...(extra?.rewoundAtMessageUuid ? { rewoundAtMessageUuid: extra.rewoundAtMessageUuid } : {}),
        ...(extra?.rewoundAtRowId ? { rewoundAtRowId: extra.rewoundAtRowId } : {}),
        ...(extra?.cliModel ? { cliModel: extra.cliModel } : {}),
        ...(extra?.modeChosen ? { modeChosen: true } : {}),
        ...(extra?.effort ? { effort: extra.effort } : {}),
        ...(extra?.subagentModel ? { subagentModel: extra.subagentModel } : {}),
        ...(extra?.profile ? { profile: extra.profile } : {}),
        ...(extra?.lane ? { lane: extra.lane } : {}),
        ...(extra?.appliedAppendSystemPrompt !== undefined
          ? { appliedAppendSystemPrompt: extra.appliedAppendSystemPrompt } : {}),
        ...(extra?.engine ? { engine: extra.engine } : {}),
        ...(extra?.acpRuntimeId ? { acpRuntimeId: extra.acpRuntimeId } : {}),
        ...(extra?.acpJournalPath ? { acpJournalPath: extra.acpJournalPath } : {}),
        ...(extra?.acpCapabilities ? { acpCapabilities: extra.acpCapabilities } : {}),
        ...(extra?.acpStartMode ? { acpStartMode: extra.acpStartMode } : {}),
        statusRevision: 1,
        statusUpdatedAt: now,
      };

      writeSessionRowSqlite(handle, record, newRecordPrompts(record));
      log.session.info('session record created', { sessionId: claudeSessionId, taskId, project, mode: extra?.mode, host: extra?.host });
      return record;
    });
  });
}

export interface AcpPromptAcceptanceResult {
  accepted: boolean;
  record: SessionRecord;
  /** The row was a person's end this prompt was not sent over: it keeps that end (no running written). */
  keptPersonEnd?: boolean;
}

/** The time of the person's end `row` holds (its newest status move), or null when it is none (endedOnPurpose). */
function personEndAt(row: SessionRecord): string | null {
  return endedOnPurpose(row) ? row.status_history?.[0]?.timestamp ?? null : null;
}

/**
 * Atomically commit one durable ACP prompt acceptance. Duplicate command IDs
 * are no-ops, so a lost ACK/retry cannot increment the user-turn count twice.
 * `sentOverPersonEnd`: the person's end the row held when this object sent the prompt (the time of
 * that Stop, null for none), undefined when it does not know (a prompt it did not send: sent before a
 * restart, or by the object this one replaced; or its read of the row at the send failed).
 * `takenAt`: when the worker took the prompt (its journal record's time, ms: AcpSession._promptTakenAt).
 * A row a person ended keeps that end, judged here in the write's own section, unless the prompt is
 * new work after it (acpPromptOverPersonEnd): the stopped turn's own acceptance, read after the Stop,
 * writes no running.
 */
export async function acceptAcpPrompt(
  claudeSessionId: string,
  commandId: string,
  options?: { preserveTerminalState?: boolean; sentOverPersonEnd?: string | null; takenAt?: number },
): Promise<AcpPromptAcceptanceResult> {
  const writeCall = sessionWriteCall('tracker.accept-acp-prompt');
  await ensureSessionInit();
  const afterCommit: Array<() => void> = [];
  const accepted = await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) throw new Error('acceptAcpPrompt: SQLite handle is null');
    return transactionWhenFree('tracker.accept-acp-prompt', (handle) => {
      afterCommit.length = 0;
      const row = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?')
        .get(claudeSessionId) as Record<string, any> | undefined;
      if (!row) throw new Error(`Session not found: ${claudeSessionId}`);
      const record = decodeSessionRow(row);
      if (record.lastAcceptedAcpCommandId === commandId) {
        return { accepted: false, record };
      }

      const endAt = personEndAt(record);
      const keptPersonEnd = endAt !== null && !acpPromptOverPersonEnd(endAt, options?.sentOverPersonEnd, options?.takenAt);
      if (keptPersonEnd) {
        log.session.info('ACP prompt acceptance over a row a person ended: the row keeps their end', {
          sessionId: claudeSessionId, commandId, rowStatus: record.process_status,
        });
      }
      const now = new Date().toISOString();
      applyUpdateToSession(record, {
        lastAcceptedAcpCommandId: commandId,
        messageCount: record.messageCount + 1,
        ...(options?.preserveTerminalState || keptPersonEnd
          ? {}
          : {
              process_status: 'running' as const,
              activity: 'processing' as const,
              last_status_change: now,
              status_reason: 'message_sent',
              status_changed_by: 'session-runner',
              errorMessage: undefined,
            }),
      }, 'ACP prompt acceptance', { afterCommit });
      writeSessionRowSqlite(handle, record, {});
      log.session.info('ACP prompt accepted', {
        sessionId: claudeSessionId,
        commandId,
        messageCount: record.messageCount,
      });
      return { accepted: true, record, ...(keptPersonEnd ? { keptPersonEnd } : {}) };
    });
  });
  for (const run of afterCommit) run();
  return accepted;
}

/**
 * The tracker's write of one row (session-db.ts putSessionRow, the store's one writer), after the
 * area history rule. `changes`: the prompts this write sets or clears (promptChangesOf of the
 * caller's patch); any other prompt stays as stored.
 */
function writeSessionRowSqlite(
  db: import('../lib/sqlite.js').Database,
  session: SessionRecord,
  changes: PromptChanges,
  // A writer moving an existing record to a new id names the old one (`before`, its history, so it
  // is never read as fresh; `from`, its row, whose prompts the new id takes).
  // `stored`: the prompt state of the row this writer decoded in this transaction (decodeSessionRow's
  // `out`), so the write does not read both texts again.
  opts?: { before?: SessionHistoryFields | undefined; from?: string; stored?: StoredPromptState },
): void {
  const before = opts && 'before' in opts ? opts.before : storedHistoryFields(db, session.claudeSessionId);
  if (sessionHistoryWriteNeedsCheck(before, session)) assertSessionHistoryWrite(before, session, taskDbHandle());
  const wrote = putSessionRow(db, session, changes, opts?.from ? { from: opts.from } : { stored: opts?.stored });
  // A row left as it was stored is no write: nothing to patch into the snapshot. A host's rows frame
  // (applyHostChannelBatch, at every wake of the leader) rewrites every row the host runs, most of
  // them unchanged, and re-reading each whole after the section cost the frame's size again
  // (tests/core/session-channel/rows-frame-reads.test.ts). A host that runs its sessions still notes
  // every write it is handed: its row hook (host-emitter.ts onRow) keeps its own-row lists by them.
  if (wrote || hasOwnRowListener()) noteSessionRowTouched(session.claudeSessionId);
}

/** A new record's prompts: the texts it is born with, and no other (a leftover prompt row of its id goes). */
function newRecordPrompts(record: SessionRecord): PromptChanges {
  // A profile with a stub and no text was copied from a stub record: its persona cannot come along.
  if (record.profile?.systemPromptRef && record.profile.systemPrompt === undefined) {
    log.session.warn('session record created from a stub profile: its persona is not carried', { sessionId: record.claudeSessionId });
  }
  return promptChangesSetting(promptsOf(record));
}

/**
 * storedHistoryFields's SELECT: one text, compiled once per connection (sqlite-prepared.ts). It ran
 * on every status write, and compiling it was a tenth of a status write's loop CPU (the profile of
 * 3,000 writes, 2026-12-16).
 */
let historyFieldsSql: string | null = null;
function historyFieldsSelect(): string {
  if (historyFieldsSql) return historyFieldsSql;
  // The profile without its persona text (the stub says whether it changed): a status write never
  // reads the text out of SQLite for this.
  const field = (key: string) => key === 'profile'
    ? `CASE WHEN json_valid(payload) THEN json_remove(json_extract(payload, '$.profile'), '$.systemPrompt') END AS profile`
    : `CASE WHEN json_valid(payload) THEN json_extract(payload, '$.${key}') END AS ${key}`;
  const keys = ['profile', 'engine', 'legacyTaskId', 'fromPlanSessionId', 'forkedFromSessionId', 'rewoundAtMessageUuid', 'engineSwitch', 'resumedBySwitch'];
  // The persona as the area rule reads it (there or not, blank or not): from the row's own column
  // when release A or later wrote it, measured once when a build before the split did.
  const persona = `CASE WHEN json_valid(payload) AND json_type(payload, '$.profile.systemPrompt') = 'text' THEN
      coalesce(json_extract(${PROMPT_TEXT_REFS_COLUMN}, '$.systemPrompt.blank'), trim(json_extract(payload, '$.profile.systemPrompt'), ${BLANK_CHARS_SQL}) = '') END AS persona_blank`;
  historyFieldsSql = `SELECT task_id, host, from_plan_session_id, forked_from_session_id,
    CASE WHEN payload IS NULL OR payload = '' THEN 1 WHEN json_valid(payload) THEN json_type(payload) = 'object' ELSE 0 END AS readable,
    ${persona}, ${keys.map(field).join(', ')} FROM sessions WHERE claude_session_id = ?`;
  return historyFieldsSql;
}

/** The stored row's area history fields only (router/history-write.ts), without decoding the whole payload. */
function storedHistoryFields(db: import('../lib/sqlite.js').Database, claudeSessionId: string): SessionHistoryFields | undefined {
  const row = prepared(db, historyFieldsSelect()).get(claudeSessionId) as Record<string, any> | undefined;
  if (!row) return undefined;
  if (!row.readable) throw new OrgError('router_history_unreadable', 503, `Session ${claudeSessionId}'s policy payload cannot be read. Nothing was written; retry after repairing the store.`);
  const json = (v: unknown) => {
    if (typeof v !== 'string') return v ?? undefined;
    try { return JSON.parse(v); } catch { return v; }
  };
  // The persona's stub: the text's (persona_blank), else the payload's own stub when it stands for a
  // text in the table, else none (one written beside a text a build before the split cleared).
  let profile = json(row.profile) as SessionHistoryFields['profile'];
  if (profile && typeof profile === 'object') {
    const { systemPromptRef: stored, ...rest } = profile;
    const ref = typeof row.persona_blank === 'number' ? { bytes: 1, blank: row.persona_blank === 1 } : standingRef(stored);
    profile = { ...rest, ...(ref ? { systemPromptRef: ref } : {}) };
  }
  return {
    claudeSessionId, taskId: row.task_id ?? undefined, host: row.host ?? undefined, engine: row.engine ?? undefined,
    profile, legacyTaskId: row.legacyTaskId ?? undefined,
    fromPlanSessionId: row.from_plan_session_id ?? row.fromPlanSessionId ?? undefined,
    forkedFromSessionId: row.forked_from_session_id ?? row.forkedFromSessionId ?? undefined,
    rewoundAtMessageUuid: row.rewoundAtMessageUuid ?? undefined,
    engineSwitch: json(row.engineSwitch), resumedBySwitch: json(row.resumedBySwitch),
  } as SessionHistoryFields;
}

/** The one DELETE for a session row, its prompts first: the lock patches the cache from what it notes. */
function deleteSessionRowSqlite(db: import('../lib/sqlite.js').Database, claudeSessionId: string): void {
  deleteSessionPrompts(db, claudeSessionId);
  db.prepare('DELETE FROM sessions WHERE claude_session_id = ?').run(claudeSessionId);
  noteSessionRowTouched(claudeSessionId);
}

/**
 * Import an external session record (e.g. a `claude -p` session started outside Walnut).
 * Created directly as stopped — no running process to track.
 * Throws if a record with the same Claude session ID already exists.
 */
/**
 * A row a host that runs its sessions makes on itself is its own from birth (session-db.ts own-row
 * writer): it is never written as a plain row first.
 */
function bornJudge(host: string | undefined, judge?: 'host'): { judge?: 'host' } {
  return judge === 'host' || (host && host === ownRowHostKey()) ? { judge: 'host' } : {}
}

export async function importSessionRecord(opts: {
  claudeSessionId: string;
  taskId: string;
  project: string;
  cwd?: string;
  host?: string;
  title?: string;
  startedAt?: string;
  lastActiveAt?: string;
  messageCount?: number;
  /** Which coding-agent CLI produced the transcript. Undefined = 'claude'.
   *  MUST be set at import time, not patched afterwards: updateSessionRecord
   *  bumps lastActiveAt on every write (correct for a live session), which
   *  would overwrite the imported history timestamp with "now" and make every
   *  imported session sort as if it were just active. */
  engine?: SessionRecord['engine'];
  provider?: SessionRecord['provider'];
  /**
   * Spawn-time persona for the imported session — a RESUME builds its argv from
   * the record (claude-code-session's resolveResumeArgs), so a session that must
   * wake up as the Personal AI has to carry the profile from the moment it is
   * registered. Set here rather than patched afterwards for the same reason
   * `engine` is: updateSessionRecord bumps lastActiveAt on every write.
   */
  profile?: SessionRecord['profile'];
  effort?: SessionRecord['effort'];
  /**
   * Permission mode the resumed session wakes up in. Same reason `profile` lives
   * here: a RESUME builds its argv from the record, and the two defaults differ —
   * a fresh spawn with no mode starts in 'bypass' (see claude-code-session's
   * `start`), while a resume with no mode on the record falls back to 'default'
   * and prompts Allow/Deny for every tool. So an import of a conversation that
   * ALREADY ran unattended must say so, or continuing it asks permission for
   * work the same session did without asking a minute earlier.
   *
   * Left unset for an import of a session started outside Walnut: the record
   * then says 'default' only as a placeholder, marked `modeFromImport`, and a
   * resume names no mode, so its CLI reads the engine's settings on its host
   * (sessions/imported-mode.ts). Naming 'default' would make every tool not on
   * an allow list ask; naming bypass would hand it what the settings may not.
   */
  mode?: SessionRecord['mode'];
  /**
   * Why this record is stopped. Without one, classifySessionError reads
   * 'unknown' and the imported session stays a "rescuable stopped record" for a
   * day — the health monitor and every local-daemon reconnect then spend probe
   * budget on a session no daemon has ever heard of. Pass a terminal reason
   * (e.g. 'normal_completion') when the import is of a conversation that ENDED.
   */
  status_reason?: SessionRecord['status_reason'];
  human_note?: string;
}): Promise<SessionRecord> {
  const writeCall = sessionWriteCall('tracker.import-record');
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('importSessionRecord: SQLite handle is null');
    }
    return transactionWhenFree('tracker.import-record', (handle) => {
      const now = new Date().toISOString();
      const record: SessionRecord = {
        claudeSessionId: opts.claudeSessionId,
        taskId: opts.taskId,
        project: opts.taskId ? projectOrInbox(opts.project) : opts.project,
        process_status: 'stopped',
        mode: opts.mode ?? 'default',
        ...(opts.mode ? {} : { modeFromImport: true }),
        last_status_change: now,
        startedAt: opts.startedAt ?? now,
        lastActiveAt: opts.lastActiveAt ?? now,
        messageCount: opts.messageCount ?? 0,
        type: 'interactive',
        ...(opts.cwd ? { cwd: opts.cwd } : {}),
        ...(opts.host ? { host: opts.host } : {}),
        ...(opts.title ? { title: opts.title } : {}),
        ...(opts.engine ? { engine: opts.engine } : {}),
        ...(opts.provider ? { provider: opts.provider } : {}),
        ...(opts.profile ? { profile: opts.profile } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
        ...(opts.status_reason ? { status_reason: opts.status_reason } : {}),
        ...(opts.human_note ? { human_note: opts.human_note } : {}),
        statusRevision: 1,
        statusUpdatedAt: now,
      };

      const row = handle.prepare('SELECT task_id FROM sessions WHERE claude_session_id = ?')
        .get(opts.claudeSessionId) as { task_id?: string } | undefined;
      if (row) {
        throw new Error(
          `Session ${opts.claudeSessionId} is already tracked (task: ${row.task_id ?? ''}). ` +
          `Use session_send to interact with it.`,
        );
      }
      if (opts.taskId) assertTaskSessionFree(handle, opts.taskId, opts.claudeSessionId);
      // Outside history never joins an area, whatever profile it names.
      assertOutsideHistoryImport(record, taskDbHandle());
      writeSessionRowSqlite(handle, record, newRecordPrompts(record));

      log.session.info('imported external session', {
        sessionId: opts.claudeSessionId,
        taskId: opts.taskId,
        project: opts.project,
        host: opts.host,
      });
      return record;
    });
  });
}

/**
 * Expire the FEED half of a permission the session record just lost.
 *
 * The record's pendingPermission and the notification (`perm:<requestId>`) are
 * two copies of the same question, and only the record's copy was ever cleared
 * on death — so the notification stayed `resolved: undefined`, which the panel
 * reads as still-pending: a permanent phantom in the Needs Action rail offering
 * Approve/Deny buttons that 404.
 *
 * Fire-and-forget on purpose: the caller is a SYNCHRONOUS in-transaction mutator
 * (applyUpdateToSession) and the session write must never wait on — or fail
 * because of — a notifications.json read-modify-write.
 *
 * Import-cycle safety: core/notifications/store.ts imports only constants,
 * utils/fs, and logging (all leaves) — it never reaches back into session code —
 * so a static import here would be acyclic. It stays dynamic anyway to keep the
 * store off the import path of every module that pulls in the tracker.
 */
function expirePermissionNotificationOnDeath(
  sessionId: string,
  taskId: string | undefined,
  requestId: string | undefined,
  options: { emitBusEvent?: boolean } = {},
): void {
  if (!requestId) return;
  import('./notifications/store.js')
    .then(({ resolvePermissionNotification }) => resolvePermissionNotification(requestId, 'expired'))
    .catch(err => log.session.warn('failed to expire permission notification', {
      sessionId, requestId, error: err instanceof Error ? err.message : String(err),
    }));
  if (options.emitBusEvent === false) return;
  // Settle any LIVE tab: the frontend's existing session:permission-resolved
  // handler dismisses the toast and stamps the feed entry, so a tab that is open
  // right now converges without a refresh. `allowed: false` keeps the event's
  // required field honest for old consumers; `expired: true` is what tells the
  // new ones this was nobody's decision.
  //
  // setImmediate, not a direct emit: the caller runs INSIDE the session
  // SQLite transaction, and bus.emit invokes every subscriber synchronously —
  // so a direct emit would let a subscriber observe (or read around) a session
  // row that hasn't committed yet.
  setImmediate(() => {
    bus.emit(EventNames.SESSION_PERMISSION_RESOLVED, {
      sessionId,
      ...(taskId ? { taskId } : {}),
      requestId,
      allowed: false,
      expired: true,
    }, ['*'], { source: 'session-tracker' });
  });
}

/**
 * Expire the ERROR notifications a dead session can never recover.
 *
 * A session's error cards ('Session Error', 'Session Delivery Failed', plus
 * everything the session/obs subsystems log with a sessionId) carry recoveryKey
 * `session:<sid>` and are retired by that session's next clean result. Death
 * removes that possibility, so the card must be stamped instead of left looking
 * live — 'expired' (nothing can settle it) rather than 'recovered' (which would
 * claim the failure was fixed by a session dying).
 *
 * Fire-and-forget for the same reason as expirePermissionNotificationOnDeath: the
 * caller is a synchronous in-transaction mutator and the session write must never
 * wait on, or fail because of, a notifications.json read-modify-write. No bus
 * emit: unlike a pending permission there is no live interactive widget to settle,
 * and the panel picks the stamp up on its next fetch.
 *
 * Cost on the common path (a session that never errored) is ONE unlocked read of
 * notifications.json: expireErrorNotifications pre-checks for a matching record
 * before it takes the write lock, so a mass reap doesn't serialize dozens of
 * read-modify-write cycles behind each other to change nothing.
 */
function expireErrorNotificationsOnDeath(sessionId: string): void {
  import('./notifications/store.js')
    .then(({ expireErrorNotifications }) => expireErrorNotifications([`session:${sessionId}`]))
    .then(({ expired }) => {
      if (expired.length === 0) return;
      log.session.info('expired session error notifications on death', {
        sessionId, count: expired.length,
      });
    })
    .catch(err => log.session.warn('failed to expire session error notifications', {
      sessionId, error: err instanceof Error ? err.message : String(err),
    }));
}

// Kept under this module's name for its readers: the rule itself is sessions/turn-evidence.ts.
export { turnEvidenceAt };

/**
 * Apply the patch to `session` in-place and produce the `lastActiveAt`-bumped
 * final state. Shared by updateSessionRecord + updateSessionRecordConditionally
 * so status_history ring-buffer + terminal PID clear + lastActiveAt bump behave
 * identically everywhere.
 *
 * Returns `false` when the patch is a no-op (caller should skip write entirely).
 */
function applyUpdateToSession(
  session: SessionRecord,
  updates: SessionRecordUpdates,
  logLabel: string,
  // `stored`: the row's prompt state as the writer read it (decodeSessionRow's `out`).
  // `applied.patch`: the patch as applied, after the fields another server owns and the gated
  // status fields left it; the prompt changes of the write come from it, never from `updates`.
  // `afterCommit`: what the write sets off outside the store (a death edge's notice expiries), run by
  // the caller once its section committed: never inside the section, which may run again or roll back.
  opts: { stored?: StoredPromptState; applied?: { patch?: SessionRecordUpdates }; afterCommit: Array<() => void> },
): boolean {
  updates = withoutStatusVersionOverrides(updates);
  // A host's row is written by its host (sessions/session-row-owner.ts): the leader writes only
  // the leader's fields of it, the owning host only its own.
  // What the leader told a host's session is kept in the leader's own copies (sessions/told-copies.ts).
  if (!isFollower() && judgedByHost(session) && !rowOwnedHere(session, thisHostKey()) && !isWritingAsHost()) {
    updates = toldIntoLeaderCopies(updates as Record<string, unknown>) as SessionRecordUpdates;
  }
  const owned = ownedPartOf(session, updates as Record<string, unknown>);
  if (owned.dropped.length > 0) {
    log.session.warn('session write left out fields another server owns', {
      sessionId: session.claudeSessionId, host: session.host, fields: owned.dropped,
    });
    updates = owned.patch as SessionRecordUpdates;
  }

  // ── C2 enforce-mode legacy-writer gate (contract §5) ──────────────────────
  // When the snapshot projection is the sole status writer for a session
  // (enforce mode + session snapshot-covered), stream-event-driven legacy
  // writers must not race it. TWO shapes are gated, with deliberately
  // different blast radius:
  //
  //  (a) category-① pairs (the table in session-snapshot-gate.ts) → the WHOLE
  //      patch is dropped. These writers exist ONLY to publish a status verdict
  //      (`{process_status, status_reason, status_changed_by, activity: undefined,
  //      last_status_change, consumedOffset?, pid: undefined?}`); stripping just
  //      the status trio used to let `pid: undefined` / `consumedOffset` /
  //      `activity` / `last_status_change` land, producing a half-applied state
  //      no writer ever intended (e.g. a PID cleared on a session the snapshot
  //      still reports running, or a turn-END watermark adopted with no
  //      matching status). All-or-nothing is the only coherent choice.
  //
  //  (b) UN-STAMPED status writes (neither changed_by nor reason) → strip ONLY
  //      the status fields, keep the rest. This shape is the session runner's
  //      stream projector (emitStatusChanged + the spawn/turn-start persists) —
  //      the highest-volume status writer in the system, and previously
  //      un-gateable because it carries no pair to match (C30). Its patches DO
  //      carry load-bearing non-status facts (pid, host, outputFile, mode,
  //      activity, planCompleted) that other subsystems depend on, so dropping
  //      the whole patch here would regress the orphan-dead-pool fix and live
  //      mode persistence.
  //
  // Category-② writers (user intent, spawn seeds, migrations) and any other
  // stamped-but-unlisted pair PASS THROUGH — contract §5's explicit tiebreak.
  if (
    updates.process_status !== undefined
    && getSnapshotStatusMode() === 'enforce'
    && isSnapshotCovered(session.claudeSessionId)
  ) {
    const changedBy = (updates as Record<string, unknown>).status_changed_by;
    const reason = (updates as Record<string, unknown>).status_reason;
    const gatedPair = isLegacyGatedStatusWrite(changedBy, reason);
    const unstamped = !gatedPair && isUnstampedStatusWrite(changedBy, reason);
    if (gatedPair || unstamped) {
      // Log churn control: a suppressed writer keeps refiring (the health
      // monitor retries every 30s for as long as the divergence lasts). Info on
      // the first suppression per sid, debug after that, always with the count.
      // Counted once the write committed: a section that runs again counts it once.
      const said = {
        sessionId: session.claudeSessionId,
        suppressedStatus: updates.process_status,
        statusReason: reason ?? null,
        changedBy: changedBy ?? null,
        currentStatus: session.process_status,
        shape: gatedPair ? 'category-1-pair' : 'unstamped-runner-projection',
      };
      opts.afterCommit.push(() => {
        const count = noteSuppressedStatusWrite(said.sessionId);
        const payload = { ...said, suppressedCount: count };
        if (count === 1) log.session.info('legacy status write suppressed', payload);
        else log.session.debug('legacy status write suppressed', payload);
      });

      // The STATUS verdict is the projection's, but the dropped writer is often
      // the only one that knows WHY (health-monitor/remote_unreachable carries
      // the diagnosis; the snapshot carries none and declines to invent one).
      // Hand the explanation over so the projection can label its own 'error'
      // — without it the record lands `errorMessage: null`, which reads as
      // "unexplained user-visible error" and disqualifies the session from BOTH
      // recovery paths forever (2026-08-22, inc-1787439819342).
      // 'stopped' needs the same hand-off, and for the same reason. The idle
      // reaper writes ('health-monitor','idle_timeout') + "No output for N min",
      // which is category-① and therefore dropped WHOLE; the projection then
      // lands a cause-less stop. Stashing only on 'error' silently destroyed the
      // one sentence that made the calm "Auto-stopped after N min idle" banner
      // possible, so a routine 2h reclamation surfaced as a bare red row
      // (2026-09-03, a LOCAL session).
      if (updates.process_status === 'error' || updates.process_status === 'stopped') {
        noteSuppressedErrorReason(session.claudeSessionId, {
          reason: typeof reason === 'string' ? reason : 'unknown',
          message: typeof (updates as Record<string, unknown>).errorMessage === 'string'
            ? (updates as Record<string, unknown>).errorMessage as string
            : undefined,
          kind: classifyStatusReasonKind(reason),
          at: Date.now(),
        });
      }

      // (a) drop the entire patch — nothing in it was meant to apply alone.
      if (gatedPair) return false;

      // (b) strip the status labeling, let the transport facts through.
      updates = { ...updates } as Partial<SessionRecord>;
      delete (updates as Partial<SessionRecord>).process_status;
      delete (updates as Partial<SessionRecord>).status_reason;
      delete (updates as Partial<SessionRecord>).status_changed_by;
      delete (updates as Partial<SessionRecord>).errorMessage;
      if (Object.keys(updates).length === 0) return false;
    }
  }

  initializeStatusVersion(session);
  const beforeStatus = canonicalStatusProjection(session);
  // ── consumedOffset monotonic arbitration (single write choke point) ──
  // The watermark is a byte position in the session's append-only stream file:
  // it only ever moves forward. A stale writer (older event, concurrent
  // reconcile, replayed persistence) loses silently — the higher offset already
  // in place wins. Sentinels/garbage are rejected here so no caller can poison
  // the guard: a MAX_SAFE_INTEGER watermark would suppress every future result.
  // EXCEPTION: renameSessionId() does NOT go through here — it Object.assigns
  // its `updates` directly, bypassing this arbitration entirely. That's safe
  // TODAY only because its one caller always passes consumedOffset: undefined
  // (the rename-reset convention, not an enforced invariant) — see the comment
  // at the Object.assign call site in renameSessionId.
  if ('consumedOffset' in updates && updates.consumedOffset !== undefined) {
    const next = updates.consumedOffset;
    const invalid = typeof next !== 'number' || !Number.isInteger(next)
      || next < 0 || next >= Number.MAX_SAFE_INTEGER;
    // Monotonicity holds WITHIN one stream-file incarnation. A patch that also
    // changes `streamEpoch` is the sanctioned epoch-reset (the file was
    // recreated, offsets restarted at 0 — incident ab0001cd): the regression
    // check must yield or the stale watermark from the dead file is permanent.
    // Validity still applies — an epoch change never excuses NaN/negative/
    // MAX_SAFE_INTEGER.
    // Same file read on a remounted volume (a new st.dev after a reboot) is not a
    // reset: sameStreamEpoch compares inode and birth time only (stream-epoch-core.ts).
    const epochReset = typeof updates.streamEpoch === 'string'
      && !sameStreamEpoch(updates.streamEpoch, session.streamEpoch);
    const regression = typeof session.consumedOffset === 'number' && !invalid
      && !epochReset && next <= session.consumedOffset;
    // Logged only when the reset lets a LOWER offset through: a first stamp or an
    // offset that moves forward anyway is no reset worth a warning.
    if (epochReset && !invalid && typeof session.consumedOffset === 'number' && next < session.consumedOffset) {
      log.session.warn('consumedOffset epoch reset accepted', {
        sessionId: session.claudeSessionId,
        prevOffset: session.consumedOffset, nextOffset: next,
        prevEpoch: session.streamEpoch ?? null, nextEpoch: updates.streamEpoch,
      });
    }
    if (invalid || regression) {
      if (invalid) {
        log.session.warn('rejecting invalid consumedOffset write', {
          sessionId: session.claudeSessionId, attempted: String(next),
        });
      }
      updates = { ...updates };
      delete updates.consumedOffset;
      if (Object.keys(updates).length === 0) return false;
    }
  }

  if (isNoOpUpdate(session, updates, opts.stored?.texts)) return false;
  if (opts.applied) opts.applied.patch = updates;

  // When the session's first turn ran, kept once (usage/engine-compare.ts dates and times the work from
  // it, so a CLI that died before its first reply and was resumed later is told from work done then).
  // Only from the first sign of a turn this record ever got: a record that already had one before this
  // field existed keeps none, rather than a later turn's time.
  const firstTurnAt = !session.firstTurnAt && !turnEvidenceAt(session) ? turnEvidenceAt(updates) : undefined;
  // A later final turn adds to the session's per-model speed totals, once (sessions/speed-totals.ts).
  const speedTotals = updates.lastTurnSpeed
    ? foldTurnSpeed(session.speedTotals, updates.lastTurnSpeed)
    : undefined;

  const prevStatus = session.process_status;
  const prevPid = session.pid;
  const now = new Date().toISOString();
  // A person's end over another writer's end of the same status is a move of its own: the newest move
  // names who ended the row (sessions/ended-since.ts endedOnPurpose). The CLI's exit while a Stop is
  // still unanswered writes the row stopped by the system (an expected teardown), then the host's
  // confirm writes the person's Stop; with no move of its own the row read as no person's end,
  // though its reason and author said theirs.
  // A stop Walnut or another task asked for (its endCause) is one too: it is written only where it takes the
  // place of the end before it (sessions/end-cause.ts endStamp).
  const askedOverOtherEnd = updates.process_status !== undefined && updates.process_status === prevStatus && isEndedStatus(prevStatus)
    && (updates.status_changed_by === 'user' ? !endedByPerson(session) : !!updates.endCause && !endedByPerson(session));
  // A value this patch changes moves to the end of the record, and so of its row's payload: the
  // values that change often gather at the payload's tail (session-payload-layout.ts).
  assignToTail(session, updates);
  // A spawn prompt this patch sets or clears: the stub of the one before is stale.
  if ('appliedAppendSystemPrompt' in updates) delete session.appliedAppendSystemPromptRef;
  if (firstTurnAt) session.firstTurnAt = firstTurnAt;
  if (speedTotals) assignToTail(session, { speedTotals });

  if ((updates.process_status && updates.process_status !== prevStatus) || askedOverOtherEnd) {
    const transition: StatusTransition = {
      timestamp: now,
      process_status: updates.process_status as ProcessStatus,
      reason: (updates as any).status_reason ?? 'unknown',
      changed_by: (updates as any).status_changed_by ?? 'unknown',
      message: (updates as any).errorMessage ?? null,
      ...(updates.endCause ? { endCause: updates.endCause } : {}),
    };
    assignToTail(session, { status_history: [transition, ...(session.status_history ?? [])].slice(0, MAX_STATUS_HISTORY) });
    // The history keeps ten moves; a count of errors outlives it (usage/engine-compare.ts reads it).
    if (updates.process_status === 'error' && !askedOverOtherEnd) assignToTail(session, { errorCount: (session.errorCount ?? 0) + 1 });
  }

  // The cause goes with the end it is of: a session that moved on, or whose end was stamped anew, has none.
  if (!updates.endCause && (updates.status_reason !== undefined || session.process_status !== prevStatus)) delete session.endCause;

  // Terminal-state PID clear. Prevents stale PID orphan kills when OS recycles PIDs.
  const livePidSupplied = session.process_status === 'error' && updates.pid != null && updates.pid === session.pid;
  if (updates.process_status !== undefined && isTerminalSession(session) && session.pid != null && !livePidSupplied) {
    log.session.info(logLabel, {
      sessionId: session.claudeSessionId, pid: session.pid,
      process_status: session.process_status,
    });
    session.pid = undefined;
  }
  // The pid an end cleared, kept so a later persist of it is read as the ended process's echo
  // (sessions/ended-since.ts); a live pid written forgets it.
  if (prevPid != null && session.pid == null && isEndedStatus(session.process_status)) {
    assignToTail(session as SessionRecord & EndedPidRow, { endedPid: prevPid });
  } else if (updates.pid != null && session.pid != null) {
    delete (session as EndedPidRow).endedPid;
  }

  // Terminal-TRANSITION pendingPermission clear (incident ab0078cd, 2026-08-15).
  // Invariant: a permission prompt cannot outlive its CLI, and the CLI never
  // sends control_cancel_request when it dies — death IS the cancel. A stop
  // ends the CLI as surely as a death: a session moving to 'stopped' (a person's
  // stop, a liveness check, an idle eviction) drops its prompt too, or its ask
  // stayed in Needs Action, offering buttons nothing could answer, until the
  // next restart's sweep (2026-11-30). The
  // startup heal (healStalePendingPermissions) only covers records that were
  // ALREADY terminal at boot; a session dying MID-FLIGHT kept its prompt, and
  // the attach-time Layer-2 recovery then resurrected it from the record 2s
  // after death — a red "Waiting" pinned forever on a dead session.
  // Scoped to the status TRANSITION (not any write touching a terminal
  // record): the death event is the enforcement point. A prompt written to an
  // already-terminal record is left for the boot heal — making that state
  // unrepresentable here would turn the heal into untestable dead code while
  // external raw-SQL writers (markSessionStoppedInSqlite) can still create it.
  // EXCEPTION: 'remote_unreachable' is connectivity loss, not death — the CLI
  // is likely still alive and genuinely waiting; clearing would lose a real
  // question on every SSH flap (same liveness-unknown carve-out as the
  // reconciler's phase guard). The notification EXPIRY below inherits that
  // carve-out for free: it only runs where the clear runs, so an SSH flap
  // leaves both copies of the question intact.
  if (
    updates.process_status
    && updates.process_status !== prevStatus
    // The stop being written is fresh by definition, whatever stamp the writer left on the record.
    && cannotAnswerPrompts({ ...session, last_status_change: now })
    && session.pendingPermission
    && session.status_reason !== 'remote_unreachable'
  ) {
    log.session.info('clearing pendingPermission on terminal transition', {
      sessionId: session.claudeSessionId,
      requestId: session.pendingPermission.requestId,
      toolName: session.pendingPermission.toolName,
      process_status: session.process_status,
      status_reason: session.status_reason ?? null,
    });
    const expiredRequestId = session.pendingPermission.requestId;
    session.pendingPermission = undefined;
    const { claudeSessionId: expiredSid, taskId: expiredTask } = session;
    opts.afterCommit.push(() => expirePermissionNotificationOnDeath(expiredSid, expiredTask, expiredRequestId));
  }

  // Terminal-transition ERROR-notification expiry — the same lesson one field
  // over. A session's error cards are keyed `session:<sid>` and recover on that
  // session's next clean result; death means that signal will never arrive, so
  // without this the card sits red in the Errors rail forever with nothing that
  // could ever retire it. Runs on the death EDGE only (not on every write to a
  // terminal record), and inherits the same 'remote_unreachable' carve-out as the
  // permission clear above: a dropped tunnel is not death, and the remote CLI may
  // still produce the clean result that legitimately recovers these.
  if (
    ((updates.process_status && updates.process_status !== prevStatus) || (prevPid != null && session.pid == null))
    && isTerminalSession(session)
    && !livePidSupplied
    && session.status_reason !== 'remote_unreachable'
  ) {
    const diedSid = session.claudeSessionId;
    opts.afterCommit.push(() => expireErrorNotificationsOnDeath(diedSid));
  }
  // Walnut's own quiet turn (its idle compaction, sessions/quiet-turn.ts) is no activity of the
  // session's: it would read "just now" and top the recent lists after an hour nobody touched it.
  if (!isQuietTurn(session.claudeSessionId)) session.lastActiveAt = now;
  commitStatusVersion(session, beforeStatus, now);
  return true;
}

/**
 * The row an update of this id goes to. Who has not heard of a replaced session's new id yet still writes to the old
 * one: the write is about the session, so it goes to the session's row. Left on the redirect it was gone with it, and
 * a person's word that ended a Stop ended it on the old row only: their message then waited as if the Stop still stood.
 */
function rowToUpdate(handle: Parameters<typeof prepared>[0], claudeSessionId: string): Record<string, any> | undefined {
  const select = prepared(handle, 'SELECT * FROM sessions WHERE claude_session_id = ?');
  let row = select.get(claudeSessionId) as Record<string, any> | undefined;
  const seen = new Set<string>();
  for (;;) {
    const to = row && getAcpIdentityReplacementTarget({ archived: !!row.archived, archive_reason: row.archive_reason ?? undefined });
    const next = to && !seen.has(to) ? select.get(to) as Record<string, any> | undefined : undefined;
    if (!next) return row;
    seen.add(to as string);
    row = next;
  }
}

/**
 * Update an existing session's fields.
 */
export async function updateSessionRecord(
  claudeSessionId: string,
  updates: SessionRecordUpdates,
): Promise<SessionRecord> {
  const writeCall = sessionWriteCall('tracker.update-record');
  await ensureSessionInit();
  let searchContentChanged = false;
  let permissionChanged = false;
  const afterCommit: Array<() => void> = [];
  const updated = await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('updateSessionRecord: SQLite handle is null');
    }

    return transactionWhenFree('tracker.update-record', (handle) => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives it.
      searchContentChanged = false;
      permissionChanged = false;
      afterCommit.length = 0;
      const row = rowToUpdate(handle, claudeSessionId);
      if (!row) {
        throw new Error(`Session not found: ${claudeSessionId}`);
      }
      const read: { stored?: StoredPromptState } = {};
      const session = decodeSessionRow(row, read);
      if (updates.taskId && updates.taskId !== session.taskId) {
        assertTaskSessionFree(handle, updates.taskId, claudeSessionId);
      }
      const searchContentBefore = searchContentProjection(session);
      const permissionBefore = canonicalStatusProjection(session).pendingPermissionTool;

      // No-op guard BEFORE any UPDATE SQL — critical to avoid write-lock storms
      // when the daemon replays identical init/model/pid updates.
      const applied: { patch?: SessionRecordUpdates } = {};
      if (!applyUpdateToSession(session, updates, 'clearing stale PID on terminal transition', { stored: read.stored, applied, afterCommit })) {
        return session;
      }

      writeSessionRowSqlite(handle, session, promptChangesOf(applied.patch!), { stored: read.stored });
      permissionChanged = permissionBefore !== canonicalStatusProjection(session).pendingPermissionTool;
      searchContentChanged =
        searchContentBefore !== searchContentProjection(session);
      log.session.info('session record updated', { sessionId: claudeSessionId, fields: Object.keys(updates) });
      return session;
    });
  });
  for (const run of afterCommit) run();
  if (permissionChanged) {
    emitSessionStatusChanged(updated, {}, ['*'], { source: 'session-tracker', urgency: 'urgent' });
  }
  if (searchContentChanged) {
    bus.emit(
      EventNames.SESSION_CONTENT_UPDATED,
      { sessionId: updated.claudeSessionId },
      ['*'],
      { source: 'session-tracker' },
    );
  }
  return updated;
}

/**
 * Apply the SAME `updates` patch to many sessions in ONE write-lock + ONE
 * SQLite transaction. This is the primitive that collapses the health monitor's
 * ~293 serial `updateSessionRecord` calls per 30s tick (each its own
 * BEGIN/COMMIT behind the in-process write lock — the confirmed event-loop
 * starvation source) into a single transaction.
 *
 * Per-row work reuses the exact same helpers as updateSessionRecord
 * (decodeSessionRow → applyUpdateToSession no-op guard + status_history ring buffer
 * → writeSessionRowSqlite), so behaviour is identical; only the lock/transaction
 * batching differs. Per-row errors and no-ops are caught and skipped INSIDE the
 * loop so one bad/missing row never rolls back the rest of the batch.
 *
 * Returns the claudeSessionIds that were actually written (no-ops/missing rows
 * are excluded).
 */
export async function batchUpdateSessionRecords(
  claudeSessionIds: string[],
  updates: SessionRecordUpdates,
  /** `shouldUpdate`: each row judged again as it stands in the batch's transaction; a row it refuses is skipped. */
  opts: { shouldUpdate?: (current: SessionRecord) => boolean } = {},
): Promise<string[]> {
  const writeCall = sessionWriteCall('tracker.batch-update');
  if (claudeSessionIds.length === 0) return [];
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('batchUpdateSessionRecords: SQLite handle is null');
    }
    const written: string[] = [];
    const afterCommit: Array<() => void> = [];
    // Single transaction for the whole batch — one BEGIN/COMMIT instead of N.
    const lockWait = transactionWhenFree('tracker.batch-update', (handle) => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives it.
      written.length = 0;
      afterCommit.length = 0;
      const selectStmt = prepared(handle, 'SELECT * FROM sessions WHERE claude_session_id = ?');
      for (const id of claudeSessionIds) {
        try {
          const row = selectStmt.get(id) as Record<string, any> | undefined;
          if (!row) continue; // missing row — skip, don't abort the batch
          const read: { stored?: StoredPromptState } = {};
          const session = decodeSessionRow(row, read);
          if (opts.shouldUpdate && !opts.shouldUpdate(session)) continue;
          const before = storedHistoryFields(handle, id)!;
          // Reuse the shared no-op guard + status_history + terminal PID clear.
          const applied: { patch?: SessionRecordUpdates } = {};
          // A row that fails after this keeps nothing it set off: the expiries go with the rows written.
          const rowAfter: Array<() => void> = [];
          if (!applyUpdateToSession(session, updates, 'clearing stale PID on batch terminal transition', { stored: read.stored, applied, afterCommit: rowAfter })) {
            // No material change: nothing written. A write the snapshot gate dropped still counts
            // and logs its suppression (the only work it can set off before this answer).
            afterCommit.push(...rowAfter);
            continue;
          }
          // A refusal skips this row like any other row error. The prompt changes are this row's:
          // a host-judged row keeps the prompts its host owns.
          writeSessionRowSqlite(handle, session, promptChangesOf(applied.patch!), { before, stored: read.stored });
          written.push(id);
          afterCommit.push(...rowAfter);
        } catch (err) {
          // One poisoned row must not roll back the other ~292.
          log.session.warn('batchUpdateSessionRecords: row failed (skipped)', {
            sessionId: id, error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    });
    if (lockWait instanceof Promise) await lockWait;
    for (const run of afterCommit) run();
    if (written.length > 0) {
      log.session.info('session records batch-updated', { count: written.length, fields: Object.keys(updates) });
    }
    return written;
  });
}

/**
 * Conditionally update an existing session's fields.
 * Re-reads the record inside the write lock and calls `shouldUpdate(current)` before writing.
 * Returns the updated record, or null if the predicate returned false (update skipped).
 * `updates` may be a function of the row, called once the predicate passed, so a merge into a field reads
 * it in the same section that writes it, after every write queued before this one. It gets the
 * record the patch applies to (the row's stub: prompt texts are stubs, never read from the table).
 */
export async function updateSessionRecordConditionally(
  claudeSessionId: string,
  updates: SessionRecordUpdates | ((current: SessionRecord) => SessionRecordUpdates),
  shouldUpdate: (current: SessionRecord) => boolean,
  // setLastActiveAt: write this activity time instead of "now" (a clock read
  // from the transcript, e.g. the importer learning an external session is
  // still in use). Wins over preserveLastActiveAt.
  // judgeStub: the predicate reads only the row's own fields (its stub record, no prompt text out of
  // the prompt table): a pass over thousands of rows (the one-session-per-task split) reads no more
  // than a plain update does.
  options?: { preserveLastActiveAt?: boolean; setLastActiveAt?: string; judgeStub?: boolean },
): Promise<SessionRecord | null> {
  const writeCall = sessionWriteCall('tracker.update-conditionally');
  await ensureSessionInit();
  let searchContentChanged = false;
  let permissionChanged = false;
  const afterCommit: Array<() => void> = [];
  const updated = await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('updateSessionRecordConditionally: SQLite handle is null');
    }

    return transactionWhenFree('tracker.update-conditionally', (handle) => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives
      // it, so a second pass the predicate refuses sends nothing.
      searchContentChanged = false;
      permissionChanged = false;
      afterCommit.length = 0;
      const row = rowToUpdate(handle, claudeSessionId);
      if (!row) return null;
      // The predicate reads the row whole (a notice's prompt hash, hint-send's prompt), unless the
      // caller judges the stub: the write itself goes from its stub.
      const read: { stored?: StoredPromptState } = {};
      let session: SessionRecord | undefined;
      if (options?.judgeStub) {
        session = decodeSessionRow(row, read);
        if (!shouldUpdate(session)) return null;
      } else if (!shouldUpdate(rowToSessionIn(handle, row))) {
        return null;
      }
      session ??= decodeSessionRow(row, read);
      const patch = typeof updates === 'function' ? updates(session) : updates;
      // As a plain update: a task has one active session (sessions/one-session-per-task.ts).
      if (patch.taskId && patch.taskId !== session.taskId) assertTaskSessionFree(handle, patch.taskId, claudeSessionId);
      const lastActiveAt = session.lastActiveAt;
      const contentBefore = searchContentProjection(session);
      const permissionBefore = canonicalStatusProjection(session).pendingPermissionTool;

      const appliedPatch: { patch?: SessionRecordUpdates } = {};
      const applied = applyUpdateToSession(session, patch, 'clearing stale PID on terminal transition (conditional)', { stored: read.stored, applied: appliedPatch, afterCommit });
      // An explicit activity time is a change of its own, even with no field patch.
      if (!applied && !options?.setLastActiveAt) return session;
      if (options?.preserveLastActiveAt) session.lastActiveAt = lastActiveAt;
      if (options?.setLastActiveAt) session.lastActiveAt = options.setLastActiveAt;
      searchContentChanged = contentBefore !== searchContentProjection(session);
      writeSessionRowSqlite(handle, session, promptChangesOf(appliedPatch.patch ?? {}), { stored: read.stored });
      permissionChanged = permissionBefore !== canonicalStatusProjection(session).pendingPermissionTool;
      log.session.info('session record updated (conditional)', { sessionId: claudeSessionId, fields: Object.keys(patch) });
      return session;
    });
  });
  for (const run of afterCommit) run();
  if (updated && permissionChanged) {
    emitSessionStatusChanged(updated, {}, ['*'], { source: 'session-tracker', urgency: 'urgent' });
  }
  if (searchContentChanged) {
    bus.emit(EventNames.SESSION_CONTENT_UPDATED, { sessionId: updated?.claudeSessionId ?? claudeSessionId }, ['*'], { source: 'session-tracker' });
  }
  return updated;
}

/**
 * Rename a session's claudeSessionId — used when a --resume produces a different ID
 * than expected (resume failure). Updates the existing record in-place so history/UI
 * continuity is preserved. Returns the updated record, or null if not found.
 */
export async function renameSessionId(
  oldClaudeSessionId: string,
  newClaudeSessionId: string,
  updates?: SessionRecordUpdates,
  /** `decidedOn`: what the row said when the caller decided this rename (createSessionRecord's). A row
   *  another writer ended since keeps its end: `updates.pid` does not land (sessions/ended-since.ts). */
  opts?: { decidedOn?: RowAtDecision },
): Promise<SessionRecord | null> {
  const writeCall = sessionWriteCall('tracker.rename-session-id');
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('renameSessionId: SQLite handle is null');
    }
    const lockWait = transactionWhenFree('tracker.rename-session-id', (handle) => {
      // The caller's `updates`, reduced here for this pass only: a section may run again.
      let patch = updates;
      const oldRow = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?').get(oldClaudeSessionId) as
        | Record<string, any> | undefined;
      if (!oldRow) return null;

      const conflict = handle.prepare('SELECT 1 FROM sessions WHERE claude_session_id = ?').get(newClaudeSessionId);
      if (conflict) {
        log.session.warn('renameSessionId: new ID already exists, skipping rename to avoid collision', {
          oldId: oldClaudeSessionId, newId: newClaudeSessionId,
        });
        return null;
      }

      const session = decodeSessionRow(oldRow);
      // The pid a stop since the caller's decision cleared, or the pid an end cleared named again on
      // the still-ended row, is the process that end was about: not written back.
      if (patch && 'pid' in patch
        && ((opts?.decidedOn && endedSince(session, opts.decidedOn)) || isEndedProcessEcho(session, patch.pid))) {
        const { pid: _endedPid, ...rest } = patch;
        patch = rest;
      }
      // A live pid: a later end records afresh.
      if (patch?.pid != null) delete (session as EndedPidRow).endedPid;
      const historyBefore = storedHistoryFields(handle, oldClaudeSessionId)!;
      initializeStatusVersion(session);
      const beforeStatus = canonicalStatusProjection(session);
      session.claudeSessionId = newClaudeSessionId;
      // A new conversation: it holds no trigger's prompt (routines/trigger-fire-text.ts).
      delete session.triggerPromptsTold;
      // Nor a notice's fixed sentence (hints/standing-lines.ts).
      session.hintState = withoutStandingLines(session.hintState);
      // NOTE: this bypasses the consumedOffset monotonic arbitration that
      // applyUpdateToSession() enforces (NaN/negative/regression/MAX_SAFE_INTEGER
      // rejection) — `updates` is applied directly via Object.assign, with no
      // sanitization at all. The ONLY safe value for `updates.consumedOffset`
      // here is `undefined` — the rename-reset semantic: a new claudeSessionId
      // means a new stream file with its own byte-offset coordinate space, so
      // there is no watermark to carry over. A future caller passing a concrete
      // number through here would skip every sanitization check and could
      // poison the watermark (e.g. wedge it at a stale or bogus offset that
      // silently suppresses real future convergence writes).
      if (patch) Object.assign(session, withoutStatusVersionOverrides(patch));
      const now = new Date().toISOString();
      session.lastActiveAt = now;
      commitStatusVersion(session, beforeStatus, now);
      if (sessionHistoryWriteNeedsCheck(historyBefore, session)) assertSessionHistoryWrite(historyBefore, session, taskDbHandle());

      // Insert under the new PK (its prompts taken from the old row) + delete the old PK and its
      // prompts, in one transaction so a crash mid-rename can't leave both rows orphaned.
      writeSessionRowSqlite(handle, session, promptChangesOf(patch ?? {}), { before: historyBefore, from: oldClaudeSessionId });
      deleteSessionRowSqlite(handle, oldClaudeSessionId);
      return session;
    });
    const renamed = lockWait instanceof Promise ? await lockWait : lockWait;
    if (!renamed) return null;
    // Said once it committed: a COMMIT that fails (a full disk) rolls the rename back, and neither
    // the log nor the audit file names it.
    log.session.info('session ID renamed', { oldId: oldClaudeSessionId, newId: newClaudeSessionId });
    // Durable audit (inc-2026-08-10): the old ID stops resolving from this
    // moment — any deep link / queued message still holding it will 404.
    // Runtime logs rotate; this file is the permanent record of the rename. Asked for inside the
    // write lock, so its line keeps its place among the other operations' (session-audit.ts).
    void auditSessionRecords([{
      op: 'rename',
      sessionId: oldClaudeSessionId,
      renamedTo: newClaudeSessionId,
      reason: 'resume-id-changed',
      record: {
        taskId: renamed.taskId,
        title: renamed.title,
        host: renamed.host,
        process_status: renamed.process_status,
        startedAt: renamed.startedAt,
      },
    }]);
    return renamed;
  });
}

const ACP_IDENTITY_REPLACEMENT_PREFIX = 'acp_identity_replaced:';

/** Return the replacement provider ID recorded by an interrupted ACP migration. */
export function getAcpIdentityReplacementTarget(
  record: Pick<SessionRecord, 'archived' | 'archive_reason'>,
): string | null {
  if (!record.archived
    || !record.archive_reason?.startsWith(ACP_IDENTITY_REPLACEMENT_PREFIX)) {
    return null;
  }
  const target = record.archive_reason.slice(ACP_IDENTITY_REPLACEMENT_PREFIX.length);
  return target || null;
}

/**
 * Stage an ACP provider-ID replacement without creating a cross-store crash
 * window. The replacement row and archived redirect row commit in one SQLite
 * transaction; task links can then move before the redirect is deleted.
 */
export async function stageAcpSessionIdMigration(
  oldClaudeSessionId: string,
  newClaudeSessionId: string,
  updates?: SessionRecordUpdates,
): Promise<SessionRecord | null> {
  const writeCall = sessionWriteCall('tracker.stage-acp-id-migration');
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) throw new Error('stageAcpSessionIdMigration: SQLite handle is null');
    return transactionWhenFree('tracker.stage-acp-id-migration', (handle) => {
      const oldRow = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?')
        .get(oldClaudeSessionId) as Record<string, any> | undefined;
      if (!oldRow) return null;
      const conflict = handle.prepare('SELECT 1 FROM sessions WHERE claude_session_id = ?')
        .get(newClaudeSessionId);
      if (conflict) return null;

      const oldRecord = decodeSessionRow(oldRow);
      const historyBefore = storedHistoryFields(handle, oldClaudeSessionId)!;
      initializeStatusVersion(oldRecord);
      const now = new Date().toISOString();
      const replacement: SessionRecord = {
        ...oldRecord,
        // A new thread: it holds no trigger's prompt (routines/trigger-fire-text.ts).
        triggerPromptsTold: undefined,
        hintState: withoutStandingLines(oldRecord.hintState),
        ...withoutStatusVersionOverrides(updates ?? {}),
        claudeSessionId: newClaudeSessionId,
        archived: false,
        archive_reason: undefined,
        lastActiveAt: now,
      };
      const redirect: SessionRecord = {
        ...oldRecord,
        archived: true,
        archive_reason: ACP_IDENTITY_REPLACEMENT_PREFIX + newClaudeSessionId,
        lastActiveAt: now,
      };
      commitStatusVersion(
        redirect,
        canonicalStatusProjection(oldRecord),
        now,
      );
      // A client may hydrate the archived redirect before receiving the
      // replacement event. The replacement must therefore be newer than both
      // the original and redirect snapshots or alias promotion can retain the
      // archived state and reject the replacement as stale.
      replacement.statusRevision = normalizedStatusRevision(redirect) + 1;
      replacement.statusUpdatedAt = now;

      writeSessionRowSqlite(handle, redirect, {});
      // The replacement takes the old row's prompts (a copy: the redirect keeps its own).
      writeSessionRowSqlite(handle, replacement, promptChangesOf(updates ?? {}), { before: historyBefore, from: oldClaudeSessionId });
      log.session.info('ACP session ID migration staged', {
        oldSessionId: oldClaudeSessionId,
        newSessionId: newClaudeSessionId,
        runtimeId: replacement.acpRuntimeId,
      });
      return replacement;
    });
  });
}

/** Roll back a staged ACP replacement after an ordinary task-link failure. */
export async function rollbackAcpSessionIdMigration(
  oldClaudeSessionId: string,
  newClaudeSessionId: string,
): Promise<boolean> {
  const writeCall = sessionWriteCall('tracker.rollback-acp-id-migration');
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) throw new Error('rollbackAcpSessionIdMigration: SQLite handle is null');
    return transactionWhenFree('tracker.rollback-acp-id-migration', (handle) => {
      const oldRow = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?')
        .get(oldClaudeSessionId) as Record<string, any> | undefined;
      const newRow = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?')
        .get(newClaudeSessionId) as Record<string, any> | undefined;
      if (!oldRow || !newRow) return false;

      const oldRecord = decodeSessionRow(oldRow);
      const replacement = decodeSessionRow(newRow);
      if (getAcpIdentityReplacementTarget(oldRecord) !== newClaudeSessionId
        || !isAcpEngine(oldRecord.engine)
        || !isAcpEngine(replacement.engine)
        || oldRecord.acpRuntimeId !== replacement.acpRuntimeId
        || oldRecord.taskId !== replacement.taskId) {
        return false;
      }

      initializeStatusVersion(oldRecord);
      const beforeStatus = canonicalStatusProjection(oldRecord);
      oldRecord.archived = false;
      oldRecord.archive_reason = undefined;
      const now = new Date().toISOString();
      oldRecord.lastActiveAt = now;
      commitStatusVersion(oldRecord, beforeStatus, now);
      deleteSessionRowSqlite(handle, newClaudeSessionId);
      writeSessionRowSqlite(handle, oldRecord, {});
      log.session.info('ACP session ID migration rolled back', {
        oldSessionId: oldClaudeSessionId,
        newSessionId: newClaudeSessionId,
        runtimeId: oldRecord.acpRuntimeId,
      });
      return true;
    });
  });
}

/**
 * Link a session to a task ID.
 */
export async function linkSessionToTask(claudeSessionId: string, taskId: string): Promise<void> {
  const before = (await getSessionByClaudeId(claudeSessionId))?.statusRevision;
  const updated = await updateSessionRecord(claudeSessionId, { taskId });
  // The task is part of the status projection: a link that moved the revision
  // is announced like any other status change, so a page holding the old
  // snapshot hears the new task instead of keeping the old one.
  if (updated.statusRevision !== before) {
    emitSessionStatusChanged(updated, {}, ['*'], { source: 'session-tracker' });
  }
}

/**
 * What one retask slice may hold the event loop for: its transaction, the
 * cache patch at its lock's release, and its announcements, which cost the most
 * (two events per session, each sent to every socket). A bulk delete has no
 * count limit (POST /api/v1/tasks/batch/delete), so the work is split, never
 * capped: one block over 2000 sessions held the loop 228 ms (r3 gate, L-18).
 * The first slice is small; each next one is sized by what the last cost per
 * session, because rows run from a few to tens of KB.
 */
const RETASK_SLICE_DEFAULT_MS = 8;
const RETASK_FIRST_SLICE_ROWS = 25;
/** How many times a retask reads the linked ids (the first read, then re-reads for links made meanwhile). */
const RETASK_MAX_READS = 4;
let RETASK_SLICE_MS = RETASK_SLICE_DEFAULT_MS;
/** Test knob: the slice budget (0 = one row per slice); null restores the default. */
export function _setRetaskSliceMsForTesting(ms: number | null): void {
  RETASK_SLICE_MS = ms ?? RETASK_SLICE_DEFAULT_MS;
}
/** The clock a slice's cost is read on (performance.now). */
let retaskClock: () => number = () => performance.now();
/** Test knob: the clock a slice's cost is read on; null restores performance.now. */
export function _setRetaskClockForTesting(clock: (() => number) | null): void {
  retaskClock = clock ?? (() => performance.now());
}
/** Test knob: run `fn` under the session write lock, as a writer that holds it across an await. */
/**
 * One locked section of a maintenance job over session rows (session-prompt-jobs.ts): `fn` runs in
 * one write transaction under the session write lock, and the rows it names in `ids` are patched
 * into the cached snapshot as any writer's are (a worker's commits would drop it). `label` names the
 * job's section in the blocking-call ledger (session-db.ts transactionWhenFree).
 */
export async function runLockedSessionRowJob<T extends { ids: readonly string[] }>(label: string, fn: (handle: import('../lib/sqlite.js').Database) => T): Promise<T> {
  const writeCall = sessionWriteCall(label);
  await ensureSessionInit();
  return withWriteLock(writeCall, async () => {
    const wait = transactionWhenFree(label, fn);
    const out = wait instanceof Promise ? await wait : wait;
    for (const id of out.ids) noteSessionRowTouched(id);
    return out;
  });
}

export function _withSessionWriteLockForTesting<T>(fn: () => Promise<T>): Promise<T> {
  const writeCall = sessionWriteCall('test.write-lock');
  return withWriteLock(writeCall, fn);
}

/**
 * Point every session linked to one of `fromTaskIds` at `taskId` (undefined =
 * no task), as a status change. The task is part of the status projection
 * (canonicalStatusProjection), so each row's revision moves and the row is
 * announced (announceRetaskedSessions). Until 2026-10-11 delete and merge
 * rewrote task_id with a raw UPDATE that kept the revision: a page that held the
 * old snapshot then refused the record's "no task" as an equal-revision conflict
 * and kept the deleted task's controls live for good. lastActiveAt stays: a task
 * going away is not activity in the session.
 *
 * The rows go in slices, each its own locked transaction, cache patch and
 * announcement, with a turn of the event loop between them (RETASK_SLICE_MS).
 * Each slice reads its rows again and skips one linked elsewhere since the ids
 * were read. Only the three columns that change are written (the payload stays
 * as stored), with one statement per slice. Returns how many sessions it
 * pointed at `taskId` and how many it left with no task.
 *
 * Others write between the slices, so once the ids run out they are read again,
 * and the rows linked to a `from` task meanwhile go too (a session started for
 * the deleted task, or a merge into it), up to RETASK_MAX_READS reads.
 * `targetExists` (a merge) is asked inside every slice's transaction: once the
 * survivor is deleted, its links are cleared instead. That delete's own unlink
 * reads the ids only after its task is gone, so a slice either wrote before
 * that read or sees the task gone, and no session ends up on a deleted task
 * (r4 gate, L-23: 59 of 60 did when the survivor was deleted between slices).
 */
async function retaskSessionRows(
  fromTaskIds: readonly string[],
  taskId: string | undefined,
  targetExists?: () => boolean,
): Promise<{ pointed: number; cleared: number }> {
  const writeCall = sessionWriteCall('tracker.retask-rows');
  await ensureSessionInit();
  const from = new Set(fromTaskIds.filter(Boolean));
  if (from.size === 0) return { pointed: 0, cleared: 0 };
  const list = [...from];
  const readIds = () => withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) return [] as string[];
    return db.prepare(`SELECT claude_session_id FROM sessions WHERE task_id IN (${list.map(() => '?').join(', ')})`)
      .pluck().all(...list) as string[];
  });
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
  let target = taskId;
  let pointed = 0;
  let cleared = 0;
  let sliced = false;
  let rows = RETASK_SLICE_MS > 0 ? RETASK_FIRST_SLICE_ROWS : 1;
  for (let reads = 0; reads < RETASK_MAX_READS; reads++) {
    // A re-read comes after a turn of the loop, as every slice after the first does.
    if (reads > 0) await turn();
    const ids = await readIds();
    if (ids.length === 0) break;
    let next = 0;
    while (next < ids.length) {
      if (sliced) await turn();
      sliced = true;
      const chunk = ids.slice(next, next + rows);
      next += chunk.length;
      // The cost is timed from the lock on: a wait behind other writers is not this slice's work.
      let began = retaskClock();
      const sessions = await withWriteLock(writeCall, async () => {
        began = retaskClock();
        const db = getDb();
        if (!db) return [] as SessionRecord[];
        const now = new Date().toISOString();
        return transactionWhenFree('tracker.retask-rows', (handle) => {
          if (target && targetExists && !targetExistsNow(targetExists, target)) {
            log.session.warn('merge survivor deleted while its sessions were re-pointed: clearing their links', {
              fromTaskIds: list, toTaskId: target,
            });
            target = undefined;
          }
          const read = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?');
          const write = handle.prepare(
            'UPDATE sessions SET task_id = ?, status_revision = ?, status_updated_at = ? WHERE claude_session_id = ?',
          );
          const out: SessionRecord[] = [];
          for (const id of chunk) {
            const row = read.get(id) as Record<string, any> | undefined;
            if (!row || !from.has(row.task_id)) continue;
            const session = decodeSessionRow(row);
            const before = canonicalStatusProjection(session);
            const historyBefore = storedHistoryFields(handle, id)!;
            // A survivor that already has its session takes no second one: the
            // merge refuses that case up front, so a row met here lost a race and
            // is left with no task rather than break one-session-per-task.
            const taken = target ? otherTaskSessionId(handle, target, id) : null;
            if (taken) {
              log.session.warn('retask: target task already has its session; leaving this one unlinked', {
                sessionId: id, toTaskId: target, existingSessionId: taken,
              });
            }
            // No task is a NULL column, as rows with no link have always been stored.
            if (target && !taken) session.taskId = target;
            else delete (session as Partial<SessionRecord>).taskId;
            if (sessionHistoryWriteNeedsCheck(historyBefore, session)) {
              try {
                assertSessionHistoryWrite(historyBefore, session, taskDbHandle());
              } catch (err) {
                // An area conversation is never left with no task: it keeps its (deleted) task's id.
                if (!session.taskId && isHistoryRefusal(err)) {
                  log.session.warn('retask: area conversation kept on its task', { sessionId: id, fromTaskId: row.task_id });
                  continue;
                }
                throw err;
              }
            }
            commitStatusVersion(session, before, now);
            write.run(session.taskId ?? null, session.statusRevision, session.statusUpdatedAt, session.claudeSessionId);
            noteSessionRowTouched(session.claudeSessionId);
            out.push(session);
          }
          return out;
        });
      });
      announceRetaskedSessions(sessions);
      // A host keeps its own row of a session it runs, and goes on naming the old task until it is told.
      hostTasksChanged(sessions.filter((s) => judgedByHost(s)).map((s) => ({ sid: s.claudeSessionId, host: s.host! })));
      for (const session of sessions) {
        if (target && session.taskId === target) pointed++;
        else cleared++;
      }
      // Size the next slice to the budget by this one's cost per row, announcements
      // included (at most four times as many).
      const spent = Math.max(retaskClock() - began, 0.1);
      rows = Math.max(1, Math.min(rows * 4, Math.floor((chunk.length * RETASK_SLICE_MS) / spent)));
    }
  }
  return { pointed, cleared };
}

/** A merge's survivor check. A check that throws keeps the survivor: the rows
 *  then follow it, as before the check existed, rather than stay on the victim. */
function targetExistsNow(targetExists: () => boolean, taskId: string): boolean {
  try {
    return targetExists();
  } catch (err) {
    log.session.warn('merge survivor check failed; re-pointing to it anyway', {
      toTaskId: taskId, error: err instanceof Error ? err.message : String(err),
    });
    return true;
  }
}

/** The committed rows of a retask slice, announced after its lock: a status
 *  snapshot for every page and consumer, and a search re-sync (the task is part
 *  of the indexed session too, as in updateSessionRecord). */
function announceRetaskedSessions(sessions: readonly SessionRecord[]): void {
  for (const session of sessions) {
    emitSessionStatusChanged(session, {}, ['*'], { source: 'session-tracker' });
    bus.emit(
      EventNames.SESSION_CONTENT_UPDATED,
      { sessionId: session.claudeSessionId },
      ['*'],
      { source: 'session-tracker' },
    );
  }
}

/**
 * Clear the task link on every session that points at one of the given task
 * ids. Called by task deletion (deleteTask / deleteTasksByIds / deleteTasksBulk)
 * so a removed task never leaves dangling session.task_id pointers — a sweep on
 * 2026-08-20 found 275 sessions orphaned this way, each invisible on its
 * task's session list forever after.
 */
export async function unlinkSessionsFromTasks(taskIds: string[]): Promise<number> {
  if (!taskIds.length) return 0;
  const { cleared: unlinked } = await retaskSessionRows(taskIds, undefined);
  if (unlinked > 0) {
    log.session.info('cleared task links for deleted tasks', {
      taskIds, sessionsUnlinked: unlinked,
    });
  }
  return unlinked;
}

/**
 * Re-point every session linked to `fromTaskId` at `toTaskId`. The merge-side
 * sibling of unlinkSessionsFromTasks: when duplicate tasks are merged, the
 * victims' sessions must FOLLOW the surviving task, never be dropped — dedup
 * cleanups that deleted the copy holding the links are how sessions went
 * invisible (35 tasks lost their links before 2026-08-20). A status change
 * like the unlink (retaskSessionRows). `toTaskExists` says, synchronously,
 * whether the survivor still exists (the merge passes a read of the task DB):
 * the rows move in slices, and a delete of the survivor between them must not
 * leave the rest pointing at it (those are left with no task). Returns how many
 * sessions it pointed at the survivor.
 */
export async function relinkSessionsToTask(
  fromTaskId: string,
  toTaskId: string,
  opts?: { toTaskExists?: () => boolean },
): Promise<number> {
  if (!fromTaskId || !toTaskId || fromTaskId === toTaskId) return 0;
  const { pointed, cleared } = await retaskSessionRows([fromTaskId], toTaskId, opts?.toTaskExists);
  if (pointed > 0 || cleared > 0) {
    log.session.info('re-pointed session task links to merge survivor', {
      fromTaskId, toTaskId, sessionsRelinked: pointed, sessionsClearedSurvivorDeleted: cleared,
    });
  }
  return pointed;
}

/**
 * From this many sessions on, a completion pass asks the store's snapshot which of them it could
 * change before it reads any row. A task's own sessions are fewer and are read by key as always.
 */
export const COMPLETION_SNAPSHOT_MIN = 32;

/**
 * Whether a completion pass over `count` sessions asks the snapshot. Never on a host replica: the
 * copy writes on the connection its snapshot is judged by, outside any section, and such a write
 * moves no version the pass's transaction could compare, so a row it made live would be skipped.
 */
function completionAsksSnapshot(count: number): boolean {
  return count >= COMPLETION_SNAPSHOT_MIN && !isHostReplica();
}

/**
 * A row completeTaskSessions leaves exactly as it is, whoever judges it: stopped, or ended in an
 * error, with no process, and no turn-end marker left to clear. Its pass reads such a row and
 * moves on (the `continue`s of its transaction), so a row the snapshot shows this way needs no read.
 */
function settledForCompletion(session: Readonly<SessionRecord>): boolean {
  return (isTerminalSession(session) || session.process_status === 'stopped') && session.pid == null
    && session.taskCompleteStop?.state !== 'turn_end';
}

/**
 * The sessions of `sessionIds` a completion pass could change, stop or hand to their host, in
 * their order: all of a short list, and of a long one those the store's snapshot does not show
 * settled (settledForCompletion; an id with no row is one the pass skips too). Called at the start
 * of the pass's write section, where the snapshot describes the store as of that moment (every
 * section before it was patched in); with no snapshot to ask (another connection committed since
 * it was read, the cache off, a host replica: completionAsksSnapshot) the pass reads every row, as
 * it did.
 *
 * `trusted` is the store version the snapshot answered at, null when it was not asked. The pass's
 * transaction begins some awaits later (its hosts' links, the write lock another connection may
 * hold for seconds), so it compares the version once more there and reads every named row when
 * another connection committed in between. A pass the filter leaves nothing for ends before any
 * transaction: a commit of another connection after the filter counts as landing after that pass.
 *
 * The boot pass (task-manager.ts migrateCompletedTaskSessions) names every session of every
 * COMPLETE task, and nearly all of them were settled by an earlier pass. It read and decoded each
 * of them in one transaction all the same: 73 to 92 ms of the loop thread in each of four starts
 * on the Mac (2026-12-15, the stall lines' one synchronous call), to stop none.
 */
function completionCandidates(sessionIds: string[]): { ids: string[]; trusted: string | null } {
  if (!completionAsksSnapshot(sessionIds.length)) return { ids: sessionIds, trusted: null };
  const snapshot = currentStoreSnapshot();
  if (snapshot === null) return { ids: sessionIds, trusted: null };
  const asked = new Set(sessionIds);
  const open = new Set<string>();
  for (const session of snapshot) {
    if (asked.has(session.claudeSessionId) && !settledForCompletion(session)) open.add(session.claudeSessionId);
  }
  return { ids: sessionIds.filter((id) => open.has(id)), trusted: sessionStoreCacheDataVersion };
}

/**
 * Mark all sessions in the given list as completed.
 * Skips sessions that are already in a terminal state (completed/error).
 * Also asks the owning daemon to stop each CLI that still had a pid
 * (best-effort, fire-and-forget). Returns the number of sessions actually updated.
 */
export async function completeTaskSessions(
  sessionIds: string[],
  // The session whose API call completed the task. Mid-turn (its record
  // 'running'), it is stopped when that turn ends instead
  // (sessions/self-complete-stop.ts).
  // `gentle`: a pass that did not just decide the completion (the boot pass, a later write to the
  // complete task): a session its host judges is asked to stop at its turn's end, never mid-turn.
  // That holds an idle session with background work too, up to the turn-end wait's limit (24 h,
  // SELF_COMPLETE_STOP_MAX_MS), where such a pass used to stop it at once.
  // `why`: the task is being deleted, not completed: its sessions' records say so (end-cause.ts).
  opts?: { actorSid?: string; gentle?: boolean; why?: 'task_deleted' },
): Promise<number> {
  const writeCall = sessionWriteCall('tracker.complete-task-sessions');
  if (!sessionIds.length) return 0;
  await ensureSessionInit();
  // A long list is judged by the store's snapshot first (completionCandidates). A server has it
  // loaded before the lock, off its loop thread. Any other process (a CLI command) loads the
  // whole store in place, on its one thread, which costs more than the keyed reads it would save:
  // there the filter asks the snapshot only when it happens to be current.
  if (serverMode && completionAsksSnapshot(sessionIds.length)) await readStoreView();
  return withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('completeTaskSessions: SQLite handle is null');
    }
    // Before the section's first await and its first write, so the snapshot holds every earlier
    // section's rows. The transaction below checks that it still described the store when it began.
    const named = sessionIds;
    const picked = completionCandidates(named);
    sessionIds = picked.ids;
    if (sessionIds.length === 0) return 0;
    const now = new Date().toISOString();
    let updated = 0;
    // The in-memory session must be told the stop is intentional BEFORE it lands,
    // or its liveness monitor reports the exit as "session init failed" (a red
    // toast on every task you mark done, 2026-08-10). host picks the owning daemon.
    const pidsToKill: { sid: string; host?: string }[] = [];
    // An ACP session has no pid: its worker is a daemon child keyed by its runtime
    // id (2026-11-01: completing a task left its OpenCode worker generating on the
    // only Ollama slot, so the next session waited behind it).
    const acpToStop: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'acpRuntimeId'>[] = [];
    const toReap: { claudeSessionId: string; host?: string }[] = [];
    // Each row this marks stopped, announced once the write commits: a status change no
    // subscriber hears leaves them reading it as alive (2026-11-14: a completed task's
    // isolated workspace waited for its session's stop, which never came, and stayed).
    const stoppedRows: SessionRecord[] = [];
    // The prompts those stops end (cannotAnswerPrompts): written here, not through
    // applyUpdateToSession, so this pass drops them itself (2026-11-30: a task completed or
    // force-deleted while its session asked left the ask in Needs Action until a restart).
    const endedPrompts: { sid: string; taskId?: string; requestId?: string }[] = [];
    let stopAtTurnEnd: string | undefined;
    // A stop the owner cannot receive now is not written as done (2026-11-18: the boot
    // migration wrote a live session stopped while its host was not connected yet, and
    // the stop it sent reached nothing). Such a row keeps its state, and its stop is
    // sent when the host connects (sessions/task-complete-stop.ts).
    const unreachable = await unreachableOwnerHosts(db, sessionIds);
    const liveAcp = unreachable.size > 0 ? await liveAcpSessionIds(sessionIds) : new Set<string>();
    const undelivered: string[] = [];
    const owedHosts = new Set<string>();
    const rearm: { sid: string; since: number }[] = [];
    const nowMs = Date.parse(now);
    // Sessions their host runs and judges: stopped by that host, their row untouched here (R2-M3).
    const hostStops: HostCompletionStop[] = [];
    const hereKey = thisHostKey();

    // A worker this server holds live is stopped here, whatever its host's link says.
    const ownerUnreachable = (session: SessionRecord) => unreachable.has(cliHostOf(session))
      && !(session.pid == null && liveAcp.has(session.claudeSessionId));

    const lockWait = transactionWhenFree('tracker.complete-task-sessions', (handle) => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives it.
      updated = 0;
      stopAtTurnEnd = undefined;
      for (const list of [pidsToKill, acpToStop, toReap, stoppedRows, endedPrompts, undelivered, rearm, hostStops] as unknown[][]) list.length = 0;
      owedHosts.clear();
      // Another connection (a CLI command, the on-stop hook) committed between the filter and this
      // transaction: the snapshot no longer says which rows are settled, so every named row is
      // read, as a pass always did. The hosts and live workers above were looked up for the
      // filtered rows only: a row read here for that commit counts as reachable unless its host
      // was among them, as a row committed after those lookups always did.
      if (picked.trusted !== null && storeVersion() !== picked.trusted) sessionIds = named;
      const sel = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?');
      // A stop and its marker: no prompt changes, and no area history check (as before).
      const writeRow = (session: SessionRecord) => {
        putSessionRow(handle, session);
        noteSessionRowTouched(session.claudeSessionId);
      };
      // A row whose only change is its taskCompleteStop marker: no status moved.
      const writeMarker = (session: SessionRecord, marker: SessionRecord['taskCompleteStop']) => {
        session.taskCompleteStop = marker;
        writeRow(session);
      };
      for (const sid of sessionIds) {
        const row = sel.get(sid) as Record<string, any> | undefined;
        if (!row) continue;
        const session = decodeSessionRow(row);
        if (judgedByHost(session) && !rowOwnedHere(session, hereKey)) {
          if (isTerminalSession(session) || (session.process_status === 'stopped' && session.pid == null)) continue;
          // This pass decided nothing new, and an ask is on its way, or its host, which takes the stop
          // itself, keeps it on its own row already (host-judged-complete.ts). A new decision asks
          // again, behind one on its way (the host takes it once: its marker may be one it dropped since), and the marker
          // of a host that went back to an older Walnut is not read: that host is handed the stop.
          if (opts?.gentle && completionAskPending(sid)) continue;
          if (opts?.gentle && session.taskCompleteStop?.state === 'turn_end' && hostCompleteStopState(session.host!) === 'takes') continue;
          // It completed its own task mid-turn: it stops when that turn ends, as does any session a
          // pass that did not just decide the completion finds live.
          const midTurnActor = !!opts?.actorSid && (sid === opts.actorSid || session.acpRuntimeId === opts.actorSid) && session.process_status === 'running';
          const when = midTurnActor || opts?.gentle ? 'turn_end' : 'now';
          hostStops.push({ sid, host: session.host!, when, ...(opts?.why ? { why: opts.why } : {}) });
          if (when === 'now') updated++;
          continue;
        }
        initializeStatusVersion(session);
        const beforeStatus = canonicalStatusProjection(session);
        const marker = session.taskCompleteStop;
        // The rows left as they are below are the ones settledForCompletion spares a long pass the
        // read of: a change to what this loop does to a stopped or ended row with no pid changes both.
        const converged = (isTerminalSession(session) || session.process_status === 'stopped') && session.pid == null;
        // A stop that already happened another way needs no marker; one whose send
        // failed on the way (recorded stopped, marker 'undelivered') keeps it for the host.
        if (converged && marker?.state === 'turn_end') writeMarker(session, undefined);
        if (isTerminalSession(session) && session.pid == null) continue;
        // Already-converged record: stopped with no PID — rewriting it is pure
        // churn. 'stopped' is not terminal per isTerminalSession (only 'error'
        // is), so without this skip every server boot re-wrote the same ~1000
        // rows in one synchronous transaction (~6s event-loop stall right after
        // listen, queueing the browser's first requests behind it).
        if (session.process_status === 'stopped' && session.pid == null) continue;
        const hasCli = session.pid != null && session.provider !== 'embedded' && session.provider !== 'sdk';
        const hasAcpWorker = session.pid == null && isAcpEngine(session.engine) && !!session.acpRuntimeId;
        // An ACP session calls the API under its worker's runtime id, not the record's id.
        const isActor = !!opts?.actorSid && (sid === opts.actorSid || session.acpRuntimeId === opts.actorSid);
        // It completed its own task and waits for its turn's end: that wait stops it,
        // after a restart too (its deadline bounds a stale marker).
        if (!isActor && marker?.state === 'turn_end' && nowMs - Date.parse(marker.at) < SELF_COMPLETE_STOP_MAX_MS) continue;
        if ((hasCli || hasAcpWorker) && isActor && session.process_status === 'running') {
          stopAtTurnEnd = sid;
          if (marker?.state !== 'turn_end') writeMarker(session, { at: now, state: 'turn_end' });
          continue;
        }
        // It completed its own task and its stop could not be sent: now that the host is
        // back, it still waits for its turn's end, whoever completes the task again.
        if (!isActor && (hasCli || hasAcpWorker) && marker?.state === 'undelivered' && marker.actor
            && !ownerUnreachable(session) && (!opts?.gentle || isFollower())) {
          writeMarker(session, { at: marker.at, state: 'turn_end' });
          rearm.push({ sid, since: Date.parse(marker.at) });
          continue;
        }
        // Nor is one sent now by a pass that decided nothing (gentle): the person may have given the session new
        // work while this server was away, so the stop is owed and goes once that is known (sessions/away-work.ts).
        // A host's server has no such time: it goes by its leader's word.
        if ((hasCli || hasAcpWorker) && (ownerUnreachable(session) || (opts?.gentle && !isFollower()))) {
          if (marker?.state !== 'undelivered' || (isActor && !marker.actor)) {
            const actor = isActor || (marker?.state === 'undelivered' && marker.actor);
            writeMarker(session, { at: marker?.state === 'undelivered' ? marker.at : now, state: 'undelivered', ...(actor ? { actor: true } : {}) });
          }
          undelivered.push(sid);
          owedHosts.add(cliHostOf(session));
          continue;
        }
        if (hasCli) {
          pidsToKill.push({ sid: session.claudeSessionId, host: session.host });
        }
        if (hasAcpWorker) {
          acpToStop.push({ claudeSessionId: session.claudeSessionId, host: session.host, acpRuntimeId: session.acpRuntimeId });
        }
        toReap.push({ claudeSessionId: session.claudeSessionId, host: session.host });
        session.process_status = 'stopped';
        if (session.pendingPermission) {
          endedPrompts.push({ sid: session.claudeSessionId, taskId: session.taskId, requestId: session.pendingPermission.requestId });
          session.pendingPermission = undefined;
        }
        // Stamp the INTENT before the stop below lands: the death snapshot the
        // daemon folds after our kill has no clean result tail (the CLI can die
        // mid-turn, e.g. a task completed from the board while its session works)
        // and projects 'error'. The snapshot applier honors a durable
        // intentional-teardown reason and keeps the label 'stopped' (2026-08-23:
        // compare-task session showed red Error after finishing its work and
        // completing its task).
        const stamp = endStamp(session, { by: 'walnut', why: opts?.why ?? 'task_completed' });
        if (stamp.status_reason) {
          Object.assign(session, stamp);
          // A move of its own, as applyUpdateToSession writes one: what the CLI or worker still reports as it
          // ends (its cut turn's 'idle') then keeps this end (sessions/ended-since.ts endedOnPurpose).
          const move: StatusTransition = { timestamp: now, process_status: 'stopped', reason: stamp.status_reason, changed_by: 'system', message: null, endCause: stamp.endCause };
          session.status_history = [move, ...(session.status_history ?? [])].slice(0, MAX_STATUS_HISTORY);
        }
        if (session.pid != null) {
          log.session.info('clearing stale PID on task completion', { sessionId: sid, pid: session.pid });
          // Kept as applyUpdateToSession keeps it: a later persist of it is the ended process's echo.
          (session as EndedPidRow).endedPid = session.pid;
        }
        session.pid = undefined;
        session.taskCompleteStop = undefined;
        session.last_status_change = now;
        session.lastActiveAt = now;
        commitStatusVersion(session, beforeStatus, now);
        // history-write exempt: status, reason, pid and activity times only, read from this row.
        writeRow(session);
        stoppedRows.push(session);
        updated++;
      }
    });
    if (lockWait instanceof Promise) await lockWait;
    for (const ended of endedPrompts) expirePermissionNotificationOnDeath(ended.sid, ended.taskId, ended.requestId);
    for (const session of stoppedRows) emitSessionStatusChanged(session, {}, ['*'], { source: 'session-tracker' });
    if (hostStops.length > 0) {
      const atTurnEnd = hostStops.filter((h) => h.when === 'turn_end').length;
      log.session.info('completing task sessions: their hosts stop the sessions they run', {
        sessionIds: hostStops.map((h) => `${h.sid}:${h.when}`).join(','), now: hostStops.length - atTurnEnd, atTurnEnd,
      });
      stopHostRunForCompletion(hostStops);
    }
    // Still under the lock every record write takes: the status write that
    // ends this turn lands after the wait is registered.
    if (stopAtTurnEnd) {
      stopWhenTurnEnds(stopAtTurnEnd);
      log.session.info('self-completing session stops when its turn ends', { sessionId: stopAtTurnEnd });
    }
    for (const r of rearm) stopWhenTurnEnds(r.sid, Number.isFinite(r.since) ? r.since : Date.now());
    if (undelivered.length > 0) {
      log.session.info('completing task sessions: record kept, the stop is sent once its host is connected and what was done while this server was away is known', { sessionIds: undelivered.join(','), count: undelivered.length });
      // Those connected now, also one that came while this pass read (its connect's flush may have looked
      // before these markers landed), are flushed after the lock is released.
      void recheckUndeliveredHosts([...owedHosts]);
    }
    if (updated > 0) {
      log.session.info('completing task sessions', { sessionIds: sessionIds.join(','), count: updated });
      // Mark BEFORE signalling (see pidsToKill). Dynamic import avoids the
      // session-tracker ↔ claude-code-session cycle; it's module-cached.
      if (pidsToKill.length > 0) {
        try {
          const { sessionRunner } = await import('../providers/claude-code-session.js');
          for (const { sid } of pidsToKill) {
            sessionRunner.markExpectedTeardown(sid, 'task_completed');
          }
        } catch (err) {
          log.session.debug('markExpectedTeardown unavailable on task completion', {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      // The daemon that owns each CLI stops it; this server never signals a pid
      // it read from a record. It used to SIGINT each pid from the LOCAL machine,
      // remote hosts' pids included, and at startup this ran over every completed
      // task, so a server holding a copy of another server's database signalled
      // that server's live CLIs. See sessions/owner-stop.ts.
      if (pidsToKill.length > 0) {
        const { stopThroughOwner } = await import('./sessions/owner-stop.js');
        for (const target of pidsToKill) {
          void stopThroughOwner({ claudeSessionId: target.sid, host: target.host }, 'maintenance', 'task_completed')
            .then((outcome) => outcome === 'unreachable' || outcome === 'unknown' ? noteStopUndelivered(target.sid, outcome) : undefined)
            .catch(() => {});
        }
      }
      if (acpToStop.length > 0) void stopAcpWorkers(acpToStop);
      // Conditionally reap each session's persistent terminal (dtach): a session
      // still running a foreground build/test is kept; an idle shell is killed.
      // Best-effort, fire-and-forget — terminal feature may be disabled.
      import('../web/terminal/dtach-lifecycle.js')
        .then(({ conditionalReap }) =>
          Promise.all(toReap.map((r) => conditionalReap(r).catch(() => { /* per-session best-effort */ }))),
        )
        .catch(() => { /* terminal feature disabled */ });
    }
    return updated;
  });
}

/** Stop each ACP worker of a completed task: the live session in this server, else through its host's daemon. */
async function stopAcpWorkers(rows: Pick<SessionRecord, 'claudeSessionId' | 'host' | 'acpRuntimeId'>[]): Promise<void> {
  const { sessionRunner } = await import('../providers/claude-code-session.js');
  const { stopAcpThroughOwner } = await import('./sessions/owner-stop.js');
  for (const row of rows) {
    try {
      const live = sessionRunner.findAcpSession(row.claudeSessionId);
      if (live) await live.gracefulStop();
      else {
        const outcome = await stopAcpThroughOwner(row, 'task_completed');
        if (outcome === 'unreachable' || outcome === 'unknown') await noteStopUndelivered(row.claudeSessionId, outcome);
      }
    } catch (err) {
      log.session.warn('stopping an ACP worker on task completion failed', {
        sessionId: row.claudeSessionId, error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Remove session records by ID. Used by Session Reaper for cleanup.
 * Returns the number of records removed.
 * `reason` names the caller in the durable audit trail (inc-2026-08-10:
 * a vanished record could not be attributed because runtime logs had rotated).
 */
/** `keepSaved`: the sessions come back under the same ids (a re-import), so their saved messages stay. */
export async function deleteSessionRecords(ids: Set<string>, reason = 'unspecified', opts: { keepSaved?: boolean } = {}): Promise<number> {
  const writeCall = sessionWriteCall('tracker.delete-records');
  if (ids.size === 0) return 0;
  await ensureSessionInit();
  const removedIds: string[] = [];
  const removedSnapshots: {
    sessionId: string; taskId?: string; title?: string; host?: string;
    process_status?: string; startedAt?: string;
  }[] = [];
  const removed = await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) {
      throw new Error('deleteSessionRecords: SQLite handle is null');
    }
    let removed = 0;
    const lockWait = transactionWhenFree('tracker.delete-records', (handle) => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives it.
      removed = 0;
      removedIds.length = 0;
      removedSnapshots.length = 0;
      const sel = handle.prepare('SELECT * FROM sessions WHERE claude_session_id = ?');
      const del = handle.prepare('DELETE FROM sessions WHERE claude_session_id = ?');
      for (const id of ids) {
        const row = sel.get(id) as Record<string, any> | undefined;
        deleteSessionPrompts(handle, id);
        const res = del.run(id);
        noteSessionRowTouched(id);
        removed += res.changes;
        if (res.changes > 0) {
          removedIds.push(id);
          if (row) {
            const rec = decodeSessionRow(row);
            // A host's own row (it runs and judges the session): the host drops its row too (leader-drops.ts).
            if (judgedByHost(rec) && !rowOwnedHere(rec, thisHostKey())) noteLeaderDrop(handle, id, rec.host!);
            removedSnapshots.push({
              sessionId: id, taskId: rec.taskId, title: rec.title, host: rec.host,
              process_status: rec.process_status, startedAt: rec.startedAt,
            });
          }
        }
      }
    });
    if (lockWait instanceof Promise) await lockWait;
    // Its lines, asked for inside the write lock once the delete committed: an operation queued
    // behind it (a rename onto a freed id) has its line after these (session-audit.ts).
    if (removedSnapshots.length > 0) void auditSessionRecords(removedSnapshots.map(({ sessionId, ...record }) => ({ op: 'delete', sessionId, reason, record })));
    return removed;
  });
  if (removedIds.length > 0) {
    bus.emit(
      EventNames.SESSION_DELETED,
      { sessionIds: removedIds },
      ['*'],
      { source: 'session-tracker', urgency: 'normal' },
    );
  }
  const { removeCancelledSnapshots } = await import('./session-queue-store.js');
  await removeCancelledSnapshots(ids);
  // Their saved messages (Save for later) go with them on the leader, which keeps that store: no
  // words are left under an id no page opens. An id that only changed moved them first (moveSaved).
  if (removedIds.length > 0 && !opts.keepSaved && !isFollower()) await (await import('./sessions/saved-messages.js')).dropSavedOf(removedIds);
  return removed;
}

// ── A host's own rows, as its session channel sends them (session-channel/leader-side.ts) ──

/** One change of a host's own row: its patch, or its whole row (`born`, a rows frame). */
export interface HostRowChange {
  sid: string;
  /** The whole row: a host field it leaves out is cleared. */
  born?: boolean;
  patch: Readonly<Record<string, unknown>>;
  /** The record's place in the host's log: changes and renames apply in this order. */
  seq?: number;
  /** A born row's echo of its start's hand (handed-sessions.ts): the open hand it may take. */
  hand?: string;
  /** Fields the host's log cut on disk (fact-log.ts cutRowFields): the leader's own value of each stays. */
  keep?: readonly string[];
}

export interface HostRename { from: string; to: string; seq?: number }

export interface HostChannelBatch {
  hostId: string;
  rows: readonly HostRowChange[];
  renames: readonly HostRename[];
  /** The channel's new position: kept in the same transaction as the rows. */
  cursor: { logId: string; seq: number };
  /** Sessions the host dropped (its `drop` records): the leader's marks of them go (leader-drops.ts). */
  drops?: readonly string[];
  /** Sessions of the batch's other records: answered in `gone` when the leader deleted them. */
  check?: readonly string[];
  /**
   * The batch's turn ends that move a task's phase (session-channel/turn-ends.ts): each one of a
   * host-judged row of this host is marked in the same transaction, so a leader that stops before
   * its handlers acted sets the phase at its next boot.
   */
  turnEnds?: readonly HostTurnEnd[];
  /**
   * The batch's facts that say the host started or let go of held rows (session-channel/held-gone.ts):
   * their gone marks are written in the same transaction, so a restart after the commit keeps them.
   */
  heldGone?: readonly { sid: string; ids: readonly string[]; seq: number }[];
  /**
   * A rows frame: `rows` are every row the host owns now, as of record `at` of its log. A frame at
   * or below what is applied already is skipped whole; a row of that host it no longer names is
   * deleted only when the host names it in `gone`, else kept (session-channel/rows-snapshot.ts).
   * `keep`: starts in flight whose born row has not come yet, read in the transaction (a function:
   * a sliced end's later batch sees a start handed out after its first). Its records carry no seq.
   */
  snapshot?: {
    keep?: ReadonlySet<string> | (() => ReadonlySet<string>);
    at?: number;
    gone?: readonly string[];
    /** The rows the host named (a send in parts: every part's rows, `rows` empty); absent: `rows`' own. */
    named?: ReadonlySet<string>;
    /**
     * Stop once the transaction ran this long (ms) with unnamed rows left: the result says `more`
     * and gives the ids not looked at yet (`rest`); the position and the stale mark wait, and the
     * next batch, given those `ids`, goes on from there.
     */
    sliceMs?: number;
    /** Stop, as at `sliceMs`, once this many unnamed rows were settled in this batch. */
    maxRows?: number;
    /** The host's row ids an earlier batch of the same end left (its `rest`); absent: all of them, read now. */
    ids?: readonly string[];
  };
  /**
   * A part of a rows send (session-channel/channel.ts rows-part): its rows applied as a rows frame's,
   * as of record `at` of the cursor's log, and skipped whole when stale. The position is never
   * written (only the send's end moves it: a part that kept it would make a log the leader never
   * knew read known), and no row the part does not name is touched. `sliceMs`: stop taking rows
   * once the transaction ran this long; the result's `taken` says how many went.
   */
  part?: { at: number; sliceMs?: number };
}

/** What one batch did: the rows it wrote, those it left out, and where the stored position stood. */
export interface HostChannelBatchResult {
  written: string[];
  skipped: string[];
  gone: string[];
  /**
   * The stored position of the same log when the batch began: a record at or below it was applied
   * already (a link before this one took it), so it was skipped here and is not said again.
   */
  after: number;
  /** Sessions whose row the leader could not apply as sent (no base row, a refused write): worth the host's whole row. */
  resync: string[];
  /** Rows a snapshot no longer named and the host named gone, deleted here. */
  removed: string[];
  /** Rows a snapshot no longer named, kept and marked stopped (session-channel/rows-snapshot.ts). */
  orphaned?: string[];
  /** A rows frame older than what was applied already: nothing of it was applied. */
  stale?: boolean;
  /** Sessions whose hand-over to this host the rows ended (session-channel/handover-marks.ts). */
  handOversEnded?: string[];
  /**
   * Session ids the host named that are not its (handed-sessions.ts): a new session nobody handed
   * it, one handed to another host or for another task, a rename into another session's row.
   * Never applied.
   */
  refused?: string[];
  /** Rows the leader holds whose patch named another task: written with the leader's task kept. */
  taskKept?: string[];
  /** The renames this batch applied (a rename's `to` can be in `written` for another reason: its born row). */
  renamed?: Array<{ from: string; to: string }>;
  /** A part's batch cut by its `sliceMs`: the rows taken, in order (the rest go in the next batch). */
  taken?: number;
  /** A snapshot cut by its `sliceMs`: unnamed rows are left, the position is not written yet. */
  more?: boolean;
  /** With `more`: the host's row ids not looked at yet, for the next batch's `ids`. */
  rest?: string[];
  /** A snapshot: the unnamed rows this batch settled (marked stopped, deleted, or found at rest). */
  settled?: number;
}

/**
 * Apply one batch of a host's channel records: its row changes and renames in their log order and
 * the channel's new position, in ONE SQLite transaction, as the writer of the host's rows
 * (writingAsHost). A row this leader already holds keeps its leader fields (session-row-owner.ts
 * mergeHostFacts). A change that names another host, or a row that is not the host's, is skipped
 * and logged: a host writes only its own rows. After the commit, the status and content events a
 * normal write announces are emitted for the rows whose status or searchable text moved.
 */
/** Host rows whose cut spawn prompt was asked for again in this process (applyHostChannelBatch). */
const cutPromptResynced = new Set<string>();
/** Stored spawn prompts (session id and hash) found not cut in this process: their text is not read again. */
const spawnPromptNotCut = new Set<string>();

/** A row's in-place rewind cuts as one string: two rows hold the same cuts when these are equal. */
const rewindCutsOf = (row: SessionRecord): string => JSON.stringify((row.inPlaceRewinds ?? []).map((c) => [c.uuid, c.lastUuidAtCommit]));

/**
 * A host recorded an in-place rewind of a session it runs (its row's `inPlaceRewinds` changed): every
 * copy of the session's history this server holds still reads the turn that was taken back, so each
 * is dropped (session-history.ts invalidateSessionHistoryCaches). Here, on the host's own record,
 * so it holds whoever asked for the rewind and whether or not its answer reached this server
 * (sessions/session-rewind.ts). Never throws: a history cache is not the channel's to fail on.
 */
function dropHistoryOfRewound(row: SessionRecord): void {
  const sessionId = row.claudeSessionId;
  void import('./session-history.js')
    .then(({ invalidateSessionHistoryCaches }) => invalidateSessionHistoryCaches(sessionId, row.host || undefined))
    .catch((err: unknown) => {
      log.session.warn('host channel: the history kept of a rewound session was not dropped', { sessionId, error: err instanceof Error ? err.message : String(err) });
    });
  // His words of a rewind asked from here (rewind-words-owed.ts): that rewind's own cut says the host
  // carried it out, before its answer is here or with the answer lost.
  void import('./sessions/rewind-words-owed.js').then(({ settleRewoundWords }) => settleRewoundWords(row)).catch(() => {});
}

/**
 * Is the spawn prompt a row holds now one an older host's log cut (exactly FACT_INLINE_CAP UTF-16
 * units, fact-log.ts capRecord)? A payload's text says so itself. A stripped row has only its stub,
 * whose UTF-8 size bounds the text's length: `units <= bytes <= 3 * units`, so a stub outside
 * [cap, 3 * cap] bytes is no cut text and costs nothing; one inside is read once from the prompt
 * table, and a text found whole is remembered by its hash.
 */
function storedSpawnPromptCut(handle: Parameters<typeof readSessionPrompts>[0], sid: string, stored: StoredPromptState | undefined): boolean {
  const text = stored?.texts.appliedAppendSystemPrompt;
  if (text !== undefined) return text.length === FACT_INLINE_CAP;
  const ref = stored?.refs.appliedAppendSystemPrompt;
  if (!ref || ref.bytes < FACT_INLINE_CAP || ref.bytes > 3 * FACT_INLINE_CAP) return false;
  const key = `${sid}\u0000${ref.sha256 ?? ref.bytes}`;
  if (spawnPromptNotCut.has(key)) return false;
  const cut = readSessionPrompts(handle, sid).appliedAppendSystemPrompt?.length === FACT_INLINE_CAP;
  if (!cut) {
    if (spawnPromptNotCut.size >= 10_000) spawnPromptNotCut.clear();
    spawnPromptNotCut.add(key);
  }
  return cut;
}

export async function applyHostChannelBatch(batch: HostChannelBatch): Promise<HostChannelBatchResult> {
  const writeCall = sessionWriteCall('tracker.apply-host-channel-batch');
  await ensureSessionInit();
  const hostId = batch.hostId;
  const steps: Array<{ seq: number; i: number; row?: HostRowChange; rename?: HostRename }> = [
    ...batch.rows.map((row, i) => ({ seq: row.seq ?? 0, i, row })),
    ...batch.renames.map((rename, i) => ({ seq: rename.seq ?? 0, i: batch.rows.length + i, rename })),
  ].sort((a, b) => a.seq - b.seq || a.i - b.i);
  const written: string[] = [];
  const skipped: string[] = [];
  const resync = new Set<string>();
  const removed: string[] = [];
  const orphaned: string[] = [];
  // The prompts of orphaned rows: the host does not name the session, so nothing can answer them.
  const endedPrompts: { sid: string; taskId?: string; requestId: string }[] = [];
  const handOversEnded: string[] = [];
  const refused: string[] = [];
  /** Born rows refused as nobody's while this host's start for their task awaits its answer (startInFlightFor). */
  const refusedAwaitingAnswer: string[] = [];
  const taskKept: Array<{ sid: string; host: string; taskId: string }> = [];
  const renamed: Array<{ from: string; to: string }> = [];
  let stale = false;
  let after = 0;
  let taken = steps.length;
  let more = false;
  let rest: string[] | undefined;
  let settledRows = 0;
  // Deleted on the leader, its host not done yet: none of its rows comes back, none of its facts is said.
  const gone = new Set<string>();
  // Records left out for a reason no list above says (applied before, deleted here): said after the commit (dropped-records.ts).
  const dropped = new Map<string, string[]>();
  const drop = (reason: string, sid: string): void => { const l = dropped.get(reason); if (l) l.push(sid); else dropped.set(reason, [sid]); };
  const announce: Array<{ record: SessionRecord; status: boolean; content: boolean; cuts?: boolean }> = [];
  // Rows whose cut spawn prompt this batch asks for (cutPromptResynced), noted once it committed.
  const cutAsked = new Set<string>();
  await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) throw new Error('applyHostChannelBatch: SQLite handle is null');
    const lockWait = transactionWhenFree('tracker.apply-host-channel-batch', (handle) => writingAsHost(() => {
      // A section may run again (the session writer's conflict): nothing of a pass before outlives it.
      for (const list of [written, skipped, removed, orphaned, endedPrompts, handOversEnded, refused, refusedAwaitingAnswer, taskKept, renamed, announce] as unknown[][]) list.length = 0;
      resync.clear();
      gone.clear();
      dropped.clear();
      cutAsked.clear();
      stale = false;
      after = 0;
      taken = steps.length;
      more = false;
      rest = undefined;
      settledRows = 0;
      const sel = prepared(handle, 'SELECT * FROM sessions WHERE claude_session_id = ?');
      const read = (id: string, out?: { stored?: StoredPromptState }): SessionRecord | null => {
        const raw = sel.get(id) as Record<string, any> | undefined;
        return raw ? decodeSessionRow(raw, out) : null;
      };
      // Exactly once across links: the position is read in the transaction that moves it, so a
      // record an earlier link of this host applied (its apply still waited for the lock when the
      // link dropped, and the next link resumed below it) is never applied, or said, twice.
      const stored = readChannelCursor(handle, hostId);
      after = stored && stored.logId === batch.cursor.logId ? stored.seq : 0;
      // A rows frame (or part) of a link a newer one replaced: its rows are older than what is applied.
      const frameAt = batch.part ? batch.part.at : batch.snapshot ? batch.snapshot.at ?? batch.cursor.seq : null;
      if (frameAt !== null && snapshotIsStale(hostId, batch.cursor.logId, frameAt, stored)) { stale = true; return; }
      const startedAt = performance.now();
      const sliceOver = (ms: number | undefined): boolean => ms !== undefined && performance.now() - startedAt >= ms;
      for (const sid of new Set([...batch.rows.map((r) => r.sid), ...batch.renames.map((r) => r.to), ...(batch.check ?? [])])) {
        if (leaderDroppedIn(handle, sid)) gone.add(sid);
      }
      for (let n = 0; n < steps.length; n++) {
        // A part's slice is spent: the rest go in the caller's next batch (one row at least each).
        if (n > 0 && sliceOver(batch.part?.sliceMs)) { taken = n; break; }
        const step = steps[n];
        if (step.seq > 0 && step.seq <= after) { drop('applied_before', step.row?.sid ?? step.rename!.to); continue; }
        if (step.rename) {
          const { from, to } = step.rename;
          if (gone.has(to)) { drop('leader_deleted', to); continue; }
          const old = read(from);
          if (!old || !hostOwns(old.host, hostId) || !judgedByHost(old)) {
            skipped.push(from);
            // The host has `to` now: its whole row repairs what the rename could not, when it was handed `to`.
            if (!old && handedTo(handle, hostId, to)) resync.add(to);
            continue;
          }
          // Into a row that is not this host's, or an id handed to another host: refused, both rows stay.
          const into = read(to);
          if (into ? !hostOwns(into.host, hostId) || !judgedByHost(into) : !mayRenameInto(handle, hostId, to)) { refused.push(to); continue; }
          const historyBefore = storedHistoryFields(handle, from);
          // The new id takes the old row's prompts, before the old row and its prompts go.
          if (!into) writeSessionRowSqlite(handle, { ...old, claudeSessionId: to }, {}, { before: historyBefore!, from });
          deleteSessionRowSqlite(handle, from);
          written.push(to);
          renamed.push({ from, to });
          continue;
        }
        const change = step.row!;
        if (gone.has(change.sid)) { drop('leader_deleted', change.sid); continue; }
        const readBefore: { stored?: StoredPromptState } = {};
        const before = read(change.sid, readBefore);
        // A row of this host's machine under another of its names is its own too (handed-sessions.ts hostOwns).
        if (before && (!hostOwns(before.host, hostId) || !judgedByHost(before))) { skipped.push(change.sid); continue; }
        // A patch of a row the leader lacks: its whole row is asked for only when it was handed this
        // host (a refused session's patches are not asked about again and again).
        if (!before && !change.born) { skipped.push(change.sid); if (handedTo(handle, hostId, change.sid)) resync.add(change.sid); continue; }
        const next = mergeHostFacts(before, change.patch, change.born === true, change.keep);
        next.claudeSessionId = change.sid;
        // A boundary the host read: the leader's own told state of the row follows it (told-copies.ts).
        if (before) leaderToldAtBoundary(before, next);
        if (!hostOwns(next.host, hostId) || !judgedByHost(next)) { skipped.push(change.sid); continue; }
        // The task a session is for is set at its birth here and never moved by its host.
        if (before && (next.taskId ?? '') !== (before.taskId ?? '')) { next.taskId = before.taskId; taskKept.push({ sid: change.sid, host: before.host!, taskId: before.taskId ?? '' }); }
        // A session the leader has no row of: only one it handed this host, for that task (handed-sessions.ts).
        const hand = before ? null : handForNewSession(handle, hostId, change.sid, { echo: change.hand, taskId: next.taskId ?? '' });
        if (hand && 'refused' in hand) {
          refused.push(change.sid);
          if (hand.refused === 'none' && startInFlightFor(handle, hostId, next.taskId ?? '')) refusedAwaitingAnswer.push(change.sid);
          continue;
        }
        try {
          // The prompts the host's change names (set, or cleared: null, or left out of a whole row).
          writeSessionRowSqlite(handle, next, promptChangesOf(change.patch, { whole: change.born === true, keep: change.keep }), { stored: readBefore.stored });
        } catch (err) {
          // One row the store refuses (its history guard) never wedges the channel behind it.
          log.session.warn('host channel: a row change was refused', { hostId, sessionId: change.sid, error: err instanceof Error ? err.message : String(err) });
          skipped.push(change.sid);
          if (!change.born) resync.add(change.sid);
          continue;
        }
        written.push(change.sid);
        // A field an older host's log cut (session-channel/fact-log.ts), the spawn prompt above all: its whole row is asked for once.
        // The spawn prompt after this change: the patch's, else the row's as stored (`next` is a stub
        // record unless the patch names the text).
        const named = 'appliedAppendSystemPrompt' in change.patch || change.born;
        const cut = named ? next.appliedAppendSystemPrompt?.length === FACT_INLINE_CAP : storedSpawnPromptCut(handle, change.sid, readBefore.stored);
        if ((change.keep?.length || cut) && !cutPromptResynced.has(change.sid)) {
          cutAsked.add(change.sid);
          resync.add(change.sid);
        }
        // The host wrote its row of a session this leader handed it: the hand-over's answer, on disk
        // with the row (a lost answer, a leader that stopped before it, change nothing of it).
        if (clearHandOverMarkIn(handle, change.sid, hostId)) handOversEnded.push(change.sid);
        if (hand) useHand(handle, hand.hand);
        if (change.born) settleHandsOf(handle, hostId, change.sid);
        announce.push({
        record: next,
        status: !before || !statusProjectionEquals(canonicalStatusProjection(before), canonicalStatusProjection(next))
          || normalizedStatusRevision(before) !== normalizedStatusRevision(next),
        content: !before || searchContentProjection(before) !== searchContentProjection(next),
        // The host rewound it in place: the history this server holds of it reads the cut turn (below).
        cuts: !!before && rewindCutsOf(before) !== rewindCutsOf(next),
      });
      }
      if (batch.snapshot) {
        // The host's rows here it no longer names: deleted only on the host's word (rows-snapshot.ts).
        const named = batch.snapshot.named ?? new Set(batch.rows.map((r) => r.sid));
        // Read here, in the transaction that settles: a start handed out a moment ago is kept.
        const keep = typeof batch.snapshot.keep === 'function' ? batch.snapshot.keep() : batch.snapshot.keep;
        const goneOnes = new Set(batch.snapshot.gone ?? []);
        const logKnown = !!stored && stored.logId === batch.cursor.logId;
        const at = new Date().toISOString();
        // Only the rows the host judges (judgedByHost), found in SQL: a host's legacy rows the leader
        // judges are most of its rows (5,010 of a host's rows, 824 its own, 2026-12-11), and reading
        // each whole only to drop it was 4,186 row reads (about 19 MB of row text) per frame, and a
        // frame comes at every wake of the leader (tests/core/session-channel/rows-frame-reads.test.ts).
        // One row at a time, so a sliced end stops between two; the ids are read once, by its first
        // batch, and each later one goes on from where the one before stopped (`rest`).
        const ids = batch.snapshot.ids ?? ownSessionIdsInStore(hostId, handle);
        let settled = 0;
        for (let i = 0; i < ids.length; i++) {
          const id = ids[i];
          if (named.has(id) || keep?.has(id) || leaderDroppedIn(handle, id)) continue;
          // One row at least a batch, so a slice spent before its first row still moves on.
          if (settled > 0 && (sliceOver(batch.snapshot.sliceMs) || settled >= (batch.snapshot.maxRows ?? Infinity))) { more = true; rest = ids.slice(i); break; }
          settled++;
          const row = read(id);
          // Still this host's: the ids were read by the first slice, and a row resumed on another
          // host since (its row moved there) is that host's to settle (review round 2, N1).
          if (!row || !hostOwns(row.host, hostId) || !judgedByHost(row)) continue;
          const plan = planSnapshot({ unnamed: [row], gone: goneOnes, logKnown });
          if (plan.remove.length) { deleteSessionRowSqlite(handle, id); removed.push(id); continue; }
          if (!plan.orphan.length) continue;
          const next = orphanedRow(row, at);
          writeSessionRowSqlite(handle, next, {});
          if (row.pendingPermission) endedPrompts.push({ sid: id, taskId: row.taskId, requestId: row.pendingPermission.requestId });
          orphaned.push(id);
          announce.push({ record: next, status: true, content: false });
        }
        settledRows = settled;
      }
      if (batch.drops?.length) clearLeaderDrops(handle, hostId, batch.drops);
      if (batch.turnEnds?.length) {
        const at = Date.now();
        for (const te of batch.turnEnds) {
          if (te.seq <= after || gone.has(te.sid)) continue;
          const row = read(te.sid);
          if (row && hostOwns(row.host, hostId) && judgedByHost(row)) noteTurnEndIn(handle, hostId, te.sid, te.edge, at);
        }
      }
      if (batch.heldGone?.length) {
        const at = Date.now();
        for (const g of batch.heldGone) {
          if (g.seq <= after || gone.has(g.sid)) continue;
          const row = read(g.sid);
          if (row && hostOwns(row.host, hostId) && judgedByHost(row)) noteHeldGoneIn(handle, g.sid, g.ids, at);
        }
      }
      // Never back: a batch an earlier link already passed keeps the position where it is. A part,
      // or an end with rows left to settle, keeps none.
      if (!batch.part && !more && !(stored && stored.logId === batch.cursor.logId && stored.seq > batch.cursor.seq)) writeChannelCursor(handle, hostId, batch.cursor);
    }));
    if (lockWait instanceof Promise) await lockWait;
    for (const sid of cutAsked) cutPromptResynced.add(sid);
    if (batch.snapshot && !stale && !more) noteSnapshotApplied(hostId, batch.cursor.logId, batch.snapshot.at ?? batch.cursor.seq);
  });
  for (const ended of endedPrompts) expirePermissionNotificationOnDeath(ended.sid, ended.taskId, ended.requestId);
  if (stale) log.session.info('host channel: a rows frame older than what is applied was skipped', { hostId, at: batch.snapshot?.at });
  for (const [reason, sids] of dropped) noteDroppedRecords({ where: 'leader-batch', reason, hostId, sids, level: 'info', extra: { position: after } });
  if (orphaned.length > 0) log.session.warn('host channel: rows the host does not name were kept and marked stopped', { hostId, sessionIds: orphaned.slice(0, 20), count: orphaned.length });
  if (skipped.length > 0) log.session.warn('host channel: changes skipped (not this host\'s rows)', { hostId, sessionIds: skipped.slice(0, 20), count: skipped.length });
  // Refused all the same; one that may be its start's own row, still unanswered, is counted only if no answer names it.
  const counted = refused.filter((sid) => !refusedAwaitingAnswer.includes(sid));
  if (counted.length > 0) noteRefusedSessions(hostId, counted, 'row');
  if (refusedAwaitingAnswer.length > 0) holdRefusedSessions(hostId, refusedAwaitingAnswer);
  // Most likely a change it missed (a task deleted or merged away while it was gone): it is told again, and counted only if it took it before.
  if (taskKept.length > 0) hostNamedOtherTask(hostId, taskKept);
  // After the commit: one announcement that throws never stops the others, nor the channel.
  for (const a of announce) {
    try {
      if (a.status) emitSessionStatusChanged(a.record, {}, ['*'], { source: 'host-channel' });
      if (a.content) bus.emit(EventNames.SESSION_CONTENT_UPDATED, { sessionId: a.record.claudeSessionId }, ['*'], { source: 'host-channel' });
      if (a.cuts) dropHistoryOfRewound(a.record);
    } catch (err) {
      log.session.warn('host channel: announcing a row failed', { hostId, sessionId: a.record.claudeSessionId, error: err instanceof Error ? err.message : String(err) });
    }
  }
  if (removed.length > 0) {
    log.session.warn('host channel: rows the host no longer has were removed', { hostId, sessionIds: removed.slice(0, 20), count: removed.length });
    try { bus.emit(EventNames.SESSION_DELETED, { sessionIds: removed }, ['*'], { source: 'host-channel', urgency: 'normal' }); } catch { /* announced best-effort */ }
  }
  return { written, skipped, gone: [...gone], after, resync: [...resync], removed, orphaned, ...(handOversEnded.length ? { handOversEnded } : {}), ...(stale ? { stale } : {}), ...(refused.length ? { refused } : {}), ...(taskKept.length ? { taskKept: taskKept.map((r) => r.sid) } : {}), renamed, ...(batch.part ? { taken: stale ? 0 : taken } : {}), ...(more ? { more, rest } : {}), ...(batch.snapshot && !stale ? { settled: settledRows } : {}) };
}

export { loadChannelCursor } from './session-db.js';

/**
 * A row this leader made for a start before the runner handed it to `host`, whose own service
 * runs and judges it (a task start seeds its row under the id it answers with): marked the host's
 * now, so the channel's `born` row of that session fills it in (applyHostChannelBatch takes only a
 * host's rows) and keeps the leader's own fields. A row under another name of the same machine
 * (revoked-hosts.ts oneDaemonNow: an ssh row of a box whose one service goes by its host-network
 * name) is moved to `host`, the name that service knows itself by: it claims only a row of its own
 * name (session-db.ts claimable). False: no such seed (nothing to do).
 */
export async function handSeedToHost(sid: string, host: string): Promise<boolean> {
  const rec = await getSessionByClaudeId(sid);
  if (!rec || !rec.host || judgedByHost(rec) || !oneDaemonNow(rec.host, host)) return false;
  await updateSessionRecord(sid, rec.host === host ? { judge: 'host' } : { judge: 'host', host });
  return true;
}

/**
 * The start handSeedToHost prepared did not go: the seed is the leader's again (its failure is
 * written on it). `from`: the name it had before the hand-over moved it to `host` (another name of
 * the same machine): it goes back to that name.
 */
export async function takeSeedBack(sid: string, host: string, from?: string): Promise<void> {
  const rec = await getSessionByClaudeId(sid);
  if (!rec || rec.host !== host || !judgedByHost(rec)) return;
  await writingAsHost(() => updateSessionRecord(sid, from && from !== host ? { judge: undefined, host: from } : { judge: undefined }));
}

export async function sweepOrphanedCancelledSnapshots(): Promise<void> {
  const writeCall = sessionWriteCall('tracker.sweep-orphaned-cancelled-snapshots');
  const { readQueueFileFresh, removeCancelledSnapshots } = await import('./session-queue-store.js');
  const ids = Object.keys((await readQueueFileFresh()).cancelled ?? {});
  if (!ids.length) return;
  await ensureSessionInit();
  await withWriteLock(writeCall, async () => {
    const db = getDb();
    if (!db) throw new Error('Cancellation snapshot cleanup requires the session database');
    const query = db.prepare('SELECT claude_session_id FROM sessions WHERE claude_session_id = ?');
    const orphaned = new Set(ids.filter(id => !query.get(id)));
    await removeCancelledSnapshots(orphaned);
  });
}

/**
 * Get session summaries from markdown files in the sessions directory.
 */
export async function getSessionSummaries(limit = 10): Promise<SessionSummary[]> {
  // The cloud companion reads its copy of the Mac's memory dir (stage 4d), never its own disk.
  const companion = await import('./companion-memory-files.js');
  const state = companion.companionMemoryFiles();
  if (state === 'needs-mac') throw new NeedsLeaderError('kind_not_copied');
  if (state === 'copy') {
    return companion.copySessionSummaryFiles(limit)
      .map((f) => parseSessionMarkdown(f.content, f.file))
      .filter((s): s is SessionSummary => s !== null);
  }
  let files: string[];
  try {
    files = await fs.readdir(SESSIONS_DIR);
  } catch {
    return [];
  }

  const mdFiles = files
    .filter((f) => f.endsWith('.md'))
    .sort()
    .reverse()
    .slice(0, limit);

  const summaries: SessionSummary[] = [];
  for (const file of mdFiles) {
    try {
      const content = await fs.readFile(path.join(SESSIONS_DIR, file), 'utf-8');
      const parsed = parseSessionMarkdown(content, file);
      if (parsed) summaries.push(parsed);
    } catch {
      // Skip unreadable files
    }
  }

  return summaries;
}

/**
 * Get recent tracked sessions, sorted by last active time.
 *
 * Lane-bound sessions (records with `lane` set) are EXCLUDED by default — they
 * back a persistent UI conversation surface, not a listed session. Pass
 * `{ includeLanes: true }` when a caller legitimately needs them (e.g. lane
 * bookkeeping). The filter runs before the limit so excluded lanes don't eat
 * slots in the returned window.
 */
export async function getRecentSessions(
  limit = 10,
  opts?: { includeLanes?: boolean },
): Promise<SessionRecord[]> {
  const view = await readStoreView();
  return view
    .filter((s) => (opts?.includeLanes ? true : !isLaneSession(s)))
    .sort((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt))
    .slice(0, limit)
    .map(cloneSession);
}

/**
 * Parse a session summary markdown file into a SessionSummary object.
 */
function parseSessionMarkdown(content: string, filename: string): SessionSummary | null {
  const lines = content.split('\n');
  const titleLine = lines.find((l) => l.startsWith('# Session:'));
  const dateLine = lines.find((l) => l.startsWith('Date:'));
  const projectLine = lines.find((l) => l.startsWith('Project:'));
  const statusLine = lines.find((l) => l.startsWith('Status:'));

  // Extract summary section
  const summaryIdx = lines.findIndex((l) => l.trim() === '## Summary');
  let summary = '';
  if (summaryIdx !== -1) {
    const nextSectionIdx = lines.findIndex(
      (l, i) => i > summaryIdx && l.startsWith('## '),
    );
    const end = nextSectionIdx === -1 ? lines.length : nextSectionIdx;
    summary = lines
      .slice(summaryIdx + 1, end)
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ');
  }

  const slug = filename.replace(/\.md$/, '');

  return {
    id: slug,
    project: projectLine?.replace('Project:', '').trim() ?? 'unknown',
    slug,
    summary: summary || titleLine?.replace('# Session:', '').trim() || slug,
    status: statusLine?.replace('Status:', '').trim() ?? 'completed',
    date: dateLine?.replace('Date:', '').trim() ?? '',
    task_ids: [],
  };
}
