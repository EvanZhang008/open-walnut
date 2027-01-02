import { keepMasked, maskedPreview, type MaskedStore } from './credential-originals.js';
import { sealedList } from '../lib/frozen-list.js';
import fsSync from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { hasUnstoredRows, unstoredGeneration, unstoredTasks } from './unstored-rows.js';
import { cloneOf, freezeCachedTask, storedFingerprint, pluginTaskCopy, noteFrozenWriteError, sameShallow, STORE_FREEZE_ENABLED, type FrozenTask, type RowFingerprint } from './task-cache-rows.js';
import { boundRow, frozenReseedTasks, INSERT_COLS, judgeUnchanged, noIdChange, patchShadow, preservesShadowOrder, readDataVersion, rowFingerprint, sameFingerprint, sameIdsAs, shadowFromStoredRows, storedRowFingerprint, type PendingRowShadow, type RowShadow } from './task-row-shadow.js';
import { BOOT_DECODE_SLICE_MS, BOOT_LOAD_DEADLINE_MS, CHANGE_LOG_MARK_SQL, changeLogMarkOf, decodeTaskRows, decodeTaskRowsInSlices, fingerprintDigest, yieldLoopTurn, readTaskDigestsOffThread, readTaskRowsOffThread, REGISTRY_SQL, type ChangeLogMark, type DecodedTaskRows, type RegistryRows } from './task-store-load.js';
import { INBOX_PROJECT, isInboxProject, projectOrInbox, sameProject } from './inbox-project.js';
import { migrateInboxProject } from './inbox-migration.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import { getDb as getSessionDb } from './session-db.js';
import { taskSideOnLeader } from './sessions/judge-of.js';
import { TASK_SESSION_ROW_SQL, TaskSessionTakenError } from './sessions/one-session-per-task.js';
import { CLOUD_MODE, TASKS_FILE } from '../constants.js';
import { withFileLock } from '../utils/file-lock.js';
import { noteStoreWorkStart } from '../lib/store-open-failures.js';
import { log } from '../logging/index.js';
import { generateId, isLegacyInboxGroup, isRetiredQuickStartGroup } from '../utils/format.js';
import { ambiguousIdMessage, matchIdRef, missingIdMessage } from '../lib/id-ref.js';
import { pinFollowers } from './pin-family.js';
import { experimentCache } from './experimental-cache.js';
import { dependsOnThrough } from '../lib/dependency-loop.js';
import { initDirectories } from './init.js';
import { getConfig, updateConfig } from './config-manager.js';
import { bus, EventNames } from './event-bus.js';
import { appendNoteEntry, appendToSections, datedEntry, linesLeftOut, replaceKeepingEntries, splitNote } from './note-sections.js';
import { textMoved, type TextMovedError } from './text-version.js';
import { VALID_PRIORITIES as VALID_PRIORITIES_ARRAY, READ_MARKER_KEYS, PIN_TIER_POLICY, RETIRED_PIN_TIERS, migrateFocusTier, defaultWaitUntil, keepPluginRunMarker, withPluginRunMarker, PLUGIN_RUN_TAG, type Task, type TaskStore, type TaskStatus, type TaskPhase, type TaskPriority, type TaskSource, type DashboardData, type ProjectRecord, type TaskGroupRecord, type CustomTierRecord, type SyncHold, type TaskRawPatch, TASK_TEXT_FIELDS } from './types.js';
import { applyPhase, deriveStatusFromPhase, phaseFromStatus, VALID_PHASES, TERMINAL_PHASES, HELD_PHASES, withCompletion, phaseWriteFields } from './phase.js';
import { isMainAgentTask } from './org/main-stays-active.js';
import { reportAfterReopen } from './org/ask-taken-report.js';
import { parkOnUserAsk, writerOf } from './user-ask-park.js';
import { requeueTaskSearch } from './search/task-requeue.js';
import { reportWithOwnMove, type MovingReport, type StatusReport } from './user-status.js';
import { withWrittenTimes } from './report-written.js';
import { tasksByIdOf } from './tasks-by-id.js';
import { holdMoved } from './private-tasks/agents-kept.js';
import { applyDirector, directorRefusal, type DirectorInput } from './task-director.js';
import { returningWaitUntil } from './task-wait-resume.js';
import { TaskSyncError, TASK_SYNC_PUSH_FAILED_LOG, taskSyncPushRecoveryKey } from './task-sync-error.js';
import { TEST_RUN_OWNER, TEST_RUN_PROJECT_KEY, ambientTestRun, isTestRunProject, isTestRunTask, testRunProjectMetadata, unmarkForTestViewer } from './test-run.js';
import {
  COMPLETION_TO_PHASES,
  sortTasksForQuery,
  computeBlockedIds,
  focusTierMatches,
  matchesTaskQuery,
  normalizeTaskQuery,
  type NormalizedTaskQuery,
  type TaskQuery,
  type TaskQueryContext,
  type TaskQuerySort,
} from './task-query.js';
import { registry } from './integration-registry.js';
import { _resetRowRepairsForTesting, dbGeneration, getDb, CHANGE_LOG_TRIGGERS_SQL, changeLogTriggersOf, taskChangeLogEnabled, inCopyApply, repairOwedRows, rowRepairsLeft, openOffLoop, openOffLoopArmed, truncateWalBeforeOpen, rowToTask, taskToFullRow, taskToRow, TASK_COLUMNS, transaction as dbTransaction, TASK_DB_PATH } from './task-db.js';
import { inServerProcess } from '../lib/server-process.js';
import { readOffThread } from '../lib/sqlite-read-worker.js';
import { rowChanges, setClauseOf } from '../lib/sqlite-row-pad.js';
import { runMigrationIfNeeded } from './task-db-migration.js';
import { runSessionMigrationIfNeeded } from './session-db-migration.js';
import { areaMarked, assertTaskHistoryRowReadable, assertTaskHistoryWrite, sessionDbHandle, taskHistoryWriteNeedsCheck } from './router/history-write.js';
import { OrgError } from './org/org-store.js';
import { isFollower, isHostReplica, placement } from './server-role.js';
import { dropsTurnEnd, stampedFieldTimes as stampFieldTimesPure, type FieldStamp } from './task-field-times.js';

/**
 * Per-field change times are the leader's own record (task-field-times.ts). A follower
 * (a host replica or the companion) keeps the leader's rows as they came: stamping its
 * own times there would make the copy differ from the Mac's rows byte for byte.
 */
function stampedFieldTimes(...args: Parameters<typeof stampFieldTimesPure>): ReturnType<typeof stampFieldTimesPure> {
  return isFollower() ? null : stampFieldTimesPure(...args);
}
import { migrateProjectMemoryDirs } from './memory-dir-migration.js';
import { folderProjectFor, trimDir } from './sessions/folder-project.js';
import { isAwaitingTurnEnd } from './sessions/self-complete-stop.js';
import { getExtIndexSpec } from './ext-index-registry.js';
import { isDerivedTag, namesDerivedTag, normalizeTags } from './tag-model.js';
import { linkTargetOfTag, newLinkTags, relabelLinkTags, mergeLinkNames, MAX_AUTO_LINKS } from './link-tags.js';
import { forgetLinks, keepEnds, recordLinks, type LinkRecord } from './link-record.js';
import { recordRemoteLink, findLiveClaimants, getRemoteLink, isRemoteIdBlocked } from './task-remote-links.js';
import { decideBirth, notSaidHold } from './private-tasks/birth.js';
import { holdWhenProjectLocal, ownHold, projectOwnsHold, projectOwnsTaskHold, PARENT_KEPT_LOCAL_REASON, PARENT_MADE_LOCAL_REASON } from './private-tasks/hold-owner.js';
import { syncRulesFor } from './private-tasks/provider-rules.js';
import { isPrivateTaskBlocked } from './private-tasks/sync-guard.js';
import { isPermitRefusal, leaderPermitActive } from './leader/switch/doors.js';
import { endedForDelete, sessionsForDelete } from './leader/delete-check.js';
import { codedRefusalOf } from '../lib/coded-refusal.js';
import { holdDurablyUntilDoorsOpen, KEEP_RETRY_MS, registerDeferredReplay } from './deferred-door-work.js';
import type { IntegrationSync, RegisteredPlugin } from './integration-types.js';
import { privacyJudgeAvailable, startSyncGate } from './private-tasks/sync-gate.js';
import { MERGE_EVENT_SOURCE } from './task-deleted-id.js';
import { checkLaunchDefaultsPatch, checkLaunchDefaultsShape } from './sessions/project-launch-defaults.js';
import { checkClaudePluginsOffPatch } from './sessions/claude-plugins-off.js';
import { pointTaskAtSession } from './sessions/task-session-link.js';
import { rowsToReappend } from './replication/task-replica-order.js';
import { copyCallerCounter, registerMemoryHolder, sampledStringChars } from './observability/memory-ledger.js';
import type { TaskMergedInto } from './event-types.js';
import {
  clearProjectTombstone,
  recordProjectTombstone,
  resolveProjectWrite,
  type ProjectWriteResolution,
} from './project-tombstones.js';
import { inFlightSettled, trackInFlight } from '../utils/in-flight.js';
import { keepStoreWork } from '../lib/kept-work.js';
import { normalizeHost } from './transfer/planner.js';
import type { FolderPlace } from './sessions/folder-record.js';

/** This machine's stable id (machine-id.ts), once read: stamped on a place this machine writes as its own. */
let placeMachine: string | undefined;
let placeMachineRead: Promise<void> | null = null;
/** Read this machine's id once, before a write that may record a place on it (placeOf stays sync). */
function placeMachineReady(): Promise<void> {
  placeMachineRead ??= import('./machine-id.js').then((m) => m.readMachineId()).then((id) => { placeMachine = id; }, () => { /* none: places go unstamped */ });
  return placeMachineRead;
}

/**
 * A recorded folder place as stored: its host by the one name each machine has (Task.cwd_place),
 * and for this machine's own (`__local__`) the machine that wrote it, so a leader switch an older
 * Walnut made (which never moves the hosts: leader/switch/task-hosts.ts) cannot pair the folder
 * with the new leader's machine (folder-record.ts recordedFolderHost).
 */
function placeOf(p: FolderPlace): FolderPlace {
  const host = normalizeHost(p.host);
  return { host, cwd: p.cwd, ...(host === '__local__' && placeMachine ? { machine: placeMachine } : {}) };
}

// CJK detection regex — used only for log enrichment so that "plugin not loaded"
// warnings flag the cases that an external sync plugin's validateContent would
// have rejected.
const CJK_DETECT_REGEX = /[一-鿿㐀-䶿぀-ヿ]/;

/** A sync plugin's validateContent rejected a write. Typed (vs a bare Error) so
 *  AI writers can tell "the content broke a plugin rule — regenerate with the
 *  rule as feedback" apart from real failures. `.message` is the plugin's own
 *  human-readable reason, suitable to feed back to a model verbatim. */
export class ContentValidationError extends Error {
  /** The caller's to fix: every door answers it under this code, never as a 500 (lib/coded-refusal.ts). */
  public readonly status = 422;
  public readonly code = 'content_rule';
  constructor(message: string, public field: string) {
    super(message);
    this.name = 'ContentValidationError';
  }
}

/** The plugin's stated content rule for a field — what an AI generator should
 *  know BEFORE generating (vs validatePluginContent, which judges a candidate
 *  after). Returns null when the task's plugin has no rule for the field. */
export function pluginContentRequirement(task: ContentRuleTask, field: string): string | null {
  return registry.get(contentRuleSource(task))?.sync.contentRequirement?.(field) ?? null;
}

/**
 * The rule a task's note must meet where it goes, or would go once sent: a task kept local in a
 * synced project may be given the wording its service takes before anyone is asked to send it.
 */
export function noteContentRule(task: ContentRuleTask): string | null {
  const target = task.source === 'local' ? task.sync_hold?.target : undefined;
  return registry.get(target ?? contentRuleSource(task))?.sync.contentRequirement?.('note') ?? null;
}

/** What the content rules read of a task: its source and, while held, its hold. */
type ContentRuleTask = { source: string; id?: string; sync_hold?: Pick<SyncHold, 'state' | 'target'> | null };

/**
 * The service whose content rule a task's text must meet: its own source, or, while the
 * private-task gate still judges a task born local in a synced project (hold `checking`), the
 * service the gate releases it to. Judging such a task by `local` let text the service refuses
 * in at create and on every edit; the release then pushed it and the tracker refused the create
 * on every sync tick (2026-11-26: a Chinese description, 44 background errors in 9 hours). A
 * task kept local on purpose (private, chosen, unjudged) goes nowhere until a person sends it,
 * and releaseSyncHold checks it then.
 */
export function contentRuleSource(task: ContentRuleTask): string {
  const hold = task.sync_hold;
  if (task.source === 'local' && hold?.state === 'checking' && hold.target && hold.target !== 'local') return hold.target;
  return task.source;
}

/** The first field of `task` the plugin of `source` refuses, with its reason; null when all pass. */
export function pluginContentRefusal(
  source: string,
  task: Pick<Task, 'title' | 'description' | 'note' | 'summary'> & { id?: string },
): { field: string; error: string } | null {
  // The whole task, as every write path hands it, with the service it goes to as its source.
  const asSent = { ...task, source };
  for (const field of TASK_TEXT_FIELDS) {
    const value = task[field];
    if (!value) continue;
    const error = validatePluginContent(asSent, field, value);
    if (error) return { field, error };
  }
  return null;
}

/** Non-throwing plugin content check — returns the plugin's human-readable
 *  rejection reason, or null when the content is acceptable (or no plugin /
 *  no validator). Exported so AI writers (session-auto-title) can check a
 *  candidate value BEFORE writing and regenerate, instead of learning about
 *  the rule from a thrown write. */
export function validatePluginContent(task: ContentRuleTask, field: string, value: string): string | null {
  const source = contentRuleSource(task);
  const plugin = registry.get(source);
  if (!plugin) {
    // Loophole detector: plugin failed to load → silent-pass means content guards
    // are fully bypassed. Surface CJK content explicitly so we can trace any new
    // Chinese-into-external-system regression back to a concrete write site.
    const hasCJK = typeof value === 'string' && CJK_DETECT_REGEX.test(value);
    log.task.warn('content validation skipped: plugin not loaded', {
      source,
      field,
      taskId: (task as Task).id,
      hasCJK,
      preview: typeof value === 'string' ? value.slice(0, 200) : undefined,
      stack: hasCJK ? new Error().stack : undefined,
    });
    return null;
  }
  if (!plugin.sync.validateContent) return null;
  return plugin.sync.validateContent(task as Task, field, value) ?? null;
}

/** Ask the task's plugin to validate content before writing. Throws on rejection. */
export function runPluginContentValidation(task: ContentRuleTask, field: string, value: string): void {
  const error = validatePluginContent(task, field, value);
  if (error) {
    log.task.info('content validation rejected', { source: task.source, field, taskId: (task as Task).id, error });
    throw new ContentValidationError(error, field);
  }
}

/**
 * The retired sentinel-task shape. `.metadata_project` / `.metadata_category`
 * tasks used to carry per-group settings; those now live in the `task_projects`
 * registry row's `metadata` blob and the v5 migration deleted the task rows.
 *
 * Matched by PREFIX (not exact title) because the whole `.metadata*` namespace is
 * retired — readers across the codebase already filter on
 * `title.startsWith('.metadata')`, so anything in that namespace would be an
 * invisible phantom row.
 */
export function isRetiredSentinelTitle(title: string | undefined | null): boolean {
  return (title ?? '').trim().startsWith('.metadata');
}

let initialized = false;

// ── Whole-store read cache ────────────────────────────────────────────────
// readStore() runs `SELECT * FROM tasks` + rows.map(rowToTask) over the WHOLE
// table (3000+ rows, each with JSON columns parsed per row) on EVERY call. It
// is the second hot whole-store scan behind the simultaneous-15s-timeout root
// cause: /api/tasks runs it once, then enrichTasksWithSessionStatus runs a
// sessions scan too, and it re-runs uncached on every concurrent request. The
// single scan is ~50-84ms but the REPETITION under load is the bug.
//
// Fix: cache the mapped store and serve it until the next write. Every mutation
// — single-row (updateTask/addTask/…), per-row fast paths (updateTaskRaw,
// updateTasksBulk, addTasksBulk, deleteTasksBulk), and whole-store writeStore —
// funnels through withWriteLock (verified), so invalidating in that lock's
// finally is the single correct hook. readStore() returns per-call clones so
// the many helpers that filter/sort/mutate store.tasks in place can't poison
// the cache. Env-gated for instant prod revert.
const STORE_CACHE_ENABLED = process.env.WALNUT_STORE_CACHE !== '0';
let taskStoreCache: TaskStore | null = null;
// data_version observed when the cache was filled. `PRAGMA data_version` bumps
// when ANOTHER connection commits (our own writes don't move it — they
// invalidate via withWriteLock.finally instead), so a mismatch on a cache hit
// means an external process wrote the DB and the snapshot is stale. Without
// this check a second server process sharing the DB file reads its stale
// cache, and writeStore()'s full-snapshot delete-diff then ERASES the rows the
// other process created (2026-08-04 task-loss incident — a stray second server
// on :3467 silently deleted every task created via :3456).
let taskStoreCacheDataVersion: string | null = null;
/** Moves on every change of the cached snapshot. */
let taskStoreGen = 0;
/** A number that changes whenever the canonical task rows may have changed: a key for a memo over
 *  taskStoreForReplica's rows (they are patched in place, so their array alone is no key). */
export function taskStoreGeneration(): number { return taskStoreGen; }
// Every task row with its note (7.9k on the maintainer's board, 2026-11-20).
registerMemoryHolder({
  name: 'task-manager.store',
  budgetBytes: 160 * 1024 * 1024,
  read: () => ({ entries: taskStoreCache?.tasks.length ?? 0, chars: sampledStringChars(taskStoreCache?.tasks) }),
});

/**
 * The rows a service with no copy shows beneath its store (core/unstored-rows.ts, the slice): the
 * ids the cached view added and the generation it read them at. A new slice rebuilds the view's
 * task list from it, with no scan; nothing of it is ever written (the store's handle is read only
 * on a host replica, replica/copy-guard.ts).
 */
let cacheUnstoredIds: ReadonlySet<string> = new Set();
let cacheUnstoredGen = -1;
function withUnstored(store: TaskStore): TaskStore {
  cacheUnstoredGen = unstoredGeneration();
  if (!hasUnstoredRows() && cacheUnstoredIds.size === 0) return store;
  const own = cacheUnstoredIds.size ? store.tasks.filter((t) => !cacheUnstoredIds.has(t.id)) : store.tasks;
  const added = unstoredTasks(new Set(own.map((t) => t.id)));
  cacheUnstoredIds = new Set(added.map((t) => t.id));
  return added.length || own !== store.tasks ? { ...store, tasks: own.concat(added) } : store;
}

/**
 * The tasks of the last snapshot dropped, until the next full load applies: that load keeps each
 * cached object whose row is still stored as the object remembers (task-store-load.ts, `reuse`), so
 * after a commit of another connection that changed a few rows, or none (another process's open of
 * the file checkpoints its WAL, which moves data_version: task-db.ts openShared), it decodes only
 * the rows that changed.
 */
let droppedTasks: readonly Task[] | null = null;
/**
 * droppedTasks by id, for a load's decode (undefined when there are none). `changed`: the ids the log
 * says changed since droppedTasks' snapshot; those are left out (their rows are decoded anew).
 */
function reusableTasks(changed?: ReadonlySet<string> | null): ReadonlyMap<string, Task> | undefined {
  if (!droppedTasks || !STORE_FREEZE_ENABLED) return undefined;
  const byId = new Map<string, Task>();
  for (const t of droppedTasks) if (!changed?.has(t.id)) byId.set(t.id, t);
  return byId;
}

/** Drop the cached whole-store snapshot. Called from withWriteLock.finally. */
function invalidateTaskStoreCache(): void {
  // Kept only where a load can reuse it (frozen objects with their stored fingerprints), with the
  // change log position it was complete through (a catch-up starts there).
  if (taskStoreCache !== null && STORE_FREEZE_ENABLED) { droppedTasks = taskStoreCache.tasks; droppedLog = cacheLog; }
  cacheLog = null;
  taskStoreCache = null;
  taskStoreCacheDataVersion = null;
  taskStoreGen += 1;
}

/** Store-shape counters for tests and the daily loop check (`scripts/walnut-logs.sh loop`). */
/** `copiedRows`: task rows copied out by listTasks and the whole-store clone. `queryCopies`: rows a task query copied out of the cache (only the ones it returns). */
/** `inPlaceLoads`/`offThreadLoads`: full loads read on the loop thread / on a worker (the boot load). */
/** `reusedRows`: cached task objects a full load kept, their rows unchanged (droppedTasks); `comparedRows`: rows it compared with the object kept for them to know. */
/** `catchUps`/`caughtUpRows`: reloads made from the change log, and the rows they read again; `fullCompares`/`fullCompareMismatches`: full compares run (compareEveryRow), and the rows they found differing. */
const storeStats = { storedShadows: 0, fullScans: 0, inPlaceLoads: 0, offThreadLoads: 0, reusedRows: 0, comparedRows: 0, catchUps: 0, caughtUpRows: 0, fullCompares: 0, fullCompareMismatches: 0, initsInsideSection: 0, fingerprintedRows: 0, rowsWritten: 0, wholeStoreWrites: 0, viewReads: 0, cloneReads: 0, copiedRows: 0, queryCopies: 0, sampledRows: 0, visitedRows: 0 };
export function _storeStatsForTesting(): Readonly<typeof storeStats> { return { ...storeStats }; }
/** Forget the cached snapshot (the next reader scans), leaving init and the connection alone. */
export function _dropTaskStoreCacheForTesting(): void { invalidateTaskStoreCache(); }
/** Tests: a write section's rows taken as in the cache (as a section that patched it does), whether or not they are. */
export function _markStoreSeededForTesting(): void { taskStoreCacheSeeded += 1; }

/**
 * Bumped each time a writer RE-SEEDS the cache itself (writeStore's tail).
 * withWriteLock.finally compares this against the value it saw at section
 * start: unchanged → the section wrote without re-seeding (row-level fast
 * paths, targeted registry SQL) → invalidate as before; changed → the cache
 * already holds the post-write snapshot, so dropping it would only force the
 * next reader into a pointless ~6k-row SELECT + rowToTask rebuild. Under a
 * write burst (session spawn storms) that rebuild ran between EVERY pair of
 * writes and convoyed quick-start to 20-70s (2026-08-26, profiled: 42% of
 * main-thread samples in better-sqlite3 .all() + 16% GC).
 */
let taskStoreCacheSeeded = 0;

// ── Row shadow: makes writeStore() write only the rows that changed ──
// What it is, why order is part of it and when it is trusted: src/core/task-row-shadow.ts. Its
// state lives here, next to the cache it describes.
let rowShadow: RowShadow | null = null;
let rowShadowDataVersion: string | null = null;
/** Shadow built inside the current transaction, published only on commit (PendingRowShadow). */
let pendingRowShadow: PendingRowShadow | null = null;

/** The shadow, but only if no foreign connection has committed since we built it. */
function rowShadowIfCurrent(handle: Parameters<typeof readDataVersion>[0]): RowShadow | null {
  if (!rowShadow || rowShadowDataVersion === null) return null;
  const current = readDataVersion(handle);
  if (current === null || current !== rowShadowDataVersion) return null;
  return rowShadow;
}

/**
 * A shadow rebuilt from the cached snapshot when no current one exists. Readers
 * trust the snapshot at its data_version, so it describes the rows on disk as
 * well as a shadow from our last write would; without this the first writeStore
 * after a boot or a foreign commit re-INSERTed the whole table.
 */
function shadowFromSnapshot(handle: Parameters<typeof readDataVersion>[0]): RowShadow | null {
  if (!STORE_CACHE_ENABLED || taskStoreCache === null) return null;
  const version = readDataVersion(handle);
  if (version === null || version !== taskStoreCacheDataVersion) return null;
  const fingerprints = new Map<string, RowFingerprint>();
  for (const task of taskStoreCache.tasks) {
    fingerprints.set(task.id, rowFingerprint(task));
    storeStats.fingerprintedRows += 1;
  }
  return { fingerprints, order: taskStoreCache.tasks.map((t) => t.id) };
}

/**
 * A full load's tasks and shadow become the cached snapshot (loadStore's own read, or the boot's
 * read off the loop thread, prewarmTaskStore). The shadow is the rows as read, each the
 * stored-fingerprint of the task decoded from it (task-store-load.ts, which froze them). Without it
 * the first whole-store write after a start or another connection's commit fingerprinted every row
 * (shadowFromSnapshot: 150 ms of CPU for the user's 8.9k tasks, inside the write's transaction).
 * WALNUT_STORE_FREEZE=0: no shadow, as before (the first write builds its shadow from the snapshot).
 */
function applyLoadedStore(db: NonNullable<ReturnType<typeof getDb>>, decoded: DecodedTaskRows, how: 'in place' | 'off thread' | 'caught up' | 'compared', version?: string): TaskStore {
  if (how !== 'caught up') storeStats.fullScans += 1;
  // The boot load is the first full load: once one is applied, however, nothing is left armed, and a
  // later boot load may have its one more again.
  bootLoadArmed = false;
  bootLoadRetried = false;
  inPlaceLoadOwed = false;
  storeLoadedOnce = true;
  droppedTasks = null;
  droppedLog = null;
  storeStats.reusedRows += decoded.reused ?? 0;
  storeStats.comparedRows += decoded.compared ?? 0;
  if (how === 'in place') storeStats.inPlaceLoads += 1;
  else if (how === 'off thread') storeStats.offThreadLoads += 1;
  else if (how === 'caught up') storeStats.catchUps += 1;
  // A fresh read is a new snapshot, cached or not (WALNUT_STORE_CACHE=0 reads every time).
  taskStoreGen += 1;
  cacheUnstoredIds = new Set();
  // The registry read with the rows (the boot load's worker, the same snapshot), else here.
  const store: TaskStore = withUnstored({ tasks: decoded.tasks, ...(decoded.registry ? registryOfRows(decoded.registry) : readRegistryTables(db)) });
  if (STORE_CACHE_ENABLED) {
    taskStoreCache = store;
    taskStoreCacheDataVersion = version ?? readDataVersion(db);
    taskStoreGen += 1;
    if (decoded.shadow && taskStoreCacheDataVersion !== null) {
      rowShadow = decoded.shadow;
      rowShadowDataVersion = taskStoreCacheDataVersion;
    }
    cacheLog = decoded.logMark && taskStoreCacheDataVersion !== null
      ? { ...decoded.logMark, gen: dbGeneration(), version: taskStoreCacheDataVersion }
      : null;
  }
  return store;
}

// ── The change log: a reload reads only the rows changed since the cache's position ──
// task-db.ts taskChangeLogStatements keeps, by triggers every writer of the file fires, the ids of the
// task rows changed. Measured 2026-12-15 on 8,853 tasks:
// a reload that reads every row costs its reader the SQL read alone (160 to 240 ms, on a worker or
// on the loop), and through a worker also the rows' transfer (about 300 ms more). Reading the
// changed rows by id, the table's ids from its index and the registry costs a few ms on the loop.

/**
 * The position of the change log the cached snapshot is complete through: every row change with a
 * higher number is not in it, every one up to it is. `version`: the data_version at which that held
 * (another connection's commit since moves it); `gen`: the handle it was read on (a reopen may be a
 * new file); `schema`: the schema it was read under (an older build that rebuilt the table dropped
 * the triggers, so changes since may be missing). Null: unknown, a reload reads every row.
 */
type CacheLogPosition = ChangeLogMark & { gen: number; version: string };
let cacheLog: CacheLogPosition | null = null;
/** cacheLog of the snapshot dropped (droppedTasks), until the next load applies. */
let droppedLog: CacheLogPosition | null = null;
/** A server (enterTaskStoreServerMode) catches up from the change log; WALNUT_TASK_CHANGE_LOG=0 reads every row, as the commit before it. */
let changeLogOn = false;
/** Log entries a plan reads a statement (it stops once they name more rows than a catch-up reads). */
const PLAN_READ_ENTRIES = 512;
/** Log entries a catch-up reads at most (one per row write since its position). */
const CATCH_UP_MAX_ENTRIES = 20_000;

/**
 * For a load in place: the ids the change log says changed since the dropped snapshot's position
 * (droppedLog), on `db` in the load's read transaction (`mark` read there too); null when it cannot
 * say (no position, another handle or schema, triggers missing, entries pruned or too many).
 */
function changedSinceDropped(db: NonNullable<ReturnType<typeof getDb>>, mark: ChangeLogMark, known?: LoggedChanges): Set<string> | null {
  const from = droppedLog;
  if (!changeLogOn || !from || from.gen !== dbGeneration() || mark.schema !== from.schema) return null;
  if (mark.seq - from.seq < 0 || mark.seq - from.seq > CATCH_UP_MAX_ENTRIES) return null;
  // The plan's read of the same entries (its reader on the way here), when from the same position and
  // under this schema: only the entries since it are read (its own were complete, without gaps).
  const base = known && known.from === from.seq && known.gen === from.gen && known.schema === mark.schema && known.through <= mark.seq ? known : null;
  const after = base ? base.through : from.seq;
  const span = mark.seq - after;
  try {
    if (!logTriggersOf(db).whole) return null;
    const logged = span === 0 ? [] : loggedIds(db, after, mark.seq);
    if (logged === null) return null;
    const ids = base ? base.ids : new Set<string>();
    for (const id of logged) ids.add(id);
    return ids;
  } catch {
    return null;
  }
}

/** This build's log triggers are whole, and whether a newer build's are in the file (task-db.ts changeLogTriggersOf), read on `db` now. */
function logTriggersOf(db: NonNullable<ReturnType<typeof getDb>>): { whole: boolean; newer: boolean } {
  return changeLogTriggersOf((db.prepare(CHANGE_LOG_TRIGGERS_SQL).get() as { names: string | null } | undefined)?.names);
}
/**
 * The ids the log holds after entry `after` through `through`, or null when it cannot say: fewer
 * entries than numbers (numbered without gaps, so some were lost past the position), or an entry
 * with no id (a row of tasks with a NULL id, which no reader can name).
 */
function loggedIds(db: NonNullable<ReturnType<typeof getDb>>, after: number, through: number): string[] | null {
  const logged = db.prepare('SELECT id FROM task_row_changes WHERE seq > ? AND seq <= ?').pluck().all(after, through) as (string | null)[];
  if (logged.length !== through - after || logged.includes(null)) return null;
  return logged as string[];
}

/** The log's position and the schema now, on the shared handle; null without the log. */
function readChangeLogMark(db: NonNullable<ReturnType<typeof getDb>>): ChangeLogMark | null {
  try {
    return changeLogMarkOf(db.prepare(CHANGE_LOG_MARK_SQL).get() as { seq: number | null; schema: number } | undefined);
  } catch {
    return null;
  }
}

/**
 * A catch-up from the change log, planned: the cached snapshot (stale: another connection committed;
 * or dropped: a write section that did not patch it, or threw) and what reading the table now needs
 * on top of it. The rows logged since its position are read again by id, every other row is kept (its
 * object remembers the row it was stored as), the table's ids and their order come from its id index
 * (a REPLACE that deleted a row on another unique key logs no delete), and the registry is read again
 * (a section that threw may have changed a value of it the cache shares).
 */
interface CatchUpPlan {
  /** data_version when the plan's reads began. */
  version: string;
  /** The log's position read (the snapshot will be complete through it), and the entries since the old one. */
  mark: ChangeLogMark;
  entries: number;
  /** The table's ids in row order. */
  order: string[];
  baseById: Map<string, Task>;
  /** The rowids of the rows to read again: logged since the position, or not kept with their stored row. */
  toRead: number[];
}

/**
 * Rows read again in one statement: 16 rows of the 8,853-task store read about 100 KB, a tenth of a
 * call's loop budget (sqlite-loop-budget.ts); 250 read 1.6 MB, over it (2026-12-15).
 */
const CATCH_UP_STATEMENT_ROWS = 16;
/** A catch-up reads and decodes rows for about this long in one turn of the loop, then lets it run. */
const CATCH_UP_TURN_MS = 8;
let catchUpTurnMs = CATCH_UP_TURN_MS;
/** Tests: a catch-up turn's time (0: one statement a turn; no argument restores CATCH_UP_TURN_MS). */
export function _setCatchUpTurnMsForTesting(ms?: number): void { catchUpTurnMs = ms ?? CATCH_UP_TURN_MS; }
/**
 * More rows to read again than this, and the reload reads every row in place on the loop instead, as
 * before the change log: its reader waits about as long as it did then (the catch-up reads the rows a
 * few at a time over many turns, which costs more in all than one scan). Measured on the 8,853-task
 * store, the two ways alternating: at 2,000 and 2,500 rows the catch-up's reader waited less than
 * the load in place's, at 3,000 to 4,000 the two crossed in the medians; 2,000 is a safe value below
 * that crossover, not the crossover itself. The loop's own time is lower for a catch-up at every size.
 */
export const CATCH_UP_IN_PLACE_ABOVE_ROWS = 2_000;
let catchUpInPlaceAbove = CATCH_UP_IN_PLACE_ABOVE_ROWS;
/** Tests and the crossover bench: the threshold (no argument restores it). */
export function _setCatchUpInPlaceAboveForTesting(rows?: number): void { catchUpInPlaceAbove = rows ?? CATCH_UP_IN_PLACE_ABOVE_ROWS; }

/**
 * One server reload, measured for its log line (`task store reloaded`): when it began, and the loop's
 * time in its own steps (the plan, each turn of reading and decoding, the apply): the longest and
 * in all. `why`: why it took the way it took.
 */
interface ReloadMeter { startedAt: number; longestTurnMs: number; loopMs: number; why: string; entries: number | null }
let reloadMeter: ReloadMeter | null = null;
function meterTurn(meter: ReloadMeter | null, ms: number): void {
  if (!meter) return;
  meter.loopMs += ms;
  if (ms > meter.longestTurnMs) meter.longestTurnMs = ms;
}
/**
 * The reload's one line: which way it went (`change log`, `in place`, `worker`), why, the rows it
 * read and the rows that changed (decoded anew, not kept), and the reader's wait and the loop's time
 * (ms). Never a task's content.
 */
function logReload(meter: ReloadMeter, path: 'change log' | 'in place' | 'worker', counts: { rowsRead: number; rowsChanged: number; tasks: number }): void {
  log.task.info('task store reloaded', {
    path, why: meter.why, ...(meter.entries !== null ? { entries: meter.entries } : {}), ...counts,
    waitMs: Math.round(performance.now() - meter.startedAt), longestTurnMs: Math.round(meter.longestTurnMs), loopMs: Math.round(meter.loopMs),
  });
  fullCompareIfDue();
}

// ── The full compare: the change log is a hint, checked ──
/**
 * A reload from the change log keeps every row the log does not name with no compare, for as long
 * as the log does not name it (before the log, every other connection's commit decoded every row
 * again, which mended any object that differed from its row). So now and then every row is checked
 * against the object kept for it: once after the first reload of a server's start, then
 * FULL_COMPARE_EVERY_MS after the last compare that finished (a timer, or a reload, whichever comes
 * first). A worker reads every row and sends the loop only each row's id and digest
 * (task-store-load.ts readTaskDigestsOffThread); the loop compares those with the digests of the
 * cached objects' stored fingerprints, and reads on its own handle only the rows whose digests
 * differ, to compare them value by value. The count of rows that differed is logged (a warning
 * when any did), and when any did, the cache is made the table's.
 *
 * A compare that finds the cache stale at its start (another connection committed, a reload runs)
 * reads nothing and is no give-up: the next reload, whose cache is current, starts it.
 * A compare that gives up (a write landed under it, its read failed) says why, and the next one
 * starts FULL_COMPARE_RETRY_MS later, twice as long after each give-up in a row, never longer than
 * FULL_COMPARE_EVERY_MS: before 2026-12-16 a compare that gave up started again at the next reload,
 * and on a server that writes often nearly every reload read every row through the worker. When
 * none has finished for FULL_COMPARE_STALE_MS, a warning says so.
 */
export const FULL_COMPARE_EVERY_MS = 60 * 60_000;
/** The first wait after a compare gave up (doubled for each give-up in a row, up to FULL_COMPARE_EVERY_MS). */
export const FULL_COMPARE_RETRY_MS = 5 * 60_000;
/** No compare finished for this long: a warning (once per FULL_COMPARE_EVERY_MS). */
export const FULL_COMPARE_STALE_MS = 3 * FULL_COMPARE_EVERY_MS;
/** A full compare's read on the worker gives up after this long. */
const FULL_COMPARE_DEADLINE_MS = 30_000;
/** Null: no full compare (_resetForTesting sets it so: a test that wants one turns it on). */
let fullCompareEveryMs: number | null = FULL_COMPARE_EVERY_MS;
let fullCompareRetryMs = FULL_COMPARE_RETRY_MS;
let fullCompareStaleMs = FULL_COMPARE_STALE_MS;
/** When the next compare may start (epoch ms); null: at the next reload (the first of a start). */
let fullCompareDueAt: number | null = null;
let fullCompareTimer: ReturnType<typeof setTimeout> | null = null;
let fullCompare: Promise<void> | null = null;
/** Compares given up in a row since the last that finished, the last reason, and since when none has finished. */
let fullCompareGiveUps = 0;
let fullCompareLastReason: string | null = null;
let fullCompareWaitingSince: number | null = null;
let fullCompareStaleWarnedAt = -Infinity;
/** Tests: a step of the compare, before its check that nothing changed since its read began (a test writes there). */
type FullCompareStep = 'read' | 'compare' | 'fetch' | 'apply';
let fullCompareStepForTesting: ((step: FullCompareStep) => void | Promise<void>) | null = null;
/** Tests: how often the full compare runs (null: never), the wait after a give-up, the time before the warning; the first is due at the next reload. */
export function _setFullCompareForTesting(everyMs: number | null, opts: { retryMs?: number; staleMs?: number } = {}): void {
  fullCompareEveryMs = everyMs;
  fullCompareRetryMs = opts.retryMs ?? FULL_COMPARE_RETRY_MS;
  fullCompareStaleMs = opts.staleMs ?? FULL_COMPARE_STALE_MS;
  resetFullCompare();
}
/** Tests: the full compare running, to wait for (null when none). */
export function _fullCompareForTesting(): Promise<void> | null { return fullCompare; }
/** Why a compare gave up when the cache was not current at its start: no give-up, the next reload starts it. */
const FULL_COMPARE_NOT_CURRENT = 'the cache was not current at its start';
/** Tests: runs right after the compare's last check, before its apply (another process commits there). */
let fullCompareAppliedForTesting: (() => void) | null = null;
export function _onFullCompareApplyForTesting(fn: (() => void) | null): void { fullCompareAppliedForTesting = fn; }
/** Tests: `fn` runs at each step of a compare (null: none). */
export function _onFullCompareStepForTesting(fn: ((step: FullCompareStep) => void | Promise<void>) | null): void { fullCompareStepForTesting = fn; }

function resetFullCompare(): void {
  if (fullCompareTimer !== null) clearTimeout(fullCompareTimer);
  fullCompareTimer = null;
  fullCompareDueAt = null;
  fullCompare = null;
  fullCompareGiveUps = 0;
  fullCompareLastReason = null;
  fullCompareWaitingSince = null;
  fullCompareStaleWarnedAt = -Infinity;
  fullCompareStepForTesting = null;
  fullCompareAppliedForTesting = null;
}

/** The wait before the next compare after `giveUps` in a row gave up. */
function fullCompareRetryDelay(giveUps: number): number {
  const every = fullCompareEveryMs ?? FULL_COMPARE_EVERY_MS;
  return Math.min(every, fullCompareRetryMs * 2 ** Math.max(0, giveUps - 1));
}

/** The timer for the next compare (none while one runs, before the first, or with the compare off). Never what keeps the process alive. */
function armFullCompareTimer(): void {
  if (fullCompareTimer !== null) clearTimeout(fullCompareTimer);
  fullCompareTimer = null;
  if (!changeLogOn || fullCompareEveryMs === null || fullCompareDueAt === null || fullCompare !== null) return;
  fullCompareTimer = setTimeout(() => { fullCompareTimer = null; fullCompareIfDue(); }, Math.max(0, fullCompareDueAt - Date.now()));
  (fullCompareTimer as { unref?: () => void }).unref?.();
}

function fullCompareIfDue(): void {
  if (!changeLogOn || fullCompareEveryMs === null || fullCompare !== null) return;
  const startedAt = Date.now();
  if (fullCompareDueAt !== null && startedAt < fullCompareDueAt) return;
  const waitStarts = fullCompareWaitingSince === null;
  fullCompareWaitingSince ??= startedAt;
  // Taken at the start: whatever this one does, the next does not start before this.
  fullCompareDueAt = startedAt + fullCompareRetryDelay(fullCompareGiveUps + 1);
  const run: Promise<void> = compareEveryRow().catch((err: unknown) => `its read failed: ${err instanceof Error ? err.message : String(err)}`).then((gaveUp) => {
    // A run the state was reset under (a test's reset) leaves the new state alone.
    if (fullCompare !== run) return;
    const now = Date.now();
    // Nothing read: the cache was stale or being loaded. No give-up and no wait: the next reload,
    // whose cache is current, starts it (a timer here would only find the cache stale again).
    if (gaveUp === FULL_COMPARE_NOT_CURRENT) {
      fullCompareDueAt = null;
      if (waitStarts) fullCompareWaitingSince = null;
      return;
    }
    if (gaveUp === null) {
      fullCompareGiveUps = 0;
      fullCompareLastReason = null;
      fullCompareWaitingSince = null;
      fullCompareDueAt = now + (fullCompareEveryMs ?? FULL_COMPARE_EVERY_MS);
      return;
    }
    fullCompareGiveUps += 1;
    fullCompareLastReason = gaveUp;
    fullCompareDueAt = now + fullCompareRetryDelay(fullCompareGiveUps);
    log.task.info('task store full compare gave up; tried again later', { reason: gaveUp, giveUps: fullCompareGiveUps, retryInMs: fullCompareDueAt - now });
    const waited = now - (fullCompareWaitingSince ?? now);
    if (waited >= fullCompareStaleMs && now - fullCompareStaleWarnedAt >= (fullCompareEveryMs ?? FULL_COMPARE_EVERY_MS)) {
      fullCompareStaleWarnedAt = now;
      log.task.warn('task store full compare: none has finished for a long time; the change log is not checked meanwhile', { sinceMs: waited, giveUps: fullCompareGiveUps, lastReason: gaveUp });
    }
  }).finally(() => {
    if (fullCompare !== run) return;
    fullCompare = null;
    armFullCompareTimer();
  });
  fullCompare = run;
  armFullCompareTimer();
}

/** Rows read again by id in one statement (prepared once): as a catch-up's (CATCH_UP_STATEMENT_ROWS). */
function rowsById(db: NonNullable<ReturnType<typeof getDb>>): (ids: readonly string[]) => Record<string, any>[] {
  const list = (n: number) => db.prepare(`SELECT * FROM tasks WHERE id IN (${Array.from({ length: n }, () => '?').join(',')})`);
  let full: ReturnType<typeof list> | null = null;
  return (ids) => {
    if (ids.length === 0) return [];
    if (ids.length === CATCH_UP_STATEMENT_ROWS) return (full ??= list(ids.length)).all(...ids) as Record<string, any>[];
    return list(ids.length).all(...ids) as Record<string, any>[];
  };
}

/**
 * Every row's digest read on the worker, compared with the cached object kept for it; the rows that
 * differ read on the loop and compared value by value. Applied only when a row differed, nothing
 * changed since the read began (markHolds, and the same cache) and no write section is open, all
 * checked in the turn of the apply with nothing awaited after; the checks before it only save the
 * work of a compare that cannot apply. Null when it finished; else why it gave up.
 */
async function compareEveryRow(): Promise<string | null> {
  // Not inside the reload whose line called it: after it, in a turn of its own.
  await yieldLoopTurn();
  const db = getDb();
  const cached = taskStoreCache;
  if (!db || cached === null || !storeViewCurrent()) return FULL_COMPARE_NOT_CURRENT;
  const mark = storeMark(db);
  // The log's position with the mark: the apply's check proves no commit landed since, so every row
  // the compare reads is of this position. Read at the apply, a commit after the check would be
  // taken as in the cache (its entry before the position), and a whole-store write could undo it.
  const logMark = readChangeLogMark(db);
  const startedAt = performance.now();
  const meter = { longestTurnMs: 0, loopMs: 0 };
  const turn = (ms: number) => { meter.loopMs += ms; if (ms > meter.longestTurnMs) meter.longestTurnMs = ms; };
  /** Nothing changed since the read began: a write, a load or a reopen since makes what it read no state of the table. */
  const holds = async (step: FullCompareStep): Promise<boolean> => {
    if (fullCompareStepForTesting) await fullCompareStepForTesting(step);
    return markHolds(mark) && taskStoreCache === cached;
  };
  const read = await readTaskDigestsOffThread(db, FULL_COMPARE_DEADLINE_MS);
  if (!await holds('read')) return 'a write landed during its read';
  // The cached objects by id (a service's rows shown beneath the store are no row of it).
  let sliceAt = performance.now();
  const own = cacheUnstoredIds.size > 0 ? cached.tasks.filter((t) => !cacheUnstoredIds.has(t.id)) : cached.tasks;
  const cachedById = new Map<string, Task>();
  for (const t of own) cachedById.set(t.id, t);
  // A row whose digest is not its cached object's (or that the cache does not have) is read again.
  const toRead: string[] = [];
  const unknown: string[] = [];
  let compared = 0;
  let digestsDiffered = 0;
  let added = 0;
  let inCache = 0;
  let sameOrder = read.keys.length === own.length;
  for (let i = 0; i < read.keys.length; i++) {
    if (performance.now() - sliceAt >= catchUpTurnMs) {
      turn(performance.now() - sliceAt);
      await yieldLoopTurn();
      if (!await holds('compare')) return 'a write landed during its compare';
      sliceAt = performance.now();
    }
    const id = read.keys[i]!;
    if (sameOrder && own[i]!.id !== id) sameOrder = false;
    const task = cachedById.get(id);
    if (task === undefined) { added += 1; toRead.push(id); continue; }
    inCache += 1;
    const known = storedFingerprint(task);
    // No stored fingerprint (patched with no shadow): nothing to compare it with; a catch-up reads it again anyway.
    if (known === undefined) { unknown.push(id); continue; }
    compared += 1;
    if (fingerprintDigest(known) !== read.digests[i]) { digestsDiffered += 1; toRead.push(id); }
  }
  turn(performance.now() - sliceAt);
  const gone = cachedById.size - inCache;
  // The rows to read again, a few a statement, in turns of the loop.
  const rows = new Map<string, Record<string, any>>();
  const rowsOf = rowsById(db);
  const readRows = async (ids: readonly string[]): Promise<boolean> => {
    for (let at = 0; at < ids.length;) {
      await yieldLoopTurn();
      if (!await holds('fetch')) return false;
      const turnAt = performance.now();
      const turnEnds = turnAt + catchUpTurnMs;
      do {
        for (const row of rowsOf(ids.slice(at, at + CATCH_UP_STATEMENT_ROWS))) rows.set(String(row.id), row);
        at += CATCH_UP_STATEMENT_ROWS;
      } while (at < ids.length && performance.now() < turnEnds);
      turn(performance.now() - turnAt);
    }
    return true;
  };
  if (!await readRows(toRead)) return 'a write landed while it read the rows that differed';
  // A row with no id to read it again by (tasks.id may hold a NULL): this compare cannot say.
  if (rows.size !== toRead.length) return 'a row it read again was not there by its id';
  let differed = 0;
  for (const id of toRead) {
    const task = cachedById.get(id);
    const row = rows.get(id);
    if (task !== undefined && row !== undefined && !sameFingerprint(storedFingerprint(task), storedRowFingerprint(row))) differed += 1;
  }
  const mismatched = differed + added + gone;
  const counts = {
    rows: read.keys.length, compared, unknown: unknown.length, digestsDiffered, rowsRead: toRead.length, differed, added, gone, sameOrder,
    bytesToLoop: read.bytes, longestTurnMs: Math.round(meter.longestTurnMs), loopMs: Math.round(meter.loopMs), ms: Math.round(performance.now() - startedAt),
  };
  if (mismatched === 0 && sameOrder) {
    storeStats.fullCompares += 1;
    log.task.info('task store compared with every row: the cache held each as stored', counts);
    return null;
  }
  // The table's rows become the cache: the objects with no stored fingerprint are read too (the shadow needs each row's).
  if (!await readRows(unknown)) return 'a write landed while it read the rows that differed';
  if (rows.size !== toRead.length + unknown.length) return 'a row it read again was not there by its id';
  await yieldLoopTurn();
  if (fullCompareStepForTesting) await fullCompareStepForTesting('apply');
  // Checked here with no await after it (as catchUp's last check): nothing, not even a microtask,
  // runs between these checks and the apply.
  if (!markHolds(mark) || taskStoreCache !== cached) return 'a write landed before its apply';
  // A write section open now may hold a copy of the store it read before this turn and has not
  // written yet (markHolds cannot see it). Applied under it, its whole-store write would be judged
  // against the rows as repaired here and write its older copy of each back to the file.
  if (writeLockDepth > 0) return 'a write section was open at its apply';
  fullCompareAppliedForTesting?.();
  // From here to the apply nothing yields: every row read since the mark is the table's now.
  const applyAt = performance.now();
  const tasks = new Array<Task>(read.keys.length);
  const fingerprints = new Map<string, RowFingerprint>();
  let reused = 0;
  for (let i = 0; i < read.keys.length; i++) {
    const id = read.keys[i]!;
    const row = rows.get(id);
    const kept = cachedById.get(id);
    const known = kept ? storedFingerprint(kept) : undefined;
    if (row === undefined) {
      // Not read again: its digest matched the object's, so it is stored as the object remembers.
      if (kept === undefined || known === undefined) return 'a row it compared was not there to read';
      tasks[i] = kept; fingerprints.set(id, known); reused += 1;
      continue;
    }
    const fingerprint = storedRowFingerprint(row);
    if (kept !== undefined && known !== undefined && sameFingerprint(known, fingerprint)) { tasks[i] = kept; fingerprints.set(id, known); reused += 1; continue; }
    const task = rowToTask(row);
    freezeCachedTask(task, fingerprint);
    tasks[i] = task; fingerprints.set(id, fingerprint);
  }
  storeStats.fullCompares += 1;
  storeStats.fullCompareMismatches += mismatched;
  applyLoadedStore(db, { tasks, shadow: { fingerprints, order: read.keys }, registry: readRegistryRows(db), reused, logMark }, 'compared', mark.version ?? undefined);
  turn(performance.now() - applyAt);
  log.task.warn('task store compared with every row: rows differed from the cache; the table\'s rows are the cache now', { ...counts, longestTurnMs: Math.round(meter.longestTurnMs), loopMs: Math.round(meter.loopMs) });
  return null;
}

/**
 * The plan, or null when the log cannot answer: no position, another handle or schema, the triggers
 * gone, entries pruned past the position, or more entries than CATCH_UP_MAX_ENTRIES. Its reads are
 * one state only once the rows are read with no commit since its reads (catchUp).
 */
/** No catch-up: the reload reads every row in place, as before the log (its reader waits no longer than then). */
interface InPlace { inPlace: string; entries: number | null; changed?: LoggedChanges; every?: boolean }
/** The ids the log holds after position `from` through `through` (one plan's read, on handle `gen` under `schema`). */
interface LoggedChanges { ids: Set<string>; from: number; through: number; gen: number; schema: number }
/** Why the last plan was none (null): the reload's line says it. */
let noPlanWhy = 'the change log is off';
function planCatchUp(): CatchUpPlan | InPlace | null {
  noPlanWhy = 'the change log is off';
  if (!changeLogOn || !STORE_CACHE_ENABLED || !STORE_FREEZE_ENABLED) return null;
  const base = taskStoreCache !== null ? taskStoreCache.tasks : droppedTasks;
  const from = taskStoreCache !== null ? cacheLog : droppedLog;
  const cannot = (why: string, entries: number | null = null): InPlace => ({ inPlace: `the change log cannot answer: ${why}`, entries });
  if (!base || !from) return cannot('no position');
  // getDb() first: it may open the file again (a wiped or replaced file), which moves the generation.
  const db = getDb();
  if (!db) return null;
  if (from.gen !== dbGeneration()) return cannot('the store was opened again');
  try {
    const version = readDataVersion(db);
    const mark = readChangeLogMark(db);
    if (version === null || !mark) return cannot('no log');
    if (mark.schema !== from.schema) return cannot('the schema changed');
    const triggers = logTriggersOf(db);
    // A newer build's log in the file: this build trusts only its own. Every row through the worker
    // (runReload's way with no plan), as with the log off, for as long as the newer build's is there.
    if (triggers.newer) { noPlanWhy = 'a newer build\'s change log is in the file (this build trusts only its own)'; return null; }
    if (!triggers.whole) return cannot('triggers missing');
    const span = mark.seq - from.seq;
    if (span < 0) return cannot('numbers behind the position');
    if (span > CATCH_UP_MAX_ENTRIES) return { inPlace: `more than ${CATCH_UP_MAX_ENTRIES} entries`, entries: span };
    // As many entries as cached tasks, most of them of rows of their own: every cached row has most
    // likely changed. Its entries are not read one by one, and every row is decoded in place, as
    // before the log (reading the entries to keep the few unchanged would cost more than it keeps).
    // The newest PLAN_READ_ENTRIES entries say which (one statement over them, under a ms): this
    // server's own writes log too, and one that writes the same few rows again and again makes as
    // many entries as tasks with few rows changed (before 2026-12-16 that read every row in place).
    // Either way the reload is right: this only picks the cheaper one. A count over every entry
    // cost the every-row reload 6 ms more of the loop's CPU (8,853 entries, 2026-12-16).
    if (span >= base.length && span > catchUpInPlaceAbove) {
      const window = Math.min(span, PLAN_READ_ENTRIES);
      const rows = db.prepare('SELECT COUNT(DISTINCT id) FROM task_row_changes WHERE seq > ? AND seq <= ?').pluck().get(mark.seq - window, mark.seq) as number;
      if (rows * 2 > window) return { inPlace: `as many rows changed as cached tasks`, entries: span, every: true };
    }
    // The entries a few hundred at a time, up to the first that make too many rows to read again: past
    // them nothing is read for a plan that would not be used (no more entries, no scan of the ids).
    const changed = new Set<string>();
    for (let through = from.seq; through < mark.seq;) {
      const upTo = Math.min(through + PLAN_READ_ENTRIES, mark.seq);
      const logged = loggedIds(db, through, upTo);
      if (logged === null) return cannot('entries lost past the position', span);
      for (const id of logged) changed.add(id);
      through = upTo;
      // The load in place takes these ids on, reading only the entries after them (changedSinceDropped).
      if (changed.size > catchUpInPlaceAbove) {
        return { inPlace: `more than ${catchUpInPlaceAbove} rows changed`, entries: span, changed: { ids: changed, from: from.seq, through, gen: from.gen, schema: mark.schema } };
      }
    }
    // The table's ids in row order (the store's order), from an index that holds them.
    const idRows = db.prepare('SELECT rowid AS r, id FROM tasks').all() as { r: number; id: string }[];
    idRows.sort((a, b) => a.r - b.r);
    const baseById = new Map<string, Task>();
    for (const t of base) baseById.set(t.id, t);
    const order = new Array<string>(idRows.length);
    const toRead: number[] = [];
    for (let i = 0; i < idRows.length; i++) {
      const { r, id } = idRows[i]!;
      order[i] = id;
      const kept = baseById.get(id);
      if (changed.has(id) || kept === undefined || storedFingerprint(kept) === undefined) toRead.push(r);
    }
    if (toRead.length > catchUpInPlaceAbove) return { inPlace: `more than ${catchUpInPlaceAbove} rows changed`, entries: span };
    return { version, mark, entries: span, order, baseById, toRead };
  } catch (err) {
    log.task.warn('task store catch-up from the change log failed; the reload reads every row', { error: err instanceof Error ? err.message : String(err) });
    return cannot('its read failed');
  }
}

/**
 * A reader of the rows of `rowids` (ascending, at most CATCH_UP_STATEMENT_ROWS) on the shared handle:
 * a run of consecutive rowids as a range, others as a list. Its statements are prepared once: a
 * catch-up of every row of 8,853 prepared 554 and spent 270 to 410 ms in SQLite, against about 170
 * for one scan of the table (2026-12-15).
 */
function rowsByRowid(db: NonNullable<ReturnType<typeof getDb>>): (rowids: readonly number[]) => Record<string, any>[] {
  const range = db.prepare('SELECT * FROM tasks WHERE rowid >= ? AND rowid <= ?');
  const list = (n: number) => db.prepare(`SELECT * FROM tasks WHERE rowid IN (${Array.from({ length: n }, () => '?').join(',')})`);
  let full: ReturnType<typeof list> | null = null;
  return (rowids) => {
    const n = rowids.length;
    if (n === 0) return [];
    if (rowids[n - 1]! - rowids[0]! === n - 1) return range.all(rowids[0]!, rowids[n - 1]!) as Record<string, any>[];
    if (n === CATCH_UP_STATEMENT_ROWS) return (full ??= list(n)).all(...rowids) as Record<string, any>[];
    return list(n).all(...rowids) as Record<string, any>[];
  };
}

/** The rows read for a plan, each decoded and frozen unless its kept object is still that row. */
type CaughtUpRow = { task: Task; fingerprint: RowFingerprint; kept: boolean };
function decodeCaughtUp(plan: CatchUpPlan, id: string, row: Record<string, any>): CaughtUpRow {
  const fingerprint = storedRowFingerprint(row);
  const kept = plan.baseById.get(id);
  const known = kept ? storedFingerprint(kept) : undefined;
  if (kept !== undefined && known !== undefined && sameFingerprint(known, fingerprint)) return { task: kept, fingerprint: known, kept: true };
  const task = rowToTask(row);
  freezeCachedTask(task, fingerprint);
  return { task, fingerprint, kept: false };
}

/** The plan's snapshot applied: its rows (`read`), the kept ones, the registry read with them, at `version`. The rows decoded anew; -1 when a row it needs is missing. */
function applyCatchUp(db: NonNullable<ReturnType<typeof getDb>>, plan: CatchUpPlan, read: Map<string, CaughtUpRow>, registry: RegistryRows): number {
  const tasks: Task[] = new Array(plan.order.length);
  const fingerprints = new Map<string, RowFingerprint>();
  let reused = 0;
  let decoded = 0;
  for (let i = 0; i < plan.order.length; i++) {
    const id = plan.order[i]!;
    const got = read.get(id);
    if (got !== undefined) {
      tasks[i] = got.task; fingerprints.set(id, got.fingerprint);
      if (got.kept) reused += 1; else decoded += 1;
      continue;
    }
    // Not logged and kept: still stored as its object remembers.
    const kept = plan.baseById.get(id);
    const known = kept ? storedFingerprint(kept) : undefined;
    if (kept === undefined || known === undefined) return -1;
    tasks[i] = kept; fingerprints.set(id, known); reused += 1;
  }
  applyLoadedStore(db, { tasks, shadow: { fingerprints, order: plan.order }, registry, reused, logMark: plan.mark }, 'caught up', plan.version);
  storeStats.caughtUpRows += plan.toRead.length;
  return decoded;
}

function readRegistryRows(db: NonNullable<ReturnType<typeof getDb>>): RegistryRows {
  return {
    projects: db.prepare(REGISTRY_SQL.projects).all() as RegistryRows['projects'],
    groups: db.prepare(REGISTRY_SQL.groups).all() as RegistryRows['groups'],
    tiers: db.prepare(REGISTRY_SQL.tiers).all() as RegistryRows['tiers'],
  };
}

/**
 * The plan's rows read and decoded on the loop, CATCH_UP_STATEMENT_ROWS a statement, about
 * CATCH_UP_TURN_MS a turn with a turn of the loop between two, then applied with the registry read
 * then. Every reader and writer of the store waits for it as for a load (it runs as the load in
 * flight, joinBootLoad). The reads are of the plan's state while no commit landed since the plan:
 * this connection's (its change counter), another's (data_version), or a change of the cache (`mark`,
 * taken with the plan), checked at each turn and at the apply. False when one landed, or a row is
 * missing, leaving everything as it was.
 */
async function catchUp(plan: CatchUpPlan, mark: StoreMark): Promise<'applied' | 'lost' | 'out of time'> {
  const db = mark.db;
  const read = new Map<string, CaughtUpRow>();
  const rowsOf = rowsByRowid(db);
  let at = 0;
  while (at < plan.toRead.length) {
    await yieldLoopTurn();
    const turnAt = performance.now();
    if (!markHolds(mark)) return 'lost';
    if (Date.now() >= bootLoadEndsAt) return 'out of time';
    const turnEnds = turnAt + catchUpTurnMs;
    do {
      for (const row of rowsOf(plan.toRead.slice(at, at + CATCH_UP_STATEMENT_ROWS))) read.set(String(row.id), decodeCaughtUp(plan, String(row.id), row));
      at += CATCH_UP_STATEMENT_ROWS;
    } while (at < plan.toRead.length && performance.now() < turnEnds);
    meterTurn(reloadMeter, performance.now() - turnAt);
  }
  await yieldLoopTurn();
  const applyAt = performance.now();
  if (!markHolds(mark) || taskStoreCache !== null) return 'lost';
  // A row of the plan's the reads did not return (the table changed since the plan): not kept as it was.
  if (read.size !== plan.toRead.length) return 'lost';
  const decoded = applyCatchUp(db, plan, read, readRegistryRows(db));
  if (decoded < 0) return 'lost';
  if (reloadMeter) {
    meterTurn(reloadMeter, performance.now() - applyAt);
    reloadMeter.entries = plan.entries;
    logReload(reloadMeter, 'change log', { rowsRead: plan.toRead.length, rowsChanged: decoded, tasks: plan.order.length });
    reloadMeter = null;
  }
  return 'applied';
}

/**
 * A server's reload, from detecting it is needed to a cache that is the file's (bounded: it ends by
 * bootLoadEndsAt, RELOAD_BUDGET_MS after it began, plus one load in place at most). The plan caught
 * up; when a commit landed under it, one more plan (of the snapshot dropped) caught up; with no plan
 * (the log is off or cannot answer through the worker's way), one read of every row through the
 * worker. When that lost to a commit, failed or ran out of its time: every row in place, as before
 * the log (the one load that cannot lose to a commit). Before 2026-12-16 a hung worker held every
 * reader 2 x 30 s, and a stream of commits made 4 catch-ups and 6 worker reads before a load in place.
 */
async function runReload(first: { plan: CatchUpPlan; mark: StoreMark } | null): Promise<BootLoadOutcome> {
  try {
    if (first) {
      if (await catchUp(first.plan, first.mark) === 'applied') return 'applied';
      if (Date.now() < bootLoadEndsAt && taskStoreCache === null) {
        const again = planCatchUp();
        const db = getDb();
        if (again && 'inPlace' in again) {
          if (reloadMeter) reloadMeter.why = `a commit landed under the plan; ${again.inPlace}`;
          return inPlaceForReload(again);
        }
        if (again && db && again.version === readDataVersion(db) && await catchUp(again, storeMark(db)) === 'applied') return 'applied';
      }
      if (reloadMeter) reloadMeter.why = Date.now() < bootLoadEndsAt ? 'a commit landed under each plan' : 'out of its time';
    } else {
      const outcome = await loadOffThread(bootLoadEndsAt, 'reload');
      if (outcome === 'applied' || outcome === 'skipped') return outcome;
      if (reloadMeter) reloadMeter.why = `${reloadMeter.why}; the worker's read ${outcome === 'stale' ? 'lost to a commit' : outcome === 'out of time' ? 'ran out of its time' : 'failed'}`;
    }
  } catch (err) {
    log.task.warn('task store reload off the loop failed; it reads every row in place', { error: err instanceof Error ? err.message : String(err) });
    if (reloadMeter) reloadMeter.why = `${reloadMeter.why}; its read failed`;
  }
  return inPlaceForReload(null);
}

/** The reload's end in place (runReload): every row, unless a load landed meanwhile. */
function inPlaceForReload(plan: InPlace | null): BootLoadOutcome {
  if (taskStoreCache !== null && storeViewCurrent()) { reloadMeter = null; return 'skipped'; }
  const db = getDb();
  if (!db) return 'skipped';
  const meter = reloadMeter;
  reloadMeter = null;
  loadInPlace(db, meter, plan?.changed, plan?.every);
  return 'applied';
}

// ── The boot load: the first full load of a server's start, its rows read off the loop thread ──
/** The boot load while it runs: every reader and writer of the store waits for it (joinBootLoad). */
let bootLoad: Promise<void> | null = null;
/** What the load in flight is: the boot's, or a server's reload (its bound inside a write section is shorter). */
let bootLoadKind: 'boot' | 'reload' = 'boot';
/** The next full load on an empty or stale cache goes through the worker (armTaskStoreBootLoad, prewarmTaskStore). */
let bootLoadArmed = false;
/**
 * A boot load whose reads failed or were all stale arms one more (joinBootLoad); after that a reader
 * loads in place. Set again only by a load that applied (applyLoadedStore), never by an arm: an arm
 * while the one more runs must not allow a third.
 */
let bootLoadRetried = false;
/** A full load applied since the store was reset (the boot's, or one in place): every load after it is a reload. */
let storeLoadedOnce = false;
/** Reads of the rows a write made stale before they were applied, read again this many times in all. */
const BOOT_LOAD_ATTEMPTS = 3;
/**
 * A boot load and the one more it arms read for this long in all, from the first's start: each read's
 * deadline is what is left of it (at most BOOT_LOAD_DEADLINE_MS), and no more load is armed once it
 * is out. 90 s, three reads at their deadline, as before the one more: a reader never waits twice
 * that long for the worker before it loads in place.
 */
let bootLoadBudgetMs = BOOT_LOAD_ATTEMPTS * BOOT_LOAD_DEADLINE_MS;
/** When the reads of the current boot load and its one more must be done by (epoch ms). */
let bootLoadEndsAt = 0;
/**
 * A write section (the store's file lock held) that meets a boot load in flight waits this long for
 * it, then loads in place: a hook process gives up on that lock after 10 s (file-lock.ts).
 */
let bootLoadJoinInLockMs = 5_000;
/** WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0: the boot loads in place on the loop before listen, as before (an instant revert; startTaskStoreLoad). */
const BOOT_LOAD_OFF_LOOP = process.env.WALNUT_TASK_BOOT_LOAD_OFF_LOOP !== '0';
/**
 * A server (enterTaskStoreServerMode): every full load on an empty or stale cache after the boot's
 * (another connection's commit, a reopen, a write section that dropped the cache) is a reload: from
 * the change log, else through the worker, within RELOAD_BUDGET_MS, else in place (runReload). The
 * Mac's server log of 2026-12-15 has 13 such reloads read in place on the loop (3,928 ms in all, the
 * longest 879 ms). A CLI process or a hook (no server mode) still loads in place: it has no loop
 * anyone waits on.
 */
let reloadsOffLoop = false;
/**
 * The boot load and its one more applied nothing (their reads failed, or a commit landed under each,
 * or their time ran out), or a reload's own load in place threw: the next full load reads in place,
 * then off the loop again. Cleared by any load that applied (applyLoadedStore).
 */
let inPlaceLoadOwed = false;

/**
 * A server's start (server.ts startServer's first step, before anything there reads tasks): the
 * store's open work over the whole file leaves the loop (task-db.ts openOffLoop: the row repairs'
 * scans and the WAL's truncation on workers, at the first open only), its first full load is armed
 * (armTaskStoreBootLoad), and every full load after it reads off the loop too (reloadsOffLoop).
 * WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0 turns all of it off, as before; WALNUT_TASK_RELOAD_OFF_LOOP=0 only
 * the reloads.
 */
export function enterTaskStoreServerMode(): void {
  if (!BOOT_LOAD_OFF_LOOP) return;
  openOffLoop();
  armTaskStoreBootLoad();
  // WALNUT_TASK_RELOAD_OFF_LOOP=0: the reloads read in place on the loop, as before 2026-12-15 (an instant revert).
  if (process.env.WALNUT_TASK_RELOAD_OFF_LOOP !== '0' && STORE_CACHE_ENABLED) reloadsOffLoop = true;
  // WALNUT_TASK_CHANGE_LOG=0: a reload reads every row (through the worker), never only the changed ones.
  if (reloadsOffLoop && taskChangeLogEnabled() && !isHostReplica()) changeLogOn = true;
}
// A plugin's own copy of this module in a server's process (lib/server-process.ts): it reads as the server's does.
if (inServerProcess()) enterTaskStoreServerMode();

/**
 * The store's next full load, whoever asks for it first, reads its rows on a worker thread (the boot
 * load; enterTaskStoreServerMode, prewarmTaskStore). 2026-12-13: the one `SELECT * FROM tasks` of a
 * host's start held the loop 4,309 ms (8,853 rows, its file cold), and the first to ask was not the
 * prewarm before listen but a boot step 1,800 lines earlier.
 */
export function armTaskStoreBootLoad(): void {
  if (BOOT_LOAD_OFF_LOOP && STORE_CACHE_ENABLED) bootLoadArmed = true;
}

/** The cache holds the store as the file has it now (no other connection's commit since). */
function storeViewCurrent(): boolean {
  if (taskStoreCache === null) return false;
  const db = getDb();
  if (!db) return false;
  const current = readDataVersion(db);
  return current !== null && current === taskStoreCacheDataVersion;
}

/**
 * The load through the worker to wait for: the one running, or one started now when the boot load is
 * armed or this is a server (reloadsOffLoop), the store's init is done and the cache is empty or
 * stale. Null when there is none: the caller goes on as before (a load in place). Readers (loadStore
 * and the three that read the cache or SQL of their own), writers (before the cross-process file
 * lock, so a hook process's write never waits out the load behind it) and the prewarm all come here.
 */
function joinBootLoad(): Promise<void> | null {
  if (bootLoad !== null) {
    // A load in place landed meanwhile (a section that waited out its bound): nothing to wait for.
    if (storeViewCurrent()) return null;
    return writeLockDepth > 0 ? joinWithin(bootLoad, joinInLockMs(bootLoadKind), bootLoadKind) : bootLoad;
  }
  // A reload: a server's full load after one applied already (the boot's, or one in place).
  const reload = reloadsOffLoop && !inPlaceLoadOwed && storeLoadedOnce;
  if (!(bootLoadArmed || reload) || !initialized || !STORE_CACHE_ENABLED) return null;
  // Loaded already (an earlier full load, or a prewarm armed on a full cache): nothing left to arm for.
  if (storeViewCurrent()) { bootLoadArmed = false; return null; }
  // A reload of the rows changed since the cache's position only, read on the loop a few at a time,
  // as the load in flight below (runReload). Where the log is off, every row through the worker.
  const startedAt = performance.now();
  let planned = reload ? planCatchUp() : null;
  // A commit landed between the plan's reads (they are not one state): one more plan.
  if (planned && !('inPlace' in planned) && planned.version !== readDataVersion(getDb()!)) planned = planCatchUp();
  // Too many rows changed for a catch-up to beat one scan, or the log cannot answer: every row in
  // place now, as before the log (its reader waits about as long as it did then). Its caller finds
  // the cache current.
  if (planned && 'inPlace' in planned) {
    loadInPlace(getDb()!, { startedAt, longestTurnMs: 0, loopMs: 0, why: planned.inPlace, entries: planned.entries }, planned.changed, planned.every);
    return null;
  }
  const plan = planned;
  const planMs = performance.now() - startedAt;
  // Inside a write section the file lock is held. The boot load (its file cold: seconds) never starts
  // there: the section loads in place, as before. A reload does, its pages warm: the section waits for
  // it as for one in flight, at most its bound, then loads in place. Either way the rows it gets are
  // the table's now: no commit landed since the worker's read began, or the load applies nothing.
  if (writeLockDepth > 0 && !reload) return null;
  bootLoadArmed = false;
  if (taskStoreCache !== null) {
    // A catch-up says what it read once applied (applyCatchUp).
    if (!plan) log.task.warn('task store cache dropped: another connection wrote the DB, or it was reopened', {
      cachedDataVersion: taskStoreCacheDataVersion, currentDataVersion: readDataVersion(getDb()!),
    });
    invalidateTaskStoreCache();
  }
  const kind = reload ? 'reload' : 'boot';
  // A reload's own time (RELOAD_BUDGET_MS); the first load of a boot starts the budget its one more shares.
  if (reload) bootLoadEndsAt = Date.now() + reloadBudgetMs;
  else if (!bootLoadRetried) bootLoadEndsAt = Date.now() + bootLoadBudgetMs;
  let outcome = 'failed' as BootLoadOutcome;
  // Taken after the drop above, with the plan's reads: nothing ran between them.
  const first = plan && plan.version === readDataVersion(getDb()!) ? { plan, mark: storeMark(getDb()!) } : null;
  reloadMeter = reload ? { startedAt, longestTurnMs: planMs, loopMs: planMs, why: first ? 'rows changed since the position' : plan ? 'a commit landed between the plan\'s reads' : noPlanWhy, entries: null } : null;
  const load = reload ? runReload(first) : loadOffThread(bootLoadEndsAt, kind);
  const run = load.then((o) => { outcome = o; }, (err) => {
    log.task.warn('task store boot load failed off the loop thread', { load: kind, error: err instanceof Error ? err.message : String(err) });
  }).finally(() => {
    if (bootLoad === run) bootLoad = null;
    // Decided by what this load did, never by the cache now (a write may have dropped what it applied).
    if (outcome === 'applied' || outcome === 'skipped') return;
    // A reload ends in place (runReload): this one's load in place threw. The next reader loads in place itself.
    if (kind === 'reload') { inPlaceLoadOwed = true; return; }
    // Its reads failed, or a commit landed under each: one more load through the worker, which the
    // readers waiting for this one join (afterBootLoad), while the budget lasts; then a load in place.
    if (!bootLoadRetried && Date.now() < bootLoadEndsAt) {
      bootLoadRetried = true;
      bootLoadArmed = true;
      log.task.warn('task store boot load applied nothing; another load off the loop is armed', { load: kind, outcome });
    } else {
      // An arm made while this load ran (a second prewarm or start) starts no third.
      bootLoadArmed = false;
      // A server's next full load reads in place once, then through the worker again.
      inPlaceLoadOwed = reloadsOffLoop;
      log.task.warn('task store boot load applied nothing again, or its time is out; the next reader loads in place on the loop', { load: kind, outcome, retried: bootLoadRetried });
    }
  });
  bootLoad = run;
  bootLoadKind = kind;
  return writeLockDepth > 0 ? joinWithin(run, joinInLockMs(kind), kind) : run;
}

/**
 * How long a write section (the file lock held) waits for a load through the worker before it loads
 * in place: a reload's pages are warm (a reload of 8,853 tasks took 0.4 s on a worker at load 70), so
 * it waits at most RELOAD_JOIN_IN_LOCK_MS of a hook's 10 s on that lock, about what the load in place
 * held it before.
 */
function joinInLockMs(kind: 'boot' | 'reload'): number {
  return kind === 'reload' ? Math.min(bootLoadJoinInLockMs, RELOAD_JOIN_IN_LOCK_MS) : bootLoadJoinInLockMs;
}
const RELOAD_JOIN_IN_LOCK_MS = 1_500;
/**
 * A server's reload takes the ways off the loop (a catch-up from the change log, the worker's read)
 * for at most this long from when it found the cache stale, then loads in place (runReload): about
 * the 1.5 s a write section waits for it, and some 5 to 10 times what a reload of 8,853 tasks took on
 * a worker at load 70 (0.2 to 0.4 s).
 */
export const RELOAD_BUDGET_MS = 2_000;
let reloadBudgetMs = RELOAD_BUDGET_MS;
/** Tests: a reload's time (no argument restores RELOAD_BUDGET_MS). */
export function _setReloadBudgetMsForTesting(ms?: number): void { reloadBudgetMs = ms ?? RELOAD_BUDGET_MS; }

/** `load`, or `ms` of it: then the caller goes on, and loads in place. */
function joinWithin(load: Promise<void>, ms: number, kind: 'boot' | 'reload'): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bound = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      log.task.warn('task store boot load: a write section waited its bound with the file lock held; it loads in place', { load: kind, waitedMs: ms });
      resolve();
    }, ms);
  });
  return Promise.race([load, bound]).finally(() => clearTimeout(timer));
}

/** Tests: the load through the worker in flight, to wait for its end (null when none). */
export function _storeLoadInFlightForTesting(): Promise<void> | null {
  return bootLoad;
}

/** Tests: the bound of joinWithin for a write section. */
export function _setBootLoadJoinInLockMsForTesting(ms: number): void {
  bootLoadJoinInLockMs = ms;
}

/** Tests: the time a boot load and its one more read for in all. */
export function _setBootLoadBudgetMsForTesting(ms: number): void {
  bootLoadBudgetMs = ms;
}

/**
 * Wait for the boot load, when there is one to wait for, and for the one more it arms when it applied
 * nothing. Inside a write section once only: that wait is bounded (joinWithin), and a second would
 * hold the file lock twice the bound, as long as a hook waits for it before it gives up. A second
 * only when the first armed one more (a boot load that applied nothing): a reload arms none, and
 * a commit that lands after it is the caller's to read in place (loadStore), so a reader waits for
 * one reload's bound at most. Before 2026-12-16 such a commit started a second reload with a bound
 * of its own, and a reader under a stream of commits waited for two.
 */
async function afterBootLoad(): Promise<void> {
  const first = joinBootLoad();
  if (!first) return;
  await first;
  if (writeLockDepth > 0 || !bootLoadArmed) return;
  const next = joinBootLoad();
  if (next) await next;
}

/** The store's state when an off-thread read began: its rows are the store's only while every part still holds. */
interface StoreMark { db: NonNullable<ReturnType<typeof getDb>>; version: string | null; changes: number; gen: number }
function storeMark(db: StoreMark['db']): StoreMark {
  return { db, version: readDataVersion(db), changes: totalChanges(), gen: taskStoreGen };
}
/**
 * No commit since the mark: the same connection (not reopened), no other connection's commit
 * (data_version, a replica's copy apply on its own connection among them), no row this connection
 * changed (total_changes), and no snapshot change here (a write's drop or patch). The worker read
 * after the mark, so with no commit since, its rows are the table's now.
 */
function markHolds(mark: StoreMark): boolean {
  const db = getDb();
  return db === mark.db && mark.version !== null && mark.changes >= 0 && readDataVersion(db) === mark.version
    && totalChanges() === mark.changes && taskStoreGen === mark.gen;
}

/**
 * A server's start before it listens (server.ts): the store's init done (its open, migrations and
 * repairs), and its load started through the worker when the cache is empty or stale, never waited
 * for here: every reader and writer joins it, so the first request for tasks answers once it is in,
 * with the whole store. True when a load is in flight. 2026-12-13, a host replica's start: the load
 * took 6.4 s on the worker and listening waited for it.
 */
export async function startTaskStoreLoad(): Promise<boolean> {
  await ensureInit();
  // The switch off: loaded in place on the loop before listen, as before.
  if (!BOOT_LOAD_OFF_LOOP) { await readStoreView(); return false; }
  armTaskStoreBootLoad();
  const running = joinBootLoad();
  // Nothing to load now (the cache is current): nothing is left armed.
  if (!running) bootLoadArmed = false;
  return running !== null;
}

/**
 * The store loaded, waited for: through the worker when the cache is empty or stale (the boot load,
 * armed here too), else the cache. The number of tasks.
 */
export async function prewarmTaskStore(): Promise<number> {
  await ensureInit();
  armTaskStoreBootLoad();
  // Armed for this load only: a cache made stale later reloads as a server's reload does (in place outside a server).
  try { await afterBootLoad(); } finally { bootLoadArmed = false; }
  return (await readStoreView()).tasks.length;
}

/**
 * What a boot load did: applied its rows; found nothing to do (no store open, or a load in place came
 * first); or applied nothing: every read stale, its reads' time out, or a read failed.
 */
type BootLoadOutcome = 'applied' | 'skipped' | 'stale' | 'out of time' | 'failed';

/** Tests: runs between a worker load's last check (markHolds) and its apply (a test commits there). */
let offThreadApplyForTesting: (() => void) | null = null;
export function _onOffThreadApplyForTesting(fn: (() => void) | null): void { offThreadApplyForTesting = fn; }

/**
 * The rows read on a worker, in parts, decoded on the loop in slices, applied in one step when no
 * commit landed since the read began; else read again, BOOT_LOAD_ATTEMPTS in all for a boot load (a
 * reload reads once), each read by its deadline within `endsAt`. When every attempt was stale nothing
 * is applied (a boot load then arms one more while its budget lasts; a reload loads in place).
 */
async function loadOffThread(endsAt: number, kind: 'boot' | 'reload'): Promise<BootLoadOutcome> {
  const reads: number[] = [];
  const reuse = reusableTasks();
  // A reload reads once: when a commit lands under it, it loads in place (runReload).
  const attempts = kind === 'reload' ? 1 : BOOT_LOAD_ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    const db = getDb();
    if (!db || taskStoreCache !== null) return 'skipped';
    const left = endsAt - Date.now();
    if (left <= 0) return 'out of time';
    const mark = storeMark(db);
    const startedAt = Date.now();
    const { rows, registry, logMark } = await readTaskRowsOffThread(db, Math.min(BOOT_LOAD_DEADLINE_MS, left));
    const readMs = Date.now() - startedAt;
    reads.push(readMs);
    // A commit already landed under the read: no decode of rows that will not be applied.
    const meter = kind === 'reload' ? reloadMeter : null;
    const decoded = markHolds(mark) ? { ...(await decodeTaskRowsInSlices(rows, true, BOOT_DECODE_SLICE_MS, reuse, (ms) => meterTurn(meter, ms))), registry, logMark } : null;
    // Checked and applied in one step: nothing runs between.
    if (taskStoreCache !== null) return 'skipped';
    if (decoded === null || !markHolds(mark)) {
      if (attempt < attempts) {
        log.task.info('task store boot load: a commit landed while the rows were read; reading again', { load: kind, attempt, rows: rows.length, readMs });
      } else if (kind === 'boot') {
        // A stream of commits through the whole load (a host replica taking copies at its start): one
        // more load off the loop is armed, then the first reader loads in place.
        log.task.warn('task store boot load: a commit landed under every read', { load: kind, attempts: attempt, rows: rows.length, readMs: reads });
      }
      continue;
    }
    const appliedAt = performance.now();
    offThreadApplyForTesting?.();
    // Tagged with the data_version the read began at (markHolds just found it unchanged): read at the
    // apply, a commit landed since the check would make these rows read as current.
    applyLoadedStore(db, decoded, 'off thread', mark.version ?? undefined);
    const applyMs = Math.round(performance.now() - appliedAt);
    if (kind === 'reload' && reloadMeter) {
      meterTurn(reloadMeter, applyMs);
      logReload(reloadMeter, 'worker', { rowsRead: rows.length, rowsChanged: rows.length - (decoded.reused ?? 0), tasks: rows.length });
      reloadMeter = null;
    } else {
      log.task.info('task store loaded off the loop thread', { load: kind, tasks: rows.length, reused: decoded.reused, readMs, decodeMs: Date.now() - startedAt - readMs - applyMs, applyMs, attempt });
    }
    return 'applied';
  }
  return 'stale';
}

/**
 * A write section's targeted registry SQL (a project's row or settings, a folder record): when it
 * changed anything since `changesAtStart`, the cached registry is read again and the cached rows
 * stay. Before 2026-12-15 such a section left the lock's finally to drop the whole cache (it wrote
 * without re-seeding), and the next reader read every task again: on the Mac a project's settings
 * write (PUT /api/v1/projects/<name>/metadata) was followed by a 430 ms `SELECT * FROM tasks` on the
 * loop. A cache already empty or stale (another connection's commit) is left to that drop.
 */
function registryWritten(changesAtStart: number): void {
  if (totalChanges() === changesAtStart || !storeViewCurrent()) return;
  patchStoreCacheRows([], { registry: true });
}

/** Adopt the shadow built by a transaction that committed successfully. */
function commitRowShadow(): void {
  if (!pendingRowShadow) return;
  rowShadow = 'patchOf' in pendingRowShadow ? patchShadow(pendingRowShadow) : pendingRowShadow;
  pendingRowShadow = null;
  const db = getDb();
  rowShadowDataVersion = db ? readDataVersion(db) : null;
}

/**
 * Drop the shadow after a write that did NOT go through writeStore().
 *
 * The per-row fast paths (updateTaskRaw, updateTasksBulk, addTasksBulk,
 * deleteTasksBulk) issue targeted UPDATE/INSERT/DELETE on OUR OWN connection, so
 * `data_version` does not move and the staleness check can't see them. Without
 * this, the shadow would still claim the pre-patch value and the next
 * writeStore() would skip re-writing a row that genuinely changed. Cost of
 * dropping it: exactly one full rewrite on the next whole-store write.
 */
function invalidateRowShadow(): void {
  rowShadow = null;
  rowShadowDataVersion = null;
  // Invalidate before async lock cleanup lets a result handler read pre-commit task state.
  invalidateTaskStoreCache();
}

/**
 * Bring the cached snapshot and the row shadow up to date for exactly `ids` after
 * a targeted UPDATE/INSERT/DELETE on our own connection, instead of dropping both.
 *
 * Dropping them was the hidden cost of every row-level write: the next reader
 * paid a full `SELECT *` + rowToTask rebuild (6.5k rows, 200-600ms on the event
 * loop) and the next writeStore paid a full fingerprint rewrite, so a phase
 * change on ONE task made every route wait for the whole board. Profiled on the
 * live server 2026-09-29: the task store's whole-table reads and writes were
 * 38-41% of all main-thread CPU, and this rebuild-after-fast-path was a large
 * part of it.
 *
 * Re-reads the rows by id (a missing row means a delete), replaces them in the
 * snapshot, refreshes their fingerprints, and appends new ids to the order (an
 * INSERT takes the highest rowid; an UPDATE keeps its rowid). Falls back to the
 * drop when there is nothing current to patch: no snapshot yet, or a foreign
 * connection committed since it was built (`PRAGMA data_version` moved).
 */
function patchStoreCacheRows(
  ids: readonly string[],
  /** Rows moved to the end of the store in this order (a replica's copy of its leader's order), and whether the registry tables changed. */
  also: { moveToEnd?: readonly string[]; registry?: boolean } = {},
): void {
  if (ids.length === 0 && !also.moveToEnd?.length && !also.registry) return;
  const db = getDb();
  if (!db || !STORE_CACHE_ENABLED || taskStoreCache === null) {
    invalidateRowShadow();
    return;
  }
  const version = readDataVersion(db);
  if (version === null || version !== taskStoreCacheDataVersion) {
    invalidateRowShadow();
    return;
  }
  // The snapshot and the shadow are patched independently. The shadow only
  // exists between whole-store writes (writeStore seeds it, a foreign commit
  // stales it), and tying the snapshot's fate to it made every row write after a
  // boot or a foreign commit drop the snapshot again until the next writeStore:
  // the live server (2026-09-29, first post-fix profile) still spent 1.6% of its
  // main-thread time in loadStore that way. A missing or stale shadow just means
  // the next writeStore does one full pass; the snapshot stays.
  const shadow = version === rowShadowDataVersion ? rowShadow : null;
  if (shadow === null) {
    rowShadow = null;
    rowShadowDataVersion = null;
  }
  const wanted = new Set(ids);
  const unique = [...wanted];
  // The places of the written rows alone: a map of the whole board was most of what a write left as garbage.
  const at = new Map<string, number>();
  for (let i = 0; i < taskStoreCache.tasks.length; i++) {
    const { id } = taskStoreCache.tasks[i]!;
    if (wanted.has(id)) at.set(id, i);
  }
  const removed = new Set<string>();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const rows = db
      .prepare(`SELECT * FROM tasks WHERE id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk) as Record<string, any>[];
    const present = new Map(rows.map((r) => [r.id as string, r]));
    for (const id of chunk) {
      const row = present.get(id);
      if (!row) { removed.add(id); continue; }
      const task = rowToTask(row);
      if (shadow) {
        // The row as stored, as a load's fingerprint is (task-store-load.ts): a row in a form the
        // decoder fills in (a NULL note) is not taken for one that differs from its object.
        const fingerprint = storedRowFingerprint(row);
        shadow.fingerprints.set(id, fingerprint);
        freezeCachedTask(task, fingerprint);
      } else {
        freezeCachedTask(task, undefined);
      }
      const index = at.get(id);
      if (index === undefined) {
        at.set(id, taskStoreCache.tasks.length);
        taskStoreCache.tasks.push(task);
        shadow?.order.push(id);
      } else {
        taskStoreCache.tasks[index] = task;
      }
    }
  }
  if (removed.size > 0) {
    taskStoreCache.tasks = taskStoreCache.tasks.filter((t) => !removed.has(t.id));
    if (shadow) {
      shadow.order = shadow.order.filter((id) => !removed.has(id));
      for (const id of removed) shadow.fingerprints.delete(id);
    }
  }
  if (also.moveToEnd?.length) {
    const move = new Set(also.moveToEnd);
    const byId = new Map(taskStoreCache.tasks.map((t) => [t.id, t]));
    taskStoreCache.tasks = [
      ...taskStoreCache.tasks.filter((t) => !move.has(t.id)),
      ...also.moveToEnd.map((id) => byId.get(id)).filter((t): t is Task => t !== undefined),
    ];
    if (shadow) shadow.order = [...shadow.order.filter((id) => !move.has(id)), ...also.moveToEnd.filter((id) => shadow.fingerprints.has(id))];
  }
  if (also.registry) {
    const registry = readRegistryTables(db);
    delete taskStoreCache.projects; delete taskStoreCache.task_groups; delete taskStoreCache.custom_tiers;
    Object.assign(taskStoreCache, registry);
  }
  taskStoreGen += 1;
  // The lock's finally keeps a snapshot its section re-seeded; this counts as one.
  taskStoreCacheSeeded += 1;
}

/**
 * TEST ONLY: give a task an outside service and identity directly, as a synced fixture. No
 * write path does this (prepareRawUpdate drops a raw `source` naming a new service); a real task
 * is synced at its birth or by releaseSyncHold. Listed in tests/core/task-source-write-ratchet.test.ts.
 */
export async function _setSourceForTesting(id: string, source: TaskSource, ext?: Record<string, unknown>): Promise<Task> {
  return withWriteLock(async () => {
    const store = await readStore();
    const task = store.tasks.find((t) => t.id === id);
    if (!task) throw new Error(`No task ${id}`);
    task.source = source;
    if (ext !== undefined) task.ext = ext;
    await writeStore(store);
    return task;
  });
}

/** TEST ONLY: a whole-store write of `store` inside a section already open (_writeSectionForTesting). */
export async function _writeStoreInSectionForTesting(store: TaskStore): Promise<void> { await writeStore(store); }
/** TEST ONLY: readStore's copy of the whole store, as a helper gets it. */
export async function _readStoreForTesting(): Promise<TaskStore> { return readStore(); }
/** TEST ONLY: a whole-store write of `store` under the write lock; `between` runs after the write
 *  judged its unchanged tasks and before its transaction. */
export async function _writeStoreForTesting(store: TaskStore, between?: () => void): Promise<void> {
  await withWriteLock(async () => {
    betweenJudgeAndWriteForTesting = between ?? null;
    try { await writeStore(store); } finally { betweenJudgeAndWriteForTesting = null; }
  });
}
let betweenJudgeAndWriteForTesting: (() => void) | null = null;
/** TEST ONLY: make the committed shadow's row for `id` disagree with the row (a column's value), as a
 *  judgement the freeze got wrong would leave it. False when there is no committed shadow row. */
export function _plantShadowMismatchForTesting(id: string, column: string, value: unknown): boolean {
  const fingerprint = rowShadow?.fingerprints.get(id) as unknown[] | undefined;
  const at = INSERT_COLS.indexOf(column);
  if (!fingerprint || at < 0) return false;
  fingerprint[at] = value;
  return true;
}
/** TEST ONLY: the row shadow's state, for a check that a load did or did not seed one. */
export function _rowShadowForTesting(): { rows: number } | null {
  return rowShadow ? { rows: rowShadow.fingerprints.size } : null;
}

/** Tests: the store's init has ended. */
export function _initializedForTesting(): boolean {
  return initialized;
}

/** Tests: `fn` as a write section's body, as a writer runs one (after the init, under the write lock). */
export function _writeSectionForTesting<T>(fn: () => Promise<T>): Promise<T> {
  return withWriteLock(fn);
}

/** Reset internal flags for test isolation (call in beforeEach). */
export function _resetForTesting(): void {
  initialized = false;
  taskStoreCache = null;
  taskStoreCacheDataVersion = null;
  taskStoreGen += 1;
  for (const key of Object.keys(storeStats) as (keyof typeof storeStats)[]) storeStats[key] = 0;
  rowShadow = null;
  rowShadowDataVersion = null;
  pendingRowShadow = null;
  writeLockDepth = 0;
  initInFlight = null;
  writersWaitingForInit = 0;
  initQueue = Promise.resolve();
  bootLoad = null;
  bootLoadKind = 'boot';
  bootLoadArmed = false;
  bootLoadRetried = false;
  storeLoadedOnce = false;
  reloadsOffLoop = false;
  inPlaceLoadOwed = false;
  droppedTasks = null;
  droppedLog = null;
  cacheLog = null;
  changeLogOn = false;
  catchUpInPlaceAbove = CATCH_UP_IN_PLACE_ABOVE_ROWS;
  catchUpTurnMs = CATCH_UP_TURN_MS;
  reloadMeter = null;
  bootLoadEndsAt = 0;
  reloadBudgetMs = RELOAD_BUDGET_MS;
  offThreadApplyForTesting = null;
  fullCompareEveryMs = null;
  fullCompareRetryMs = FULL_COMPARE_RETRY_MS;
  fullCompareStaleMs = FULL_COMPARE_STALE_MS;
  resetFullCompare();
  bootLoadBudgetMs = BOOT_LOAD_ATTEMPTS * BOOT_LOAD_DEADLINE_MS;
  bootLoadJoinInLockMs = 5_000;
  _resetRowRepairsForTesting();
  sessionHistoryReady = false;
  sessionHistoryError = undefined;
  // Statements are bound to a connection the caller is about to replace.
  findByExtIdStmts.clear();
  findByExtIdStmtsDb = null;
}

// ── Write lock: serializes all read-modify-write operations ──
// Two layers: in-process promise chain + cross-process file lock.
// The promise chain prevents concurrent async operations within the server.
// The file lock prevents races with hook child processes (on-stop, on-compact).
let writeLock: Promise<void> = Promise.resolve();
let sessionHistoryReady = false;
let sessionHistoryError: unknown;
const taskReplicaApply = new AsyncLocalStorage<true>();
/**
 * The write section whose body the caller runs in (withWriteLockNow), through its awaits: how the
 * store's init knows it was asked for from inside a section, where its own locked steps would wait
 * for the lock that section holds (ensureInit, initLocked). `open` until that body ends: work the
 * body started and did not await runs on after it with the same store value, outside the lock.
 */
const writeSection = new AsyncLocalStorage<{ open: boolean; init: Promise<void> | null }>();
/** The caller is a write section's body, still running: it holds the write lock. */
function inWriteSection(): boolean {
  return writeSection.getStore()?.open === true;
}

function historySessionDb(): ReturnType<typeof sessionDbHandle> {
  if (sessionHistoryError) throw new OrgError('router_history_unreadable', 503,
    `The legacy session history could not be read (${sessionHistoryError instanceof Error ? sessionHistoryError.message : String(sessionHistoryError)}). This history write was refused; retry after repairing the store.`);
  return sessionDbHandle();
}
// Depth of the currently-executing locked section. The lock serializes, so this
// is 0 or 1 in practice; it exists so a helper reachable BOTH from inside a
// locked section and from a bare call can avoid self-deadlocking (the file lock
// is not re-entrant — a nested acquire waits out the full 10s timeout and
// throws).
let writeLockDepth = 0;

/**
 * Run `fn` under the write lock, after the store's init: a section never starts before it, so the
 * init (whose own steps take the lock) never waits behind one, and a writer that comes first
 * waits for the init like a reader.
 */
function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  noteStoreWorkStart('tasks');
  // In call order: while any writer still waits for the init's promise, a later one queues behind it
  // there, never ahead of it on the lock (the init sets `initialized` a few ticks before its waiters run).
  if (initialized && writersWaitingForInit === 0) return withWriteLockNow(fn);
  writersWaitingForInit += 1;
  // `placed` settles once this writer has its place on the lock (withWriteLockNow takes it at once),
  // so the next one takes the place after it; the section itself runs in the chain.
  const placed = initQueue.then(() => ensureInit()).then(
    () => { writersWaitingForInit -= 1; return { section: withWriteLockNow(fn) }; },
    (err: unknown) => { writersWaitingForInit -= 1; throw err; },
  );
  // The queue goes on after a failure (each writer gets its own).
  initQueue = placed.then(() => undefined, () => undefined);
  return placed.then((p) => p.section);
}
/** Writers that asked before the init ended and have not taken their place on the lock yet. */
let writersWaitingForInit = 0;
/** Their order: each takes its place on the lock after the one before it. */
let initQueue: Promise<unknown> = Promise.resolve();

const taskWriteListeners = new Set<() => void>();
/** Called after every locked section of this process's task store, whether or not its write raises an event. Returns the stop. */
export function onTaskStoreWrite(cb: () => void): () => void {
  taskWriteListeners.add(cb);
  return () => { taskWriteListeners.delete(cb); };
}

function withWriteLockNow<T>(fn: () => Promise<T>): Promise<T> {
  const prev = writeLock;
  let resolve: () => void;
  writeLock = new Promise<void>((r) => { resolve = r; });
  // Every section is kept work until it ends, whoever started it: a write nobody awaits is waited for before its store goes.
  void keepStoreWork(writeLock);
  // Invalidate the whole-store read cache after a locked mutation that changed
  // rows without re-seeding it. Writers that end in writeStore() or
  // patchStoreCacheRows() re-seed (see taskStoreCacheSeeded); targeted registry
  // SQL does not, so this hook keeps the cache correct for it without
  // enumerating writers. A section that wrote nothing (a compare-and-set that
  // found stale state, a writer whose task is gone, a read under the lock) left
  // the snapshot true, and SQLite's own change counter is how it proves that; a
  // rolled-back section still counts as changed and takes the drop.
  let seededAtStart = -1;
  let changesAtStart = -1;
  return prev
    // The boot load first, outside the cross-process file lock: a hook process gives up on that lock
    // after 10 s (file-lock.ts), and a cold load takes seconds.
    .then(() => afterBootLoad())
    .then(() => withFileLock(TASKS_FILE, async () => {
      if (!sessionHistoryReady && !isHostReplica() && !taskReplicaApply.getStore()) {
        try {
          await runSessionMigrationIfNeeded();
          sessionHistoryReady = true;
          sessionHistoryError = undefined;
        } catch (error) { sessionHistoryError = error; }
      }
      seededAtStart = taskStoreCacheSeeded;
      changesAtStart = totalChanges();
      writeLockDepth += 1;
      const section = { open: true, init: null };
      try { return await writeSection.run(section, fn); } catch (error) {
        noteFrozenWriteError(error, 'task write lock');
        // A rejected whole-store mutation may have changed a shared value before its first SQL write,
        // so the cache goes, a frozen-write error too: that error proves only that one write hit a
        // frozen object, and the cache also holds parts that are not frozen (a service's unstored
        // slice, a row the freeze could not hold, the registry), which the section may have changed
        // before it. The cost: the next read reloads every task (374 to 440 ms on the user's 8.9k).
        invalidateTaskStoreCache();
        throw error;
      } finally { section.open = false; writeLockDepth -= 1; }
    }))
    .finally(() => {
      // The next section waits on this resolve, so nothing before it may skip it:
      // a throw here once left every later task read and write waiting forever.
      try {
        if (taskStoreCacheSeeded === seededAtStart && totalChanges() !== changesAtStart) invalidateTaskStoreCache();
      } finally {
        resolve!();
        for (const cb of taskWriteListeners) { try { cb(); } catch { /* one listener never stops the others */ } }
      }
    });
}

/**
 * Rows this connection has changed since it opened (SQLite's counter); -1 without a
 * connection. Never throws: getDb() rethrows a failed open, and this runs where the
 * write lock is taken and released (2026-10-28: one failed open hung every later write).
 */
function totalChanges(): number {
  try {
    const db = getDb();
    if (!db) return -1;
    return db.prepare('SELECT total_changes() AS n').pluck().get() as number;
  } catch {
    return -1;
  }
}

/** The store's init while it runs: every caller shares it (one truncation, one scan, one rewrite, one seed look). */
let initInFlight: Promise<void> | null = null;

/**
 * The store's init, once: whoever asks first starts it, everyone else waits for that one, and a
 * failure is not kept (the next caller tries again). No write section starts before it ended
 * (withWriteLock waits for it first), so the init's own sections never queue behind a caller.
 * An init that keeps failing fails every write too, each running it again: only before listen, as
 * the server's prewarm awaits the same init and does not listen without it.
 *
 * Asked from inside a write section, the store not initialized: a section that took its place on
 * the lock before the store was reset (_resetForTesting under a write still in flight) runs after
 * the reset, and its body's first read asks here. The shared init's locked steps wait for the lock
 * that section holds, so waiting for the shared init there waits for itself, and every later reader
 * and writer behind it (2026-12-14: 46 tests of one file timed out behind one such section). The
 * section runs the init itself instead, once for the section, its locked steps under the lock it
 * already holds (initLocked). The shared init may run beside it: its locked steps wait for the lock
 * and judge again under it, but the unlocked ones (the legacy JSON import, the memory dir move) are
 * not made to run twice at once, which only a reset under a write can cause, never a server.
 */
function ensureInit(): Promise<void> {
  noteStoreWorkStart('tasks');
  if (initialized) return Promise.resolve();
  const section = writeSection.getStore();
  if (section?.open) {
    // One a section: its body's reads side by side share it, so its locked steps never run two at once.
    if (!section.init) {
      storeStats.initsInsideSection += 1;
      section.init = runInit().finally(() => { section.init = null; });
    }
    return section.init;
  }
  initInFlight ??= runInit().finally(() => { initInFlight = null; });
  return initInFlight;
}

/**
 * One of the init's steps under the write lock. No section starts before the init ended
 * (withWriteLock waits for it), and nothing on the init's own path asks for the init again, so it
 * never waits behind itself; a section that was placed before a reset runs the init itself. Keep `fn`'s DB work inside one `dbTransaction` and do any awaits before it; the
 * row repairs take it once per batch (task-db.ts repairOwedRows).
 */
function initLocked<T>(fn: () => Promise<T>): Promise<T> {
  // An init run by a write section's own body (ensureInit): that section holds the lock.
  if (inWriteSection()) return fn();
  return withWriteLockNow(fn);
}

async function runInit(): Promise<void> {
  // A host's task store is a copy (getDb makes its one dir): the rest of the
  // data tree, the run dir's streams and images, the seeded config.yaml and
  // MEMORY.md are the full server's (server.ts runs initDirectories at its
  // boot), never the light host server's on its first copy round.
  if (!isHostReplica()) await initDirectories();
  // A server's start: the open's WAL truncation first, on a worker (task-db.ts).
  await truncateWalBeforeOpen();
  // Open the SQLite handle (creates schema on first touch) and run the
  // one-shot JSON→SQLite migration if the DB is still empty. Both are
  // idempotent no-ops on subsequent calls.
  getDb();
  // A host replica's task store is a copy of the Mac's, written only by the
  // follower apply connection (replica/copy-guard.ts): the Mac already ran
  // these, and here they would write the copy.
  if (!isHostReplica()) {
    await runMigrationIfNeeded();
    // After the import: rows a legacy tasks.json brought are repaired at this start too.
    await repairOwedRowsLocked();
    // One-shot: memory/projects/<cat>/<proj>/ → <proj>/ (marker-guarded no-op
    // after the first pass). Lives here because every project-memory reader
    // goes through a task lookup first.
    await migrateProjectMemoryDirs();
    await migrateInboxProjectLocked();
    await seedProjectsFromConfig();
  }
  initialized = true;
}

/**
 * The row repairs a server's first open left owed (task-db.ts repairOwedRows: NULL timestamps, tags
 * not in key:value form): their scan on a worker thread, unlocked; the rewrite of the rows it found
 * in batches, each under the write lock, like the steps below (no other section runs before the
 * init ends, so no whole-store write runs on a snapshot from before it). Never blocks the start: a failure is logged with what is left, which waits for
 * the next start (or for a CLI command's open, which repairs in place).
 */
async function repairOwedRowsLocked(): Promise<void> {
  try {
    const fixed = await repairOwedRows(initLocked);
    if (fixed && (fixed.timestamps > 0 || fixed.tags > 0)) {
      invalidateRowShadow();
      invalidateTaskStoreCache();
    }
  } catch (err) {
    // A batch that committed before the failure changed rows the cache may hold.
    invalidateRowShadow();
    invalidateTaskStoreCache();
    log.task.warn('task store row repairs failed; what is left waits for the next start', {
      error: err instanceof Error ? err.message : String(err), left: rowRepairsLeft(),
    });
  }
}

/**
 * The Inbox is a real project (inbox-project.ts): its row exists and no task is left without
 * a project. Under the write lock, like the seed below, so a concurrent whole-store write
 * cannot reinsert a row from a snapshot taken before the move.
 */
async function migrateInboxProjectLocked(): Promise<void> {
  await initLocked(async () => {
    const result = await migrateInboxProject(getDb()!, path.dirname(TASK_DB_PATH));
    if (result.created || result.taskIds.length || result.folderIds.length) {
      invalidateRowShadow();
      invalidateTaskStoreCache();
    }
  });
}

/**
 * Idempotently seed task_projects rows that must exist:
 *   - every `plugins.<id>.project` reservation (source = <plugin id>)
 *   - every distinct non-empty project already present on tasks (source derived
 *     from that task's source) — heals a restore that dropped the registry table
 *     but kept task rows.
 *
 * Plugin reservations take precedence over task-derived sources. An existing row
 * is never rewritten: the registry is the claim of record, and the v5 migration
 * already resolved conflicts once.
 *
 * The Inbox's row is made by migrateInboxProject, local; a plugin reserving its name is
 * never let claim it.
 *
 * Runs under the write lock (initLocked: no other section runs before the init ends).
 * Unlocked, its read-then-INSERT raced
 * a concurrent writeStore(), whose registry rewrite is DELETE-then-reinsert from a
 * snapshot: the seeded rows could be wiped, or the seed could re-add a row that
 * snapshot had legitimately dropped.
 */
async function seedProjectsFromConfig(): Promise<void> {
  const config = await getConfig(); // await BEFORE the lock/transaction
  // A server's start: what is missing is found by a look on a worker, unlocked, before any lock (the
  // tasks' projects are a scan of every row, which on the loop read a cold file's pages for 49 to
  // 132 ms of a leader's start, 8,853 rows, 2026-12-13, and 4 MB in one call once the store was
  // read). Nothing missing: no lock, no transaction. Missing: under the lock each name is judged
  // again by the registry and the project index, never by that scan. The look failed: the seed's
  // transaction on the loop, as before.
  let found: ProjectToSeed[] | null = null;
  if (openOffLoopArmed()) {
    try {
      const [projectRows, existingRows] = await readOffThread(getDb()!, [
        { sql: SEED_PROJECTS_SQL },
        { sql: 'SELECT name FROM task_projects' },
      ], { deadlineMs: SEED_LOOK_DEADLINE_MS });
      const existing = new Set(((existingRows ?? []) as { name: string }[]).map((r) => r.name.trim().toLowerCase()));
      found = projectsToSeed(config, projectRows as SeedProjectRow[], existing, true);
      if (found.length === 0) return;
    } catch (err) {
      log.task.warn('seedProjectsFromConfig: the look off the loop failed; the seed reads on the loop', { error: err instanceof Error ? err.message : String(err) });
    }
  }
  return initLocked(async () => {
    const db = getDb()!;
    let added = 0;
    dbTransaction((handle) => {
      const existingRows = handle.prepare('SELECT name FROM task_projects').all() as { name: string }[];
      const existing = new Set(existingRows.map((r) => r.name.trim().toLowerCase()));
      let desired: ProjectToSeed[];
      if (found) {
        // The look's names, each judged again now: still not in the registry, and (a task's project)
        // still on a task.
        const onTask = handle.prepare('SELECT 1 FROM tasks WHERE project = ? LIMIT 1');
        desired = found.filter((p) => !existing.has(p.name.toLowerCase()) && (p.fromTask === undefined || onTask.get(p.fromTask) !== undefined));
      } else {
        const seedRows = handle.prepare(SEED_PROJECTS_SQL).all() as SeedProjectRow[];
        desired = projectsToSeed(config, seedRows, existing, true);
      }
      if (desired.length === 0) return;
      const nextOrder = (handle
        .prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM task_projects')
        .get() as { next: number }).next;
      const stmt = handle.prepare(
        'INSERT INTO task_projects (name, source, order_index) VALUES (?, ?, ?) ON CONFLICT(name) DO NOTHING'
      );
      let idx = nextOrder;
      for (const { name, source } of desired) {
        stmt.run(name, source, idx);
        idx += 1;
        added += 1;
      }
    });
    void db;
    if (added === 0) return;
    // Only the registry changed; the row shadow covers `tasks` rows, so it stays valid.
    invalidateTaskStoreCache();
    log.task.info('seeded task_projects', { added });
  });
}

/** The tasks' projects the seed judges. */
const SEED_PROJECTS_SQL = "SELECT project, source, COUNT(*) AS n FROM tasks WHERE project IS NOT NULL AND project != '' GROUP BY project, source ORDER BY n DESC";
type SeedProjectRow = { project: string; source: string; n: number };
/** The seed's look on a worker is short: the start waits for it (a cold file's scan took 132 ms on the loop). */
const SEED_LOOK_DEADLINE_MS = 5_000;

/** A registry row the seed adds; `fromTask`: the project as a task stores it (none for a plugin's reservation). */
type ProjectToSeed = { name: string; source: TaskSource; fromTask?: string };

/** The registry rows the seed would add (seedProjectsFromConfig); `warn`: log the names it skips. */
function projectsToSeed(config: Awaited<ReturnType<typeof getConfig>>, seedRows: readonly SeedProjectRow[], existing: ReadonlySet<string>, warn: boolean): ProjectToSeed[] {
  const desired: ProjectToSeed[] = [];
  const seen = new Set<string>();
  const addIfNew = (rawName: string, source: TaskSource, fromTask?: string) => {
    const name = (rawName ?? '').trim();
    if (isInboxProject(name)) return; // its row is migrateInboxProject's, and always local
    // Seeding reads UNVALIDATED names (plugin config + raw task rows), so
    // without this gate a bad name that reached a task row by any legacy
    // path gets laundered into the registry on the next boot. Skip, don't
    // throw — this runs on the ensureInit path and must never block boot.
    try {
      assertValidProjectName(name);
    } catch (err) {
      if (warn) {
        log.task.warn('seedProjectsFromConfig: skipping invalid project name', {
          name, source, err: String(err),
        });
      }
      return;
    }
    const key = name.toLowerCase();
    if (seen.has(key) || existing.has(key)) return;
    seen.add(key);
    desired.push({ name, source, ...(fromTask !== undefined ? { fromTask } : {}) });
  };

  const plugins = (config.plugins ?? {}) as Record<string, Record<string, unknown>>;
  for (const [pluginId, cfg] of Object.entries(plugins)) {
    const reserved = (cfg as Record<string, unknown>).project;
    if (typeof reserved === 'string' && reserved) addIfNew(reserved, pluginId as TaskSource);
  }

  for (const row of seedRows) {
    addIfNew(row.project, (row.source as TaskSource) ?? 'local', row.project);
  }
  return desired;
}

/** Parse a task_projects.metadata JSON blob. Corrupt JSON degrades to "no
 *  metadata" rather than taking the whole store read down. */
function parseProjectMetadataJson(
  raw: string | null | undefined,
  project: string,
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch (err) {
    log.task.warn('task_projects: metadata JSON parse failed', { project, err: String(err) });
  }
  return undefined;
}

const VALID_PRIORITIES_SET = new Set<string>(VALID_PRIORITIES_ARRAY);

/** Sanitize a priority value — maps legacy values to new 3-tier system, unknown → 'none'. */
function sanitizePriority(p: string | undefined): TaskPriority {
  if (!p) return 'none';
  if (VALID_PRIORITIES_SET.has(p)) return p as TaskPriority;
  // Legacy migrations
  if (p === 'high') return 'immediate';
  if (p === 'medium' || p === 'low') return 'backlog';
  return 'none';
}

// ── Store I/O ──────────────────────────────────────────────────────────────
// Whole-store reads return the "legacy" TaskStore shape (version + tasks[] +
// projects{}) so the helper functions below can keep using
// store.tasks.filter / store.projects without restructuring. Per-row hot
// paths (updateTaskRaw, *Bulk) query rows directly and never go through here.
//
// ⚠️ DESIGN DEBT — that "read the whole store, filter in JS" shape is a leftover
// from the tasks.json era and is the wrong shape for SQLite. The helpers below
// (completeTask, addNote, linkSession, search's expandChildTasks, …) each pull
// all ~3000+ task rows + per-row JSON.parse just to touch one or a handful.
// The CORRECT fix is to push predicates into SQL (`WHERE id=?`, `WHERE
// parent_task_id=?`, indexed lookups) per call site, like updateTaskRaw/*Bulk
// already do. The read cache below is a deliberate STOPGAP that removes the
// acute cost (re-scanning per request), NOT the rewrite. See the approved plan
// in project memory: task_storage_root_cause_and_sqlite_plan.

/** Who asks for a copy of the whole store (memory-ledger.ts copyCallerCounter). */
const noteTaskCopy = copyCallerCounter('taskCopies');

/**
 * Whole-store read. Served from an in-process cache invalidated on every write
 * (withWriteLock.finally). Returns per-call ISOLATED clones — the canonical
 * cached store is never handed out, because the many exported helpers below
 * read-modify-write `store.tasks` in place before calling writeStore(). Cloning
 * (shallow per task object + fresh array/projects) is far cheaper than the
 * `SELECT *` + per-row rowToTask JSON.parse this cache replaces.
 *
 * NOTE: the cache addresses the REPETITION of the scan, not the scan itself —
 * see the DESIGN DEBT note above for the proper per-call-site SQL-pushdown fix.
 */
async function readStore(): Promise<TaskStore> {
  // Before the await: the frames above are the readers that asked.
  noteTaskCopy();
  const store = await loadStore();
  if (!STORE_CACHE_ENABLED) return store;
  storeStats.cloneReads += 1;
  storeStats.copiedRows += store.tasks.length;
  return cloneTaskStore(store);
}

/**
 * The canonical snapshot itself, for READ-ONLY helpers (getTask, listTasks, the
 * board counts, …). Its tasks are the cache's own objects, typed read only
 * (FrozenTask), so a change to one fails tsc; nearly all are frozen top level and
 * nested (task-cache-rows.ts) and a change throws in production, but not all (a
 * service's unstored slice, a row holding a value freezing cannot hold, the
 * switch off), nor its registry objects. Never hand a task or array from it to a
 * caller: clone what you return (cloneTask) and never sort the array in place. Every one of those
 * helpers used to pay cloneTaskStore() (6.5k object spreads) to return one row
 * or a derived count.
 */
async function readStoreView(): Promise<FrozenStore> {
  storeStats.viewReads += 1;
  return loadStore();
}

/** Ids of the tasks a plugin keeps to its own view (Task.plugin_only), read off the cached
 *  snapshot without copying it: the general surfaces drop these rows. `testViewer`: a test
 *  run's own request, which sees test tasks (test-run.ts), so they are not among them. */
export async function pluginOnlyTaskIds(opts: { testViewer?: boolean } = {}): Promise<Set<string>> {
  const store = await readStoreView();
  const ids = new Set<string>();
  for (const t of store.tasks) if (t.plugin_only && !(opts.testViewer && isTestRunTask(t))) ids.add(t.id);
  return ids;
}

/**
 * The store as readStoreView hands it out: the canonical snapshot, its tasks the cache's frozen
 * objects (FrozenTask). Its registry objects are the cache's too: read them, never change them.
 */
type FrozenStore = Omit<TaskStore, 'tasks'> & { readonly tasks: readonly FrozenTask[] };

/**
 * One task copy, the same shape readStore's clone hands out: getTask, listTasks, getChildTasks
 * and the board's lists return these. A SHALLOW clone: its own fields are the caller's to set or
 * replace, but its nested arrays and objects (tags, session_ids, ext, …) are the cache's frozen
 * ones, typed as mutable because 425 call sites pass these to `Task` parameters (2026-12-12): an
 * in-place change of one (`task.tags.push(x)`, `task.ext.y = z`) throws in production and is
 * refused by tests/core/frozen-task-writes-ratchet.test.ts. Replace the nested value instead.
 */
function cloneTask(task: FrozenTask): Task {
  return { ...task } as Task;
}

/**
 * The cached snapshot's id index (exact ids only; prefixes still scan): the frozen cached objects
 * themselves. getTask() is called from ~40 files, so most task writes are followed by a read of it:
 * it is the one id map every reader of the snapshot shares, never one of its own.
 */
async function taskIndex(): Promise<ReadonlyMap<string, FrozenTask>> {
  const store = await loadStore();
  if (!STORE_CACHE_ENABLED) return new Map(store.tasks.map((t) => [t.id, t]));
  return tasksByIdOf(snapshotOf(store.tasks as readonly Task[]));
}

/**
 * The canonical store ONLY if the cache holds it and no other connection has
 * committed since; null otherwise, never a scan. For a reader with a cheaper
 * cold path of its own (the composable query's SQL pushdown).
 */
function peekStoreView(): TaskStore | null {
  if (!STORE_CACHE_ENABLED || taskStoreCache === null) return null;
  const db = getDb();
  if (!db) return null;
  const current = readDataVersion(db);
  if (current === null || current !== taskStoreCacheDataVersion) return null;
  if (cacheUnstoredGen !== unstoredGeneration()) { taskStoreCache = withUnstored(taskStoreCache); taskStoreGen += 1; }
  return taskStoreCache;
}

/** The registry tables as loadStore holds them: a key only when its table has rows. */
function readRegistryTables(db: NonNullable<ReturnType<typeof getDb>>): Pick<TaskStore, 'projects' | 'task_groups' | 'custom_tiers'> {
  return registryOfRows({
    projects: db.prepare(REGISTRY_SQL.projects).all() as RegistryRows['projects'],
    groups: db.prepare(REGISTRY_SQL.groups).all() as RegistryRows['groups'],
    tiers: db.prepare(REGISTRY_SQL.tiers).all() as RegistryRows['tiers'],
  });
}

/** The registry tables' rows as a load reads them (here, or with the rows on a worker: task-store-load.ts). */
function registryOfRows(rows: RegistryRows): Pick<TaskStore, 'projects' | 'task_groups' | 'custom_tiers'> {
  const projectRows = rows.projects;
  const projects: Record<string, ProjectRecord> = {};
  for (const row of projectRows) {
    const metadata = parseProjectMetadataJson(row.metadata, row.name);
    projects[row.name] = {
      source: row.source as TaskSource,
      ...(row.order_index != null ? { order_index: row.order_index } : {}),
      ...(metadata ? { metadata } : {}),
    };
  }

  const groupRows = rows.groups;
  const taskGroups: Record<string, TaskGroupRecord> = {};
  for (const row of groupRows) {
    taskGroups[row.id] = {
      label: row.label,
      project: projectOrInbox(row.project),
      ...(row.parent_id ? { parent_id: row.parent_id } : {}),
      ...(row.hidden ? { hidden: true } : {}),
    };
  }

  const tierRows = rows.tiers;
  const customTiers: CustomTierRecord[] = tierRows.map((row) => ({ id: row.id, label: row.label }));
  return {
    ...(Object.keys(projects).length > 0 ? { projects } : {}),
    ...(Object.keys(taskGroups).length > 0 ? { task_groups: taskGroups } : {}),
    ...(customTiers.length > 0 ? { custom_tiers: customTiers } : {}),
  };
}

/** The canonical store: the cache while it is current, else a fresh scan that re-seeds it. */
async function loadStore(): Promise<TaskStore> {
  await ensureInit();
  // The boot load: wait for it (or start it) rather than scan the table on the loop beside it.
  await afterBootLoad();
  if (STORE_CACHE_ENABLED && taskStoreCache !== null) {
    // Trust the cache only while no OTHER connection has committed since it was
    // filled (same trust boundary as rowShadowIfCurrent — see the cache decl).
    const current = readDataVersion(getDb()!);
    if (current !== null && current === taskStoreCacheDataVersion) {
      if (cacheUnstoredGen !== unstoredGeneration()) { taskStoreCache = withUnstored(taskStoreCache); taskStoreGen += 1; }
      return taskStoreCache;
    }
    // A server's reload says so in its own line, below. The load in place drops the stale cache.
    if (!(reloadsOffLoop && storeLoadedOnce)) log.task.warn('task store cache dropped: another connection wrote the DB, or it was reopened', {
      cachedDataVersion: taskStoreCacheDataVersion, currentDataVersion: current,
    });
  }
  const meter: ReloadMeter | null = reloadsOffLoop && storeLoadedOnce
    ? { startedAt: performance.now(), longestTurnMs: 0, loopMs: 0, why: inPlaceLoadOwed ? 'the last load off the loop applied nothing' : 'a write section loads in place', entries: null }
    : null;
  return loadInPlace(getDb()!, meter);
}

/**
 * Every row read and decoded on the loop, in one read transaction: the load in place, as before the
 * change log. `meter`: a server's reload, for its log line. `known`: the ids its plan already read
 * from the log (only the entries after them are read here); `every`: its plan found every cached row
 * most likely changed (every row decoded, nothing kept). The rows the log does not name are kept from
 * the snapshot dropped (droppedTasks) with no compare; without the log, each is compared with it.
 */
function loadInPlace(db: NonNullable<ReturnType<typeof getDb>>, meter: ReloadMeter | null, known?: LoggedChanges, every?: boolean): TaskStore {
  // A stale cache becomes the snapshot dropped, with its position (a load keeps from it).
  if (taskStoreCache !== null) invalidateTaskStoreCache();
  const loadAt = performance.now();
  // Before the rows: the snapshot is no older than this data_version and complete through at least
  // this position of the change log. Read after the decode, a commit landed meanwhile would make the
  // older rows read as current, and their changes never read again.
  const version = readDataVersion(db) ?? undefined;
  // Nothing kept: the dropped snapshot is let go before the read (its tasks are garbage, as before the log).
  if (every) droppedTasks = null;
  // One snapshot (a read transaction): the log's position, the ids it says changed since the dropped
  // snapshot's, and the rows. Not IMMEDIATE: a read takes no write lock.
  const { logMark, rows: taskRows, changed } = db.transaction(() => {
    const mark = readChangeLogMark(db);
    const rows = db.prepare('SELECT * FROM tasks').all() as Record<string, any>[];
    return { logMark: mark, rows, changed: !every && droppedTasks && STORE_FREEZE_ENABLED && mark ? changedSinceDropped(db, mark, known) : null };
  }).deferred();
  const decoded = decodeTaskRows(taskRows, STORE_CACHE_ENABLED, every ? undefined : reusableTasks(changed), changed ?? undefined);
  const store = applyLoadedStore(db, { ...decoded, logMark }, 'in place', version);
  if (meter) {
    meterTurn(meter, performance.now() - loadAt);
    logReload(meter, 'in place', { rowsRead: taskRows.length, rowsChanged: taskRows.length - (decoded.reused ?? 0), tasks: taskRows.length });
  }
  return store;
}

/**
 * Shallow-clone a TaskStore so callers can change it without touching the cached canonical copy.
 * Each task is spread into a fresh object (cloneOf); the array and the projects map are rebuilt.
 *
 * Only the top level is the caller's: scalar field replacements on a cloned task (task.session_id =
 * …, task.phase = …) and new arrays or objects set on it (`task.tags = [...task.tags, tag]`) are
 * isolated, but its nested arrays and objects are the cache's, and frozen (task-cache-rows.ts): an
 * in-place change of one (`task.session_ids.push(sid)`) throws a TypeError at that line. Replace
 * the nested value instead. WALNUT_STORE_FREEZE=0: nothing is frozen, and such a change touches the
 * cached array too, safe only inside withWriteLock followed by writeStore (as before the freeze).
 */
function cloneTaskStore(store: TaskStore, keep?: ReadonlyMap<string, Task>): TaskStore {
  return {
    ...store,
    tasks: store.tasks.map((t) => {
      // writeStore filters malformed entries, so this must not throw on one after the commit.
      const kept = t && typeof t.id === 'string' ? keep?.get(t.id) : undefined;
      if (kept !== undefined && sameShallow(kept, t)) return kept;
      return t && typeof t === 'object' ? cloneOf(t) : ({ ...(t as object) } as Task);
    }),
    // Registry rows carry a nested metadata object; clone it too so a caller
    // mutating settings can't reach into the cached snapshot.
    ...(store.projects
      ? {
          projects: Object.fromEntries(
            Object.entries(store.projects).map(([name, rec]) => [
              name,
              { ...rec, ...(rec.metadata ? { metadata: { ...rec.metadata } } : {}) },
            ]),
          ),
        }
      : {}),
    ...(store.task_groups ? { task_groups: { ...store.task_groups } } : {}),
    ...(store.custom_tiers ? { custom_tiers: store.custom_tiers.map((t) => ({ ...t })) } : {}),
  };
}

/**
 * The cached row objects a whole-store write may keep as they are: rows it did not write (their
 * bound values equal the committed shadow's, so the table holds what the object says), still in
 * the snapshot. Readers memoize per row object (the replica's row hashes, the projections, the
 * tree index): a new object for every row on every whole-store write made the next replica round
 * stringify and hash all ~8.5k tasks again (about 110 MB of strings each time, 2026-12-02).
 * Only the committed shadow counts, never one rebuilt from the snapshot itself: a row a helper
 * changed in place in the snapshot (a nested array) would read as unchanged against it.
 */
function keptRowsOf(unchanged: ReadonlySet<string>): ReadonlyMap<string, Task> | undefined {
  if (unchanged.size === 0 || taskStoreCache === null) return undefined;
  const kept = new Map<string, Task>();
  for (const t of taskStoreCache.tasks) if (unchanged.has(t.id)) kept.set(t.id, t);
  return kept;
}

/**
 * Replace the task + project-registry tables with the full `store` snapshot.
 *
 * Used by every exported helper that still reads the whole store, mutates it
 * in JS, and writes it back. One transaction, prepared INSERT/REPLACE.
 *
 * Per-row fast paths (updateTaskRaw, *Bulk) skip this entirely — they issue
 * targeted UPDATEs and never rewrite unaffected rows.
 *
 * Backup-on-empty safety net: if we'd end up with zero rows but the DB
 * currently has rows, copy the SQLite file aside first.
 *
 * `unasked`: the task whose phase this write moves without anybody asking for it (task-field-times.ts phaseAskedAt).
 */
async function writeStore(store: TaskStore, unasked?: string): Promise<void> {
  // A replica's copy apply writes only the rows it moves (applyTaskReplica): a whole-store write there
  // rewrote all ~8,500 rows of a host's copy every manifest round (2026-12-03).
  if (taskReplicaApply.getStore()) throw new Error('writeStore: a replica copy apply never rewrites the whole store');
  const db = getDb()!;
  if (store.projects) store.projects = realizeUsedTestProjects(store.projects, store.tasks);

  if (store.tasks.length === 0) {
    try {
      const existing = db.prepare('SELECT COUNT(*) AS n FROM tasks').get() as { n: number };
      if (existing.n > 0) {
        const backupPath = TASK_DB_PATH.replace(/\.sqlite$/, '.backup.sqlite');
        try {
          // Awaited: the clear below must wait for the copy, or the copy saves
          // the empty table this guard exists for (and its failure goes unhandled).
          await db.backup(backupPath);
        } catch {
          try {
            // Through this connection, never a plain file copy: closing a copy's descriptor of
            // the open database would drop SQLite's locks on it (src/lib/held-file-handle.ts).
            // VACUUM INTO reads the WAL's rows too, and refuses an existing file: it writes a
            // fresh name, which replaces the older backup only once it is whole.
            const temp = `${backupPath}.${process.pid}.tmp`;
            fsSync.rmSync(temp, { force: true });
            db.prepare('VACUUM INTO ?').run(temp);
            fsSync.renameSync(temp, backupPath);
          } catch (err) {
            log.task.warn('backup-on-empty (sqlite) copy failed', {
              backupPath, err: err instanceof Error ? err.message : String(err),
            });
          }
        }
        log.task.warn('backup-on-empty: saved SQLite backup before clearing tasks', {
          backupPath, previousTaskCount: existing.n,
        });
      }
    } catch (err) {
      log.task.debug('no existing SQLite tasks to back up before empty write', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const insertSql =
    'INSERT OR REPLACE INTO tasks (' + INSERT_COLS.join(', ') + ') VALUES (' +
    INSERT_COLS.map((c) => '@' + c).join(', ') + ')';
  // A changed row in place: its rowid (its position, see RowShadow) stays, so the table's
  // rowid order keeps matching the snapshot's order and a shadow read from the table
  // (shadowFromStoredRows) agrees with the next snapshot. REPLACE gave every edited row the
  // highest rowid, so the table's order drifted from the store's after the first edit.
  const upsertSql =
    'INSERT INTO tasks (' + INSERT_COLS.join(', ') + ') VALUES (' +
    INSERT_COLS.map((c) => '@' + c).join(', ') + ') ON CONFLICT(id) DO UPDATE SET ' +
    INSERT_COLS.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ');

  // Clear any shadow staged by a transaction that rolled back — adopting it on a
  // later commit would describe rows that were never written.
  pendingRowShadow = null;
  storeStats.wholeStoreWrites += 1;
  /** Rows this write left as the committed shadow says they are stored (keptRowsOf). */
  const unchangedRows = new Set<string>();

  // Which tasks are their rows as stored, without encoding them (task-cache-rows.ts): judged here
  // against the committed shadow as it stands, and used inside only while that very shadow is still
  // current there. Pure JS, so it holds no SQLite call; nothing runs between it and the transaction.
  const judgedAgainst = STORE_FREEZE_ENABLED && STORE_CACHE_ENABLED && !inCopyApply() ? rowShadow : null;
  const judgement = judgedAgainst ? judgeUnchanged(store.tasks, judgedAgainst) : null;
  const known = judgement?.known ?? null;
  // A sampled row that differed is counted once, where the 10-minute line reads it (blocking-calls.ts).
  if (judgement) storeStats.sampledRows += judgement.sampled;
  betweenJudgeAndWriteForTesting?.();
  /** The judgement held in the transaction: `known` names the tasks it left as stored. */
  let judged = false;

  dbTransaction((handle) => {
    // A first read fixes this transaction's snapshot where it began deferred (a host replica's shared
    // handle; elsewhere BEGIN IMMEDIATE fixed it), which the shadow's data_version is judged at.
    handle.prepare('SELECT 1 FROM tasks LIMIT 1').get();
    const committed = inCopyApply() ? null : rowShadowIfCurrent(handle);
    // The judgement made before the transaction holds: it was made against this very shadow.
    const judgedHolds = judgement !== null && committed !== null && committed === judgedAgainst;
    // The committed shadow's order is the table's ids (every write and patch keeps it so): no read of them.
    const existingIds = committed && STORE_FREEZE_ENABLED ? committed.order : (handle.prepare('SELECT id FROM tasks').all() as { id: string }[])
      .map((r) => r.id);
    // The usual write keeps every row in place, or only removes rows and appends new ones (deleteTask,
    // addTask): the rows gone are known without a Set of every id, and the write stays in place.
    const ids = judgedHolds ? judgement.ids : null;
    const sameIds = ids ? noIdChange(ids) : sameIdsAs(existingIds, store.tasks);
    let toDelete: string[];
    if (ids || sameIds) {
      toDelete = ids ? ids.removed : [];
    } else {
      const newIds = new Set<string>();
      for (const t of store.tasks) if (t && typeof t.id === 'string') newIds.add(t.id);
      toDelete = existingIds.filter((id) => !newIds.has(id));
    }

    // Audit every row the snapshot-diff removes. In the 2026-08-04 incident this
    // path silently erased tasks another process had just created — deletions
    // here MUST be traceable. Explicit deletes arrive with small intentional
    // diffs; a LARGE diff means the in-memory snapshot is stale vs the DB.
    if (toDelete.length > 0) {
      const logFn = toDelete.length > 5 ? log.task.warn : log.task.info;
      logFn.call(log.task, 'writeStore snapshot diff deleting rows', {
        count: toDelete.length,
        ids: toDelete.slice(0, 20),
        dbRows: existingIds.length,
        snapshotRows: store.tasks.length,
      });
    }

    const deleteStmt = handle.prepare('DELETE FROM tasks WHERE id = ?');
    for (const id of toDelete) deleteStmt.run(id);

    // Write only rows whose serialized form actually CHANGED.
    //
    // Why: every exported helper here is read-whole-store → mutate → writeStore,
    // so a one-field edit used to re-INSERT all ~4k rows (~600ms). A single
    // quick-start runs ~5 of these helpers (addTask → updateTask → togglePin →
    // setFocusTier → linkSession), so the click cost ~3s of pure SQLite before
    // the CLI was even asked to spawn. Diffing against a row shadow makes the
    // steady-state write O(changed rows) instead of O(all tasks).
    //
    // The shadow is only trusted while `PRAGMA data_version` matches what we saw
    // at our last commit: that counter is bumped by OTHER connections' commits
    // (verified — our own writes leave it untouched), so any external writer
    // (CLI process, migration, plugin) makes it untrusted. A host replica's copy
    // writer is another connection than the shared one the shadow's data_version is
    // read on (task-db.ts withCopyApply): never trusted there either.
    //
    // Untrusted, the rows as this transaction reads them ARE the shadow: every row is
    // still compared, but only the ones that differ are written. Before 2026-12-10 an
    // untrusted shadow rewrote all ~8.9k rows (a 50 MB table, about 100 MB through the
    // WAL and its checkpoint), and a foreign commit landing between a helper's read and
    // its write did that several times a day (tests/core/task-store-untrusted-shadow.test.ts).
    const trusted = inCopyApply() ? null : (committed ?? shadowFromSnapshot(handle));
    // The usual write, judged and keeping every row's place: only the tasks not judged unchanged are
    // visited (a new task is one of them), and only what changed is staged for the shadow.
    const inPlace = ids !== null;
    const nextOrder = inPlace ? [] : store.tasks
      .filter((t) => t && typeof t === 'object' && typeof t.id === 'string').map((t) => t.id);
    const readStoredRows = (): Map<string, Record<string, any>> =>
      new Map((handle.prepare('SELECT * FROM tasks ORDER BY rowid').all() as Record<string, any>[]).map((r) => [String(r.id), r]));
    // The rows as stored, for the per-field change times (task-field-times.ts) and, with no
    // trusted shadow, as the shadow itself. The area history rule judges a row against what
    // the table holds now, never the shadow: a write on this connection outside writeStore
    // leaves data_version alone, so the shadow can still describe the row before it
    // (2026-11-07: a stale shadow read a marked row as unmarked and refused every later
    // whole-store write).
    const storedAll = trusted ? null : readStoredRows();
    if (storedAll) storeStats.storedShadows += 1;
    const shadow = trusted ?? shadowFromStoredRows(storedAll!.values());
    // Row order is persisted as rowid order (see RowShadow doc): a permutation must
    // rewrite every row positionally, so only skip rows when order is preserved.
    const canSkipUnchanged = inPlace || preservesShadowOrder(shadow, nextOrder);
    // The tasks judged unchanged, while that judgement holds (then the shadow is the committed one).
    const derived = judgedHolds && shadow === committed ? judgement.known : null;
    // In place, only the changed rows are recorded, and applied to the committed shadow on commit.
    judged = derived !== null;
    const changes = new Map<string, RowFingerprint>();
    const nextFingerprints = new Map<string, RowFingerprint>();

    const insertStmt = handle.prepare(insertSql);
    const upsertStmt = canSkipUnchanged ? handle.prepare(upsertSql) : null;
    const storedRows: Map<string, Record<string, any>> | null = storedAll
      ?? (!canSkipUnchanged && !taskReplicaApply.getStore() ? readStoredRows() : null);
    const oneRow = handle.prepare('SELECT * FROM tasks WHERE id = ?');
    const statement = statementsOn(handle);
    const readRows = new Map<string, Record<string, any> | undefined>();
    /** A REPLACE took another row out of the table: `storedRows`, read before it, may still hold that row. */
    let replaced = false;
    /** The row as this write found it (each task is written once). */
    const storedRow = (id: string): Record<string, any> | undefined => {
      if (!readRows.has(id)) readRows.set(id, storedRows && !replaced ? storedRows.get(id) : oneRow.get(id) as Record<string, any> | undefined);
      return readRows.get(id);
    };
    const decodedRows = new Map<string, Task | undefined>();
    const storedTask = (id: string): Task | undefined => {
      if (decodedRows.has(id)) return decodedRows.get(id);
      const row = storedRow(id);
      if (row && !taskReplicaApply.getStore()) assertTaskHistoryRowReadable(row);
      const task = row ? rowToTask(row) : undefined;
      decodedRows.set(id, task);
      return task;
    };
    const visit = inPlace ? judgement!.visit : null;
    const count = visit ? visit.length : store.tasks.length;
    for (let n = 0; n < count; n++) {
      const index = visit ? visit[n] : n;
      const task = store.tasks[index];
      if (!(task && typeof task === 'object' && typeof task.id === 'string')) continue;
      storeStats.visitedRows += 1;
      // Identity over the exact bound values, so a field that round-trips to the
      // same column value is correctly treated as unchanged.
      const prev = shadow.fingerprints.get(task.id);
      const unchanged = derived ? derived[index] : undefined;
      let fingerprint = unchanged ?? rowFingerprint(task);
      if (unchanged === undefined) storeStats.fingerprintedRows += 1;
      // Only a row whose bound values changed can have a field that changed.
      if (!sameFingerprint(prev, fingerprint)) {
        const stamped = stampedFieldTimes(storedTask(task.id), task, undefined, task.id === unasked);
        if (stamped) {
          task.field_at = stamped;
          fingerprint = rowFingerprint(task);
        }
        if (dropsTurnEnd(storedTask(task.id), task)) {
          delete task.turn_end;
          fingerprint = rowFingerprint(task);
        }
      }
      if (inPlace) {
        if (!sameFingerprint(prev, fingerprint)) changes.set(task.id, fingerprint);
      } else {
        nextFingerprints.set(task.id, fingerprint);
      }
      if (canSkipUnchanged && sameFingerprint(prev, fingerprint)) {
        if (shadow === committed) unchangedRows.add(task.id);
        continue; // row unchanged and keeps its position — skip the write
      }
      // Every follower mirrors the leader's checked rows, including the companion's separate session copy.
      if (!taskReplicaApply.getStore()) {
        const stored = storedTask(task.id);
        if (taskHistoryWriteNeedsCheck(stored, task)) assertTaskHistoryWrite(stored, task, historySessionDb());
      }
      const bound = boundRow(fingerprint);
      if (upsertStmt) {
        // A positional rewrite (a reorder) REPLACEs every row in order. In place, a clash on
        // another unique key (a plugin's external id index) is resolved as REPLACE always did.
        // A stored row is written in the columns that differ, at its size (sqlite-row-pad.ts): the upsert
        // names every column, which writes every index and moves a long row to new pages.
        const stored = storedRow(task.id);
        try {
          if (!stored) upsertStmt.run(bound);
          else {
            const changes = rowChanges(stored, bound);
            const wrote = !changes || statement(`UPDATE tasks SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id: task.id }).changes > 0;
            // No such row any more: written whole, never taken for saved.
            if (!wrote) upsertStmt.run(bound);
            readRows.set(task.id, { ...stored, ...changes });
          }
        } catch (err) {
          if (!/constraint/i.test(String((err as { code?: unknown })?.code ?? (err as Error)?.message))) throw err;
          // REPLACE deletes the other row holding that key, as every write here always did.
          log.task.warn('writeStore: a row clashed on another unique key; written with REPLACE', {
            taskId: task.id, error: err instanceof Error ? err.message : String(err),
          });
          insertStmt.run(bound);
          replaced = true;
        }
      } else {
        insertStmt.run(bound);
      }
      storeStats.rowsWritten += 1;
    }
    // Staged, not published: dbTransaction rolls back on throw, and a shadow
    // describing rows that were never persisted would make the NEXT write skip
    // them. commitRowShadow() below adopts it only once the commit succeeded.
    if (inPlace) {
      pendingRowShadow = { patchOf: committed!, changes, ids: ids! };
    } else {
      pendingRowShadow = { fingerprints: nextFingerprints, order: nextOrder };
    }

    writeRegistryTables(handle, store);
  });

  // Transaction committed — the staged row shadow now describes what's on disk.
  commitRowShadow();

  // RE-SEED the read cache with the just-committed snapshot at COMMIT time
  // (this replaces the old invalidate-here + invalidate-in-finally pair).
  // Same event-race guarantee as the invalidate it replaces: helpers emit bus
  // events between writeStore() and lock release (e.g. setFocusTier emits
  // config:changed{focus_bar}), and a browser reacting to that event must not
  // be served the pre-write snapshot — a cache holding the POST-write snapshot
  // satisfies that strictly better than an empty one, without forcing the next
  // reader into a full-table rebuild after every single write.
  //
  // Gate on `projects !== undefined`: writeStore PRESERVES the registry when
  // the snapshot omits the key (see the rewrite guard above), so caching such
  // a snapshot would hand later readers a store with the projects erased.
  // task_groups/custom_tiers need no gate — they are rewritten unconditionally
  // from the snapshot, so post-commit DB state always matches it.
  if (STORE_CACHE_ENABLED && store.projects !== undefined) {
    taskStoreCache = STORE_FREEZE_ENABLED && rowShadow
      ? { ...cloneTaskStore({ ...store, tasks: [] }), tasks: frozenReseedTasks(store.tasks, judged ? known : null, rowShadow) }
      : cloneTaskStore(store, keptRowsOf(unchangedRows));
    taskStoreCacheDataVersion = readDataVersion(db);
    taskStoreGen += 1;
    taskStoreCacheSeeded += 1;
    droppedTasks = null;
    droppedLog = null;
  } else {
    invalidateTaskStoreCache();
  }
}

/**
 * Rewrite the registry tables (projects, folders, custom tiers) from a snapshot, inside the
 * caller's transaction: writeStore's whole-store write, and a replica's copy of its leader's registry.
 */
function writeRegistryTables(
  handle: Parameters<Parameters<typeof dbTransaction>[0]>[0],
  reg: { projects?: TaskStore['projects']; task_groups?: TaskStore['task_groups']; custom_tiers?: TaskStore['custom_tiers'] },
): void {
  // Project registry snapshot rewrite. Guarded on `!== undefined`: readStore
  // OMITS the key when the table is empty, and a hand-built snapshot may not
  // carry it at all — rewriting from `{}` in either case would erase the rows
  // (incl. the order_index/metadata the v5 migration populated). Registry
  // mutations (ensureProject/renameProject/setProjectMetadata) use targeted
  // SQL instead of routing through here.
  if (reg.projects !== undefined) {
    writeRegistryRows(handle, 'task_projects', ['name', 'source', 'order_index', 'metadata'], Object.entries(reg.projects)
      .filter(([name]) => name.trim()) // Inbox never gets a row
      .map(([name, rec], idx) => [
        name, rec?.source ?? 'local', rec?.order_index ?? idx,
        rec?.metadata && Object.keys(rec.metadata).length > 0 ? JSON.stringify(rec.metadata) : null,
      ]));
  }

  // Full-snapshot rewrite of the folder registry (mirrors task_projects).
  // Membership lives on tasks.group_id; this table holds the folder records.
  writeRegistryRows(handle, 'task_groups', ['id', 'label', 'hidden', 'project', 'parent_id'], Object.entries(reg.task_groups ?? {})
    .filter(([, rec]) => rec?.label)
    .map(([id, rec]) => [id, rec.label, rec.hidden ? 1 : 0, projectOrInbox(rec.project), rec.parent_id ?? null]));

  // Full-snapshot rewrite of the custom-tier registry (mirrors task_groups).
  // Array index is the persisted order.
  writeRegistryRows(handle, 'custom_tiers', ['id', 'label', 'order_index'], (reg.custom_tiers ?? [])
    .map((tier, i) => [tier?.id, tier?.label, i])
    .filter(([id, label]) => id && label));
}

/**
 * Make `table` hold exactly `rows`, in that order. A table that does already is not written: every
 * edit of one task came here, and deleting and inserting the same rows wrote every page of the three
 * tables and of their keys each time (2026-12-22: at least 6 of the 25 pages such an edit wrote).
 */
function writeRegistryRows(
  handle: Parameters<Parameters<typeof dbTransaction>[0]>[0],
  table: 'task_projects' | 'task_groups' | 'custom_tiers',
  columns: readonly string[],
  rows: ReadonlyArray<readonly unknown[]>,
): void {
  const stored = handle.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY rowid`).all() as Record<string, unknown>[];
  if (stored.length === rows.length && stored.every((row, i) => columns.every((c, k) => row[c] === rows[i][k]))) return;
  handle.prepare(`DELETE FROM ${table}`).run();
  const insert = handle.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
  for (const row of rows) insert.run(...row);
}

export interface AddTaskInput {
  title: string;
  priority?: TaskPriority;
  /** Target project. Omitted/'' = Inbox. A name with no registry row is created. */
  project?: string;
  due_date?: string;
  start_date?: string;
  end_date?: string;
  parent_task_id?: string;
  description?: string;
  tags?: string[];
  depends_on?: string[];
  cwd?: string;
  /** Where `cwd` lives (Task.cwd_place; sessions/folder-record.ts folderRecord). Kept only with a `cwd`. */
  cwd_place?: FolderPlace | null;
  sprint?: string;
  /** Create the task directly inside an existing folder of the target project
   *  (one write, one event). The folder must exist and belong to that project. */
  group_id?: string;
  /** Explicit source override. Only needed for the first task in a new project (e.g. source='local'). */
  source?: TaskSource;
  /**
   * Create the task already in the pinned working set, at the BOTTOM of it
   * (same placement rule as togglePin). NO focus_tier is written unless
   * `focus_tier` below names one, and that absence IS how Satellite is stored —
   * see newTaskPinDefault() for who passes this.
   * Omitted = unpinned, which stays the core default so bulk importers and
   * provider sync can't flood the board.
   */
  pinned?: boolean;
  /**
   * Which pin tier the new task is born into, written in the SAME store write
   * as the pin. The alternative (create, then setFocusTier) is two writes, and
   * a failed second write drops the task out of the tier the user picked
   * without telling anyone.
   *
   * Accepted: the built-ins 'focus' | 'satellite' | 'wait', or a
   * REGISTERED custom tier id ('ct_*'). Anything else — including a ct_* id
   * that no longer exists — throws InvalidFocusTierError; filing the task in
   * Satellite instead would be a confident wrong answer. Matching is exact
   * (lower-case ids), the same strictness setFocusTier and
   * PUT /focus/tasks/:id/tier use.
   *
   * Two rules this encodes:
   *  - A tier IMPLIES pinned — a tier on an unpinned task is invisible and no
   *    reader looks for it. Omitting `pinned` alongside a tier lands the task
   *    pinned; passing `pinned: false` WITH a tier is a contradiction and
   *    throws rather than silently honoring one half of it.
   *  - 'satellite' is normalized AWAY: it is stored as pinned with NO
   *    focus_tier, because that is what every reader treats as Satellite
   *    (splitTiers here, focusTierMatches in task-query.ts). The literal
   *    string must never reach the row.
   *
   * '' / whitespace means "not specified" (the shape a client sends when its
   * tier picker was never touched) and leaves the create exactly as it was
   * before this field existed.
   */
  focus_tier?: string;
  /** "Ask Walnut" launch: stamp the task as a Personal-AI task (see Task.walnut_agent). */
  walnut_agent?: boolean;
  /** Which console agent a walnut_agent task speaks to (see Task.agent_id). */
  agent_id?: string;
  /** A program's run a plugin's job runs in Walnut (types.ts PLUGIN_RUN_TAG): the only way the
   *  marker goes on at create. The route decides it (POST /api/v1/tasks: the tag in `tags` from a
   *  caller that is not a session); a PLUGIN_RUN_TAG in `tags` is dropped without it. */
  program_run?: boolean;
  /** The outside program creating it with a sender key (Task.program_owner): the route stamps it. */
  program_owner?: import('./program-owner.js').ProgramOwner;
  /** An org node (see Task.org_role): the main agent or a project lead. */
  org_role?: import('./types.js').OrgRole;
  router_area_id?: string;
  /** Born a Director ('yes') or a leader that is not one ('no'); omitted = auto (Task.director).
   *  An org node takes none (OrgNodeDirectorError). */
  director?: import('./types.js').DirectorChoice;
  /** What this subtask is to its parent (Task.role). */
  role?: import('./types.js').TaskRole;
  /** Pure leader from the start (Task.pure_leader): true On, false Off; left out, Auto. */
  pure_leader?: boolean;
  /** The plugin whose own view is the only place the task shows (see Task.plugin_only). Such a
   *  task never syncs (born local) and is never pinned. */
  plugin_only?: string;
  /** Whether its maker asked for local only was lost on the way here (offline-merge/apply-v2.ts): bound for an
   *  outside service, it is held until a person sends it. */
  localUnknown?: boolean;
  /** A task above it, in whatever project, is kept local (private-tasks/above.ts), or with `localUnknown` may be:
   *  it is born local and stays so in every project. */
  localAbove?: boolean;
  /** Its maker said the task is private (task_create `local: true`), with `source: 'local'`: it carries
   *  its hold whatever its project (private-tasks/birth.ts). A bare `source: 'local'` is also a launch's
   *  default, so alone it marks nothing in a project that syncs nowhere. */
  private_asked?: boolean;
  /** Don't block the return on the external sync push. The task is written locally and
   *  returned immediately; the push to the external target runs in the background and
   *  backfills ext/external_url/sync_error via a TASK_UPDATED event. Set by the web
   *  create path so the UI is instant. Programmatic callers that report syncResult
   *  (agent task_create, CLI) leave this off and keep synchronous semantics. */
  asyncPush?: boolean;
  /** Skip plugin content-validation & auto-push (fork children are internal). */
  _skipPluginOps?: boolean;
  /**
   * A host journal replay of a task the replica created while the Mac was away
   * (docs/plan/walnut-replica-servers-impl.md section 7, "Create"): the id the writer
   * minted. An id already taken throws `TaskIdTakenError` (the drain re-mints).
   */
  explicitId?: string;
  /** The op id that created the task (stored as `created_by_op`): a replay with the same op is a no-op. */
  createdByOp?: string;
  /**
   * A drained create's own moment (ISO, on this server's clock): its `created_at`, so a
   * task made on a phone while the Mac was away keeps the time it was made. Never later
   * than now; `updated_at` stays now.
   */
  createdAt?: string;
}

/** addTask with an explicitId that another task already has. */
export class TaskIdTakenError extends Error {
  public readonly status = 409;
  public readonly code = 'conflict';
  constructor(readonly id: string, readonly createdByOp: string | undefined) {
    super(`A task with id ${id} already exists`);
  }
}

/**
 * Where the next pin goes: the BOTTOM of the pinned set. One definition shared
 * by togglePin and addTask's born-pinned path so the two can't drift (a fresh
 * arrival at the TOP is what used to wreck hand-arranged orders — see
 * togglePin's note).
 */
function nextPinOrder(tasks: Task[]): number {
  const orders = tasks.filter((t) => t.pinned).map((t) => t.pin_order ?? 0);
  return (orders.length ? Math.max(...orders) : -1) + 1;
}

/**
 * Pin state for a task a PERSON or the AI just created: on the board, in
 * Satellite (pinned, no stored focus_tier). Leaving new work off the board made
 * it invisible until someone remembered to pin it, so the board is the default
 * and grooming happens afterwards.
 *
 * An explicit caller value always wins, which is what makes "don't pin this
 * one" expressible. Automated bulk creators deliberately do NOT call this:
 * external-session import, provider/plugin sync, the reconciler's bulk pulls,
 * and routine runs stay unpinned so a high-volume day can't bury the board.
 */
export function newTaskPinDefault(explicit?: unknown): boolean {
  return typeof explicit === 'boolean' ? explicit : true;
}

/**
 * A create named a pin tier that isn't a thing (or contradicts `pinned`).
 * Typed so routes answer 400 instead of 500 — and so the create FAILS rather
 * than quietly filing the task in Satellite. setFocusTier is deliberately
 * LENIENT (internal copy paths like session fork replay stale ids through it
 * and must not throw); a create is the opposite case: the value came straight
 * from a human's picker, so a wrong tier is worth an error, not a guess.
 */
export class InvalidFocusTierError extends Error {
  public readonly status = 400;
  public readonly code = 'bad_request';
  public readonly tier: string;
  constructor(message: string, tier: string) {
    super(message);
    this.name = 'InvalidFocusTierError';
    this.tier = tier;
  }
}

// Every built-in pin tier NAME accepted as create input, derived from the
// policy in types.ts so a new built-in reaches the create path without a second
// edit. 'satellite' is an accepted input even though it is never STORED (see
// resolveNewTaskTier).
const BUILTIN_TIER_NAMES: readonly string[] = PIN_TIER_POLICY.map((entry) => entry.tier);

/**
 * Fold an AddTaskInput's `{ pinned, focus_tier }` pair into the two values a
 * task ROW actually carries. The ONE definition of create-time tier semantics,
 * exported so the HTTP edges can validate with the same rules that write.
 *
 * Storage convention (matches splitTiers below and focusTierMatches in
 * task-query.ts): Satellite is pinned with NO stored focus_tier, so an explicit
 * 'satellite' normalizes AWAY rather than landing as a literal string that no
 * reader looks for.
 *
 * Tier matching is EXACT, the same strictness setFocusTier and
 * PUT /api/v1/focus/tasks/:id/tier use — label/case tolerance is a
 * model-facing concern and lives in the agent tool.
 */
export function resolveNewTaskTier(
  input: { pinned?: boolean; focus_tier?: string },
  customTierIds: readonly string[],
): { pinned: boolean; focus_tier?: string } {
  // A retired tier name ('backlog') is its successor, not an unknown tier: an
  // older client or a session prompt that still names it must keep working.
  const raw = typeof input.focus_tier === 'string' ? migrateFocusTier(input.focus_tier.trim()) : '';
  // No tier named: byte-for-byte the pre-focus_tier behavior, which is what
  // keeps bulk importers and provider sync off the board.
  if (!raw) return { pinned: input.pinned === true };

  // A tier is a property of the pinned board only, so the pair pinned:false +
  // a tier can't be honored in either direction. Reject it instead of picking
  // a half for the caller.
  if (input.pinned === false) {
    throw new InvalidFocusTierError(
      `focus_tier "${raw}" contradicts pinned: false — a tier exists only on the pinned board. Send one or the other.`,
      raw,
    );
  }
  // A tier IMPLIES pinned: an omitted `pinned` alongside a tier still lands the
  // task on the board, since an unpinned tier is invisible everywhere.
  if (raw === 'satellite') return { pinned: true };
  if (BUILTIN_TIER_NAMES.includes(raw) || customTierIds.includes(raw)) {
    return { pinned: true, focus_tier: raw };
  }
  throw new InvalidFocusTierError(
    `unknown focus_tier "${raw}". Valid tiers: ${[...BUILTIN_TIER_NAMES, ...customTierIds].join(', ')}`,
    raw,
  );
}

// ── Project registry (task_projects) — the single grouping layer ────────────
//
// A project is identified case-insensitively (the SQLite PK is COLLATE NOCASE),
// carries at most ONE provider claim (`source`), and owns its settings in a
// `metadata` JSON blob (the retired `.metadata_project` sentinel task).
//
// The Inbox (inbox-project.ts) is a row like any other, always local: no service can claim
// it, and it is never renamed or deleted. Every write files a missing or empty project there.

/**
 * MS To-Do list name for a project. New projects push to a list named after the
 * project; a project migrated from the old "Cat / Proj" encoding keeps pushing
 * into its existing remote list via the `remote_list` metadata alias, so an
 * upgrade never forks a second list or renames the user's.
 */
export async function remoteListNameFor(project: string): Promise<string> {
  const name = (project ?? '').trim();
  if (!name) return '';
  const metadata = await getProjectMetadata(name);
  const alias = metadata?.remote_list;
  return typeof alias === 'string' && alias.trim() ? alias : name;
}

/** All registry rows, keyed by their canonical spelling, the Inbox's included. */
export async function getStoreProjects(): Promise<Record<string, ProjectRecord>> {
  const store = await readStoreView();
  return Object.fromEntries(
    Object.entries(store.projects ?? {}).map(([name, rec]) => [
      name,
      { ...rec, ...(rec.metadata ? { metadata: { ...rec.metadata } } : {}) },
    ]),
  );
}

/** Registry row for a project name (case-insensitive; '' is the Inbox's). Null for an unknown one. */
export async function getProjectRecord(project: string): Promise<(ProjectRecord & { name: string }) | null> {
  const name = projectOrInbox(project);
  const projects = await getStoreProjects();
  const key = Object.keys(projects).find((k) => k.toLowerCase() === name.toLowerCase());
  return key ? { name: key, ...projects[key] } : null;
}

/** The Inbox's registry key in `projects` (its stored spelling), else its name. */
function inboxKeyOf(projects: Record<string, ProjectRecord> | undefined): string {
  return Object.keys(projects ?? {}).find((k) => isInboxProject(k)) ?? INBOX_PROJECT;
}

/**
 * Thrown when a project name has an unusable SHAPE (as opposed to a claim
 * conflict). Typed so routes can map it to 400 rather than 500.
 */
export class InvalidProjectNameError extends Error {
  public readonly status = 400;
  public readonly code = 'bad_request';
  public readonly project: string;
  constructor(message: string, project: string) {
    super(message);
    this.name = 'InvalidProjectNameError';
    this.project = project;
  }
}

/**
 * Validate a project name's shape and return the trimmed value.
 *
 * A project name becomes a FILESYSTEM PATH SEGMENT — `memory/projects/<project>/`
 * (project-memory) and it flows into session cwd resolution — so path
 * metacharacters are a traversal hole, not a cosmetic issue: "../../.ssh" would
 * escape the memory root. NUL truncates paths in syscalls, and a leading '.'
 * makes hidden dirs (and collides with the retired `.metadata*` namespace).
 *
 * Inbox ('') is legal in the MODEL but never reaches here: every caller returns
 * early for the empty name (it has no registry row and needs no directory).
 *
 * A project name is ALSO an object key (store.projects is keyed by it), so the
 * three JS-magic names are refused outright: a value written under `__proto__`
 * or read back through `constructor`/`prototype` is not the row the caller
 * meant, and one of those reads is a prototype-pollution hole. The length cap
 * keeps the name inside every filesystem's path-segment limit (255 bytes) with
 * room for multi-byte characters.
 */
export const MAX_PROJECT_NAME_LENGTH = 200;

const RESERVED_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function assertValidProjectName(name: string): string {
  const trimmed = (name ?? '').trim();
  if (!trimmed) {
    throw new InvalidProjectNameError(
      'Project name must be a non-empty string. To clear a project, move its tasks to Inbox.',
      trimmed,
    );
  }
  if (trimmed.length > MAX_PROJECT_NAME_LENGTH) {
    throw new InvalidProjectNameError(
      `Invalid project name: it is ${trimmed.length} characters long (max ${MAX_PROJECT_NAME_LENGTH}) — a project name becomes a directory segment.`,
      trimmed,
    );
  }
  if (RESERVED_OBJECT_KEYS.has(trimmed.toLowerCase())) {
    throw new InvalidProjectNameError(
      `Invalid project name "${name}": '${trimmed}' is a reserved JavaScript object key and cannot name a project.`,
      trimmed,
    );
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    throw new InvalidProjectNameError(
      `Invalid project name "${name}": path separators ('/', '\\') are not allowed — a project name becomes a directory segment.`,
      trimmed,
    );
  }
  if (trimmed.includes('..')) {
    throw new InvalidProjectNameError(
      `Invalid project name "${name}": '..' is not allowed — a project name becomes a directory segment.`,
      trimmed,
    );
  }
  if (trimmed.includes('\0')) {
    throw new InvalidProjectNameError(
      `Invalid project name "${name}": it contains a NUL character.`,
      trimmed,
    );
  }
  if (trimmed.startsWith('.')) {
    throw new InvalidProjectNameError(
      `Invalid project name "${name}": it cannot start with '.' (hidden directory / retired .metadata namespace).`,
      trimmed,
    );
  }
  return trimmed;
}

/**
 * THE project choke point: what may a writer naming `requested` actually write?
 *
 * Every place that can MINT a registry row funnels through this (ensureProject,
 * addTask, updateTask, addTaskFull), so a project the human deleted cannot grow
 * back under its old name from ANY writer — a provider pull re-creating it from
 * the surviving remote list is the bug the tombstone ledger exists for.
 *
 * Takes the registry SNAPSHOT the caller already holds (each mint site runs
 * inside the store write lock) and answers with the name to use:
 *   - `project: 'Inbox'` + `blocked: true` → the project is gone; file into Inbox.
 *   - a missing or empty name → the Inbox (every task has a project).
 *   - `redirectedFrom` set → the name was renamed/merged away and `project` is
 *     the survivor's canonical spelling.
 *   - `registryKey` → the existing row this resolves to (undefined = a new row).
 */
function resolveProjectForRegistryWrite(
  projects: Record<string, ProjectRecord>,
  requested: string,
  writer: string,
): { project: string; registryKey?: string; redirectedFrom?: string; blocked: boolean } {
  const findLiveRow = (name: string): string | undefined => {
    const lower = (name ?? '').trim().toLowerCase();
    if (!lower) return undefined;
    return Object.keys(projects).find((k) => k.toLowerCase() === lower);
  };
  return applyProjectWriteDecision(resolveProjectWrite(requested, findLiveRow), findLiveRow, writer);
}

/** Shared tail of both resolver adapters (registry-map and SQL flavors). */
function applyProjectWriteDecision(
  decision: ProjectWriteResolution,
  findLiveRow: (name: string) => string | undefined,
  writer: string,
): { project: string; registryKey?: string; redirectedFrom?: string; blocked: boolean } {
  if (decision.kind === 'blocked') {
    // Loud on purpose, and it names the WRITER: this line is how you find which
    // surface keeps trying to resurrect a project the human removed.
    log.task.warn('project write refused — that project was deleted', {
      project: decision.from, writer, filedIn: INBOX_PROJECT,
    });
    const inbox = findLiveRow(INBOX_PROJECT);
    return { project: inbox ?? INBOX_PROJECT, ...(inbox ? { registryKey: inbox } : {}), blocked: true };
  }
  const project = decision.name;
  if (decision.kind === 'redirect') {
    log.task.info('project write followed a rename/merge', {
      from: decision.from, to: project, writer,
    });
  }
  return {
    project,
    registryKey: findLiveRow(project),
    ...(decision.kind === 'redirect' ? { redirectedFrom: decision.from } : {}),
    blocked: false,
  };
}

/**
 * Lock-free registry upsert. Must be called with the write lock already held
 * (addTask does its whole create inside one lock; a nested ensureProject() would
 * self-deadlock). Returns the canonical spelling and whether it was just created
 * — the caller emits PROJECT_CREATED, since the bus must not be touched while a
 * transaction is open.
 *
 * Consults the tombstone ledger before minting: a deleted name resolves to Inbox
 * (`name: 'Inbox'`, `blocked: true`) and a renamed/merged one to its survivor.
 */
function ensureProjectRowLocked(
  name: string,
  source: TaskSource,
  writer = 'ensureProject',
  /** Settings a NEW row is born with (never written onto an existing row). */
  metadata?: Record<string, unknown>,
): { name: string; source: TaskSource; created: boolean; redirectedFrom?: string; blocked?: boolean } {
  // A missing or empty name is the Inbox, which is always local (inbox-project.ts).
  const trimmed = projectOrInbox(name);
  if (isInboxProject(trimmed)) source = 'local';
  const db = getDb()!;
  // Existence check is done in JS with toLowerCase(), NOT by leaning on the
  // column's COLLATE NOCASE. SQLite's NOCASE folds ASCII A-Z only, while JS
  // toLowerCase() folds Unicode — so "Ärger" vs "ärger" are ONE project to every
  // JS-side lookup (getProjectRecord, addTask's registryKey, renameProject) but
  // TWO distinct PK values to SQLite. Relying on `WHERE name = ?` + `ON CONFLICT
  // DO NOTHING` would therefore insert a second row and split the project. This
  // runs with the write lock held, so lookup-then-insert is not racy in-process;
  // the ON CONFLICT below stays as the cross-process backstop.
  //
  // Accepted asymmetry: the JS side is the enforcer of project identity; SQLite's
  // NOCASE PK is only the ASCII-case backstop.
  const rows = db.prepare('SELECT name, source FROM task_projects').all() as
    { name: string; source: string }[];
  const findLiveRow = (candidate: string): string | undefined => {
    const wanted = (candidate ?? '').trim().toLowerCase();
    if (!wanted) return undefined;
    return rows.find((r) => r.name.trim().toLowerCase() === wanted)?.name;
  };
  const decided = applyProjectWriteDecision(
    resolveProjectWrite(trimmed, findLiveRow), findLiveRow, writer,
  );
  if (decided.blocked) {
    const inbox = rows.find((r) => isInboxProject(r.name));
    if (inbox) return { name: inbox.name, source: inbox.source as TaskSource, created: false, blocked: true };
    return { ...ensureProjectRowLocked(INBOX_PROJECT, 'local', writer), blocked: true };
  }
  const effective = decided.project;
  const redirect = decided.redirectedFrom ? { redirectedFrom: decided.redirectedFrom } : {};
  const existing = rows.find((r) => r.name.trim().toLowerCase() === effective.toLowerCase());
  if (existing) {
    return { name: existing.name, source: existing.source as TaskSource, created: false, ...redirect };
  }
  // A local project a test run makes is a test project: out of every list, swept (test-run.ts).
  // A provider project stays real: a rename's or a cascade's survivor keeps its claim.
  const testRun = source === 'local' ? ambientTestRun() : undefined;
  if (testRun) metadata = { ...(metadata ?? {}), ...testRunProjectMetadata(testRun) };
  const nextOrder = (db
    .prepare('SELECT COALESCE(MAX(order_index), -1) + 1 AS next FROM task_projects')
    .get() as { next: number }).next;
  db.prepare(
    'INSERT INTO task_projects (name, source, order_index, metadata) VALUES (?, ?, ?, ?) ON CONFLICT(name) DO NOTHING',
  ).run(effective, source, nextOrder, metadata && Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null);
  log.task.info('project created', { project: effective, source });
  return { name: effective, source, created: true, ...redirect };
}

/**
 * A test run's project (test-run.ts) that real work moved into is the user's now: its mark
 * goes, whichever writer filed the task there (a create, a move, a pull), so every list shows
 * it again and the sweep never takes it. The registry passes through untouched otherwise.
 */
function realizeUsedTestProjects(
  projects: Record<string, ProjectRecord>,
  tasks: readonly Task[],
): Record<string, ProjectRecord> {
  const marked = Object.keys(projects).filter((k) => isTestRunProject(projects[k]));
  if (!marked.length) return projects;
  const used = new Set<string>();
  for (const t of tasks) if (!isTestRunTask(t) && t.project) used.add(t.project.toLowerCase());
  let next: Record<string, ProjectRecord> | undefined;
  for (const key of marked) {
    if (!used.has(key.toLowerCase())) continue;
    const { [TEST_RUN_PROJECT_KEY]: _mark, ...metadata } = projects[key].metadata ?? {};
    next ??= { ...projects };
    next[key] = { ...projects[key], metadata };
    log.task.info('test-run project now holds real work: kept', { project: key });
  }
  return next ?? projects;
}

function emitProjectCreated(name: string, source: TaskSource): void {
  bus.emit(
    EventNames.PROJECT_CREATED,
    { name, source },
    ['web-ui'],
    { source: 'task-manager' },
  );
}

/**
 * Emit task:phase-changed when a phase transition ACTUALLY happened.
 * Rides beside (never replaces) the existing TASK_UPDATED/TASK_COMPLETED
 * emits — hook consumers get old/new phase without diffing update payloads.
 * Call AFTER the store write with the pre-mutation phase captured by the caller.
 */
function emitPhaseChanged(task: Task, oldPhase: TaskPhase, source: string, actorSid?: string): void {
  if (task.phase === oldPhase) return;
  // Reopened: a host that waits to stop the task's session at its turn's end is told to keep it.
  if (oldPhase === 'COMPLETE') {
    // Kept from its start (its module load included): it reads the sessions store, and nobody awaits it.
    trackFollowUp(keepStoreWork(import('./sessions/host-judged-complete.js').then((m) => m.cancelHostCompletionStops(task))).catch(() => {}));
  }
  bus.emit(EventNames.TASK_PHASE_CHANGED, {
    task,
    oldPhase,
    newPhase: task.phase,
    source,
    sessionId: task.session_id,
    ...(actorSid ? { actorSid } : {}),
  }, ['web-ui'], { source });
}

/**
 * Idempotently ensure a registry row for `name`. Returns the canonical spelling
 * plus the row's source — which is the EXISTING row's source when one is already
 * there, so a caller can't silently re-claim a project by passing a source.
 *
 * Emits PROJECT_CREATED only on a real first create (web project lists update
 * live). A missing or empty name is the Inbox (its row, always local).
 *
 * Tombstones (see project-tombstones.ts): a name the human DELETED resolves to
 * Inbox — `{ name: 'Inbox', blocked: true }` — and a renamed/merged one to its
 * survivor (`redirectedFrom` says which name was followed). `opts.human: true`
 * marks an EXPLICIT human create (POST /projects, the console's new-project
 * gesture): it clears the tombstone first, which is the only way a removed
 * project comes back. `opts.writer` labels the caller in the refusal log.
 */
export async function ensureProject(
  name: string,
  source: TaskSource = 'local',
  opts?: { writer?: string; human?: boolean },
): Promise<{
  name: string; source: TaskSource; created: boolean;
  redirectedFrom?: string; blocked?: boolean;
}> {
  // A missing or empty name is the Inbox, whose name always passes the shape gate.
  const trimmed = assertValidProjectName(projectOrInbox(name));

  await ensureInit();
  const result = await withWriteLock(async () => {
    const changesAtStart = totalChanges();
    // Inside the lock so the clear and the mint cannot interleave with a pull.
    if (opts?.human) clearProjectTombstone(trimmed);
    const row = ensureProjectRowLocked(trimmed, source, opts?.writer ?? 'ensureProject');
    registryWritten(changesAtStart);
    return row;
  });
  if (result.created) emitProjectCreated(result.name, result.source);
  return result;
}

function isValidProjectName(name: string): boolean {
  try { assertValidProjectName(name); return true; } catch { return false; }
}

/**
 * The project a launch from `cwd` on `host` files under (the rule is in
 * sessions/folder-project.ts), decided and, when new, created with the folder
 * stamped on it in ONE locked step: two launches from two folders of the same
 * name cannot both take the free name, and no reader sees the new project
 * before it owns its folder. A deleted name gives the Inbox (`name: 'Inbox'`) and a
 * renamed one its survivor, as for every writer.
 */
export async function ensureFolderProject(
  cwd: string,
  host: string | null | undefined,
  writer = 'ensureFolderProject',
): Promise<{ name: string; created: boolean }> {
  await ensureInit();
  const result = await withWriteLock(async () => {
    const store = await readStore();
    const changesAtStart = totalChanges();
    // A local launch from the home folder files under "Home" (the draft says so for `~`).
    const home = !host || host === '__local__' ? os.homedir() : undefined;
    const name = folderProjectFor(store.projects ?? {}, cwd, host, isValidProjectName, home);
    // No project of its own (or one named like the Inbox): the Inbox, whose settings a
    // launch never stamps.
    const row = !name || isInboxProject(name)
      ? ensureProjectRowLocked(INBOX_PROJECT, 'local', writer)
      : ensureProjectRowLocked(name, 'local', writer, {
        default_cwd: trimDir(cwd),
        ...(host ? { default_host: host } : {}),
      });
    registryWritten(changesAtStart);
    return row;
  });
  if (result.created) emitProjectCreated(result.name, result.source);
  return { name: result.name, created: result.created };
}

/**
 * READ-ONLY twin of the choke point: what would a writer naming `name` get,
 * without minting anything?
 *
 * For callers that must know the answer BEFORE they decide how to write — the
 * session launcher resolves its (possibly stale) remembered project this way,
 * because pre-creating the row would hand the name a 'local' claim and take it
 * away from whichever provider would otherwise claim it.
 *
 * `blocked: true` = the project was deleted; the caller should fall back to Inbox.
 */
export async function resolveProjectForWrite(
  name: string,
  writer = 'unknown',
): Promise<{ name: string; blocked: boolean; redirectedFrom?: string }> {
  const trimmed = projectOrInbox(name);
  await ensureInit();
  const store = await readStore();
  const decided = resolveProjectForRegistryWrite(store.projects ?? {}, trimmed, writer);
  return {
    name: decided.project,
    blocked: decided.blocked,
    ...(decided.redirectedFrom ? { redirectedFrom: decided.redirectedFrom } : {}),
  };
}

/**
 * The remote side of a project rename (renameProject), best effort: rename the CONTAINER once
 * instead of pushing N tasks. A per-task push resolves the new name, doesn't find a list, and
 * CREATES one, forking the user's list in two, so the per-task push is only the fallback for a
 * plugin without the renameProjectRemote hook, a failed rename, or a merge (`oldAlias` null:
 * the target list already exists and the tasks genuinely have to move into it). Core never
 * imports a specific integration. A rename refused at the outward door (this machine does not
 * hold the write permission) is neither: it waits, and runs once the permission arrives (held on
 * disk, deferred-door-work.ts: a restart keeps it; a later rename of the same list replaces it).
 */
async function renameRemoteContainer(source: string, oldAlias: string | null | undefined, canonical: string, tasks: Task[]): Promise<void> {
  const remoteRename = oldAlias ? registry.get(source)?.sync.renameProjectRemote : undefined;
  if (oldAlias && remoteRename) {
    try {
      await remoteRename({ oldRemoteName: oldAlias, newName: canonical });
      // Remote container now IS the project name: repoint (not delete) the alias so there is
      // exactly one source of truth for the list name.
      await setProjectMetadata(canonical, { remote_list: canonical });
      log.task.info('project rename: renamed remote container', { project: canonical, from: oldAlias, source });
      return;
    } catch (err) {
      if (isPermitRefusal(err)) {
        log.task.info('project rename: remote container rename waits for the write permission', { project: canonical, from: oldAlias, source });
        const held: HeldRename = { source, oldAlias, canonical, taskIds: tasks.map((t) => t.id) };
        await holdDurablyUntilDoorsOpen('task-sync:rename', `task-sync:rename:${source}:${oldAlias}`, held);
        return;
      }
      log.task.warn('project rename: remote container rename failed, falling back to per-task push', {
        project: canonical, from: oldAlias, source,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  for (const task of tasks) {
    pushToPlugin(task, 'updateProject', canonical).catch(() => { /* best effort */ });
  }
}

/**
 * Rename a project, moving every task with it.
 *
 * Semantics (all of them — the old doc claimed only the last one):
 *  - MERGE-ON-COLLISION: renaming onto an existing project folds the two together
 *    (case-insensitive), which is the only sane semantic given NOCASE identity.
 *    A rename onto a project claimed by ANOTHER provider is refused
 *    (ProjectSourceConflictError), as is a source-mixed origin project.
 *  - Registry metadata moves with the row; on a MERGE the TARGET's own settings
 *    win (it already exists and may have a live cwd/alias).
 *  - Config lists follow: `favorites.projects` and `ordering.projects` are
 *    rewritten to the new name (NOCASE-deduped), so a rename doesn't silently
 *    unfavorite the project or drop it out of the user's hand-ordering.
 *  - For an ms-todo-claimed PLAIN rename (not a merge) the REMOTE LIST itself is
 *    renamed ONCE by display name (`renameListByName`, old alias → new name).
 *    Only if that fails do we fall back to per-task pushes, which would create a
 *    new list. The `remote_list` alias is kept pointing at the old list until the
 *    remote rename succeeds, then repointed to the new name — so a failure leaves
 *    pushes landing in the existing list rather than forking one.
 *
 * Returns the number of tasks moved and whether this was a merge.
 */
export async function renameProject(
  oldProject: string,
  newProject: string,
): Promise<{ count: number; merged: boolean }> {
  const from = (oldProject ?? '').trim();
  if (isInboxProject(from)) throw new InvalidProjectNameError('The Inbox keeps its name: it is where every task without another project goes. Move its tasks to another project instead.', from);
  // Shape validation on the TARGET only: an existing project with a bad legacy
  // name must stay renamable (that's how you fix it).
  const to = assertValidProjectName(newProject);
  // A rename onto the Inbox would merge the project's settings and its service's claim into it
  // (every unfiled task would start there and sync there). Deleting a project is the way to
  // put its tasks in the Inbox.
  if (isInboxProject(to)) throw new InvalidProjectNameError('A project cannot be renamed to the Inbox. Delete it instead: its tasks move to the Inbox.', to);

  const {
    count, merged, renameSource, renamedTasks, renamedTaskIds, canonical, oldAlias, pinMovedIds,
  } = await withWriteLock(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const fromLower = from.toLowerCase();
    const toLower = to.toLowerCase();
    // A rename ONTO a removed name is a human gesture, so it re-opens that name
    // (same door as an explicit create). Done before the registry work so the
    // survivor is not itself tombstoned when writers start resolving to it.
    clearProjectTombstone(to);

    const tasksToRename = store.tasks.filter((t) => (t.project || '').toLowerCase() === fromLower);
    const projects = store.projects ?? {};
    const fromKey = Object.keys(projects).find((k) => k.toLowerCase() === fromLower);
    if (tasksToRename.length === 0 && !fromKey) {
      throw new Error(`No project "${from}" found`);
    }

    // Source of record: the registry row, falling back to the tasks themselves
    // for a project that only exists implicitly (registry row lost in a restore).
    const renameSource: TaskSource = fromKey
      ? projects[fromKey].source
      : (tasksToRename.find((t) => t.source !== 'local')?.source ?? tasksToRename[0]?.source ?? 'local');
    // Local tasks are exempt from the mixed-source guard: a never-synced task
    // parked in a provider project (quick-start tasks live like this) follows
    // the rename as a plain string change, with no remote side to reconcile.
    const mixed = tasksToRename.find((t) => t.source !== renameSource && t.source !== 'local');
    if (mixed) {
      throw new Error(
        `Project "${from}" has mixed sources (${renameSource} and ${mixed.source}). Clean it up before renaming.`,
      );
    }

    // Target claim check: merging into a project owned by ANOTHER provider is a
    // conflict, not a merge — the tasks cannot legally live there.
    const toKey = Object.keys(projects).find((k) => k.toLowerCase() === toLower);
    const merged = !!toKey && toLower !== fromLower;
    if (toKey && projects[toKey].source !== renameSource) {
      throw new ProjectSourceConflictError(
        `Cannot rename "${from}" to "${to}" — project "${to}" is claimed by ${projects[toKey].source} but "${from}" tasks sync to ${renameSource}.`,
        to,
        renameSource,
        projects[toKey].source,
      );
    }
    const config = await getConfig();
    const validation = validateProjectSource(to, renameSource, config, projects);
    if (!validation.ok) {
      throw new ProjectSourceConflictError(validation.error, to, renameSource, validation.existingSource);
    }

    const canonical = toKey ?? to;
    const renamedTaskIds: string[] = [];
    for (const task of store.tasks) {
      if ((task.project || '').toLowerCase() !== fromLower) continue;
      task.project = canonical;
      task.updated_at = now;
      renamedTaskIds.push(task.id);
    }
    // Pins on the project's Org node follow it: the node is its key (org-pins.ts, orgProjectNode).
    // A task of another project pinned there only changes its pin, so it is never pushed as moved.
    const pinMovedIds: string[] = [];
    const fromNode = `project:${fromLower.trim()}`;
    const toNode = `project:${canonical.trim().toLowerCase()}`;
    if (fromNode !== toNode) {
      for (const task of store.tasks) {
        if (!task.org_pins?.some((p) => p.node === fromNode)) continue;
        const held = task.org_pins.some((p) => p.node === toNode);
        task.org_pins = held ? task.org_pins.filter((p) => p.node !== fromNode) : task.org_pins.map((p) => (p.node === fromNode ? { ...p, node: toNode } : p));
        task.updated_at = now;
        if (!renamedTaskIds.includes(task.id)) pinMovedIds.push(task.id);
      }
    }

    // Registry: carry the old row's metadata onto the target. Merge keeps the
    // TARGET's own settings (it already exists and may have a live cwd/alias);
    // a plain rename moves everything.
    // The remote list this project's tasks currently live in — the alias if set,
    // else the old project's CANONICAL name (not the caller's spelling). The
    // post-lock remote rename needs it.
    let oldAlias = fromKey ?? '';
    if (fromKey) {
      const oldRec = projects[fromKey];
      const aliasValue = oldRec.metadata?.remote_list;
      if (typeof aliasValue === 'string' && aliasValue.trim()) oldAlias = aliasValue;
      delete projects[fromKey];
      const targetRec = toKey && toKey !== fromKey ? projects[toKey] : undefined;
      const nextMetadata: Record<string, unknown> = {
        ...(oldRec.metadata ?? {}),
        ...(targetRec?.metadata ?? {}),
      };
      // KEEP the alias here. It points at the remote list the tasks actually live
      // in, and the remote rename below hasn't happened yet — dropping it now
      // would make every push in the meantime resolve the NEW name and fork a
      // second list. It is repointed to `to` only after the remote rename
      // succeeds (and left alone if it fails), which is what makes the fallback
      // path non-destructive.
      projects[canonical] = {
        source: renameSource,
        ...(targetRec?.order_index !== undefined
          ? { order_index: targetRec.order_index }
          : oldRec.order_index !== undefined ? { order_index: oldRec.order_index } : {}),
        ...(Object.keys(nextMetadata).length > 0 ? { metadata: nextMetadata } : {}),
      };
      store.projects = projects;
    } else {
      store.projects = { ...projects, [canonical]: { source: renameSource } };
    }

    // Tombstone the OLD name with a redirect to the survivor. Without it the old
    // name is a free name again: a provider list still carrying it (the remote
    // rename is best-effort and runs AFTER this lock) would re-mint the project
    // on the next pull and split the tasks across two names.
    if (fromLower !== toLower) {
      recordProjectTombstone({
        name: fromKey ?? from,
        source: renameSource,
        remoteListIds: remoteContainerIdsOf(tasksToRename),
        redirectTo: canonical,
        reason: merged ? 'merged' : 'renamed',
      });
    }

    // Folders belong to their project and follow it: left behind, a folder would
    // still name the old project while its members moved on.
    if (store.task_groups) {
      store.task_groups = Object.fromEntries(Object.entries(store.task_groups).map(([id, rec]) => [
        id, (rec.project ?? '').toLowerCase() === fromLower ? { ...rec, project: canonical } : rec,
      ]));
    }

    await writeStore(store);
    const renamedTasks = store.tasks.filter((t) => renamedTaskIds.includes(t.id));
    return {
      count: renamedTaskIds.length, merged, renameSource, renamedTasks, renamedTaskIds,
      canonical, oldAlias, pinMovedIds,
    };
  });

  // Config lists follow the rename (outside the store lock — config has its own).
  await migrateProjectInConfigLists(from, canonical);

  // Remote rename (best effort, outside the lock). The local rename already
  // committed; a remote failure leaves tasks pushing to the OLD list via the
  // surviving alias, which is exactly what the alias model tolerates.
  if (renameSource !== 'local') await renameRemoteContainer(renameSource, merged ? null : oldAlias, canonical, renamedTasks);

  // The REGISTRY change is its own event, and it fires even when no task moved:
  // an empty project is invisible in the task list, so TASK_UPDATED alone left
  // every project list (pickers, badges, the detail pane) on the old name until a
  // reload. `to` is the canonical spelling, so a consumer holding the old name can
  // follow it forward without a lookup.
  bus.emit(EventNames.PROJECT_RENAMED, {
    from, to: canonical, merged, count, source: renameSource,
  }, ['web-ui'], { source: 'task-manager' });

  if (renamedTaskIds.length > 0 || pinMovedIds.length > 0) {
    bus.emit(EventNames.TASK_UPDATED, {
      task: null,
      taskIds: [...renamedTaskIds, ...pinMovedIds],
      oldProject: from,
      newProject: canonical,
      count,
    }, ['web-ui'], { source: 'task-manager' });
  }

  return { count, merged };
}

/**
 * Keep `config.favorites.projects` / `config.ordering.projects` in step with a
 * project rename or delete. Both are plain NAME lists, so a rename that skipped
 * them would silently unfavorite the project and drop it out of the user's
 * hand-ordering — the same class of bug the retired renameCategory fixed for
 * `config.local.categories`.
 *
 * `to === null` = delete (drop the entry). Comparison and dedupe are NOCASE,
 * matching project identity. No-op (no config write) when neither list mentions
 * the old name.
 */
async function migrateProjectInConfigLists(from: string, to: string | null): Promise<void> {
  const fromLower = from.trim().toLowerCase();
  if (!fromLower) return;
  try {
    const config = await getConfig();
    const rewrite = (list: string[] | undefined): { next: string[]; changed: boolean } | null => {
      if (!Array.isArray(list) || list.length === 0) return null;
      if (!list.some((n) => (n ?? '').trim().toLowerCase() === fromLower)) return null;
      const next: string[] = [];
      const seen = new Set<string>();
      for (const raw of list) {
        const name = (raw ?? '').trim();
        if (!name) continue;
        const replaced = name.toLowerCase() === fromLower ? to : name;
        if (!replaced) continue; // delete case
        const key = replaced.toLowerCase();
        if (seen.has(key)) continue; // rename collapsed onto an existing entry
        seen.add(key);
        next.push(replaced);
      }
      return { next, changed: true };
    };

    const favorites = rewrite(config.favorites?.projects);
    const ordering = rewrite(config.ordering?.projects);
    if (!favorites && !ordering) return;

    await updateConfig({
      ...(favorites
        ? { favorites: { ...(config.favorites ?? {}), projects: favorites.next } }
        : {}),
      ...(ordering
        ? { ordering: { ...(config.ordering ?? {}), projects: ordering.next } }
        : {}),
    });
    // Announce it the way every other writer of these two lists does (the
    // favorites/ordering routes emit the same keyed event). Without this the
    // server was right and the UI was not: the favorite star went hollow and the
    // group left its hand-placed slot until a reload, because both client lists
    // are keyed by project NAME.
    if (favorites) bus.emit(EventNames.CONFIG_CHANGED, { key: 'favorites' }, ['web-ui']);
    if (ordering) bus.emit(EventNames.CONFIG_CHANGED, { key: 'ordering' }, ['web-ui']);
    log.task.info('project config lists updated', {
      from, to,
      favorites: favorites ? favorites.next.length : undefined,
      ordering: ordering ? ordering.next.length : undefined,
    });
  } catch (err) {
    // Never fail the rename/delete over a config write — the store change already
    // committed and a stale favorite is cosmetic.
    log.task.warn('project config list migration failed', {
      from, to, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Every provider container id the given tasks live in, across ALL plugin ext
 * blocks. Recorded on a project tombstone so a remote list that gets RENAMED
 * after the removal is still recognized — the name half of the ledger would miss
 * it. Scans every ext key on purpose: a LOCALLY-claimed project whose tasks were
 * once synced still holds a provider's container id, and that exact shape (local
 * project + surviving remote list of the same name) is the bug this fixes.
 */
function remoteContainerIdsOf(tasks: Task[]): string[] {
  const ids = new Set<string>();
  for (const task of tasks) {
    for (const value of Object.values(task.ext ?? {})) {
      if (!value || typeof value !== 'object') continue;
      const listId = (value as Record<string, unknown>).list_id ?? (value as Record<string, unknown>).list;
      if (typeof listId === 'string' && listId.trim()) ids.add(listId.trim());
    }
  }
  return [...ids];
}

/**
 * Delete a project: its tasks fall back to Inbox ('') and the registry row goes
 * away. Both halves MUST land in ONE transaction — a half-applied delete leaves
 * tasks pointing at a project with no row — hence this lives in the storage
 * layer, not the route. Case-insensitive; throws /^No project / when unknown.
 *
 * ALSO writes a tombstone (project-tombstones.ts). Dropping the row alone is not
 * a durable delete: any writer that names the project re-creates it, which is how
 * a project deleted at 21:15 was back at 21:21 from the surviving remote list.
 */
export async function deleteProject(project: string): Promise<{ movedToInbox: number }> {
  const name = (project ?? '').trim();
  if (isInboxProject(name)) throw new Error('The Inbox cannot be deleted: it is where every task without another project goes.');

  await ensureInit();
  const { movedToInbox, taskIds, canonical, source } = await withWriteLock(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const lower = name.toLowerCase();
    const projects = store.projects ?? {};
    const key = Object.keys(projects).find((k) => k.toLowerCase() === lower);
    const affected = store.tasks.filter((t) => (t.project || '').toLowerCase() === lower);
    if (!key && affected.length === 0) throw new Error(`No project "${name}" found`);

    const canonicalName = key ?? name;
    const claim = (key ? projects[key].source : affected[0]?.source ?? 'local') as TaskSource;
    // Written INSIDE the transaction: a tombstone that lands after the row is
    // already gone leaves a window in which a sync tick can re-mint the project.
    recordProjectTombstone({
      name: canonicalName,
      source: claim,
      remoteListIds: remoteContainerIdsOf(affected),
      reason: 'deleted',
    });
    const inbox = inboxKeyOf(projects);
    for (const task of affected) {
      task.project = inbox;
      task.updated_at = now;
    }
    if (key) {
      // writeStore's registry rewrite is guarded on `!== undefined`, so mutating
      // the snapshot map is the transactional way to drop the row.
      const next = { ...projects };
      delete next[key];
      store.projects = next;
    }
    await writeStore(store);
    return {
      movedToInbox: affected.length,
      taskIds: affected.map((t) => t.id),
      canonical: canonicalName,
      source: claim,
    };
  });

  // Drop the deleted project from the config name lists (favorites / ordering) —
  // otherwise a deleted project keeps a phantom star and an ordering slot.
  await migrateProjectInConfigLists(canonical, null);

  // Registry event of its own, for the same reason as PROJECT_RENAMED: deleting an
  // EMPTY project moves no task, so TASK_UPDATED would announce nothing and every
  // project list would keep offering a row that no longer exists.
  bus.emit(EventNames.PROJECT_DELETED, {
    name: canonical, source, movedToInbox,
  }, ['web-ui'], { source: 'task-manager' });

  if (taskIds.length > 0) {
    bus.emit(EventNames.TASK_UPDATED, {
      task: null,
      taskIds,
      oldProject: canonical,
      newProject: INBOX_PROJECT,
      count: taskIds.length,
    }, ['web-ui'], { source: 'task-manager' });
  }

  log.task.info('project deleted', { project: canonical, movedToInbox });
  return { movedToInbox };
}

/**
 * Remove a test run's project (test-run.ts) once no task lives in it. Unlike deleteProject it
 * leaves no tombstone: the user never had this project, so a later project of the same name
 * is an ordinary one. Returns false (and changes nothing) for a project that is not a test
 * project or still holds a task.
 */
export async function removeTestRunProject(name: string): Promise<boolean> {
  await ensureInit();
  const removed = await withWriteLock(async () => {
    const store = await readStore();
    const projects = store.projects ?? {};
    const key = Object.keys(projects).find((k) => k.toLowerCase() === name.trim().toLowerCase());
    if (!key || !isTestRunProject(projects[key])) return null;
    if (store.tasks.some((t) => (t.project || '').toLowerCase() === key.toLowerCase())) return null;
    const next = { ...projects };
    delete next[key];
    store.projects = next;
    await writeStore(store);
    return { name: key, source: projects[key].source };
  });
  if (!removed) return false;
  await migrateProjectInConfigLists(removed.name, null);
  bus.emit(EventNames.PROJECT_DELETED, { ...removed, movedToInbox: 0 }, ['web-ui'], { source: 'test-run-sweep' });
  log.task.info('test-run project removed', { project: removed.name });
  return true;
}

/**
 * Cascade-delete a provider-claimed project: delete the REMOTE side first
 * (via the plugin's optional `deleteProjectRemote` hook), then apply the
 * matching local transition, then drop the registry row. Local tasks are
 * NEVER deleted — the cascade removes the container/grouping, not the data.
 *
 * The hook's result picks the local transition (see integration-types.ts):
 *   - 'container-deleted'  → remote twins died with the container: local tasks
 *     DETACH (source='local', ext cleared, project='' = Inbox).
 *   - 'grouping-removed'   → remote tasks survive, only the grouping marker was
 *     stripped: local tasks MOVE to the plugin's fallbackProject KEEPING their
 *     provider binding, so the next pull is a no-op instead of a dup-import.
 *
 * Throws ProjectRemoteDeleteUnsupportedError when the claiming plugin doesn't
 * implement the hook (routes map it to 409, same dead-end as before — but now
 * the error names the actual gap instead of pointing at a non-existent UI).
 *
 * ORDER (crash-safety):
 *   1. Snapshot tasks WITH ext (the plugin needs remote ids for tombstones).
 *   2. Plugin deletes the remote side FIRST. If it throws, nothing local
 *      changed — the project is intact and the operation is retryable.
 *   3. Only then apply the local transition + drop the row (single store
 *      transaction). Between 2 and 3 a concurrent pull sees the remote side
 *      already changed — harmless: tombstones/strips from step 2 stop
 *      re-imports of the old grouping.
 * The inverse order would strand step-1 detached local tasks if the remote
 * call failed, and a mid-flight reconcile could mass-delete provider tasks
 * whose container was gone but whose rows still claimed the provider.
 */
export class ProjectRemoteDeleteUnsupportedError extends Error {
  public readonly status = 409;
  public readonly code = 'conflict';
  public readonly project: string;
  public readonly source: string;
  constructor(project: string, source: string) {
    super(
      `Project "${project}" is claimed by ${source}, and that integration does not support ` +
      `remote container deletion (no deleteProjectRemote hook). Delete the remote container ` +
      `in the provider's own app, then delete the project here.`,
    );
    this.name = 'ProjectRemoteDeleteUnsupportedError';
    this.project = project;
    this.source = source;
  }
}

export async function deleteProjectCascade(project: string): Promise<{
  movedToInbox: number;
  /** Tasks moved to a surviving fallback project ('grouping-removed'), with binding kept. */
  movedToProject?: { project: string; count: number };
  remoteDeleted: boolean;
  source: string;
}> {
  const name = (project ?? '').trim();
  if (isInboxProject(name)) throw new Error('The Inbox cannot be deleted: it is where every task without another project goes.');
  await ensureInit();

  const record = await getProjectRecord(name);
  if (!record) throw new Error(`No project "${name}" found`);

  // Local claim → plain delete (no remote side to cascade to).
  if (record.source === 'local') {
    const result = await deleteProject(record.name);
    return { ...result, remoteDeleted: false, source: 'local' };
  }

  const plugin = registry.get(record.source);
  const remoteDelete = plugin?.sync.deleteProjectRemote;
  if (!remoteDelete) {
    throw new ProjectRemoteDeleteUnsupportedError(record.name, record.source);
  }

  // Snapshot the project's tasks WITH ext intact — the plugin tombstones their
  // remote ids so a mid-flight pull can't re-import them.
  const lower = record.name.toLowerCase();
  // Only the project's synced tasks: a local task in it (one kept out of the service, a
  // private one) never crosses the plugin boundary, not even to be tombstoned.
  const snapshot = (await listTasks({})).filter(
    (t) => (t.project || '').toLowerCase() === lower && t.source === record.source,
  );

  const remoteList = typeof record.metadata?.remote_list === 'string'
    ? record.metadata.remote_list
    : undefined;

  // Remote side first — a failure here leaves everything local untouched.
  const remoteResult = await remoteDelete({ project: record.name, remoteList, tasks: snapshot });

  // 'grouping-removed' survivors keep their binding and move to the plugin's
  // fallback project; 'container-deleted' twins are gone → detach to Inbox.
  const survivorProject = remoteResult.outcome === 'grouping-removed'
    ? (remoteResult.fallbackProject ?? '').trim()
    : '';
  if (remoteResult.outcome === 'grouping-removed' && !survivorProject) {
    // A provider task can't live in Inbox — a plugin returning an empty
    // fallback is a contract bug; fail before mutating anything local.
    throw new Error(
      `Plugin ${record.source} returned grouping-removed with an empty fallbackProject for "${record.name}".`,
    );
  }
  if (survivorProject) {
    // Register the fallback row (same claim) BEFORE moving tasks onto it.
    await ensureProject(survivorProject, record.source);
  }

  // Apply the local transition + drop the row in one store transaction.
  const { movedCount, taskIds, newProjectName } = await withWriteLock(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const projects = store.projects ?? {};
    // Canonical spelling of the fallback row (ensureProject may have matched an
    // existing row with different casing).
    const survivorKey = survivorProject
      ? Object.keys(projects).find((k) => k.toLowerCase() === survivorProject.toLowerCase()) ?? survivorProject
      : '';
    const affected = store.tasks.filter((t) => (t.project || '').toLowerCase() === lower);
    // Tombstone the container even though the remote side is already gone: a
    // push still in flight (or the user re-creating the list in the provider's
    // app) can put a list of this name back, and without the tombstone the next
    // pull would re-mint the project. 'grouping-removed' keeps the survivors, so
    // it redirects there instead of blocking.
    recordProjectTombstone({
      name: record.name,
      source: record.source,
      remoteListIds: remoteContainerIdsOf(affected),
      redirectTo: survivorKey || null,
      reason: `cascade-${remoteResult.outcome}`,
    });
    for (const task of affected) {
      if (survivorKey) {
        task.project = survivorKey; // binding kept — remote twin survives
      } else {
        task.project = inboxKeyOf(projects);
        task.source = 'local';
        task.ext = undefined;
        task.external_url = undefined;
        task.sync_error = undefined;
      }
      task.updated_at = now;
    }
    const key = Object.keys(projects).find((k) => k.toLowerCase() === lower);
    if (key) {
      const next = { ...projects };
      delete next[key];
      store.projects = next;
    }
    await writeStore(store);
    return {
      movedCount: affected.length,
      taskIds: affected.map((t) => t.id),
      newProjectName: survivorKey,
    };
  });

  await migrateProjectInConfigLists(record.name, null);

  bus.emit(EventNames.PROJECT_DELETED, {
    name: record.name,
    source: record.source,
    movedToInbox: newProjectName ? 0 : movedCount,
    ...(newProjectName ? { movedToProject: newProjectName } : {}),
  }, ['web-ui'], { source: 'task-manager' });

  if (taskIds.length > 0) {
    bus.emit(EventNames.TASK_UPDATED, {
      task: null,
      taskIds,
      oldProject: record.name,
      newProject: newProjectName || INBOX_PROJECT,
      count: taskIds.length,
    }, ['web-ui'], { source: 'task-manager' });
  }

  log.task.info('project cascade-deleted', {
    project: record.name, source: record.source, outcome: remoteResult.outcome,
    moved: movedCount, movedTo: newProjectName || 'Inbox',
  });
  return {
    movedToInbox: newProjectName ? 0 : movedCount,
    ...(newProjectName ? { movedToProject: { project: newProjectName, count: movedCount } } : {}),
    remoteDeleted: true,
    source: record.source,
  };
}

/**
 * Merged settings for a project — the registry row's `metadata` blob (default_cwd,
 * default_host, summary, remote_list, legacy_category, …). Null for Inbox or an
 * unregistered name.
 */
export async function getProjectMetadata(project: string): Promise<{
  default_host?: string;
  default_cwd?: string;
  [key: string]: unknown;
} | null> {
  const record = await getProjectRecord(project);
  if (!record?.metadata || Object.keys(record.metadata).length === 0) return null;
  return record.metadata as { default_host?: string; default_cwd?: string; [key: string]: unknown };
}

/**
 * Merge `patch` into a project's registry metadata, creating the row when
 * absent. Returns the merged object. '' is the Inbox, whose settings are its own like any
 * project's.
 */
export async function setProjectMetadata(
  project: string,
  patch: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const raw = projectOrInbox(project);
  // The Claude plugins a project's sessions leave out: a list of plugin ids, [] clears it.
  const settings = checkClaudePluginsOffPatch(patch);
  // The launch defaults are checked before the row is made, against the row as it is (a model
  // needs its engine): a refused write creates nothing. Checked again on the row under the lock.
  checkLaunchDefaultsShape(settings);
  checkLaunchDefaultsPatch((await getProjectMetadata(raw).catch(() => null)) ?? {}, settings);

  // Create the row first (outside the metadata write lock — ensureProject takes
  // the same lock and would self-deadlock). Use the CANONICAL spelling it returns
  // for the lookup below: `WHERE name = ?` leans on NOCASE, which is ASCII-only,
  // so a unicode-case variant would otherwise miss its own row.
  const { name, blocked, redirectedFrom } = await ensureProject(raw, 'local', { writer: 'setProjectMetadata' });
  // Settings on a DELETED project are refused, not silently attached to Inbox
  // (which has no row) or to a freshly re-minted row: a settings write is not
  // the human re-creating the project. A renamed one follows to its survivor.
  if (blocked) {
    // `No project ` prefix on purpose: the routes map it to a 404, same as an
    // unknown name (from the caller's side, a deleted project IS an unknown one).
    throw new Error(
      `No project "${raw}" — it was deleted. Re-create it before setting its metadata.`,
    );
  }
  if (redirectedFrom) {
    log.task.info('project metadata write followed a rename/merge', { from: redirectedFrom, to: name });
  }

  const merged = await withWriteLock(async () => {
    const db = getDb()!;
    const row = db
      .prepare('SELECT name, metadata FROM task_projects WHERE name = ?')
      .get(name) as { name: string; metadata: string | null } | undefined;
    if (!row) throw new Error(`Project "${name}" not found`);
    const existing = parseProjectMetadataJson(row.metadata, row.name) ?? {};
    // The launch defaults are checked against the row (a model needs its engine; a new engine
    // drops the old engine's model): sessions/project-launch-defaults.ts.
    const next = { ...existing, ...checkLaunchDefaultsPatch(existing, settings) };
    const changesAtStart = totalChanges();
    db.prepare('UPDATE task_projects SET metadata = ? WHERE name = ?').run(
      Object.keys(next).length > 0 ? JSON.stringify(next) : null,
      row.name,
    );
    registryWritten(changesAtStart);
    return next;
  });
  // A project's new default engine: its availability is read now, not at its first launch.
  if (typeof merged.default_engine === 'string' && Object.hasOwn(settings, 'default_engine')) {
    const engine = merged.default_engine;
    void import('./agents/default-engine.js').then((m) => m.ensureEngineVerdict(engine as never)).catch(() => {});
  }

  // Settings here are read by surfaces that never opened the detail pane (a
  // project's default_cwd answers "which project is this folder?" for the draft
  // column), so the write has to be announced. Carries the merged blob: a
  // consumer needs no follow-up GET for the common fields.
  bus.emit(EventNames.PROJECT_UPDATED, { name, metadata: merged }, ['web-ui'], { source: 'task-manager' });
  return merged;
}

/**
 * A project stops syncing: its registry row turns Local, so a whole project can leave an
 * outside service through the existing tools. Its tasks must already be local
 * (makeTaskLocal, one by one, so each releases its remote identity and its outside copy is
 * handled); a task still synced refuses the switch, because a local row over a synced task is
 * the mismatch the pull reports forever. A pull of the service's list of the same name then
 * skips it (the existing row wins). It clears only the holds a project step made
 * (hold-owner.ts); a task's own hold stays. Returns null for an unknown project.
 */
export async function setProjectLocal(project: string): Promise<{ name: string; from: TaskSource; holdsCleared: number } | null> {
  await ensureInit();
  const out = await withWriteLock(async () => {
    const store = await readStore();
    const projects = store.projects ?? {};
    const key = Object.keys(projects).find((k) => k.trim().toLowerCase() === (project ?? '').trim().toLowerCase());
    if (!key) return null;
    const from = projects[key].source;
    if (from === 'local') return { name: key, from, cleared: [] as Task[] };
    const inProject = store.tasks.filter((t) => (t.project ?? '').trim().toLowerCase() === key.toLowerCase());
    const synced = inProject.filter((t) => t.source !== 'local').length;
    if (synced > 0) throw new Error(`${synced} task(s) in "${key}" still sync to ${from}; make them local first`);
    // Only the holds a project step made to stop the sync go; a task's own hold (private,
    // chosen, unjudged, checking) stays, and keeps it off every host's copies (hold-owner.ts).
    const byId = new Map(store.tasks.map((t) => [t.id, t] as const));
    const cleared = inProject.filter((t) => t.sync_hold && t.sync_hold.target === from && projectOwnsTaskHold(t, (id) => byId.get(id)));
    for (const t of cleared) t.sync_hold = undefined;
    store.projects = { ...projects, [key]: { ...projects[key], source: 'local' } };
    await writeStore(store);
    return { name: key, from, cleared };
  });
  if (!out) return null;
  if (out.from !== 'local') {
    log.task.info('project made local', { project: out.name, from: out.from, holdsCleared: out.cleared.length });
    bus.emit(EventNames.PROJECT_UPDATED, { name: out.name, source: 'local' }, ['web-ui'], { source: 'task-manager' });
    // Open tasks only: a finished one is not on any open surface, and a big project holds thousands.
    for (const t of out.cleared) {
      if (t.phase !== 'COMPLETE') bus.emit(EventNames.TASK_UPDATED, { task: t, fields: ['sync_hold'] }, ['web-ui'], { source: 'private-tasks' });
    }
  }
  return { name: out.name, from: out.from, holdsCleared: out.cleared.length };
}

export interface SyncResult {
  success: boolean;
  error?: string;
  /**
   * Not sent because this machine does not hold the write permission (deferSyncForPermit): not a
   * failure, so a retry loop counts no back-off for it.
   */
  deferred?: true;
}

/**
 * Push a specific field update to the task's plugin.
 * Fire-and-forget with sync_error tracking.
 */
async function pushToPlugin(
  task: Task,
  method: keyof import('./integration-types.js').IntegrationSync,
  ...args: unknown[]
): Promise<SyncResult> {
  try {
    const plugin = registry.get(task.source);
    if (!plugin) return { success: true }; // Unknown source, skip silently

    const extBefore = JSON.stringify(task.ext ?? null);
    const syncFn = plugin.sync[method] as (...a: unknown[]) => Promise<unknown>;
    const result = await syncFn(task, ...args);

    // Persist the remote identity after ANY hook that can assign or re-key one,
    // not just createTask. `updateProject` / `updateTitle` reach the same
    // DELETE-old + POST-new migration inside the plugin, which mutates task.ext
    // in memory; before this, only createTask's return value was persisted, so a
    // project-rename fallback push re-keyed the remote item and then DROPPED the
    // new id — leaving the row on a dead id and the new remote item unclaimed
    // (i.e. free for the next pull to import as a duplicate).
    const extMutatedInMemory = JSON.stringify(task.ext ?? null) !== extBefore;
    if (result || extMutatedInMemory) {
      await withWriteLock(async () => {
        const store = await readStore();
        const found = store.tasks.find(t => t.id === task.id);
        if (found) {
          if (result) found.ext = { ...found.ext, ...result as Record<string, unknown> };
          if (extMutatedInMemory && task.ext) found.ext = { ...found.ext, ...task.ext };
          found.sync_error = undefined;
          // Derive external_url from plugin display metadata if not already set
          if (!found.external_url && plugin.display?.getExternalUrl) {
            const url = plugin.display.getExternalUrl(found);
            if (url) found.external_url = url;
          }
          await writeStore(store);
          // Ledger ownership of the freshly assigned remote id.
          const { ids, remoteList } = remoteIdsFromExt(found.source, found.ext);
          for (const remoteId of ids) {
            if (!recordRemoteLink({ source: found.source, remoteId, taskId: found.id, remoteList, state: 'owned' })) {
              log.task.error('claim write LOST: remote id not ledgered as owned', {
                taskId: found.id, source: found.source, method, remoteId,
              });
            }
          }
          bus.emit(EventNames.TASK_UPDATED, { task: found }, ['web-ui'], { source: 'sync' });
        }
      });
    }

    // Clear sync_error on success (null is the explicit-clear marker)
    if (task.sync_error) {
      const { changed, task: cleared } = await updateTaskRaw(task.id, { sync_error: null } as unknown as Partial<Task>);
      if (changed && cleared) bus.emit(EventNames.TASK_UPDATED, { task: cleared }, ['web-ui'], { source: 'sync' });
    }

    if (!NO_REMOTE_SYNC_METHODS.has(method)) notePushSucceeded(task.source);
    return { success: true };
  } catch (err) {
    if (isPrivateTaskBlocked(err)) return { success: true };
    if (isPermitRefusal(err)) return deferSyncForPermit(task, method);
    const message = err instanceof Error ? err.message : String(err);
    // ERROR with the plugin named: the ONE card for this failure, wherever the
    // write came from (a v1 route, the console's /api/tasks, an op, a background
    // push). The HTTP funnels log the TaskSyncError they get at warn (route-error-log.ts),
    // so a route is never a second card for the same push.
    // A remote delete is the exception: the remote item may already be gone (a
    // 404 the confirm loop treats as done), so it stays a warn, never a card.
    if (method === 'deleteTask') {
      log.task.warn('plugin sync failed', { taskId: task.id, source: task.source, method, error: message });
    } else {
      notePushFailed(task.source);
      log.task.error(TASK_SYNC_PUSH_FAILED_LOG, { pluginId: task.source, taskId: task.id, method, error: message, recoveryKey: taskSyncPushRecoveryKey(task.source) });
    }

    // Set sync_error
    const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
    if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });

    return { success: false, error: message };
  }
}

/**
 * Per-task push mutex: prevents concurrent pushes of the same task.
 * When multiple callers try to push the same task (e.g. parallel field updates
 * from updateTask fire-and-forget), the second caller awaits the first's promise.
 */
const pushInflight = new Map<string, Promise<SyncResult>>();
const pushDirty = new Set<string>();

/** Check if a push is currently inflight for a given task ID.
 *  Used by sync-reconciler and ctx.updateTask to skip pull updates during push. */
export function isPushInflight(taskId: string): boolean {
  return pushInflight.has(taskId);
}

/** @internal Test seam: hold a task in the push-inflight window without a real
 *  push. Returns a release function. The reconciler's mid-push guards (skip
 *  update / skip adopt / skip removal) key on this map, and the window is
 *  otherwise impossible to hold open deterministically in a test. */
export function markPushInflightForTesting(taskId: string): () => void {
  pushInflight.set(taskId, Promise.resolve({ success: true }));
  return () => { pushInflight.delete(taskId); };
}

/** How long an import waits for the first push of a task made here (firstPushesSettled). */
const FIRST_PUSH_WAIT_MS = 15_000;
/** Pushes an import already waited out: a pull of many items waits once for a slow one. */
const waitedOut = new WeakSet<Promise<SyncResult>>();

/**
 * A task made here whose first push is still out has no remote id yet, and a pull may meet the item that
 * push just created: the import waits for the push, so the two are matched by that id.
 */
async function firstPushesSettled(source: Task['source']): Promise<void> {
  if (!pushInflight.size || !source || source === 'local') return;
  const { tasks } = await readStore();
  const first = [...pushInflight].filter(([id, push]) => {
    const t = waitedOut.has(push) ? undefined : tasks.find((x) => x.id === id);
    return t?.source === source && !remoteIdsFromExt(source, t.ext).ids.length;
  });
  if (!first.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => { timer = setTimeout(resolve, FIRST_PUSH_WAIT_MS); timer.unref?.(); });
  await Promise.race([Promise.allSettled(first.map(([, push]) => push)), limit]).finally(() => clearTimeout(timer));
  for (const [, push] of first) waitedOut.add(push);
}

/** An item met this soon after our own push stored its id was read from the service before that push ended. */
const PULLED_BEFORE_PUSH_MS = 5 * 60_000;

/**
 * Whether a pulled item is what this task's own push just made. The pull listed it before it could know the
 * task, so its fields are what was sent then: anything changed here meanwhile is newer.
 */
function pulledBeforeOwnPush(task: Pick<Task, 'id' | 'source'>, pulledIds: readonly string[]): boolean {
  return pulledIds.some((id) => {
    const link = getRemoteLink(task.source, id);
    return link?.state === 'owned' && link.task_id === task.id && Date.now() - Date.parse(link.updated_at) < PULLED_BEFORE_PUSH_MS;
  });
}

/** Pushes nobody awaits (asyncPush, trailing re-pushes, raw-update pushes), until they settle. */
const backgroundPushes = new Set<Promise<unknown>>();

/**
 * Push failure → push success is the recovery edge for the "couldn't save a task
 * change" card. The card is minted at the two catch sites below, keyed
 * `plugin:<id>`; the sync loop only publishes that key on a PULL failure→success
 * edge, so a push that failed once (a 429, a network blip) while pulls stayed
 * healthy would stay red until the next restart. The next push that succeeds
 * for a plugin whose push failed publishes the key instead. The publisher is
 * injected by the server (this module must not import it): no publisher, no-op.
 */
const pushFailingPlugins = new Set<string>();
let pushRecoveryPublisher: ((keys: string[]) => void) | null = null;
export function setPushRecoveryPublisher(fn: ((keys: string[]) => void) | null): void {
  pushRecoveryPublisher = fn;
}
function notePushFailed(pluginId: string): void {
  pushFailingPlugins.add(pluginId);
}
function notePushSucceeded(pluginId: string): void {
  if (!pushFailingPlugins.delete(pluginId)) return;
  pushRecoveryPublisher?.([taskSyncPushRecoveryKey(pluginId)]);
}
/** Sync methods that are local bookkeeping in every shipped plugin (no remote
 *  call), so their success proves nothing about the plugin's health. */
const NO_REMOTE_SYNC_METHODS = new Set<string>(['associateSubtask', 'disassociateSubtask']);

/**
 * Run a push nobody awaits; settleBackgroundPushes can still wait for it. A failure is logged
 * under `what`, or left to the sync_error the push stamps itself when `what` is null.
 */
function pushInBackground(task: Task, what: string | null): void {
  const work = autoPushIfConfigured(task).catch((err) => {
    if (what === null) return;
    log.task.warn(what, {
      taskId: task.id, source: task.source,
      error: err instanceof Error ? err.message : String(err),
    });
  });
  trackInFlight(backgroundPushes, work);
}

/**
 * Wait until every background push (and the store writes it makes under the tasks lock) has
 * ended. A shutdown or a test teardown that removes the data dir awaits this first.
 */
export async function settleBackgroundPushes(): Promise<void> {
  await inFlightSettled(backgroundPushes);
}

/**
 * Full task push — calls createTask for new tasks or pushes all fields for existing.
 * Replaces the old integration-specific autoPushIfConfigured().
 * Per-task mutex prevents concurrent pushes (Layer 1).
 *
 * Trailing-write coalescing: if a push is already inflight, mark the task dirty
 * instead of dropping the update. When the inflight push completes, if dirty,
 * re-push once with the latest state. Without this, the inflight push lands with
 * stale data while local has advanced — the remote timestamp ends up newer than
 * local updated_at, causing the next pull to overwrite local with stale remote.
 */
export async function autoPushIfConfigured(task: Task): Promise<SyncResult> {
  if (task.source === 'local') return { success: true };

  // If a push is already inflight, mark dirty so the finally block re-pushes
  const existing = pushInflight.get(task.id);
  if (existing) {
    pushDirty.add(task.id);
    return existing;
  }

  const promise = autoPushIfConfiguredImpl(task);
  pushInflight.set(task.id, promise);
  try { return await promise; }
  finally {
    pushInflight.delete(task.id);
    // If task was updated while push was inflight, re-push with fresh state
    if (pushDirty.delete(task.id)) {
      const freshTask = await getTask(task.id).catch(() => null);
      if (freshTask) pushInBackground(freshTask, 'trailing push failed');
    }
  }
}

/** How long a push waits for a boot walk or a plugin reload before it reports the plugin missing. */
const PLUGIN_CHANGE_WAIT_MS = 30_000;

/**
 * A cross-source move's old copy, marked moved at its old service: renamed, then completed. Two
 * steps, each on its own: a title the push check refuses (it matches a private word) must not
 * leave the old copy open. A step refused at the outward door (this machine does not hold the
 * write permission) is not a failure: it runs again once the permission arrives, through the old
 * service's plugin as it is then (held on disk, deferred-door-work.ts: a restart keeps it).
 * Exported for tests.
 */
export async function markOldCopyMoved(
  sync: IntegrationSync, snapshot: Task, movedTitle: string,
  steps: ReadonlyArray<'title' | 'complete'> = ['title', 'complete'],
): Promise<void> {
  const held: Array<'title' | 'complete'> = [];
  for (const step of steps) {
    try {
      if (step === 'title') await sync.updateTitle(snapshot, movedTitle);
      else await sync.updatePhase(snapshot, 'COMPLETE');
    } catch (err) {
      if (isPermitRefusal(err)) { held.push(step); continue; }
      log.task.warn('cross-source migration: old backend mark-moved failed (non-fatal)', {
        taskId: snapshot.id, oldSource: snapshot.source, step,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (held.length === 0) return;
  log.task.info('cross-source migration: old backend mark-moved waits for the write permission', {
    taskId: snapshot.id, oldSource: snapshot.source, steps: held,
  });
  const work: HeldMarkMoved = { snapshot, movedTitle, steps: held };
  await holdDurablyUntilDoorsOpen('task-sync:mark-moved', `task-sync:mark-moved:${snapshot.source}:${snapshot.id}`, work);
}

/** A list rename held at a closed door (renameRemoteContainer). */
interface HeldRename { source: string; oldAlias: string; canonical: string; taskIds: string[] }
/** A moved copy's steps held at a closed door (markOldCopyMoved). */
interface HeldMarkMoved { snapshot: Task; movedTitle: string; steps: Array<'title' | 'complete'> }
/**
 * A remote delete held at a closed door (deferSyncForPermit) or after a failure: the row is gone,
 * so the task as it was. `attempts`: deletes that failed so far (REMOTE_DELETE_TRIES at most).
 */
interface HeldDelete { task: Task; attempts?: number }

/** How many times a remote delete that fails is tried while a permit guards this process. */
const REMOTE_DELETE_TRIES = 5;

/**
 * The remote copy of a deleted task, deleted. While a permit guards this process (leader switch)
 * a delete that fails is held again, on disk, and tried again later (deferred-door-work.ts,
 * KEEP_RETRY_MS), REMOTE_DELETE_TRIES times in all; a source with confirmRemoteDeleted is retried
 * by the sync loop from its tombstone anyway. Without a permit, as always: one try, logged.
 */
async function deleteRemoteCopy(task: Task, attempts = 0): Promise<void> {
  const r = await pushToPlugin(task, 'deleteTask');
  if (r.success || r.deferred || !leaderPermitActive()) return;
  const tried = attempts + 1;
  if (tried >= REMOTE_DELETE_TRIES) {
    log.task.warn('remote delete given up', { taskId: task.id, source: task.source, tries: tried, error: r.error });
    return;
  }
  const held: HeldDelete = { task, attempts: tried };
  await holdDurablyUntilDoorsOpen('task-sync:delete', `task-sync:delete:${task.source}:${task.id}`, held, { retryAfterMs: KEEP_RETRY_MS });
}

/**
 * The plugin a held task-sync replays through, once it is loaded (the doors may open while a boot
 * still loads them). Null: not loaded, the work waits for the next opening.
 */
async function pluginForReplay(source: string): Promise<RegisteredPlugin | null> {
  let plugin = registry.get(source);
  if (!plugin && !registry.isClosing() && await registry.waitForPlugins(PLUGIN_CHANGE_WAIT_MS)) plugin = registry.get(source);
  return plugin ?? null;
}

// Held task-sync work, done once the doors open (deferred-door-work.ts; each runs only while a
// permit guards this process). A refusal inside a replay holds it again.
registerDeferredReplay('task-sync:rename', async (payload) => {
  const { source, oldAlias, canonical, taskIds } = payload as HeldRename;
  if (!(await pluginForReplay(source))) return 'keep';
  const index = await taskIndex();
  const tasks = taskIds.map((id) => index.get(id)).filter((t): t is FrozenTask => !!t && t.source === source).map(cloneTask);
  await renameRemoteContainer(source, oldAlias, canonical, tasks);
});
registerDeferredReplay('task-sync:mark-moved', async (payload) => {
  const { snapshot, movedTitle, steps } = payload as HeldMarkMoved;
  const plugin = await pluginForReplay(snapshot.source);
  if (!plugin) return 'keep';
  await markOldCopyMoved(plugin.sync, snapshot, movedTitle, steps);
});
registerDeferredReplay('task-sync:delete', async (payload) => {
  const { task, attempts } = payload as HeldDelete;
  if (!(await pluginForReplay(task.source))) return 'keep';
  await deleteRemoteCopy(task, attempts ?? 0);
});

/**
 * A push refused at the outward door (this machine does not hold the write permission): nothing
 * was sent. Like a push deferred by a stopping server, the stamp is the hand-off (the sync loop
 * retries every task carrying a sync_error), at info and with no failure counted, so no card.
 */
async function deferSyncForPermit(task: Task, method: string): Promise<SyncResult> {
  const message = `This change has not reached "${task.source}" yet: this server may not send it now, and the sync tries again`;
  if (method === 'deleteTask') {
    // The row is gone, so there is no task to stamp and the sync loop (which retries live tasks)
    // never sees it: the remote delete runs again once the permission arrives (held on disk,
    // deferred-door-work.ts, so a restart keeps it; a source with confirmRemoteDeleted is also
    // retried by the sync loop from its tombstone). Its ledger row stays unconfirmed meanwhile,
    // so no pull re-imports the remote copy.
    log.task.info('remote delete deferred: no write permission on this machine', { task: task.id, source: task.source });
    const held: HeldDelete = { task };
    await holdDurablyUntilDoorsOpen('task-sync:delete', `task-sync:delete:${task.source}:${task.id}`, held);
    return { success: false, error: message, deferred: true };
  }
  log.task.info('sync deferred: no write permission on this machine', { task: task.id, source: task.source, method });
  const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
  if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });
  return { success: false, error: message, deferred: true };
}

async function autoPushIfConfiguredImpl(task: Task): Promise<SyncResult> {
  let plugin = registry.get(task.source);
  // The plugins are loading or reloading: wait for that, then push the task as
  // it is by then, instead of refusing a plugin that is seconds away.
  if (!plugin && !registry.isClosing() && await registry.waitForPlugins(PLUGIN_CHANGE_WAIT_MS)) {
    plugin = registry.get(task.source);
    if (plugin) task = (await getTask(task.id).catch(() => null)) ?? task;
  }
  if (!plugin && CLOUD_MODE) {
    // A plugin the cloud companion does not run is the primary's to push to:
    // every task write here also goes to the primary as an op (task-queue), which
    // applies it with a push. Carding it here was an error no success could ever
    // retire on this box (2026-10-07: "Sync skipped: plugin not loaded" for each
    // phone edit of a synced task, each of which also went to the Mac).
    log.task.info('sync left to the primary: plugin not loaded on this replica', { task: task.id, source: task.source });
    return { success: true };
  }
  if (!plugin && registry.isClosing()) {
    // This server is stopping and has already let its plugins go. The stamp is the
    // hand-off: the next server's sync retries every task carrying a sync_error.
    const message = `Walnut stopped before this change reached "${task.source}"; it is sent after the restart`;
    log.task.warn('sync deferred: server stopping', { task: task.id, source: task.source });
    const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
    if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });
    return { success: false, error: message };
  }
  // Held here because its backend runs on another machine (experiment plugin_backend_on_host): no
  // error and no card. The stamp is the hand-off: the placed backend's poll pushes every task that
  // carries a sync_error (plugins/placed-push.ts), and so does this server once it runs it again.
  const heldWhy = plugin ? null : (await import('./plugins/backend-elsewhere.js')).pluginBackendElsewhere(task.source);
  if (heldWhy) {
    const message = `"${task.source}" does not run on this machine now (${heldWhy}); this change goes out from where it runs`;
    log.task.info('sync left to where the plugin runs: its backend is held here', { task: task.id, source: task.source });
    const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
    if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });
    return { success: false, error: message, deferred: true };
  }
  if (!plugin) {
    // Plugin not loaded — set sync_error so the user sees something went wrong
    const message = `Plugin "${task.source}" not loaded — task not synced`;
    // Error level: a user's edit was just dropped on the floor. The log-error bridge
    // turns this into a notification keyed `plugin:<source>` (retired when the plugin
    // syncs again); at warn it stayed in the log file for two weeks while a tracker
    // plugin sat quarantined and every close/edit silently never left the machine.
    // `task` rather than `taskId` on purpose: taskId is a dedup key, and the actionable
    // fact is the plugin, so a bulk edit of fifty tasks must land as ONE card, not fifty.
    log.task.error('sync skipped: plugin not loaded', { task: task.id, source: task.source, pluginId: task.source });
    const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
    if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });
    return { success: false, error: message };
  }

  // For new tasks without ext data, do a full create
  const hasRemoteId = task.ext && Object.keys(task.ext).length > 0;
  if (!hasRemoteId) {
    return pushToPlugin(task, 'createTask');
  }

  // Layer 2: detect list migration BEFORE parallel field pushes.
  // If the task's project changed (list changed), do a single push first
  // to handle DELETE+CREATE atomically, then do parallel field updates (PATCH path).
  const needsListMigration = await detectListMigration(task);
  if (needsListMigration) {
    // Single push handles DELETE old + CREATE new + updates ext in memory
    const migrateResult = await pushToPlugin(task, 'updateTitle', task.title);
    if (!migrateResult.success) return migrateResult;

    // Persist ext to disk immediately so parallel pushes see new list_id
    await persistTaskExt(task);

    // Re-read task from store to get fresh ext data for subsequent pushes
    const freshTask = (await taskIndex()).get(task.id);
    if (freshTask) {
      Object.assign(task, cloneTask(freshTask));
    }
  }

  // For existing tasks, use plugin's pushTask (full push with server timestamp for echo detection)
  try {
    const pushResult = await plugin.sync.pushTask(task);

    // Persist ext changes + _syncedAt in ONE row write, merged against the
    // stored row under the lock (a pull may have landed since the push began).
    let found: Task | undefined;
    const { changed, task: after } = await updateTaskRaw(task.id, (current) => {
      found = current;
      let ext = current.ext;
      // Merge ext data if plugin returned any
      if (pushResult.ext) ext = { ...ext, ...pushResult.ext };
      // Also persist any ext mutations the plugin made in memory
      if (task.ext && Object.keys(task.ext).length > 0) ext = { ...ext, ...task.ext };
      // Store server timestamp for echo detection on pull
      const patch: Record<string, unknown> = { _syncedAt: pushResult.serverTimestamp, ext };
      // Clear sync_error on success (null is the explicit-clear marker)
      if (current.sync_error) patch.sync_error = null;
      // Derive external_url from plugin display metadata if not already set
      if (!current.external_url && plugin.display?.getExternalUrl) {
        const url = plugin.display.getExternalUrl({ ...current, ext });
        if (url) patch.external_url = url;
      }
      return patch as Partial<Task>;
    });
    if (after) found = after;
    if (found) {
      // Ledger ownership — covers first_create AND list-migration re-keys
      // (the new remote id becomes owned; the old one stays reachable via
      // previous_ids aliases, which the reconciler now resolves).
      const { ids, remoteList } = remoteIdsFromExt(found.source, found.ext);
      for (const remoteId of ids) {
        recordRemoteLink({ source: found.source, remoteId, taskId: found.id, remoteList, state: 'owned' });
      }
      if (changed) bus.emit(EventNames.TASK_UPDATED, { task: found }, ['web-ui'], { source: 'sync' });
    }

    notePushSucceeded(task.source);
    return { success: true };
  } catch (err) {
    // Kept local by the private-task guard (sync-guard.ts): nothing was sent, which is the
    // outcome, not a failed push. The guard already turned the task local.
    if (isPrivateTaskBlocked(err)) return { success: true };
    if (isPermitRefusal(err)) return deferSyncForPermit(task, 'pushTask');
    const message = err instanceof Error ? err.message : String(err);
    notePushFailed(task.source);
    log.task.error(TASK_SYNC_PUSH_FAILED_LOG, { pluginId: task.source, taskId: task.id, method: 'pushTask', error: message, recoveryKey: taskSyncPushRecoveryKey(task.source) });

    // Set sync_error
    const { changed, task: stamped } = await updateTaskRaw(task.id, { sync_error: message });
    if (changed && stamped) bus.emit(EventNames.TASK_UPDATED, { task: stamped }, ['web-ui'], { source: 'sync' });

    return { success: false, error: message };
  }
}

/**
 * Detect if a task's target MS To-Do list has changed (Layer 2).
 * Compares the stored list_id in ext with the list_id resolved from the task's
 * current project (via remoteListNameFor → the remote_list alias or the name).
 */
export async function detectListMigration(task: Task): Promise<boolean> {
  if (task.source !== 'ms-todo') return false;
  const currentListId = (task.ext?.['ms-todo'] as Record<string, unknown>)?.list_id as string | undefined;
  if (!currentListId) return false;
  try {
    const { resolveListIdForTask } = await import('../integrations/microsoft-todo.js');
    const targetListId = await resolveListIdForTask(task);
    return currentListId !== targetListId;
  } catch (err) {
    log.task.debug('failed to detect list migration', {
      taskId: task.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Persist a task's ext data to disk immediately (Layer 5).
 * Used after pushTask modifies ext in memory to prevent data loss on crash.
 */
async function persistTaskExt(task: Task): Promise<void> {
  await withWriteLock(async () => {
    const store = await readStore();
    const found = store.tasks.find(t => t.id === task.id);
    if (found && task.ext) {
      found.ext = { ...found.ext, ...task.ext };
      await writeStore(store);
    }
  });
}

/**
 * Fire-and-forget: mark all sessions linked to a completed task as completed.
 * Uses dynamic import to avoid circular dependency with session-tracker.
 */
function autoCompleteTaskSessions(task: Task, actorSid: string | undefined, decided: boolean): void {
  // This runs on EVERY write to a complete task (a title refine, a cwd rename
  // seen on a tool call): a session whose own completion waits for its turn
  // end is left to that wait. `decided`: this write made it complete; a later
  // one is gentle, so a session its host runs is never cut mid-turn by it.
  const sessionIds = (task.session_ids ?? []).filter((sid) => !isAwaitingTurnEnd(sid));
  if (!sessionIds.length) return;
  const run = import('./session-tracker.js')
    .then(({ completeTaskSessions }) => completeTaskSessions(sessionIds, { ...(actorSid ? { actorSid } : {}), ...(decided ? {} : { gentle: true }) }))
    .then((count) => {
      if (count > 0) {
        log.task.info('auto-completed sessions for task', { taskId: task.id, count });
        bus.emit(EventNames.SESSION_ENDED, { taskId: task.id, autoCompleted: count }, ['web-ui']);
      }
    })
    .catch((err) => {
      log.task.warn('failed to auto-complete task sessions', {
        taskId: task.id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  trackFollowUp(run);
}

/** Follow-ups of a task write nobody awaits (a completed task's sessions, a reopen's cancel to a host). */
const followUps = new Set<Promise<unknown>>();
function trackFollowUp(run: Promise<unknown>): void {
  trackInFlight(followUps, run);
}

/** Tests only: every follow-up a task write started has ended, so a test waits on the work, not a clock. */
export async function taskFollowUpsSettled(): Promise<void> {
  await inFlightSettled(followUps);
}

/**
 * One-time migration: scan all COMPLETE tasks and mark their linked sessions as completed.
 * Safe to call multiple times — skips sessions already in terminal state.
 * Returns the total number of sessions updated.
 */
export async function migrateCompletedTaskSessions(): Promise<number> {
  // First, a session that completed its own task and waited for its turn's end when the
  // server went down waits again (its marker on the record): completeTaskSessions below
  // leaves it to that wait (2026-11-18: without it, this pass wrote it stopped mid-turn).
  try {
    const { resumeTaskCompleteStops } = await import('./sessions/task-complete-stop.js');
    await resumeTaskCompleteStops();
  } catch (err) {
    log.task.warn('task complete stop: turn-end waits not resumed', { error: err instanceof Error ? err.message : String(err) });
  }
  // The store's own rows, read only: the pass keeps their session ids and nothing else.
  const store = await readStoreView();
  const completeTasks = store.tasks.filter((t) => t.phase === 'COMPLETE' && t.session_ids?.length);
  if (completeTasks.length === 0) return 0;

  const allSessionIds = new Set<string>();
  for (const t of completeTasks) {
    for (const sid of t.session_ids) allSessionIds.add(sid);
  }

  const { completeTaskSessions } = await import('./session-tracker.js');
  // gentle: this pass did not decide any completion, so it never cuts a turn its host runs.
  const count = await completeTaskSessions([...allSessionIds], { gentle: true });
  if (count > 0) {
    log.task.info('migrated stale sessions from completed tasks', { count, tasks: completeTasks.length });
  }
  return count;
}

// ── Plugin defaults for a task entering a plugin's domain ───────────────────

/** The only fields a plugin's prepareNewTask may default. Deliberately narrow:
 *  scheduling and classification a provider legitimately owns, never identity
 *  (title, project, source), content, or bookkeeping (ext, _syncedAt). A hook
 *  that could rewrite those would be a second, unreviewable write path into
 *  every task the plugin claims. */
const PLUGIN_TASK_DEFAULT_KEYS = ['sprint', 'priority', 'due_date', 'start_date', 'end_date', 'tags'] as const;
type PluginTaskDefaultKey = (typeof PLUGIN_TASK_DEFAULT_KEYS)[number];
const PLUGIN_TASK_DEFAULT_KEY_SET: ReadonlySet<string> = new Set(PLUGIN_TASK_DEFAULT_KEYS);

/** True when the task carries no value a default would overwrite. 'none' is
 *  priority's "unset" sentinel (every row carries a priority), so a plugin can
 *  still default it; any explicit priority wins. */
function isDefaultableFieldEmpty(task: Task, key: PluginTaskDefaultKey): boolean {
  const current = task[key];
  if (current === undefined || current === null || current === '') return true;
  if (Array.isArray(current)) return current.length === 0;
  return key === 'priority' && current === 'none';
}

/**
 * A task just entered a plugin's domain (created in, or moved into, a project the
 * plugin claims): let the plugin set defaults ONCE, before the first push, so the
 * create carries them instead of needing a second remote round-trip. A tracker uses
 * this to file a new task in the current sprint; core knows nothing about sprints.
 *
 * Filtered twice (to the allowlist, and to keys the task has no value for), so an
 * explicit value the human or the caller set always wins. A throwing hook is a warn
 * and nothing more: a plugin must never be able to fail a task create.
 *
 * Persisted through updateTaskRaw (silent, O(1)) plus the same web-ui TASK_UPDATED
 * autoPushIfConfigured emits after a push, so the console learns about the change
 * without the model being told about a default it did not ask for.
 */
export async function applyPluginTaskDefaults(task: Task, reason: 'created' | 'moved'): Promise<void> {
  const plugin = registry.get(task.source);
  const hook = plugin?.sync.prepareNewTask;
  if (!hook) return; // zero cost for the plugins that have no defaults

  let patch: Partial<Task> | undefined;
  try {
    patch = await hook.call(plugin.sync, task, { reason });
  } catch (err) {
    log.task.warn('prepareNewTask failed, task kept without plugin defaults', {
      taskId: task.id, source: task.source, reason,
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  if (!patch || typeof patch !== 'object') return;

  const accepted: Record<string, unknown> = {};
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (!PLUGIN_TASK_DEFAULT_KEY_SET.has(key)) { dropped.push(key); continue; }
    if (value === undefined || value === null || value === '') continue;
    if (!isDefaultableFieldEmpty(task, key as PluginTaskDefaultKey)) continue;
    accepted[key] = value;
  }
  if (dropped.length > 0) {
    log.task.warn('prepareNewTask returned fields outside the defaultable set, dropped', {
      taskId: task.id, source: task.source, reason, dropped,
    });
  }
  if (Object.keys(accepted).length === 0) return;

  const { changed, task: updated } = await updateTaskRaw(task.id, accepted as Partial<Task>);
  // Mutate the caller's in-memory task so the push that follows carries the defaults.
  Object.assign(task, changed && updated ? updated : (accepted as Partial<Task>));
  if (changed) {
    log.task.info('plugin defaults applied to new task', {
      taskId: task.id, source: task.source, reason, fields: Object.keys(accepted),
    });
    bus.emit(EventNames.TASK_UPDATED, { task, fields: Object.keys(accepted) }, ['web-ui'], { source: 'plugin-defaults' });
  }
}

/**
 * Create a new task. Returns the created task.
 */
export async function addTask(input: AddTaskInput): Promise<{ task: Task; syncResult: SyncResult }> {
  if (input.cwd_place) await placeMachineReady();
  if (input.org_role) {
    const refused = directorRefusal({ id: 'new', org_role: input.org_role }, input.director);
    if (refused) throw refused;
  }
  // Read-modify-write under lock; sync push happens outside to avoid holding lock during network I/O
  const { task, createdProject } = await withWriteLock(async () => {
    const config = await getConfig();
    const store = await readStore();

    const now = new Date().toISOString();

    // If parent_task_id is set, inherit project/source from parent
    let parentTask: Task | undefined;
    if (input.parent_task_id) {
      const matches = matchIdRef(store.tasks, input.parent_task_id!);
      if (matches.length === 0) {
        throw new Error(`Parent task not found: "${input.parent_task_id}": no task has that id or an id starting with it.`);
      }
      if (matches.length > 1) {
        throw new Error(ambiguousIdMessage(input.parent_task_id!, matches, 'parent_task_id'));
      }
      parentTask = matches[0];
    }

    // Project resolution: explicit input → parent's project → config default → Inbox.
    // An explicit '' means "Inbox, on purpose" and must NOT fall through to the
    // config default (`??` alone can't express that — updateTask already honors
    // '' as Inbox, so create and update would otherwise disagree on the same value).
    // Every task has a project: whatever is left empty is the Inbox (inbox-project.ts).
    const askedForProject = projectOrInbox(
      input.project !== undefined
        ? input.project
        : (parentTask?.project ?? config.defaults.project ?? ''),
    );

    const projects = store.projects ?? {};
    const existingKeyFor = (n: string): string | undefined =>
      Object.keys(projects).find((k) => k.toLowerCase() === n.trim().toLowerCase());
    // A name about to mint a NEW registry row must pass the shape gate here —
    // this store.projects write bypasses ensureProject, and the name later
    // becomes a path segment (memory/projects/<name>/). An EXISTING row is
    // exempt so a legacy name that predates the validator stays usable. Runs
    // BEFORE the tombstone gate so a malformed name is still a 400, not a
    // silent Inbox filing.
    if (askedForProject && !existingKeyFor(askedForProject)) assertValidProjectName(askedForProject);
    // Tombstone gate (the choke point): a deleted project resolves to Inbox, a
    // renamed/merged one to its survivor. Canonical spelling wins so two casings
    // can't split one project.
    const decidedProject = resolveProjectForRegistryWrite(projects, askedForProject, 'addTask');
    const requestedProject = decidedProject.project;
    const registryKey = decidedProject.registryKey;
    const project = registryKey ?? requestedProject;
    const registrySource: TaskSource | undefined = registryKey ? projects[registryKey].source : undefined;
    // A subtask inherits its parent's source only inside the parent's project.
    // Filed into another project it is that project's kind of task (a local ask
    // may spawn work in a synced project, and the reverse), so the target's
    // registry decides, exactly as for a task with no parent.
    const parentHere = parentTask && (parentTask.project ?? '').trim().toLowerCase() === project.trim().toLowerCase()
      ? parentTask : undefined;
    // A plugin's own task (Task.plugin_only) stays out of every general surface: a sync
    // service's list or the board's pins would show it again. Only the plugin's own create
    // makes one; a subtask a kept task's session files is work the user asked for, on the board.
    const pluginOnly = input.plugin_only?.trim() || undefined;
    // A test run's task (test-run.ts) is kept off the board the same way, under TEST_RUN_OWNER,
    // and so is every subtask of one, whoever files it. Main and the lead of a real project
    // are never test objects: a test request may only be the first to need them.
    const testRun = pluginOnly || input.org_role === 'main'
      || (input.org_role === 'lead' && registryKey && !isTestRunProject(projects[registryKey]))
      ? undefined
      : ambientTestRun() ?? (isTestRunTask(parentTask) ? 'subtask' : undefined);
    const keptBy = pluginOnly ?? (testRun ? TEST_RUN_OWNER : undefined);

    // Source chain: parent (same project) → registry row → caller override → a plugin set up
    // for this exact name → local.
    // Inbox is structurally local-only: no provider may claim it, so a
    // provider-sourced task MUST name another project.
    let source: TaskSource;
    const inInbox = isInboxProject(project);
    if (inInbox) {
      const demanded = parentHere?.source ?? input.source;
      if (demanded && demanded !== 'local') {
        throw new Error(
          decidedProject.blocked
            ? `Cannot create a ${demanded} task in "${askedForProject}" — that project was deleted, and a provider-synced task cannot live in the Inbox. Re-create the project first if you want it back.`
            : `Cannot create a ${demanded} task in Inbox — provider-synced tasks need a project. Pass a project name.`,
        );
      }
      source = 'local';
    } else if (input.source === 'local' || keptBy) {
      // An EXPLICIT 'local' outranks the registry claim: the caller (quick-start,
      // external-session import) is saying "this task must never sync". The
      // project is then just a folder — a local task parked in a provider-claimed
      // project is fine because it has no remote twin to fork. Without this, the
      // claim silently promoted quick-start tasks to ms-todo, pushed them, and a
      // later move orphaned the remote item into a duplicate-import loop.
      source = 'local';
    } else {
      // The registry row OUTRANKS an undefined/provider input.source: the
      // project's claim is the source of record, so a caller naming a claimed
      // project gets that provider rather than a 409 (the task has to be
      // pushable to live there). input.source only decides a project that has
      // no row yet. A conflict is therefore only reachable through parent
      // inheritance inside one project — a child filed beside a parent that
      // belongs to provider A while the project has moved to provider B.
      // A project lead is local (never synced), but the work it files is the project's own.
      source = (parentHere?.org_role === 'lead' ? undefined : parentHere?.source)
        ?? registrySource
        ?? input.source
        // A brand-new name is Local unless the user set a service up to own it.
        ?? (await registry.getNamedClaimFor(project))?.id
        ?? 'local';
    }

    // Validate project-source consistency. Local tasks are exempt: 'local'
    // means "never sync", and a local task may live in ANY project — the claim
    // only governs which provider the project's SYNCED tasks push to. A local
    // row in a claimed project has no remote twin, so there is nothing to fork.
    if (source !== 'local') {
      const validation = validateProjectSource(project, source, config, projects);
      if (!validation.ok) {
        throw new ProjectSourceConflictError(validation.error, project, source, validation.existingSource);
      }
    }

    // Private tasks (src/core/private-tasks/birth.ts): a task bound for an outside service is
    // born local and held until the user's words and the small model pass it; one created Local
    // in a project that syncs says so, and one its maker called private says so in every project,
    // the Inbox too. A plugin's own task, a test's and a pull's are not judged.
    let syncHold: SyncHold | undefined;
    const onCompanion = placement() === 'cloud';
    const privateAsked = input.source === 'local' && input.private_asked === true;
    if (!keptBy && !input._skipPluginOps && onCompanion && input.source === 'local' && (!inInbox || privateAsked)) {
      // The cloud companion syncs nothing itself: it records the creator's Local choice, which
      // the primary honours when the create reaches it (task-outbox.ts).
      syncHold = { target: registrySource ?? 'local', state: 'chosen', by: 'user', ...(privateAsked ? { asked: 'private' as const } : { at_birth: true as const }), reason: 'Kept local when it was created', at: now };
    } else if (!keptBy && !input._skipPluginOps && !onCompanion) {
      const explicitLocal = input.source === 'local';
      // A subtask of a held parent is held the same way: a private parent's work is private.
      const parentHold = parentHere?.source === 'local' && parentHere.org_role !== 'lead' ? parentHere.sync_hold : undefined;
      const itsParentKept = parentHold?.state === 'private' || parentHold?.state === 'chosen' || parentHold?.state === 'unjudged';
      const parentKept = itsParentKept || input.localAbove === true;
      const target = source !== 'local' ? source
        // The Inbox syncs nowhere: a parent still being checked there has nothing to hand down.
        : inInbox ? 'local'
        : parentHold ? parentHold.target
        : explicitLocal ? (registrySource ?? (await registry.getNamedClaimFor(project))?.id ?? 'local') : 'local';
      const rules = await syncRulesFor(config, target);
      const decided = decideBirth(target, { title: input.title, description: input.description }, rules, {
        explicitLocal: explicitLocal || parentKept, privateAsked: privateAsked || parentKept,
        canJudge: privacyJudgeAvailable(rules), now,
      });
      source = decided.source;
      // Only a hold taken from that very parent goes with the parent's (hold-tending.ts).
      syncHold = decided.hold && !explicitLocal && itsParentKept && decided.hold.state === 'chosen'
        ? { ...decided.hold, from_parent: true, reason: PARENT_KEPT_LOCAL_REASON }
        : decided.hold;
      if (input.localUnknown && target !== 'local' && (!syncHold || syncHold.state === 'checking' || syncHold.from_parent || input.localAbove)) {
        source = 'local';
        syncHold = notSaidHold(target, now);
      }
    }

    // Pin + tier, resolved BEFORE the row is built so an unknown tier fails the
    // whole create (nothing written) instead of leaving a task in the wrong
    // tier. The registry we validate against is the one already in `store` —
    // the same snapshot the write commits, so a tier can't be deleted between
    // check and write.
    const bornPin = keptBy
      ? { pinned: false as const, focus_tier: undefined }
      : resolveNewTaskTier(input, (store.custom_tiers ?? []).map((t) => t.id));

    // A folder is a project's private sub-structure: born-in-folder obeys the
    // same rule addToGroup enforces (folder exists, same project).
    if (input.group_id !== undefined) {
      const folder = folderRecord(store, input.group_id);
      if (!folder) throw new Error(`Folder "${input.group_id}" not found.`);
      if (!sameProject(folderProject(store, input.group_id), project)) {
        throw new Error(`Folder "${folder.label}" belongs to "${projectOrInbox(folderProject(store, input.group_id))}", not "${project}".`);
      }
    }

    if (input.explicitId !== undefined) {
      const taken = store.tasks.find((t) => t.id === input.explicitId);
      if (taken) throw new TaskIdTakenError(input.explicitId, taken.created_by_op);
    }

    const newTask: Task = {
      id: input.explicitId ?? generateId(),
      ...(input.createdByOp ? { created_by_op: input.createdByOp } : {}),
      // A code or a password never names a task, whoever wrote the title (credential-text.ts); its
      // original is kept for a better rule (credential-originals.ts).
      title: input.title,
      status: 'todo',
      phase: 'TODO',
      priority: sanitizePriority(input.priority ?? config.defaults.priority),
      project,
      source,
      session_ids: [],
      description: input.description ?? '',
      summary: '',
      note: '',
      created_at: input.createdAt && Date.parse(input.createdAt) < Date.parse(now) ? new Date(Date.parse(input.createdAt)).toISOString() : now,
      updated_at: now,
      due_date: input.due_date,
      ...(input.start_date ? { start_date: input.start_date } : {}),
      ...(input.end_date ? { end_date: input.end_date } : {}),
      ...(parentTask ? { parent_task_id: parentTask.id } : {}),
      // A program's run (types.ts PLUGIN_RUN_TAG) is marked only by `program_run`, which the route sets.
      ...(() => { const tags = withPluginRunMarker(normalizeTags(input.tags), input.program_run === true); return tags.length ? { tags } : {} })(),
      ...(input.cwd ? { cwd: input.cwd, ...(input.cwd_place ? { cwd_place: placeOf(input.cwd_place) } : {}) } : {}),
      ...(input.group_id ? { group_id: input.group_id } : {}),
      ...(input.sprint ? { sprint: input.sprint } : {}),
      ...(input.walnut_agent ? { walnut_agent: true } : {}),
      ...(input.walnut_agent && input.agent_id ? { agent_id: input.agent_id } : {}),
      ...(input.org_role ? { org_role: input.org_role } : {}),
      ...(input.router_area_id ? { router_area_id: input.router_area_id } : {}),
      ...(input.director === 'yes' || input.director === 'no' ? { director: input.director } : {}),
      ...(typeof input.pure_leader === 'boolean' ? { pure_leader: input.pure_leader } : {}),
      ...(input.role ? { role: input.role } : {}),
      ...(keptBy ? { plugin_only: keptBy } : {}),
      ...(input.program_owner ? { program_owner: input.program_owner } : {}),
      ...(syncHold ? { sync_hold: syncHold } : {}),
      // Born pinned (interactive/AI creates — newTaskPinDefault), in the tier
      // the caller named, in ONE store write. An absent focus_tier IS Satellite
      // (see resolveNewTaskTier, which normalizes an explicit 'satellite' away
      // and rejects an unknown tier). pin_order lands at the BOTTOM of the
      // pinned set, the same placement togglePin uses, so a fresh task never
      // jumps ahead of an order the user arranged by hand.
      ...(bornPin.pinned
        ? {
          pinned: true,
          pin_order: nextPinOrder(store.tasks),
          ...(bornPin.focus_tier ? { focus_tier: bornPin.focus_tier } : {}),
        }
        : {}),
    };
    newTask.title = maskTaskText(newTask.id, 'title', newTask.title);

    // Validate and attach depends_on before pushing to store
    if (input.depends_on?.length) {
      const deduped = [...new Set(input.depends_on)];
      validateDependencyIds(store, newTask.id, deduped);
      // No cycle check needed for new tasks — they can't be depended on yet
      newTask.depends_on = deduped;
    }

    // Plugin content validation (before writing to store)
    if (!input._skipPluginOps) {
      runPluginContentValidation(newTask, 'title', newTask.title);
      if (newTask.description) runPluginContentValidation(newTask, 'description', newTask.description);
    }

    store.tasks.push(newTask);

    // Auto-ensure the registry row for a brand-new project name. Done through
    // store.projects (not ensureProjectRowLocked) because writeStore rewrites the
    // whole registry from this snapshot right after.
    let createdProject: { name: string; source: TaskSource } | undefined;
    if (project && !registryKey) {
      store.projects = {
        ...projects,
        // The Inbox is never a test run's project, whoever files its first task.
        [project]: { source, ...(testRun && !inInbox ? { metadata: testRunProjectMetadata(testRun) } : {}) },
      };
      createdProject = { name: project, source };
    }

    await writeStore(store);

    return { task: newTask, createdProject };
  });

  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);

  // A held task (private-tasks/sync-gate.ts): the model judges it in the background and only a
  // task it passes gets its project's source and its first push; a private one tells the user.
  if (task.sync_hold) startSyncGate(task);

  // Local-source tasks never push, so async vs sync is moot — skip the branch.
  if (input._skipPluginOps || task.source === 'local') {
    return { task, syncResult: { success: true } as SyncResult };
  }

  // The task landed in a project this plugin claims: let the plugin default the
  // fields it owns before the FIRST push, so the create carries them. Awaited in
  // both push branches (the hook is quick by contract): the async branch returns
  // immediately, so defaulting after it would race the push it is meant to ride.
  await applyPluginTaskDefaults(task, 'created');

  // Async push: write-locally-then-push. Return the local task immediately; the push
  // runs in the background and reconciles ext/external_url/sync_error via TASK_UPDATED.
  // This is what makes web quick-add feel instant even when the target is external.
  if (input.asyncPush) {
    pushInBackground(task, 'async task push failed');
    // syncResult is "accepted, pending" — the caller doesn't block on the round-trip.
    return { task, syncResult: { success: true } as SyncResult };
  }

  // Synchronous push (programmatic callers that report syncResult): push to sync target
  // and capture result (outside lock to avoid holding it during network I/O).
  const syncResult = await autoPushIfConfigured(task);

  // Re-read the task from the store to pick up ext fields set by the push (e.g. plugin ext data).
  // autoPushIfConfigured writes these to the store but the local `task` object is stale.
  if (syncResult.success) {
    const updatedStore = await readStore();
    const fresh = updatedStore.tasks.find((t) => t.id === task.id);
    if (fresh) Object.assign(task, fresh);
  }

  return { task, syncResult };
}

export interface ListTasksFilter {
  status?: string;
  /** Exact project match ('' or 'Inbox' filters to the Inbox); undefined = no project filter. */
  project?: string;
}

/** The Inbox's rows in SQL: its own name, and the empty value an older build left. */
const INBOX_ROWS_SQL = "(project IS NULL OR TRIM(project) = '' OR project = 'Inbox' COLLATE NOCASE)";

/**
 * List tasks, optionally filtered by status and/or project. Each a shallow clone (cloneTask): its
 * own fields are the caller's, its nested values the cache's frozen ones.
 */
export async function listTasks(filter: ListTasksFilter = {}): Promise<Task[]> {
  noteTaskCopy();
  const store = await readStoreView();
  let tasks = store.tasks;

  if (filter.status) {
    tasks = tasks.filter((t) => t.status === filter.status);
  }
  if (filter.project !== undefined) {
    const wanted = filter.project;
    tasks = isInboxProject(wanted)
      ? tasks.filter((t) => isInboxProject(t.project))
      : tasks.filter((t) => (t.project || '') === wanted);
  }

  storeStats.copiedRows += tasks.length;
  return handed(tasks.map(cloneTask));
}

/**
 * Tests only: what five of the store's readers hand out (taskStoreSnapshot, listTasks, the cached
 * listTasksByIds, the exact-id getTask, taskStoreForReplica) goes through `wrap` first, so a test can
 * count what a caller reads of the board (tests/core/send-before-store-ratchet.test.ts); the store's
 * other readers are not wrapped. Unset, nothing is wrapped. Kept on globalThis, as the SQLite observer
 * is (lib/sqlite.ts): a test runner may load this module twice.
 */
type HandOutMeter = <T extends object>(tasks: readonly T[]) => readonly T[];
const HAND_OUT_METER = Symbol.for('open-walnut.taskHandOutMeter');
const meterSlot = globalThis as { [HAND_OUT_METER]?: HandOutMeter };
export function _meterHandedTasksForTest(wrap: HandOutMeter | null): void {
  if (wrap) meterSlot[HAND_OUT_METER] = wrap;
  else delete meterSlot[HAND_OUT_METER];
}
function handed<T extends object, L extends readonly T[]>(tasks: L): L {
  const meter = meterSlot[HAND_OUT_METER];
  return meter ? meter(tasks) as L : tasks;
}

/**
 * Slim variant of Task: note/conversation_log stripped, with boolean presence
 * flags. Shape MUST match the post-process strip at /api/tasks slim path so
 * the frontend (TodoPanel.tsx:841-843) sees the exact same keys.
 *
 * In `minimal` mode (the home list payload) the heavy `summary`/`description`/
 * `ext` fields are ALSO dropped — the list view never renders them (verified:
 * only the detail pane + kebab menu read them), and the detail pane lazy-loads
 * the full task via fetchTask(id) on focus. has_summary/has_description/has_ext
 * are then present so the UI knows to trigger that lazy load.
 */
export type SlimTask = Omit<Task, 'note' | 'conversation_log'> & {
  has_note: boolean;
  has_conversation_log: boolean;
  // Only populated in minimal mode; undefined on the regular slim path (where
  // summary/description/ext are still inlined).
  has_summary?: boolean;
  has_description?: boolean;
  has_ext?: boolean;
  // Precomputed `!!task.ext?.[task.source]` so the kebab menu's synced/unsynced
  // badge survives ext being dropped from the minimal payload.
  has_synced?: boolean;
};

export interface ListTasksSlimFilter extends ListTasksFilter {
  source?: string;
  /**
   * Minimal projection for the home list: additionally omit summary,
   * description, and ext (~2.6MB of a 4MB payload) and return presence flags
   * instead. The detail pane lazy-loads the full content on focus.
   */
  minimal?: boolean;
  /**
   * Only rows that COULD be an agent's ask (GET /api/v1/asks): born one
   * (`walnut_agent`), or filed under a project that could read "Ask <name>".
   * A SUPERSET, never the rule: the caller runs `isAskOf` (ask-list.ts) as the
   * final judge. It exists so one list request reads a few dozen rows instead of
   * the whole table (~6.5k on a real board, 110-390ms of blocked event loop).
   */
  askCandidates?: boolean;
  /**
   * Only rows created at or after this ISO time (the tasks_created_at_id index range). For a
   * caller that judges recent tasks alone: the placeholder-title sweep read every row (~8.3k,
   * 150 to 500 ms of blocked event loop on the Mac, 2026-11-25) to keep the last 48 hours'.
   */
  createdSince?: string;
}

/**
 * The SELECT column expression for the slim / minimal projections. Extracted so
 * listTasksSlim and queryTasksSlim can never drift in which columns they omit
 * (the frontend keys off the exact resulting shape).
 */
function slimSelectSql(minimal: boolean): string {
  // Column list mirrors EXPLICIT_TASK_COLUMNS minus note/conversation_log.
  // Keep `payload` so custom fields (Task type additions without a dedicated
  // column) still round-trip, matching rowToTask's payload-merge behavior.
  // In minimal mode, additionally drop summary/description/ext — the list view
  // never renders them; they're lazy-loaded on focus via fetchTask(id).
  const heavyCols = ['summary', 'description', 'ext'];
  const selectCols = [
    'id', 'title', 'project', 'status', 'phase', 'priority', 'source',
    'parent_task_id', 'due_date', 'start_date', 'created_at', 'updated_at', 'completed_at',
    'sprint', 'focus_tier', 'pinned', 'ext', 'tags', 'depends_on', 'session_ids',
    'summary', 'description', 'sync_error', '_synced_at', 'payload',
  ].filter((c) => !(minimal && heavyCols.includes(c)));
  // has_note mirrors JS `!!task.note` (string column; empty string is falsy).
  // has_conversation_log mirrors `!!task.conversation_log` where the column
  // holds the JSON-encoded form (taskToRow JSON.stringifys it). So falsy JS
  // values '' / null / undefined encode to NULL / '""' / 'null' — explicitly
  // reject all three.
  let sqlCols = selectCols.join(', ')
    + ', (note IS NOT NULL AND note != \'\') AS has_note'
    + ', (conversation_log IS NOT NULL AND conversation_log != \'\''
    + ' AND conversation_log != \'""\' AND conversation_log != \'null\') AS has_conversation_log';
  // In minimal mode the heavy columns are not SELECT'd, so compute presence
  // flags in SQL for the lazy-load trigger. ext is a JSON column; '{}' / 'null'
  // / '""' encode an effectively-empty value — reject those alongside NULL.
  // has_synced mirrors the kebab menu's `!!task.ext?.[task.source]` so dropping
  // ext from the list payload doesn't lose the synced/unsynced status badge:
  // json_extract(ext, '$.<source>') is non-null when that source has synced.
  if (minimal) {
    sqlCols += ', (summary IS NOT NULL AND summary != \'\') AS has_summary'
      + ', (description IS NOT NULL AND description != \'\') AS has_description'
      + ', (ext IS NOT NULL AND ext != \'\' AND ext != \'{}\''
      + ' AND ext != \'null\' AND ext != \'""\') AS has_ext'
      + ', (source IS NOT NULL AND source != \'local\''
      + ' AND ext IS NOT NULL AND json_valid(ext)'
      + ' AND json_extract(ext, \'$.\' || source) IS NOT NULL) AS has_synced';
  }
  return sqlCols;
}

/**
 * Every task's title and nothing else: one column, no row decoding (speech
 * context, stt/user-terms.ts); `recent` keeps only that many, the newest first.
 */
export async function listTaskTitles(opts: { recent?: number } = {}): Promise<string[]> {
  await ensureInit();
  if (!opts.recent && BOOT_LOAD_OFF_LOOP) {
    // Every title: the store's when it is current (the boot load fills it), never a scan of every
    // row beside it (4 MB read on the loop at a leader's start, 8,853 rows, 2026-12-13). In the
    // store's order, which is the table's (a load reads it in rowid order, an added task goes last).
    await afterBootLoad();
    const view = peekStoreView();
    if (view) return view.tasks.map((t) => t.title ?? '');
  }
  // The most recent: a walk of the created_at index, `recent` rows.
  const rows = (opts.recent
    ? getDb()!.prepare('SELECT title FROM tasks ORDER BY created_at DESC LIMIT ?').all(Math.max(1, Math.floor(opts.recent)))
    : getDb()!.prepare('SELECT title FROM tasks').all()) as { title: string | null }[];
  return rows.map((r) => r.title ?? '');
}

/**
 * Slim list — omits `note` and `conversation_log` at the storage layer so we
 * don't materialize their strings in memory when the caller only needs
 * presence booleans. SELECT skips the heavy columns; has_note /
 * has_conversation_log are computed in SQL.
 *
 * What it returns: new slim objects, the caller's to change at their top level. With the cache
 * warm (the usual case) their nested values (tags, session_ids, ext, …) are the cache's frozen
 * ones (task-cache-rows.ts): replace one, never change it in place; with it cold, or
 * WALNUT_STORE_FREEZE=0, fresh decoded ones. Hand a copy to code that may change one (a plugin
 * gets publicTaskSummary's). A warm call still projects and sorts every task it keeps: a reader of
 * one small thing of every task takes derivedFromTasks instead (the project counts and summaries,
 * the quick-task digest, the inbox's task picker).
 */
export async function listTasksSlim(filter: ListTasksSlimFilter = {}): Promise<SlimTask[]> {
  await ensureInit();
  // The boot load fills the cache: its list, never the SQL scan below beside it.
  await afterBootLoad();

  const minimal = filter.minimal === true;
  // The canonical cache is current: the list is its rows, filtered and projected in JS (taskToSlimTask,
  // the SQL projection's twin), with no scan. The SQL below reads every row with its texts (the
  // user's 8.9k tasks: 77 MB read and 140 ms of CPU per call, on the counts and the session-task
  // integrity check, 2026-12-12) and stays the path of a cold cache.
  // A service with no copy shows its slice beneath the store: never the SQL path, which does not hold it.
  // WALNUT_STORE_FREEZE=0 (task-cache-rows.ts): the SQL list every time, as before.
  const view = STORE_FREEZE_ENABLED ? (peekStoreView() ?? (hasUnstoredRows() ? await loadStore() : null)) : null;
  if (view) {
    storeStats.viewReads += 1;
    return byUpdatedDesc(view.tasks.filter((t) => slimFilterKeeps(t, filter))).map((t) => taskToSlimTask(t, minimal));
  }
  const db = getDb()!;
  const sqlCols = slimSelectSql(minimal);

  const where: string[] = [];
  const params: Record<string, string> = {};
  if (filter.status) { where.push('status = @status'); params.status = filter.status; }
  if (filter.project !== undefined) {
    // The Inbox ('' or its name) matches its rows and any an older build left empty.
    if (isInboxProject(filter.project)) {
      where.push(INBOX_ROWS_SQL);
    } else {
      where.push('project = @project');
      params.project = filter.project;
    }
  }
  if (filter.source) { where.push('source = @source'); params.source = filter.source; }
  if (filter.createdSince !== undefined) { where.push('created_at >= @createdSince'); params.createdSince = filter.createdSince; }
  if (filter.askCandidates) {
    // A SUPERSET of isAskOf, row by row, for every row taskToRow writes and for
    // the foreign shapes rowToTask still reads:
    //  - The stamp lives in the payload; `= 1` admits true (and 1, which isAskOf
    //    then refuses). A payload SQLite cannot read but JSON.parse may (deeper
    //    than SQLite's JSON depth limit, or malformed) passes whole (ELSE 1) for
    //    the JS rule to judge; taskToRow never writes one, so it costs nothing.
    //  - The project: isAskOf compares the JS trim().toLowerCase() of it with
    //    "ask <name>". The only characters whose JS lower case is 'a' or 's' are
    //    ASCII (LIKE folds ASCII case), the third may be any character ('_':
    //    U+212A KELVIN SIGN lowers to 'k'), and the fourth is the literal space
    //    askProjectFor writes. No anchor, since JS trim strips Unicode whitespace
    //    that SQLite's trim does not. rowToTask takes a payload `project` key
    //    when the column is NULL, so that key is matched the same way.
    // Outside the proof: a payload the two parsers read differently (a key
    // written twice: SQLite takes the first, JSON.parse the last), which
    // JSON.stringify never writes.
    where.push(
      "((payload IS NOT NULL AND payload <> '' AND CASE WHEN json_valid(payload)"
      + " THEN json_extract(payload, '$.walnut_agent') = 1"
      + " OR (project IS NULL AND json_extract(payload, '$.project') LIKE '%as_ %')"
      + ' ELSE 1 END)'
      + " OR project LIKE '%as_ %')",
    );
  }
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';

  const sql = `SELECT ${sqlCols} FROM tasks${whereSql} ORDER BY updated_at DESC`;
  const rows = db.prepare(sql).all(params) as Record<string, unknown>[];
  return rows.map((r) => rowToSlimTask(r, minimal));
}

/** listTasksSlim's WHERE, on a cached task. `askCandidates` stays a superset: the caller judges. */
function slimFilterKeeps(t: Task, filter: ListTasksSlimFilter): boolean {
  if (filter.status && t.status !== filter.status) return false;
  if (filter.project !== undefined && !(isInboxProject(filter.project) ? isInboxProject(t.project) : t.project === filter.project)) return false;
  if (filter.source && t.source !== filter.source) return false;
  if (filter.createdSince !== undefined && !(typeof t.created_at === 'string' && t.created_at >= filter.createdSince)) return false;
  if (filter.askCandidates) {
    const agent = (t as { walnut_agent?: unknown }).walnut_agent;
    // LIKE '%as_ %' (ASCII case folded), as the SQL has it.
    if (agent !== true && agent !== 1 && !/as[\s\S] /i.test(t.project ?? '')) return false;
  }
  return true;
}

/** ORDER BY updated_at DESC, as SQLite sorts text (a missing stamp last), into a new array. */
function byUpdatedDesc(tasks: Task[]): Task[] {
  return tasks.slice().sort((a, b) => {
    const x = typeof a.updated_at === 'string' ? a.updated_at : null;
    const y = typeof b.updated_at === 'string' ? b.updated_at : null;
    if (x === y) return 0;
    if (x === null) return 1;
    if (y === null) return -1;
    return x < y ? 1 : -1;
  });
}

/**
 * A value derived from every task of the store, computed once per state of the store (each write,
 * patch or load moves taskStoreGeneration) and shared by every caller until it changes: for a reader
 * that needs one small thing of every task, where listTasksSlim projects and sorts all of them (the
 * project counts and summaries, the quick-task digest, the inbox's task picker, the session-task
 * integrity check: 30 to 60 ms of JS per call on the user's 8.9k tasks, 2026-12-12). `derive` reads
 * the cached tasks themselves (FrozenTask, src/core/task-cache-rows.ts); what it returns is shared by
 * every caller: never change it (copy what you hand on to code that might).
 *
 * WALNUT_STORE_FREEZE=0 (or no cache): `derive` reads listTasksSlim(`slim`) on every call, the slim
 * SQL list these callers read before the frozen store, so it must read only fields the slim rows
 * carry (no note, no conversation_log; with `minimal`, no summary, description or ext either).
 */
export async function derivedFromTasks<T>(key: symbol, derive: (tasks: readonly FrozenTask[]) => T, slim: ListTasksSlimFilter = {}): Promise<T> {
  // Without the freeze a cached task can change in place, which no generation would show.
  if (!STORE_CACHE_ENABLED || !STORE_FREEZE_ENABLED) return derive(await listTasksSlim(slim) as unknown as readonly FrozenTask[]);
  const store = await readStoreView();
  const memo = taskDerivations.get(key);
  if (memo && memo.gen === taskStoreGen && memo.tasks === store.tasks) return memo.value as T;
  const value = derive(store.tasks);
  taskDerivations.set(key, { gen: taskStoreGen, tasks: store.tasks, value });
  return value;
}
const taskDerivations = new Map<symbol, { gen: number; tasks: readonly FrozenTask[]; value: unknown }>();

/**
 * One task as listTasksSlim({ minimal: true }) lists it (a new object; its nested values are the task's).
 * A row the slim list already projected (what derivedFromTasks hands `derive` with the switch off) is
 * returned as it is: projecting it again would read its absent note, summary, description and ext as
 * empty and set every has_* flag false.
 */
export function slimTaskOf(task: FrozenTask | SlimTask): SlimTask {
  if ('has_note' in task) return task as SlimTask;
  return taskToSlimTask(task as Task, true);
}

/**
 * Row → SlimTask. Mirrors rowToTask but skips note/conversation_log columns
 * (they aren't SELECT'd) and carries through the SQL-computed presence flags
 * as proper booleans (SQLite returns 0/1 for boolean expressions).
 */
function rowToSlimTask(row: Record<string, any>, minimal = false): SlimTask {
  // Feed the row into rowToTask minus note/conversation_log so we reuse the
  // payload merge, JSON parsing, pinned coercion, and _syncedAt aliasing.
  // Since note/conversation_log aren't in the row, rowToTask's defaulting
  // logic will set note='' (but we strip it right after) and leave
  // conversation_log undefined — exactly what we want for a slim object.
  const base = rowToTask(row) as Partial<Task> & Record<string, unknown>;
  // rowToTask defaults note to '' even when absent; remove it so the SlimTask
  // shape doesn't accidentally carry an empty `note` alongside `has_note`.
  delete base.note;
  delete base.conversation_log;
  // A MEMORY.md a row still carries from before the artifacts folder (artifacts/migrate.ts takes it): no list shows it.
  delete base.agent_memory;
  // No list draws a task's link record; a search for one link reads it on the server.
  delete base.link_record;
  if (minimal) {
    // Heavy columns weren't SELECT'd, so rowToTask defaulted them (summary=''
    // / description='' / ext={}). Strip those empty placeholders on the Partial
    // `base` (before the SlimTask spread) so the minimal payload omits them
    // entirely; the SQL-computed presence flags drive the detail pane's
    // lazy-load on focus. (delete is type-legal on the Partial<Task> base.)
    delete base.summary;
    delete base.description;
    delete base.ext;
    // The session's raw status report: every list reads the derived user_status instead.
    delete base.status_report;
    delete base.last_words;
    delete base.work_words;
    delete base.needs_marked_at;
  }
  const slim: SlimTask = {
    ...(base as Omit<Task, 'note' | 'conversation_log'>),
    has_note: row.has_note === 1 || row.has_note === true,
    has_conversation_log: row.has_conversation_log === 1 || row.has_conversation_log === true,
  };
  if (minimal) {
    slim.has_summary = row.has_summary === 1 || row.has_summary === true;
    slim.has_description = row.has_description === 1 || row.has_description === true;
    slim.has_ext = row.has_ext === 1 || row.has_ext === true;
    slim.has_synced = row.has_synced === 1 || row.has_synced === true;
  }
  return slim;
}

/**
 * Task → SlimTask in JS, the twin of rowToSlimTask for a task that already sits
 * in the canonical cache. Each presence flag mirrors the SQL expression in
 * slimSelectSql over the encoding taskToRow writes: a string column is present
 * when non-empty; `conversation_log` is stored JSON-encoded, so '' / null /
 * undefined all read absent; `ext` is present when it has a key that JSON would
 * keep; `has_synced` is `json_extract(ext, '$.' || source) IS NOT NULL`.
 * `tests/core/task-query-cache-path.test.ts` pins the two projections equal.
 */
function taskToSlimTask(task: Task, minimal: boolean): SlimTask {
  const { note, conversation_log, link_record: _links, agent_memory: _oldMemory, ...rest } = task as Task & { agent_memory?: unknown };
  const slim: SlimTask = {
    ...rest,
    has_note: typeof note === 'string' && note !== '',
    has_conversation_log: conversation_log !== undefined && conversation_log !== null && conversation_log !== '',
  };
  if (minimal) {
    const { summary, description, ext } = task;
    delete (slim as Partial<Task>).summary;
    delete (slim as Partial<Task>).description;
    delete (slim as Partial<Task>).ext;
    delete (slim as Partial<Task>).status_report;
    delete (slim as Partial<Task>).last_words;
    delete (slim as Partial<Task>).work_words;
    delete (slim as Partial<Task>).needs_marked_at;
    slim.has_summary = typeof summary === 'string' && summary !== '';
    slim.has_description = typeof description === 'string' && description !== '';
    slim.has_ext = ext != null && typeof ext === 'object'
      && Object.values(ext).some((v) => v !== undefined);
    slim.has_synced = !!task.source && task.source !== 'local'
      && ext != null && typeof ext === 'object'
      && (ext as Record<string, unknown>)[task.source] != null;
  }
  return slim;
}

// ── Composable task query ──────────────────────────────────────────────────
//
// ONE service behind `task_query`, `GET /api/tasks` and (via the shared pure
// module) the two web surfaces. Split of responsibility:
//
//   SQL          → candidate reduction only. Every pushdown must be a SUPERSET
//                  of the shared predicate, never narrower, or a real match is lost.
//   task-query.ts → the final semantic truth (matchesTaskQuery + comparator).
//
// So an imperfectly-pushable dimension costs a bigger scan, never a wrong answer.

/**
 * One page of query results. `total` is how many rows matched BEFORE `limit`,
 * so a capped answer is detectable instead of reading as "that is all there is".
 */
export interface TaskQueryPage<T> {
  tasks: T[];
  /** Rows matching the query before `limit` was applied. */
  total: number;
  /** True when `limit` cut rows off the end (`tasks.length < total`). */
  truncated: boolean;
  /** With a completed window: the visible completed tasks older than it that were left out. */
  completedHidden?: number;
}

/** Timestamp columns a time window can be pushed down onto. */
type TimestampColumn = 'created_at' | 'updated_at' | 'due_date' | 'completed_at';

/** The stamps of a task's own movement kept in the payload (task-query.ts taskMovedAt), as SQL. */
const MOVED_IN_PAYLOAD = ['$.last_session_update', '$.status_report.at', '$.work_words.at', '$.user_status.at']
  .map((path) => `(CASE WHEN json_valid(payload) THEN json_extract(payload, '${path}') END)`);

/**
 * The two timestamp shapes that compare correctly LEXICOGRAPHICALLY (UTC, fixed
 * width). Rows in any other shape (offset timestamps from an external sync
 * source, garbage, '') are deliberately kept as candidates and judged in JS.
 * In GLOB, `.` is a literal and `[0-9]` a class — no escaping needed.
 */
const ISO_UTC_GLOBS = [
  '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z',
  '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z',
] as const;

/**
 * A lexicographic timestamp bound must stay inside the 4-digit-year ISO range.
 * `new Date(...).toISOString()` renders anything outside it in expanded form
 * ('+010000-01-01T…' / '-000001-…'), and a leading '+' / '-' sorts BELOW every
 * digit — so a widened upper bound near year 9999 would match NO row at all and
 * real rows would never reach the JS predicate. Clamping is exact, not just
 * safe: a value in the canonical GLOB shape always has a 4-digit year, so it
 * can never fall outside these two bounds.
 */
const MIN_ISO_BOUND = '0000-01-01T00:00:00.000Z';
const MAX_ISO_BOUND = '9999-12-31T23:59:59.999Z';
const MIN_ISO_BOUND_MS = Date.parse(MIN_ISO_BOUND);
const MAX_ISO_BOUND_MS = Date.parse(MAX_ISO_BOUND);

function isoBound(ms: number): string {
  if (ms <= MIN_ISO_BOUND_MS) return MIN_ISO_BOUND;
  if (ms >= MAX_ISO_BOUND_MS) return MAX_ISO_BOUND;
  return new Date(ms).toISOString();
}

/**
 * The ASCII whitespace JS `String.trim()` strips, as a SQL string literal for
 * `trim(x, chars)`. SQLite's 1-arg trim() only strips U+0020, so the sentinel
 * pushdown has to name the set explicitly to mirror JS. (JS also trims a few
 * Unicode spaces; those are a non-issue for the `.metadata` prefix check.)
 */
const SQL_ASCII_WHITESPACE = "' ' || char(9) || char(10) || char(11) || char(12) || char(13)";

export interface TaskQueryCandidateSql {
  conds: string[];
  params: Record<string, unknown>;
}

/**
 * Build the parameterized WHERE for the candidate SELECT. Column names come from
 * literals in this function only; every user-supplied value is bound.
 *
 * Exported for tests (EXPLAIN QUERY PLAN against the SQL we really emit).
 */
export function buildTaskQueryWhere(q: NormalizedTaskQuery, excludeSentinels: boolean): TaskQueryCandidateSql {
  const conds: string[] = [];
  const params: Record<string, unknown> = {};
  if (excludeSentinels) {
    // Mirrors isRetiredSentinelTitle (trim, then '.metadata' prefix). SQLite's
    // 1-arg trim() strips spaces only, so pass the ASCII whitespace set
    // explicitly to match JS trim(). The IS NULL arm keeps it a superset (a NULL
    // title makes the GLOB NULL = excluded, while isRetiredSentinelTitle treats
    // a missing title as not-a-sentinel).
    conds.push(`(title IS NULL OR trim(title, ${SQL_ASCII_WHITESPACE}) NOT GLOB '.metadata*')`);
  }
  let seq = 0;
  const bind = (value: unknown): string => {
    const key = `q${seq++}`;
    params[key] = value;
    return `@${key}`;
  };
  const inList = (col: string, values: readonly string[], collate = ''): string =>
    `${col}${collate} IN (${values.map(bind).join(', ')})`;

  // completion and explicit phases AND together (they do NOT override each
  // other), so intersect the two phase sets. An empty intersection can never
  // match — emit a false literal rather than dropping the condition.
  const phaseSets: TaskPhase[][] = [];
  if (q.completion) phaseSets.push(q.completion.flatMap((c) => [...COMPLETION_TO_PHASES[c]]));
  if (q.phases) phaseSets.push([...q.phases]);
  if (phaseSets.length > 0) {
    let phases = phaseSets[0];
    for (const set of phaseSets.slice(1)) phases = phases.filter((p) => set.includes(p));
    const unique = [...new Set(phases)];
    conds.push(unique.length > 0 ? inList('phase', unique) : '0');
  }

  if (q.projects) {
    const values = [...new Set(q.projects.map((p) => p.toLowerCase()))];
    if (values.length === 0) {
      conds.push('0'); // `[].some(...)` is false — nothing matches.
    } else {
      const parts: string[] = [];
      // The Inbox ('' or its name) matches its rows and any an older build left empty.
      if (values.some((v) => isInboxProject(v))) parts.push(INBOX_ROWS_SQL);
      const named = values.filter((v) => !isInboxProject(v));
      if (named.length > 0) {
        parts.push(inList('project', named, ' COLLATE NOCASE'));
        // SQLite NOCASE folds ASCII only, JS toLowerCase folds all of Unicode
        // (e.g. 'K' U+212A lowercases to 'k'), so NOCASE alone can DROP a row
        // the shared predicate matches. Keep every project holding a non-ASCII
        // character as a candidate and let JS fold it. `[ -~]` = printable
        // ASCII, so `[^ -~]` catches non-ASCII plus control chars.
        parts.push("(project IS NOT NULL AND project GLOB '*[^ -~]*')");
      }
      conds.push(`(${parts.join(' OR ')})`);
    }
  }

  for (const [col, values] of [
    ['priority', q.priorities],
    ['source', q.sources],
    ['sprint', q.sprints],
  ] as const) {
    if (!values) continue;
    if (values.length === 0) { conds.push('0'); continue; }
    conds.push(inList(col, [...new Set(values)]));
  }

  if (q.pinned !== undefined) {
    // Mirrors `Boolean(task.pinned)`: only the INTEGER 1 reads as pinned.
    conds.push(q.pinned ? 'pinned = 1' : '(pinned IS NULL OR pinned != 1)');
  }
  if (q.focusTiers !== undefined) {
    if (q.focusTiers.length === 0) {
      conds.push('0'); // [] matches nothing, same as the other array filters.
    } else {
      // A tier filter only ever matches pinned rows.
      conds.push('pinned = 1');
      // 'satellite' means "no stored tier", which SQL can't enumerate without
      // the '' / NULL / literal-'satellite' split — when it's requested, all
      // pinned rows stay candidates (a small set) and JS decides. Otherwise
      // exact stored values push down.
      if (!q.focusTiers.includes('satellite')) {
        // A row written by another door may still store a retired name, so the
        // pushdown asks for both spellings; focusTierMatches folds them in JS.
        const spellings = new Set<string>();
        for (const tier of q.focusTiers) {
          spellings.add(tier);
          for (const [retired, successor] of Object.entries(RETIRED_PIN_TIERS)) {
            if (successor === tier) spellings.add(retired);
          }
        }
        conds.push(inList('focus_tier', [...spellings]));
      }
    }
  }
  if (q.ids !== undefined) {
    if (q.ids.length === 0) conds.push('0');
    else conds.push(inList('id', [...new Set(q.ids)]));
  }
  if (q.parentTaskId !== undefined) {
    conds.push(`parent_task_id = ${bind(q.parentTaskId)}`);
  }
  if (q.groupId !== undefined) {
    // group_id has no column — it rides the payload JSON blob.
    conds.push(`(payload IS NOT NULL AND json_valid(payload)`
      + ` AND json_extract(payload, '$.group_id') = ${bind(q.groupId)})`);
  }

  // Tags: json_each over the JSON array column. `json_type != 'array'` is an
  // escape hatch — a scalar tags value means JS-side `String.includes` runs
  // instead, which json_each can't reproduce, so keep the row as a candidate.
  // A derived date tag (`created:2026-10-01`) is never stored, so SQL cannot see it: a term
  // naming one stays out of the pushdown and JS decides (matchesTaskQuery reads the dates).
  const tagExists = (tag: string): string =>
    `EXISTS (SELECT 1 FROM json_each(tasks.tags) WHERE json_each.value = ${bind(tag)})`;
  const tagGuard = (inner: string): string =>
    `(tags IS NOT NULL AND json_valid(tags) AND (json_type(tags) != 'array' OR ${inner}))`;
  if (q.tagsAny) {
    if (q.tagsAny.length === 0) conds.push('0');
    else if (!namesDerivedTag(q.tagsAny)) conds.push(tagGuard(`(${q.tagsAny.map(tagExists).join(' OR ')})`));
  }
  // `tagsAll: []` matches everything (`[].every` is true) — emit no condition.
  const storedAll = q.tagsAll?.filter((tag) => !isDerivedTag(tag)) ?? [];
  if (storedAll.length > 0) {
    conds.push(tagGuard(storedAll.map(tagExists).join(' AND ')));
  }

  if (q.time) {
    const { fromMs, untilMs } = q.time;
    // Bounds are widened by 1s so a lexicographic-vs-numeric quirk (a stored
    // '…:00Z' vs a '…:00.000Z' bound) can never EXCLUDE a real match. JS
    // re-applies the exact window, including `until` exclusivity.
    const windowFor = (col: TimestampColumn | typeof MOVED_IN_PAYLOAD[number]): string => {
      const bounds: string[] = [];
      if (Number.isFinite(fromMs)) bounds.push(`${col} >= ${bind(isoBound(fromMs - 1000))}`);
      if (Number.isFinite(untilMs)) bounds.push(`${col} <= ${bind(isoBound(untilMs + 1000))}`);
      if (bounds.length === 0) return '1';
      const canonical = `(${ISO_UTC_GLOBS.map((g) => `${col} GLOB ${bind(g)}`).join(' OR ')})`;
      // NULL col → both branches NULL/false → excluded, exactly like JS.
      return `((${canonical} AND ${bounds.join(' AND ')}) OR NOT ${canonical})`;
    };
    // "Updated" is when the task last moved (task-query.ts taskMovedAt): the latest of these stamps is in the window.
    const moved = `(${[windowFor('updated_at'), ...MOVED_IN_PAYLOAD.map(windowFor)].join(' OR ')})`;
    if (q.time.basis === 'created') conds.push(windowFor('created_at'));
    else if (q.time.basis === 'updated') conds.push(moved);
    // due/completed: date-only stamps ('2026-08-01') miss the canonical GLOBs,
    // so those rows ride the NOT-canonical branch and JS decides — superset ✓.
    else if (q.time.basis === 'due') conds.push(windowFor('due_date'));
    else if (q.time.basis === 'completed') conds.push(windowFor('completed_at'));
    // created_or_updated: the OR is parenthesized as a whole before ANDing.
    else conds.push(`(${windowFor('created_at')} OR ${moved})`);
  }

  // Deliberately NOT pushed down: blocked (needs the whole dependency graph),
  // unread (a payload boolean whose JSON encodings aren't worth a fragile
  // expression), q (LIKE case-folds ASCII only while JS folds Unicode — a
  // title scan over a few thousand candidates is cheaper than a correct
  // superset expression).

  return { conds, params };
}

/**
 * The candidate SELECT this module runs for a query, as text. Exported for the
 * EXPLAIN QUERY PLAN tests so they assert plans of the REAL SQL.
 */
export function taskQueryCandidateSql(
  query: TaskQuery,
  opts: { now?: Date; excludeSentinels?: boolean } = {},
): { sql: string; params: Record<string, unknown> } {
  const normalized = normalizeTaskQuery(query, opts.now ?? new Date());
  const { conds, params } = buildTaskQueryWhere(normalized, opts.excludeSentinels !== false);
  const whereSql = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
  return { sql: `SELECT * FROM tasks${whereSql}`, params };
}

async function runTaskQuery(
  query: TaskQuery,
  /** `view`: whole tasks as the cache holds them, to read only. */
  projection: 'full' | 'view' | 'slim' | 'minimal',
  /** Leave out the tasks a plugin keeps to its own view (Task.plugin_only), before the sort
   *  and the limit, so a capped page still fills and `total` counts only what it may show.
   *  completedWithinDays: the completed tasks older than that many days are left out before
   *  the limit (task-query-page.ts), and counted. */
  opts: { hidePluginOnly?: boolean; completedWithinDays?: number } = {},
): Promise<TaskQueryPage<Task> | TaskQueryPage<SlimTask>> {
  // A test run's own window sees its test tasks, unmarked (test-run.ts); everyone else does not.
  const testViewer = ambientTestRun() !== undefined;
  await ensureInit();
  await afterBootLoad();
  // ONE captured clock for the whole evaluation — a relative window must not
  // straddle a second boundary between normalization and matching.
  const normalized = normalizeTaskQuery(query, new Date());
  const db = getDb()!;

  const sort: TaskQuerySort = normalized.sort ?? 'updated_desc';

  let candidates: Task[];
  // The cache's own rows (read only), copied once the page is cut (below); false on the SQL path.
  let fromView = false;
  // A service with no copy shows its slice beneath the store: never the SQL path, which does not hold it.
  const view = peekStoreView() ?? (hasUnstoredRows() ? await loadStore() : null);
  if (view) {
    // The canonical cache is current: every row is already a parsed Task, so the
    // candidate set is the whole list in JS. The home list
    // (`GET /api/tasks?fields=list`, 6.5k rows) took 170 to 700ms through the
    // SQL path below (SELECT + a JSON.parse of every payload) on every fetch;
    // this is ~15ms. SQL below stays the cold-cache path.
    // Filtered, sorted and cut on the cache's rows, and only the page copied: the predicate, the
    // comparator and the completed window read none of the fields a projection drops (note,
    // conversation_log, and for `minimal` summary, description, ext and status_report, whose time
    // user_status carries too), and
    // none of them writes. 2026-12-19: every home list request copied all 9,256 rows to return
    // about 600, and 16 at once at a start peaked at +222 MB on a server's real-size heap.
    storeStats.viewReads += 1;
    // A copy of the pointers only: a write during the awaits below does not change the set mid-query.
    candidates = view.tasks.slice() as unknown as Task[];
    fromView = true;
  } else {
    const { conds, params } = buildTaskQueryWhere(normalized, true);
    // No SQL ORDER BY / LIMIT: SQL reduces candidates, JS decides. Ordering in SQL
    // would be lexicographic over the raw text while the shared comparator uses
    // Date.parse, so the two disagree on any non-canonical stamp — and a SQL LIMIT
    // on a candidate set the JS predicate still narrows returns too few rows.
    const whereSql = conds.length > 0 ? ` WHERE ${conds.join(' AND ')}` : '';
    const whole = projection === 'full' || projection === 'view';
    const selectSql = whole ? '*' : slimSelectSql(projection === 'minimal');
    const rows = db.prepare(`SELECT ${selectSql} FROM tasks${whereSql}`)
      .all(params) as Record<string, any>[];

    candidates = whole
      ? rows.map(rowToTask)
      // Slim rows never carry note/conversation_log; neither the predicate nor the
      // comparator reads those, so they evaluate identically to a full Task.
      : rows.map((r) => rowToSlimTask(r, projection === 'minimal')) as unknown as Task[];
  }

  const ctx: TaskQueryContext = {};
  if (normalized.focusTiers?.includes('satellite')) {
    // Satellite folds stale ids of DELETED custom tiers in, exactly like the
    // board split — the registry is one tiny table read, only paid here.
    ctx.customTierIds = new Set(((await readStoreView()).custom_tiers ?? []).map((t) => t.id));
  }
  if (normalized.blocked !== undefined) {
    // Dependencies can point outside the candidate set, so the blocked set is
    // computed over the FULL task list. Only paid for when blocked is queried.
    // computeBlockedIds builds ONE id map — the per-task isTaskBlocked() would
    // rebuild it for every row (quadratic at a few thousand tasks).
    ctx.blockedIds = computeBlockedIds(await taskStoreSnapshot());
  }

  // The sentinel exclusion is already in SQL; re-check in JS so a shape SQLite's
  // trim() misses (e.g. a Unicode-space-prefixed title) still can't leak out.
  const matched = (testViewer ? candidates.map(unmarkForTestViewer) : candidates).filter((t) =>
    !isRetiredSentinelTitle(t.title) && !(opts.hidePluginOnly && t.plugin_only) && matchesTaskQuery(t, normalized, ctx));
  sortTasksForQuery(matched, sort);
  // The ONE truncation point: after the derived filter + stable sort. `total` is
  // captured BEFORE the slice so every caller can tell a complete answer from a
  // capped one — a silent cap once made a board review report 13 satellite
  // tasks out of 36 and conclude the rest had vanished.
  const { taskMatchPage } = await import('./task-query-page.js');
  const page = taskMatchPage(matched, normalized.limit, opts.completedWithinDays);
  if (fromView && projection !== 'view') {
    storeStats.queryCopies += page.tasks.length;
    page.tasks = projection === 'full'
      ? page.tasks.map((t) => cloneTask(t as unknown as FrozenTask))
      : page.tasks.map((t) => taskToSlimTask(t, projection === 'minimal')) as unknown as Task[];
  }
  return projection === 'full' || projection === 'view'
    ? page as TaskQueryPage<Task>
    : page as unknown as TaskQueryPage<SlimTask>;
}

/**
 * Composable task query — the ONE backend entry point for structured task
 * filtering. Throws `TaskQueryError` on an invalid query (callers map it to 400).
 */
export async function queryTasks(query: TaskQuery): Promise<Task[]> {
  return (await runTaskQuery(query, 'full') as TaskQueryPage<Task>).tasks;
}

/**
 * queryTasks plus the matched-row count BEFORE `limit` — for surfaces that must
 * tell the caller their answer was capped (the REST list route and the
 * `task_list` op both report `total` / `truncated` from this).
 */
export async function queryTasksPage(query: TaskQuery, opts: { hidePluginOnly?: boolean; completedWithinDays?: number } = {}): Promise<TaskQueryPage<Task>> {
  return await runTaskQuery(query, 'full', opts) as TaskQueryPage<Task>;
}

/** queryTasksPage without the copies: the cache's own rows, to read only (GET /api/tasks answers with them). */
export async function queryTaskViewsPage(query: TaskQuery, opts: { hidePluginOnly?: boolean; completedWithinDays?: number } = {}): Promise<TaskQueryPage<FrozenTask>> {
  return await runTaskQuery(query, 'view', opts) as unknown as TaskQueryPage<FrozenTask>;
}

/**
 * queryTasks with the slim / minimal column projection (same filtering, sorting
 * and limit — only the returned fields differ). Separate from queryTasks so the
 * hot list payload never materializes note/conversation_log strings.
 */
export async function queryTasksSlim(
  query: TaskQuery,
  opts: { minimal?: boolean } = {},
): Promise<SlimTask[]> {
  return (await runTaskQuery(query, opts.minimal ? 'minimal' : 'slim') as TaskQueryPage<SlimTask>).tasks;
}

/**
 * The open tasks (every phase but COMPLETE), most recently updated first, at most
 * `max`, for a READ-ONLY in-memory pass over open work alone (the related-open-tasks
 * check, sessions/related-open-tasks.ts). A warm cache is filtered before anything is
 * copied, so the cost follows the open rows, not the whole board (queryTasksSlim
 * projects every row first: 5k rows on a real board); a cold cache reads only the
 * open rows through the phase index. A warm cache's rows are the cache's own frozen objects
 * (FrozenTask, typed so), a cold one's fresh decoded rows: never change either.
 */
export async function listOpenTaskViews(max: number, opts: { completedSince?: string } = {}): Promise<ReadonlyArray<FrozenTask>> {
  await ensureInit();
  await afterBootLoad();
  // A service with no copy shows its slice beneath the store: never the SQL path, which does not hold it.
  const view = peekStoreView() ?? (hasUnstoredRows() ? await loadStore() : null);
  // `completedSince`: COMPLETE tasks closed since then come too (a watcher that follows a closed
  // task's deploy, changes/watch.ts).
  const since = opts.completedSince;
  const keep = (t: Task) => t.phase !== 'COMPLETE' || (!!since && (t.completed_at ?? '') >= since);
  const open = view
    ? view.tasks.filter((t) => keep(t) && !isRetiredSentinelTitle(t.title))
    : (await queryTasks({ phases: since ? ['TODO', 'WAITING', 'IN_PROGRESS', 'NEED_ACTION', 'COMPLETE'] : ['TODO', 'WAITING', 'IN_PROGRESS', 'NEED_ACTION'] })).filter(keep);
  return open
    .slice()
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, max);
}

/** queryTasksSlim plus the pre-limit `total` / `truncated` pair. */
export async function queryTasksSlimPage(
  query: TaskQuery,
  opts: { minimal?: boolean; hidePluginOnly?: boolean; completedWithinDays?: number } = {},
): Promise<TaskQueryPage<SlimTask>> {
  return await runTaskQuery(query, opts.minimal ? 'minimal' : 'slim', opts) as TaskQueryPage<SlimTask>;
}

// ── Dependency helpers (used inside withWriteLock) ──

/**
 * Validate dependency IDs exist (full match, not prefix) and are not self-referencing.
 * Throws DependencyValidationError on validation failure — the type matters:
 * callers that consume an op on a REJECTED edit (the cloud outbox) must be able
 * to tell "this edit can never be accepted" apart from a lock timeout or an I/O
 * error, which they have to retry instead of eating.
 */
function validateDependencyIds(store: TaskStore, taskId: string, depIds: string[]): void {
  const taskMap = new Map(store.tasks.map(t => [t.id, t]));
  for (const depId of depIds) {
    if (depId === taskId) {
      throw new DependencyValidationError('A task cannot depend on itself.', taskId, depId);
    }
    if (!taskMap.has(depId)) {
      // depends_on takes whole ids only; a prefix of several tasks is named as one, not as nothing.
      const starts = matchIdRef(store.tasks, depId);
      throw new DependencyValidationError(
        starts.length > 0
          ? `Dependency "${depId}" is not a whole task id (${starts.length === 1 ? '1 task starts' : `${starts.length} tasks start`} with it: ${starts.slice(0, 3).map((t) => t.id).join(', ')}${starts.length > 3 ? ', ...' : ''}). Use full task IDs for depends_on.`
          : `Dependency target not found: "${depId}". Use full task IDs for depends_on.`, taskId, depId,
      );
    }
  }
}

/**
 * Cycle detection: adding depIds to taskId is a loop when one of them already depends on
 * taskId, directly or through other tasks. The error names that dependency, by title.
 */
function checkCircularDependency(store: TaskStore, taskId: string, depIds: string[]): void {
  const culprit = depIds.find((depId) => dependsOnThrough(store.tasks, depId, taskId));
  if (culprit === undefined) return;
  const titleOf = (id: string) => store.tasks.find((t) => t.id === id)?.title;
  throw new CircularDependencyError(taskId, culprit, titleOf(taskId), titleOf(culprit));
}

/**
 * The online dependency checks (validateDependencyIds, then checkCircularDependency) for a
 * caller that holds a store it read itself: the offline drain checks a queued depends_on
 * inside the row's write lock against the rows read there (readDependencyStoreSync). Throws the same
 * DependencyValidationError / CircularDependencyError the online write does.
 */
export function checkDependencyWrite(store: Pick<TaskStore, 'tasks'>, taskId: string, depIds: readonly string[]): void {
  const deduped = [...new Set(depIds)];
  if (!deduped.length) return;
  validateDependencyIds(store as TaskStore, taskId, deduped);
  checkCircularDependency(store as TaskStore, taskId, deduped);
}

/**
 * Every task's id and depends_on straight from SQLite, synchronously, for a check made
 * INSIDE the write lock (an updateTaskRaw callback): no other write can move a row
 * between this read and the write, as in the online dependency mutation. Two small
 * columns, so the read stays a few ms on a large store.
 */
export function readDependencyStoreSync(): Pick<TaskStore, 'tasks'> {
  const db = getDb();
  if (!db) throw new Error('task store is not open');
  const rows = db.prepare('SELECT id, depends_on FROM tasks').all() as Array<{ id: string; depends_on: string | null }>;
  return {
    tasks: rows.map((r) => {
      let deps: unknown;
      try { deps = r.depends_on ? JSON.parse(r.depends_on) : undefined; } catch { deps = undefined; }
      return { id: String(r.id), ...(Array.isArray(deps) ? { depends_on: deps.map(String) } : {}) } as Task;
    }),
  };
}

/**
 * Apply dependency mutations (add/remove/set) to a task, with validation.
 * Must be called inside withWriteLock.
 */
function applyDependencyMutations(
  store: TaskStore,
  task: Task,
  updates: Pick<UpdateTaskInput, 'add_depends_on' | 'remove_depends_on' | 'set_depends_on'>,
): void {
  if (updates.set_depends_on !== undefined) {
    // Replace all
    const deduped = [...new Set(updates.set_depends_on)];
    if (deduped.length > 0) {
      validateDependencyIds(store, task.id, deduped);
      checkCircularDependency(store, task.id, deduped);
      task.depends_on = deduped;
    } else {
      delete task.depends_on;
    }
  } else {
    if (updates.add_depends_on?.length) {
      validateDependencyIds(store, task.id, updates.add_depends_on);
      const existing = new Set(task.depends_on ?? []);
      const newDeps = updates.add_depends_on.filter(d => !existing.has(d));
      if (newDeps.length > 0) {
        checkCircularDependency(store, task.id, newDeps);
        for (const d of newDeps) existing.add(d);
        task.depends_on = [...existing];
      }
    }
    if (updates.remove_depends_on?.length) {
      const toRemove = new Set(updates.remove_depends_on);
      const remaining = (task.depends_on ?? []).filter(d => !toRemove.has(d));
      if (remaining.length > 0) {
        task.depends_on = remaining;
      } else {
        delete task.depends_on;
      }
    }
  }
}

/**
 * Check if a task is blocked: has depends_on entries where any referenced task is not COMPLETE.
 */
export function isTaskBlocked(task: Task, allTasks: readonly Task[]): boolean {
  if (!task.depends_on?.length) return false;
  const taskMap = new Map(allTasks.map(t => [t.id, t]));
  return task.depends_on.some(depId => {
    const dep = taskMap.get(depId);
    return dep && dep.phase !== 'COMPLETE';
  });
}

/**
 * Did somebody ASK for this exact write, or did it ride along on background
 * work? Only the former may pull a task back out of COMPLETE.
 *
 * Deliberate: 'api' (a REST call — the web UI, the phone, the CLI, an agent
 * tool), 'user' (a direct in-app edit), 'agent' (an AI tool edit).
 * Background: 'internal' (the default — anything that merely passed a phase
 * along), 'sync' / plugin pulls (a stale remote row must not reopen finished
 * work), cron, reconcilers, the session state machine.
 *
 * This replaced an `isHumanSource` check that allowed only 'api' and 'user'.
 * That was the last piece of the human-vs-agent distinction: it let an agent
 * SET COMPLETE but not UNSET it, purely because 'agent' wasn't on the list.
 * The real question was never who is asking, it is whether anyone asked.
 */
function isDeliberateSource(source: string): boolean {
  return source === 'api' || source === 'user' || source === 'agent';
}

/**
 * The held-phase guard (HELD_PHASES, phase.ts): a background write may move a
 * WAITING task only to COMPLETE. The TODO or IN_PROGRESS a sync pull offers is
 * the plugin echoing the legacy phase it was shown, or a remote step that says
 * nothing about why the task was set aside; a human closing the item remotely
 * is real and still lands.
 */
function heldPhaseBlocks(current: TaskPhase, next: TaskPhase, source: string): boolean {
  return HELD_PHASES.has(current) && next !== current && !TERMINAL_PHASES.has(next) && !isDeliberateSource(source);
}

/**
 * Complete a task by partial ID match. Returns the completed task.
 * Throws if no match or ambiguous match.
 *
 * Open subtasks never block it: a parent with a recurring subtask, which never
 * finishes, could otherwise not be closed at all. The subtasks keep
 * running and keep their parent link; a COMPLETE parent simply hears nothing
 * more from them (sessions/subtask-notices.ts, session-send-core.ts), and
 * reopening it brings that back.
 *
 * `opts.actorSid`: the session whose API call completes the task, carried on
 * the phase event so the notices it causes can skip their own author
 * (session-request-watch: a leader completing its worker already knows).
 */
export async function completeTask(
  idPrefix: string,
  // `source` names an internal closer (a triage run, an org handover, a plugin) on the phase event;
  // left out it is 'api', a person's or a session's call through the routes.
  // `byPerson`: the route's caller carried person proof (the close is kept as the person's own).
  opts?: { actorSid?: string; source?: string; byPerson?: boolean },
): Promise<{ task: Task }> {
  // Lock-internal phase: write local store. Push runs OUTSIDE the lock because
  // autoPushIfConfigured() acquires the same lock when setting sync_error;
  // holding the lock during the await would self-deadlock the whole task system.
  const { task, oldPhase } = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    const oldPhase = t.phase;
    applyPhase(t, 'COMPLETE', { person: opts?.byPerson === true && !opts.actorSid });
    // No auto-unpin on completion: a pin is
    // a manual placement, so the done card stays in its tier until the user
    // unpins it. Same rule in toggleComplete and setPhaseBulk.
    t.updated_at = new Date().toISOString();

    await writeStore(store);
    return { task: t, oldPhase };
  });

  // Sync push (outside lock). Failure propagates to caller — plugin tasks must
  // round-trip to the remote store, so a silent failure is worse than blocking.
  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }
  autoCompleteTaskSessions(task, opts?.actorSid, oldPhase !== 'COMPLETE');
  emitPhaseChanged(task, oldPhase, opts?.source ?? 'api', opts?.actorSid);

  return { task };
}

/**
 * Toggle a task between todo and done states by partial ID match.
 */
export async function toggleComplete(idPrefix: string, opts?: { byPerson?: boolean }): Promise<{ task: Task }> {
  // Lock-internal: write local store. Push runs outside the lock to avoid
  // self-deadlock (autoPushIfConfigured re-acquires the same lock on plugin
  // not loaded → set sync_error).
  const { task, oldPhase } = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    const oldPhase = t.phase;
    if (t.phase === 'COMPLETE') {
      applyPhase(t, 'TODO');
    } else {
      // `byPerson`: the route's caller carried person proof (kept as the person's own close).
      applyPhase(t, 'COMPLETE', { person: opts?.byPerson === true });
      // No auto-unpin on completion — see completeTask.
    }
    t.updated_at = new Date().toISOString();

    await writeStore(store);
    return { task: t, oldPhase };
  });

  // Sync push (outside lock). Failure propagates to caller — toggle should not
  // silently desync.
  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }
  if (task.phase === 'COMPLETE') autoCompleteTaskSessions(task, undefined, oldPhase !== 'COMPLETE');

  const eventName = task.phase === 'COMPLETE' ? EventNames.TASK_COMPLETED : EventNames.TASK_UPDATED;
  bus.emit(eventName, { task, fields: phaseWriteFields(task.phase), by: writerOf(opts) }, ['web-ui'], { source: 'internal' });
  emitPhaseChanged(task, oldPhase, 'api');
  return { task };
}

/** One task's outcome in a batch op: applied, or skipped with a reason. */
export interface BatchTaskOutcome {
  id: string;
  title?: string;
  ok: boolean;
  /** Present when ok=false — human-readable reason (unknown or ambiguous id, …). */
  error?: string;
}

export interface BatchPhaseResult {
  /** Tasks whose phase actually changed and was persisted locally. */
  changed: Task[];
  /** Tasks NOT applied — unknown/ambiguous id. */
  failed: BatchTaskOutcome[];
  /**
   * Tasks applied locally whose EXTERNAL sync push failed. Deliberately separate
   * from `failed`: the local write committed, so the row genuinely is complete and
   * the client must not roll it back or report "could not complete". Folding these
   * into `failed` made a fully-successful batch report total failure whenever the
   * tasks belonged to a plugin-claimed project with no plugin loaded.
   */
  syncFailed: BatchTaskOutcome[];
}

/**
 * Set the phase of MANY tasks in ONE store write (multi-select "Complete" /
 * "Reopen"). Deliberately NOT a loop over completeTask(): that would take the
 * write lock + rewrite the whole store per task, so completing 10 tasks meant 10
 * full-store rewrites and 10 separate WS events (the UI then flickered row by row).
 *
 * An id that matches no task (or several) only skips THAT id and is reported in
 * `failed`; the rest still apply. Partial success is the right semantics here: the
 * user picked 10 rows and one bad id must not void the other 9. Open subtasks do
 * not block a parent (see completeTask).
 *
 * Completing does NOT unpin (a pin is a manual placement): pinned done cards stay
 * in their tier until the user unpins them.
 * External-sync push + session auto-complete run OUTSIDE the lock, per task, the
 * same way completeTask does (autoPushIfConfigured re-enters the lock).
 */
export async function setPhaseBulk(
  idPrefixes: string[],
  phase: TaskPhase,
  /** Who writes (the route's caller): only a person's park of a task that asks the user applies (user-ask-park.ts). */
  writer?: { byPerson?: boolean; actorSid?: string },
): Promise<BatchPhaseResult> {
  if (!idPrefixes.length) return { changed: [], failed: [], syncFailed: [] };
  if (!VALID_PHASES.has(phase)) throw new Error(`Invalid phase "${phase}"`);

  const { changed, failed, oldPhases } = await withWriteLock(async () => {
    const store = await readStore();
    const applied: Task[] = [];
    const skipped: BatchTaskOutcome[] = [];
    const priorPhases = new Map<string, TaskPhase>();
    const now = new Date().toISOString();

    for (const prefix of [...new Set(idPrefixes)]) {
      const matches = matchIdRef(store.tasks, prefix);
      if (matches.length === 0) {
        skipped.push({ id: prefix, ok: false, error: missingIdMessage(prefix) });
        continue;
      }
      if (matches.length > 1) {
        skipped.push({ id: prefix, ok: false, error: ambiguousIdMessage(prefix, matches) });
        continue;
      }
      const t = matches[0];
      if (t.phase === phase) continue; // already there — not a failure, just a no-op
      // A park of a task that asks the user is Needs you unless he made it (user-ask-park.ts).
      const userAskPark = parkOnUserAsk(t, phase, { person: writer?.byPerson === true && !writer.actorSid });
      if (userAskPark === 'keep') continue;
      if (userAskPark) log.task.info('park not applied: the task asks the user', { taskId: t.id, currentPhase: t.phase, source: 'bulk', actorSid: writer?.actorSid });
      priorPhases.set(t.id, t.phase);
      applyPhase(t, userAskPark ?? phase, { person: writer?.byPerson === true && !writer.actorSid });
      // No auto-unpin on completion — see completeTask.
      t.updated_at = now;
      applied.push(t);
    }

    if (applied.length === 0) return { changed: applied, failed: skipped, oldPhases: priorPhases };

    await writeStore(store);
    return { changed: applied, failed: skipped, oldPhases: priorPhases };
  });

  // Outside the lock (autoPushIfConfigured re-acquires it → self-deadlock).
  // Unlike completeTask a sync failure does NOT throw and is NOT merged into
  // `failed`: the local write already committed for every task in `changed`, so the
  // phase change is real. Reporting it as a failure would make the client roll back
  // (or warn about) rows that genuinely did change — which is exactly what happens
  // for any plugin-sourced task whose plugin isn't loaded.
  const syncFailed: BatchTaskOutcome[] = [];
  for (const task of changed) {
    const syncResult = await autoPushIfConfigured(task);
    if (!syncResult.success) {
      syncFailed.push({ id: task.id, title: task.title, ok: false, error: `Sync to ${task.source} failed: ${syncResult.error ?? 'unknown error'}` });
    }
    const prior = oldPhases.get(task.id);
    if (task.phase === 'COMPLETE') autoCompleteTaskSessions(task, undefined, prior !== undefined && prior !== 'COMPLETE');
    if (prior !== undefined) emitPhaseChanged(task, prior, 'bulk');
  }

  return { changed, failed, syncFailed };
}

export interface UpdateTaskInput {
  title?: string;
  priority?: TaskPriority;
  status?: TaskStatus;
  phase?: TaskPhase;
  due_date?: string;
  start_date?: string;      // When to start working (empty string clears)
  end_date?: string;        // When the working block ends (empty string clears)
  /** Move the task to another project. '' moves it to Inbox. */
  project?: string;
  /** Read/unread marker. false = the human has seen the latest agent output. */
  unread?: boolean;
  parent_task_id?: string;  // Set or change parent. Empty string = remove parent.
  sprint?: string;          // Set sprint name (empty string clears)
  add_tags?: string[];      // Idempotent add
  remove_tags?: string[];   // Remove specific tags
  set_tags?: string[];      // Replace all tags (overwrite)
  /** Link tags Walnut found (link-tags-apply.ts): each is added unless the task already
   *  holds its URL under any key or Walnut tagged that URL before (Task.auto_links). */
  add_link_tags?: string[];
  /** Link tags Walnut added that a session's LINKS list no longer names (link-tags.ts
   *  droppedLinkTags): removed, and their URLs forgotten from auto_links so a later list may name
   *  them again. Applied before add_link_tags, so the new links take the places freed. */
  remove_link_tags?: string[];
  /** Names a session gave its links (target to 1 to 3 words, link-tags.ts): each is kept for a
   *  link the task holds that has no name yet. */
  add_link_names?: Record<string, string>;
  /** Link tags a command of the task's session just created (link-made-hook.ts): kept in
   *  Task.link_record as made by this task, whether or not they find a place among its tags. */
  made_link_tags?: string[];
  /** When they were created (ISO), when the session said; now otherwise. */
  made_links_at?: string;
  /** Links (URL or path) someone takes off for good: off the tags and, unless this task made them, off
   *  Task.link_record. A tag removed by a session's own list stays on record (remove_link_tags). */
  forget_links?: string[];
  add_depends_on?: string[];      // Add dependency IDs (idempotent)
  remove_depends_on?: string[];   // Remove specific dependency IDs
  set_depends_on?: string[];      // Replace all dependencies (overwrite)
  cwd?: string;                   // Task-level cwd override. Empty string clears.
  /** Where `cwd` lives (Task.cwd_place), read only with `cwd`: named, it is recorded; not
   *  named, a changed folder's host is unknown (a person picking a folder names none). */
  cwd_place?: FolderPlace | null;
  cwd_missing?: boolean;          // Flag when the cwd no longer exists on disk.
  /** Mark/unmark as an Ask Walnut (Personal-AI) task — see Task.walnut_agent. */
  walnut_agent?: boolean;
  /** Complete the task when its pull request merges (Task.pr_auto_complete); null = the default. */
  pr_auto_complete?: boolean | null;
  /** Wake its session on pull request news (Task.pr_wake); null = the default. */
  pr_wake?: boolean | null;
  /** Threads on for this task (Task.threads_on); false or null turns them off. */
  threads_on?: boolean | null;
  /** Threads only for this task (Task.threads_only); false or null clears it. */
  threads_only?: boolean | null;
  /** Pure leader for this task (Task.pure_leader): true On, false Off, null back to Auto. */
  pure_leader?: boolean | null;
  /** A Director under its VP (Task.director): 'yes' / 'no' stored, 'auto' or null deletes it.
   *  An org node refuses yes / no (OrgNodeDirectorError, task-director.ts). */
  director?: DirectorInput;
  /** WAITING only: when the wait ends by itself (ISO datetime; '' clears). Kept
   *  only while the task is WAITING after this update; applyPhase clears it on
   *  every move out. */
  wait_until?: string;
  /** Watch the task (Task.watched_at): an ISO datetime starts watching, '' stops.
   *  Touches no phase, tier, pin or read marker. */
  watched_at?: string;
  /** Background (Task.background_at): an ISO datetime puts the task in the home list's
   *  Background group (and ends its watch), '' takes it out. Touches no phase, tier or pin. */
  background_at?: string;
}

// ── Cross-source migration ──

interface MigratedTask {
  task: Task;
  oldSource: TaskSource;
  oldExt: Record<string, unknown> | undefined;
  oldTitle: string;
}

/**
 * Every remote id (current + aliases) a task's ext carries for its source.
 * Uses the plugin's extractRemoteId/extractRemoteIdAliases when loaded;
 * falls back to the `ext[source].id` / `.previous_ids` convention so the
 * ledger still gets written when a plugin failed to load.
 */
export function remoteIdsFromExt(
  source: string,
  ext: Record<string, unknown> | undefined,
): { ids: string[]; remoteList: string | null } {
  if (!ext || source === 'local') return { ids: [], remoteList: null };
  const shim = { source, ext } as unknown as Task;
  const plugin = registry.get(source);
  const primary = plugin?.sync.extractRemoteId?.(shim)
    ?? ((ext[source] as Record<string, unknown> | undefined)?.id as string | undefined);
  const aliases = plugin?.sync.extractRemoteIdAliases?.(shim)
    ?? (((ext[source] as Record<string, unknown> | undefined)?.previous_ids as string[] | undefined) ?? []);
  const ids = [primary, ...aliases].filter((v): v is string => !!v);
  const remoteList = ((ext[source] as Record<string, unknown> | undefined)?.list_id as string | undefined) ?? null;
  return { ids: [...new Set(ids)], remoteList };
}

/** Ledger a source migration: the task released its remote identity. */
function recordReleasedRemoteId(
  taskId: string,
  oldSource: TaskSource,
  oldExt: Record<string, unknown> | undefined,
): void {
  try {
    const { ids, remoteList } = remoteIdsFromExt(oldSource, oldExt);
    for (const remoteId of ids) {
      recordRemoteLink({
        source: oldSource, remoteId, taskId, remoteList,
        state: 'released', reason: 'source-migration',
      });
    }
  } catch (err) {
    // Ledger writes must never break the mutation itself; a miss here degrades
    // to the pre-ledger behavior (possible re-import), not to data loss.
    log.task.warn('failed to record released remote id', {
      taskId, oldSource, error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Is any remote id this task holds ALSO held by a different live task?
 *
 * The 2026-09-01 fork left duplicate rows carrying the SURVIVOR's remote id.
 * Deleting such a row the normal way is destructive in two ways: the ledger PK
 * is (remote_source, remote_id), so writing a 'deleted' tombstone OVERWRITES the
 * survivor's 'owned' row and every future pull then treats the survivor as
 * deleted; and the plugin's deleteTask hook would delete the survivor's real
 * remote twin at the provider. So a shared id means: no tombstone, no remote
 * delete, local-only delete.
 *
 * Two sources of truth, because they disagree exactly in the broken case: the
 * ledger (the survivor holds the 'owned' row) and the tasks table itself (a
 * forked row can hold an ext id with NO ledger row at all).
 */
async function findSharedRemoteIdClaimants(
  task: Task,
): Promise<Array<{ remoteId: string; taskId: string }>> {
  try {
    const { ids } = remoteIdsFromExt(task.source, task.ext);
    if (ids.length === 0) return [];
    const found = new Map<string, string>();
    for (const { remoteId, taskId } of findLiveClaimants(task.source, ids, task.id)) {
      found.set(remoteId, taskId);
    }
    // Direct ext-table check: catches a claimant with no ledger row (which is
    // precisely the shape a forked duplicate has).
    for (const remoteId of ids) {
      if (found.has(remoteId)) continue;
      const owner = await findTaskByExtId(task.source, remoteId).catch(() => undefined);
      if (owner && owner.id !== task.id) found.set(remoteId, owner.id);
    }
    return [...found].map(([remoteId, taskId]) => ({ remoteId, taskId }));
  } catch (err) {
    // Unknown answer must not be read as "safe to destroy" — treat an error as
    // "shared" so the caller degrades to a local-only delete.
    log.task.warn('shared remote-id check failed, treating id as shared', {
      taskId: task.id, source: task.source,
      error: err instanceof Error ? err.message : String(err),
    });
    return [{ remoteId: '(unknown)', taskId: '(check-failed)' }];
  }
}

/**
 * Ledger a local delete: the remote twin must go too (state='deleted',
 * unconfirmed until the provider acknowledges). Framework-side so a plugin
 * that forgets its deleteTask hook can't leave the id re-importable.
 *
 * `skipRemoteIds` holds ids another live task still owns — those must keep their
 * 'owned' row (see findSharedRemoteIdClaimants).
 */
function recordDeletedRemoteIds(tasks: Task[], skipRemoteIds?: Set<string>): void {
  for (const task of tasks) {
    try {
      const { ids, remoteList } = remoteIdsFromExt(task.source, task.ext);
      for (const remoteId of ids) {
        if (skipRemoteIds?.has(remoteId)) {
          log.task.warn('skipped remote-id tombstone: another live task owns it', {
            taskId: task.id, source: task.source, remoteId,
          });
          continue;
        }
        recordRemoteLink({
          source: task.source, remoteId, taskId: task.id, remoteList,
          state: 'deleted', reason: 'local-delete',
        });
      }
    } catch (err) {
      log.task.warn('failed to record deleted remote id', {
        taskId: task.id, source: task.source,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Take a task off its outside service as part of a project move: it becomes LOCAL in
 * `newProject`, its remote identity released in the ledger (the post-lock cleanup marks the
 * old copy moved). A move never gives a task another outside service, because filing a task
 * under a synced project is not consent to publish its content there: when the
 * destination syncs elsewhere, `hold` says where it would go, and only releaseSyncHold (the
 * user's "Sync to ...", or the privacy gate) sends it there.
 *
 * `claim` is the destination project's service, kept on its registry row (Inbox has none).
 * `children`: same-source subtasks go local with it (a move to a local place); a held move
 * leaves them where they are, on their own project's service.
 * Called inside withWriteLock; mutates the store in place.
 */
function migrateTaskToLocal(
  store: TaskStore,
  task: Task,
  newProject: string,
  opts: { claim: TaskSource; hold?: SyncHold; children: boolean },
): MigratedTask[] {
  const now = new Date().toISOString();
  const oldSource = task.source;
  const results: MigratedTask[] = [];

  const oldExt = task.ext ? structuredClone(task.ext) : undefined;
  const oldTitle = task.title;
  task.source = 'local';
  task.project = newProject;
  task.ext = undefined;
  task.external_url = undefined;
  task.sync_error = undefined;
  if (opts.hold) task.sync_hold = opts.hold;
  task.updated_at = now;
  results.push({ task, oldSource, oldExt, oldTitle });
  // Ledger the released remote id BEFORE any network I/O — recorded here,
  // inside the write lock, so a crash between "ext cleared" and "remote twin
  // marked moved" cannot lose the fact. Without this record the next pull
  // re-imported the still-alive remote twin as a fresh local task (the fork
  // bug this ledger exists to kill).
  recordReleasedRemoteId(task.id, oldSource, oldExt);

  if (opts.children) {
    const children = store.tasks.filter(
      t => t.parent_task_id === task.id && t.source === oldSource,
    );
    for (const child of children) {
      const childOldExt = child.ext ? structuredClone(child.ext) : undefined;
      const childOldTitle = child.title;
      child.source = 'local';
      // Children keep their own project — only change source + ext
      child.ext = undefined;
      child.external_url = undefined;
      child.sync_error = undefined;
      child.updated_at = now;
      results.push({ task: child, oldSource, oldExt: childOldExt, oldTitle: childOldTitle });
      recordReleasedRemoteId(child.id, oldSource, childOldExt);
    }
  }

  // Register the destination project (Inbox never gets a row) under its own claim.
  if (newProject) {
    const projects = store.projects ?? {};
    const key = Object.keys(projects).find((k) => k.toLowerCase() === newProject.toLowerCase());
    // Preserve the existing row's order_index/metadata.
    const existing = key ? projects[key] : undefined;
    store.projects = {
      ...projects,
      ...(key ? { [key]: { ...existing!, source: opts.claim } } : { [newProject]: { source: opts.claim } }),
    };
  }

  return results;
}

/** A synced task moved into a project of another claim (local, Inbox, or another service):
 *  it becomes local there, held for the destination's service when that is an outside one. */
function moveOffService(store: TaskStore, task: Task, newProject: string, claim: TaskSource): MigratedTask[] {
  const toService = claim !== 'local';
  const result = migrateTaskToLocal(store, task, newProject, {
    claim,
    children: !toService,
    hold: toService ? movedInHold(task.source, claim, new Date().toISOString()) : undefined,
  });
  log.task.info(toService ? 'moved into another service\'s project: kept local, held for a Sync choice' : 'moved off its service: now local', {
    taskId: task.id, oldSource: result[0].oldSource, projectClaim: claim, newProject,
    childrenMigrated: result.length - 1,
  });
  return result;
}

/** The hold a task moved into a project of another outside service carries: it stays local
 *  there until someone chooses to sync it (by 'user': no automatic release takes it out). */
export function movedInHold(from: TaskSource, target: TaskSource, at: string): SyncHold {
  return { target, state: 'chosen', by: 'user', via: 'project', at, reason: movedHoldReason(target, from) };
}

const MOVED_HOLD_PREFIX = 'Moved here';

/**
 * The hold of a local task whose project is now `target` (the project's outside service, or
 * null): in a project that syncs nowhere, the task's own hold as it is and none when a project
 * step made it (hold-owner.ts); else the hold naming that service, so "Sync to …" always says,
 * and sends to, the service the project syncs to. Every path that changes a held task's project
 * goes through it (updateTask, a folder move, filing).
 */
export function holdForProject(hold: SyncHold, target: TaskSource | null): SyncHold | null {
  if (!target) return holdWhenProjectLocal(hold);
  if (hold.target === target) return hold;
  // A letter that asks about the old service is no yes for the new one.
  const { letter_id: _letter, asked_send: _asked, ...kept } = hold;
  hold = kept;
  if (hold.reason?.startsWith(MOVED_HOLD_PREFIX)) return { ...hold, target, reason: movedHoldReason(target) };
  // It was kept from one service and now names another, which may check nothing: from here only a
  // person sends it (`asked: 'unknown'`), never a check that is off there (provider-rules.ts, the gate).
  return hold.target === 'local' ? { ...hold, target } : { ...hold, target, asked: hold.asked ?? 'unknown' };
}

function movedHoldReason(target: TaskSource, from?: TaskSource): string {
  const name = (id: string) => registry.get(id)?.name ?? id;
  return `${MOVED_HOLD_PREFIX}${from ? ` from ${name(from)}` : ''}: it syncs to ${name(target)} only when you choose Sync`;
}

/** The link targets a task's tags hold, in order. */
function linkTargetsOf(tags: readonly string[] | undefined): string[] {
  return (tags ?? []).map((tag) => linkTargetOfTag(tag)).filter((target): target is string => !!target);
}

/** Whether `t`'s hold was taken from its parent: what a move or a merge of its parent reads (holdMoved). */
const inheritedHold = (t: Readonly<Task>): boolean => !!(t.sync_hold?.from_parent || t.sync_hold?.follows_parent);
/** The rows by id as the store stood before this write, for a move: the one map every reader of that list shares (snapshotOf, tasksByIdOf), never one of the live list, which this write changes. */
const rowMapOf = (rows: readonly Task[]): ReadonlyMap<string, Task> => tasksByIdOf(snapshotOf(rows));

/**
 * Update fields on a task by partial ID match.
 */
export async function updateTask(
  idPrefix: string,
  updates: UpdateTaskInput,
  // `keepGroupId` is INTERNAL (never parsed off an HTTP body): it suppresses the
  // auto-unfolder below for the one caller that legitimately needs it,
  // moveFolderToProject — see the comment at that line. `joinGroupId` is internal
  // too: addToGroup's `move` files the moved task into that folder in this write.
  eventOptions?: {
    source?: string; extraTargets?: string[]; ifPhase?: TaskPhase; asyncPush?: boolean; keepGroupId?: boolean; joinGroupId?: string; actorSid?: string
    /** INTERNAL, set by the web console's REST route for a session caller (the API v1 route sets
     *  `actorSid`, which means the same): the link tags this write adds are an agent's, never the
     *  user's own, so they join Task.auto_links and a later LINKS list may drop them. */
    tagsByAgent?: boolean
    /** INTERNAL: the write is a person's own pick (a route with no session caller, a phone's vetted
     *  pick): his park of a task that asks him still applies (user-ask-park.ts). */
    byPerson?: boolean
    /** INTERNAL: whether the task asks the user, read fresh by the caller (user-ask-park.ts asksUserFresh). */
    asksUser?: boolean
    /** INTERNAL: the report whose own phase move this is, marked on it in this write (user-status.ts reportWithOwnMove). */
    byReport?: MovingReport
    /** INTERNAL: Walnut moves the phase by itself, nobody asked for it (task-field-times.ts phaseAskedAt). */
    unasked?: boolean
    /** INTERNAL: this write may put on or take off PLUGIN_RUN_TAG (types.ts): only a program's
     *  takeover of its imported run and adoption pass it. Without it every tag write keeps the marker as it was. */
    pluginRunMarker?: boolean
  },
): Promise<{ task: Task }> {
  // Lock-internal phase: validate + mutate + persist. Returns enough state for
  // the post-lock push. Push runs OUTSIDE the lock because autoPushIfConfigured
  // re-acquires the lock when stamping sync_error → self-deadlock if held.
  if (updates.cwd_place) await placeMachineReady();
  const { task, oldPhase, migrationResult, parentChangeAction, cwdChanged, oldCwd, createdProject } = await withWriteLock(async () => {
  const store = await readStore();
  const matches = matchIdRef(store.tasks, idPrefix);

  if (matches.length === 0) {
    throw new Error(missingIdMessage(idPrefix));
  }
  if (matches.length > 1) {
    throw new Error(
      ambiguousIdMessage(idPrefix, matches),
    );
  }

  const task = matches[0];
  // Refused before anything changes: an org node takes no Director choice (task-director.ts).
  const directorRefused = directorRefusal(task, updates.director);
  if (directorRefused) throw directorRefused;
  const oldPhase = task.phase;
  let migrationResult: MigratedTask[] | undefined;

  if (updates.title !== undefined) {
    runPluginContentValidation(task, 'title', updates.title);
    task.title = maskTaskText(task.id, 'title', updates.title);
  }
  if (updates.priority !== undefined) task.priority = sanitizePriority(updates.priority);
  // Project move. '' = Inbox (structurally local-only, never claimed), so a
  // provider-sourced task moved there migrates to source='local'.
  let createdProject: { name: string; source: TaskSource } | undefined;
  if (updates.project !== undefined) {
    // '' is "move it to the Inbox": every task has a project.
    const asked = projectOrInbox(updates.project);
    const projects = store.projects ?? {};
    const keyFor = (n: string): string | undefined =>
      Object.keys(projects).find((k) => k.toLowerCase() === n.trim().toLowerCase());
    // Same shape gate as addTask: only a name minting a NEW row is validated
    // (the store.projects write below bypasses ensureProject).
    if (asked && !keyFor(asked)) assertValidProjectName(asked);
    // Tombstone gate. A move onto a DELETED project keeps the task where it is
    // rather than dropping it into Inbox: an unwanted move would also strip a
    // provider task's remote binding (Inbox is local-only), which is a far bigger
    // side effect than refusing a move to a project that no longer exists.
    const decided = resolveProjectForRegistryWrite(projects, asked, 'updateTask');
    if (decided.blocked) {
      log.task.warn('project move refused — target project was deleted', {
        taskId: task.id, target: asked, keptIn: projectOrInbox(task.project),
      });
      delete (updates as { project?: string }).project;
    }
    const requested = decided.blocked ? projectOrInbox(task.project) : decided.project;
    const registryKey = keyFor(requested);
    const newProject = registryKey ?? requested;  // canonical spelling wins
    let assigned = false;
    const projectChanged = newProject.toLowerCase() !== projectOrInbox(task.project).toLowerCase();

    if (projectChanged) {
      const config = await getConfig();
      const targetSource: TaskSource | undefined = isInboxProject(newProject)
        ? 'local'
        : registryKey ? projects[registryKey].source : undefined;

      if (task.source === 'local' && targetSource !== undefined && targetSource !== 'local') {
        // A LOCAL task moving into a provider-claimed project keeps its source:
        // the project is just a folder here, nothing is pushed. Promoting it
        // (the old behavior) created a remote twin whose identity a later move
        // severed — the root of the duplicate-import loop. A user who wants the
        // task synced flips it explicitly, not by dragging it into a folder.
        log.task.info('local task filed under provider project — staying local, no sync', {
          taskId: task.id, newProject, projectClaim: targetSource,
        });
        // plain assignment below (assigned stays false)
      } else if (targetSource !== undefined && targetSource !== task.source) {
        // Provider → local/Inbox: the task leaves its service. Provider → another provider:
        // it leaves its service too and stays LOCAL here, held for the destination's service
        // until someone chooses Sync (movedInHold). A move never pushes a task to a service it
        // was not on. The old remote twin is marked moved by the post-lock cleanup.
        migrationResult = moveOffService(store, task, newProject, targetSource);
        assigned = true;
      } else {
        const validation = validateProjectSource(newProject, task.source, config, projects);
        if (!validation.ok && task.source === 'local') {
          // Same local-stays-local rule for claims validateProjectSource sees
          // that the registry row misses (e.g. plugins.<id>.project config).
          log.task.info('local task filed under provider project — staying local, no sync', {
            taskId: task.id, newProject, projectClaim: validation.existingSource,
          });
        } else if (!validation.ok) {
          migrationResult = moveOffService(store, task, newProject, validation.existingSource);
          assigned = true;
        } else if (newProject && !registryKey) {
          // Brand-new project name: its row is LOCAL, whatever the moved task syncs to. Only
          // a person's (or an agent's) explicit choice at the create says a project syncs to a
          // service (POST /api/projects, project_create); inheriting the moved task's service
          // would make a synced project nobody chose, and tasks moved into it later could be
          // pushed there. A synced task moved here leaves its service, as into any local project.
          store.projects = { ...projects, [newProject]: { source: 'local' } };
          createdProject = { name: newProject, source: 'local' };
          if (task.source !== 'local') {
            migrationResult = moveOffService(store, task, newProject, 'local');
            assigned = true;
          }
        }
      }
    }

    if (!assigned) task.project = newProject;
    // A held local task (private-tasks/) follows its project: it would now sync to the new
    // project's service, or, in a project that does not sync, there is nothing to hold.
    if (projectChanged && task.source === 'local' && task.sync_hold) {
      const followed = holdForProject(task.sync_hold, projectSyncSource(store, task.project));
      if (followed) task.sync_hold = followed;
      else delete task.sync_hold;
    }
    // A folder is the project's private structure — it never follows a task
    // across projects. Any project move drops the membership. The ONE exception
    // is a FOLDER move (moveFolderToProject): there the folder itself is what
    // changed project, so its members must keep their membership. That caller
    // opts out here rather than clearing and re-writing group_id in a second
    // pass, which would emit twice per task and race a concurrent read.
    if (projectChanged && task.group_id && !eventOptions?.keepGroupId) delete task.group_id;
  }
  // The join rides the move's write, so no reader sees the task in its new
  // project outside the folder, and one task:updated carries both. Checked after
  // the move: a refused move (deleted project) leaves the task where it was, and
  // the join then fails here, before anything is written.
  if (eventOptions?.joinGroupId) {
    const gid = eventOptions.joinGroupId;
    if (!folderRecord(store, gid) && !store.tasks.some((t) => t.group_id === gid)) {
      throw new Error(`Group "${gid}" not found.`);
    }
    const home = folderProject(store, gid);
    if (!sameProject(task.project, home)) {
      throw new Error(
        `A folder belongs to one project: "${task.title}" is in "${task.project || 'Inbox'}", but this folder lives in "${home || 'Inbox'}".`,
      );
    }
    task.group_id = gid;
  }
  const phaseBefore = task.phase;
  let userAskPark: ReturnType<typeof parkOnUserAsk> = null;
  if (updates.phase !== undefined && VALID_PHASES.has(updates.phase)) {
    // CAS guard: if caller specified ifPhase, only apply phase change if current phase matches
    if (eventOptions?.ifPhase && task.phase !== eventOptions.ifPhase) {
      log.task.warn('ifPhase CAS guard: skipping phase change — task phase has moved on', {
        taskId: task.id, currentPhase: task.phase, ifPhase: eventOptions.ifPhase, requestedPhase: updates.phase,
        source: eventOptions?.source,
      });
      // Skip phase change but allow other fields to update
    } else {
    // Terminal phase guard: only a DELIBERATE edit may move a task out of
    // COMPLETE. Deliberate = somebody (human OR agent) asked for this exact
    // change; background = a sync pull, a cron, a reconciler, or any default
    // 'internal' write that merely passed a phase along. The distinction is
    // intent, NOT identity — an agent tool call counts, and used to be blocked
    // here purely because 'agent' wasn't in the old human-only allowlist.
    const source = eventOptions?.source ?? 'internal';
    if (TERMINAL_PHASES.has(task.phase) && !TERMINAL_PHASES.has(updates.phase) && !isDeliberateSource(source)) {
      log.task.warn('terminal phase guard: blocked background phase change', {
        taskId: task.id, currentPhase: task.phase, requestedPhase: updates.phase, source,
      });
    } else if (heldPhaseBlocks(task.phase, updates.phase, source)) {
      log.task.info('held phase guard: blocked background phase change', {
        taskId: task.id, currentPhase: task.phase, requestedPhase: updates.phase, source,
      });
    } else if (updates.phase === 'WAITING' && isMainAgentTask(task)) {
      // The main agent stays active and on the list (org/main-stays-active.ts).
      log.task.info('main agent park not applied: the main agent stays active', {
        taskId: task.id, currentPhase: task.phase, source, actorSid: eventOptions?.actorSid,
      });
    } else if ((userAskPark = parkOnUserAsk(task, updates.phase, {
      person: eventOptions?.byPerson === true && !eventOptions.actorSid, asksUser: eventOptions?.asksUser,
    }))) {
      // A task asking the user stays Needs you (user-ask-park.ts).
      log.task.info('park not applied: the task asks the user', { taskId: task.id, currentPhase: task.phase, source, actorSid: eventOptions?.actorSid });
      if (userAskPark === 'NEED_ACTION') applyPhase(task, 'NEED_ACTION');
    } else {
      applyPhase(task, updates.phase, { person: eventOptions?.byPerson === true && !eventOptions.actorSid });
    }
    }
  } else if (updates.status !== undefined) {
    // Legacy: status without phase → derive phase from status
    const derivedPhase = phaseFromStatus(updates.status);
    const source = eventOptions?.source ?? 'internal';
    if (TERMINAL_PHASES.has(task.phase) && !TERMINAL_PHASES.has(derivedPhase) && !isDeliberateSource(source)) {
      log.task.warn('terminal phase guard: blocked background status change', {
        taskId: task.id, currentPhase: task.phase, requestedPhase: derivedPhase, source,
      });
    } else if (heldPhaseBlocks(task.phase, derivedPhase, source)) {
      log.task.info('held phase guard: blocked background status change', {
        taskId: task.id, currentPhase: task.phase, requestedPhase: derivedPhase, source,
      });
    } else {
      applyPhase(task, derivedPhase, { person: eventOptions?.byPerson === true && !eventOptions.actorSid });
    }
  }
  if (eventOptions?.byReport && task.phase !== phaseBefore) task.status_report = reportWithOwnMove(task.status_report, eventOptions.byReport, task.phase_changed_at!) ?? task.status_report;
  // A completed task given more work counts as reopened (the engine comparison reads it as rework).
  if (TERMINAL_PHASES.has(phaseBefore) && !TERMINAL_PHASES.has(task.phase)) task.reopens = (task.reopens ?? 0) + 1;
  // After the phase: a wait_until on anything but a WAITING task is noise, and
  // a move out of WAITING already dropped the old one in applyPhase. A task
  // ENTERING WAITING with no clock named gets the default one; '' names "none"
  // on purpose, and a task already waiting keeps whatever it has.
  if (updates.wait_until !== undefined) {
    task.wait_until = task.phase === 'WAITING' && updates.wait_until ? updates.wait_until : undefined;
  } else if (task.phase === 'WAITING' && phaseBefore !== 'WAITING') {
    // Back to a wait a turn only interrupted: its own clock, not a new default (task-wait-resume.ts).
    task.wait_until = returningWaitUntil(task.id, defaultWaitUntil);
  }
  // '' means "clear" for both dates — normalize to undefined so the store never
  // holds an empty string (downstream code checks truthiness AND !== undefined).
  if (updates.due_date !== undefined) task.due_date = updates.due_date || undefined;
  if (updates.start_date !== undefined) task.start_date = updates.start_date || undefined;
  if (updates.end_date !== undefined) task.end_date = updates.end_date || undefined;
  if (updates.unread !== undefined) task.unread = updates.unread;
  // '' stops watching: the key goes, so the row holds no watch at all. An Org pin the watch was
  // carried over from goes with it (org-pins.ts), or the next boot would watch the task again.
  if (updates.watched_at) task.watched_at = updates.watched_at;
  else if (updates.watched_at !== undefined) { delete task.watched_at; delete task.org_pins; }
  // Background and Watching are the two ends of the list: a task is in one of them at most.
  // Watching takes it out of Background; Background ends its watch (and the Org pins with it).
  if (updates.watched_at && updates.background_at === undefined) delete task.background_at;
  if (updates.background_at) {
    task.background_at = updates.background_at;
    if (!updates.watched_at) { delete task.watched_at; delete task.org_pins; }
  } else if (updates.background_at !== undefined) delete task.background_at;
  // Stored as presence-only (true or absent), mirroring addTask.
  if (updates.walnut_agent !== undefined) task.walnut_agent = updates.walnut_agent || undefined;
  if (updates.pr_auto_complete !== undefined) {
    if (updates.pr_auto_complete === null) delete task.pr_auto_complete; else task.pr_auto_complete = updates.pr_auto_complete;
  }
  if (updates.pr_wake !== undefined) {
    if (updates.pr_wake === null) delete task.pr_wake; else task.pr_wake = updates.pr_wake;
  }
  // Stored as presence-only (true or absent): an older Walnut reads an absent field as off.
  // Kept as said: true on, false off (the experiment task_threads keeps them on unless turned off), null unset.
  if (updates.threads_on !== undefined) { if (updates.threads_on === null) delete task.threads_on; else task.threads_on = updates.threads_on; }
  // Stored as presence-only (true or absent): false and null clear it.
  if (updates.threads_only !== undefined) { if (updates.threads_only) task.threads_only = true; else delete task.threads_only; }
  // Off from anywhere (the ⋮ menu, his words, another client) clears Threads only: turned on again, it is On.
  else if (updates.threads_on === false) delete task.threads_only;
  // Kept as said: true On, false Off, null back to Auto (pure-leader.ts pureLeaderSetting).
  if (updates.pure_leader !== undefined) { if (updates.pure_leader === null) delete task.pure_leader; else task.pure_leader = updates.pure_leader; }
  applyDirector(task, updates.director);
  // Track parent change for plugin notification (fired after writeStore)
  let parentChangeAction: (() => void) | undefined;
  if (updates.parent_task_id !== undefined) {
    const parentWas = task.parent_task_id;
    // Read before it moves: what its parent kept, a move never opens (holdMoved).
    const before = inheritedHold(task) ? { task: { ...task }, byId: rowMapOf(store.tasks) } : undefined;
    if (updates.parent_task_id === '') {
      // Remove parent
      const oldParent = store.tasks.find(t => t.id === task.parent_task_id);
      delete task.parent_task_id;
      if (oldParent) {
        const capturedOldParent = { ...oldParent };
        const capturedTask = { ...task };
        parentChangeAction = () => {
          pushToPlugin(capturedTask, 'disassociateSubtask', capturedOldParent, capturedTask).catch(() => {});
        };
      }
    } else {
      // Resolve parent by prefix
      const parentMatches = matchIdRef(store.tasks, updates.parent_task_id!);
      if (parentMatches.length === 0) {
        throw new Error(`Parent task not found: "${updates.parent_task_id}": no task has that id or an id starting with it.`);
      }
      if (parentMatches.length > 1) {
        throw new Error(ambiguousIdMessage(updates.parent_task_id!, parentMatches, 'parent_task_id'));
      }
      const parentTask = parentMatches[0];
      if (task.org_role === 'router' || parentTask.org_role === 'router') {
        throw new Error('Router nodes are independent: a router never moves under a leader, and no task moves under a router.');
      }
      if (parentTask.id === task.id) {
        throw new Error('A task cannot be its own parent.');
      }
      // Prevent circular references: walk up from parent to ensure task.id is not an ancestor.
      // `seen` ends the walk on a chain that is already a loop (one not through this task).
      let cursor: string | undefined = parentTask.parent_task_id;
      const seen = new Set<string>([parentTask.id]);
      while (cursor && !seen.has(cursor)) {
        if (cursor === task.id) {
          throw new Error(`Circular reference: "${parentTask.title}" is a subtask of "${task.title}" (directly or further down), so it cannot be its parent. Move it out from under "${task.title}" first.`);
        }
        seen.add(cursor);
        const ancestor = store.tasks.find((t) => t.id === cursor);
        cursor = ancestor?.parent_task_id;
      }
      task.parent_task_id = parentTask.id;
      const capturedParent = { ...parentTask };
      const capturedTask = { ...task };
      parentChangeAction = () => {
        pushToPlugin(capturedTask, 'associateSubtask', capturedParent, capturedTask).catch(() => {});
      };
    }
    // Its parent's hold no longer speaks for it, and private follows the task, not its place: what its parent kept
    // stays kept, whoever moves it (holdMoved).
    if (before && task.parent_task_id !== parentWas) task.sync_hold = holdMoved(before.task, before.byId, task.parent_task_id) ?? undefined;
  }

  // Sprint: direct field or via sprint:* tag convention
  if (updates.sprint !== undefined) {
    task.sprint = updates.sprint || undefined;
  }

  // Task-level cwd override
  const oldCwd = task.cwd;
  let cwdChanged = false;
  if (updates.cwd !== undefined) {
    const newCwd = updates.cwd || undefined;  // empty string clears
    if (newCwd !== oldCwd) {
      task.cwd = newCwd;
      cwdChanged = true;
      // If cwd is being set to a new value, clear the stale cwd_missing flag.
      // The spawn-time pre-flight will re-flag it if the new path also doesn't exist.
      if (task.cwd_missing && newCwd) task.cwd_missing = undefined;
    }
    // Its place (Task.cwd_place): the one the write names; none named, a new folder's is unknown and
    // the same folder keeps the one it had. A cleared folder has none.
    if (!newCwd) task.cwd_place = undefined;
    else if (updates.cwd_place !== undefined) task.cwd_place = updates.cwd_place ? placeOf(updates.cwd_place) : undefined;
    else if (newCwd !== oldCwd) task.cwd_place = undefined;
  }
  if (updates.cwd_missing !== undefined) {
    task.cwd_missing = updates.cwd_missing || undefined;
  }

  // Intercept sprint:* convention tags → redirect to task.sprint field
  if (updates.add_tags?.length) {
    const normalTags: string[] = [];
    for (const tag of updates.add_tags) {
      if (tag.startsWith('sprint:')) {
        task.sprint = tag.slice(7) || undefined; // last one wins
      } else {
        normalTags.push(tag);
      }
    }
    updates.add_tags = normalTags.length > 0 ? normalTags : undefined;
  }
  if (updates.set_tags?.length) {
    const normalTags: string[] = [];
    for (const tag of updates.set_tags) {
      if (tag.startsWith('sprint:')) {
        task.sprint = tag.slice(7) || undefined;
      } else {
        normalTags.push(tag);
      }
    }
    updates.set_tags = normalTags;
  }
  if (updates.remove_tags?.length) {
    const normalRemove: string[] = [];
    for (const tag of updates.remove_tags) {
      if (tag.startsWith('sprint:')) {
        task.sprint = undefined; // clear sprint
      } else {
        normalRemove.push(tag);
      }
    }
    updates.remove_tags = normalRemove.length > 0 ? normalRemove : undefined;
  }

  // Tag mutations. Every tag is key:value (tag-model.ts): a plain word from an older client, an
  // agent or a plugin is the label it is stored as, so adding or removing `oncall` means
  // `label:oncall`.
  const byAgent = !!(eventOptions?.tagsByAgent || eventOptions?.actorSid);
  const linkedBefore = new Set(linkTargetsOf(task.tags));
  const linkTargetsBefore = updates.add_tags?.length || updates.set_tags !== undefined ? new Set(linkTargetsOf(task.tags)) : null;
  const tagsBefore = task.tags ? [...task.tags] : undefined;
  if (updates.set_tags !== undefined) {
    // Replace all
    const deduped = normalizeTags(updates.set_tags);
    if (deduped.length > 0) {
      task.tags = deduped;
    } else {
      delete task.tags;
    }
  } else {
    if (updates.add_tags?.length) {
      const existing = new Set(normalizeTags(task.tags));
      for (const tag of normalizeTags(updates.add_tags)) existing.add(tag);
      task.tags = [...existing];
    }
    if (updates.remove_tags?.length) {
      const toRemove = new Set([...updates.remove_tags, ...normalizeTags(updates.remove_tags)]);
      const remaining = (task.tags ?? []).filter(t => !toRemove.has(t));
      if (remaining.length > 0) {
        task.tags = remaining;
      } else {
        delete task.tags;
      }
    }
  }
  // No tag write puts a program run's marker on or takes it off (types.ts PLUGIN_RUN_TAG).
  if (!eventOptions?.pluginRunMarker && (updates.set_tags !== undefined || updates.add_tags?.length || updates.remove_tags?.length)) {
    const kept = keepPluginRunMarker(tagsBefore, task.tags);
    if (kept.length) task.tags = kept; else delete task.tags;
  }
  if (linkTargetsBefore) {
    // An agent's new link is Walnut's to keep or drop (link-tags.ts droppedLinkTags), like one a
    // LINKS list named; a link a person adds is their own, never dropped, even one Walnut added
    // and they removed before.
    const fresh = linkTargetsOf(task.tags).filter((target) => !linkTargetsBefore.has(target));
    if (byAgent) {
      const add = fresh.filter((target) => !task.auto_links?.includes(target));
      if (add.length) task.auto_links = [...(task.auto_links ?? []), ...add].slice(-MAX_AUTO_LINKS);
    } else if (fresh.length && task.auto_links?.length) {
      const own = new Set(fresh);
      task.auto_links = task.auto_links.filter((target) => !own.has(target));
    }
  }
  if (updates.remove_link_tags?.length) {
    const drop = new Set(updates.remove_link_tags);
    const targets = new Set(updates.remove_link_tags.map((tag) => linkTargetOfTag(tag)).filter(Boolean));
    const remaining = (task.tags ?? []).filter((tag) => !drop.has(tag));
    if (remaining.length) task.tags = remaining; else delete task.tags;
    if (task.auto_links) task.auto_links = task.auto_links.filter((target) => !targets.has(target));
  }
  if (updates.add_link_tags?.length) {
    // Not normalized first: normalizing clips a long tag, and a clipped URL opens the wrong page.
    // A generic kind Walnut gave earlier (`file:`) gives way to the better one named now.
    for (const { from, to } of relabelLinkTags(task, updates.add_link_tags)) {
      task.tags = (task.tags ?? []).map((tag) => (tag === from ? to : tag));
    }
    const added = newLinkTags(task, updates.add_link_tags);
    if (added.length) {
      task.tags = [...(task.tags ?? []), ...added];
      task.auto_links = [...(task.auto_links ?? []), ...added.map((tag) => linkTargetOfTag(tag)!)].slice(-MAX_AUTO_LINKS);
    }
  }
  if (updates.add_link_names && Object.keys(updates.add_link_names).length) {
    const names = mergeLinkNames(task, updates.add_link_names);
    if (names) task.link_names = names;
  }
  // The task's link record (link-record.ts): what this write made or put on it, and, when a person
  // took a link off, that one gone. A link a session's list drops stays on record.
  {
    const at = new Date().toISOString();
    const linkedNow = new Set(linkTargetsOf(task.tags));
    const person = !byAgent && !updates.add_link_tags?.length && !updates.remove_link_tags?.length;
    let record: readonly LinkRecord[] = task.link_record ?? [];
    if (person) {
      const off = new Set([...linkedBefore].filter((target) => !linkedNow.has(target)));
      if (off.size) record = forgetLinks(record, off);
    }
    // A link that was here before the record began goes on it as a session's list drops it.
    if (updates.remove_link_tags?.length) record = recordLinks(record, updates.remove_link_tags, 'linked', undefined, 'agent');
    if (updates.forget_links?.length) record = forgetLinks(record, new Set(updates.forget_links));
    if (updates.made_link_tags?.length) record = recordLinks(record, updates.made_link_tags, 'made', updates.made_links_at ?? at);
    const put = (task.tags ?? []).filter((tag) => { const target = linkTargetOfTag(tag); return !!target && !linkedBefore.has(target); });
    if (put.length) record = recordLinks(record, put, 'linked', at, person ? 'user' : 'agent');
    // The change watcher reads tags alone: a change that is over keeps its last status as its tag goes.
    const left = new Set([...linkedBefore].filter((target) => !linkedNow.has(target)));
    if (left.size) record = keepEnds(record, left, task.change_status);
    if (record.length) { if (record !== task.link_record) task.link_record = [...record]; } else if (task.link_record) delete task.link_record;
  }

  // Dependency mutations (same pattern as tags)
  const hasDeps = updates.add_depends_on !== undefined ||
    updates.remove_depends_on !== undefined ||
    updates.set_depends_on !== undefined;
  if (hasDeps) {
    applyDependencyMutations(store, task, updates);
  }

  // The read marker (`unread`) is metadata about the VIEWER, not task content.
  // Clearing it when the user opens the task must NOT bump updated_at —
  // otherwise the task jumps to the top of any updated_at-ordered list a few
  // seconds after the user merely selects it.
  const changedKeys = Object.keys(updates).filter((k) => (updates as Record<string, unknown>)[k] !== undefined);
  const onlyReadMarker = changedKeys.length > 0 && changedKeys.every((k) => READ_MARKER_KEYS.includes(k));
  if (!onlyReadMarker) task.updated_at = new Date().toISOString();

  await writeStore(store, eventOptions?.unasked ? task.id : undefined);

  return { task, oldPhase, migrationResult, parentChangeAction, cwdChanged, oldCwd, createdProject };
  });

  // ── Post-lock phase: push to plugin (network I/O) + side effects ──
  // All operations below run OUTSIDE the write lock so re-entrant lock acquisitions
  // inside autoPushIfConfigured (e.g. sync_error stamping) don't self-deadlock.

  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);

  if (migrationResult) {
    // Cross-source migration: handle old backend cleanup + new backend push per migrated task
    for (const m of migrationResult) {
      // 1. Mark old remote as moved (rename + complete) — AWAITED to prevent sync
      //    from re-importing the still-active remote task as a duplicate.
      if (m.oldSource !== 'local' && m.oldExt) {
        const oldPlugin = registry.get(m.oldSource);
        if (oldPlugin) {
          // The copy as the old service knew it: its source and identity, and no hold (a task
          // moved into another service's project is held for THAT one; the guard would refuse
          // a held snapshot and leave the old copy open).
          const snapshot = { ...m.task, source: m.oldSource, ext: m.oldExt, sync_hold: undefined } as Task;
          await markOldCopyMoved(oldPlugin.sync, snapshot, `[Moved] ${m.oldTitle} [open-walnut:${m.task.id}]`);
        }
      }

      // 2. The task (and every child that migrated with it) just entered the NEW
      //    plugin's domain, so it gets the same defaults pass a fresh create gets,
      //    before the first push to that backend. Only a cross-source migration
      //    reaches here: a LOCAL task filed under a provider project deliberately
      //    stays local (see the project-move branch above), so it never enters
      //    anybody's domain and never gets defaults.
      if (m.task.source !== 'local') await applyPluginTaskDefaults(m.task, 'moved');

      // 3. Push to new backend — AWAITED so failures (e.g. plugin rejects CJK
      //    content at the push gate) propagate to the caller. The AI/tool sees
      //    the error synchronously and can fix + retry, instead of a silent
      //    fire-and-forget that reports success while the push actually failed.
      const migSync = await autoPushIfConfigured(m.task);
      if (!migSync.success) {
        throw new TaskSyncError(m.task.source, migSync.error);
      }

      // 4. Notify UI for each migrated task (primary task gets a second emit from the centralized
      //    emission below — harmless because the frontend mergeTask is idempotent).
      bus.emit(EventNames.TASK_UPDATED, { task: m.task }, ['web-ui'], { source: 'migration' });
    }
  } else if (eventOptions?.asyncPush) {
    // Async push (same contract as addTask's asyncPush): the local write is already
    // durable, so ack the caller now and reconcile the external round-trip in the
    // background. autoPushIfConfigured stamps sync_error + emits TASK_UPDATED on
    // failure, so the UI still learns about a failed push — just not by blocking
    // the HTTP response on a 2-3s network round-trip. 2026-07-31 incident: awaited
    // pushes saturated the browser's 6-connection pool and cascaded every other
    // request into 15s client timeouts.
    pushInBackground(task, 'async task push failed');
  } else {
    // Normal (non-migration) sync push — propagate failure to caller. Calls that
    // wrote to plugin-backed tasks must surface push errors (plugin not loaded,
    // remote rejection, network) so callers see "task didn't actually sync."
    const syncResult = await autoPushIfConfigured(task);
    if (!syncResult.success) {
      throw new TaskSyncError(task.source, syncResult.error);
    }
  }
  if (parentChangeAction) parentChangeAction();
  if (task.phase === 'COMPLETE') autoCompleteTaskSessions(task, eventOptions?.actorSid, oldPhase !== 'COMPLETE');

  // Centralized event emission — every updateTask() call notifies the UI.
  // All other task-mutating functions (addNote, updateDescription, toggleComplete,
  // etc.) also auto-emit internally. Only updateTaskRaw() is silent (by design).
  // `fields` (additive) names the UpdateTaskInput keys this call actually set —
  // on a REPLICA the outbox subscriber uses it to scope the op it sends to the
  // primary (an untouched description/note in the replica row is projection
  // blindness, not an edit). Input aliases map to their Task field. A status sets the phase, which
  // has a time of its own there: named by its status alone, a phone's swipe to done was judged by the
  // primary row's last change of anything, and lost to it (2026-12-25).
  const touchedFields = Object.keys(updates)
    .filter((k) => (updates as Record<string, unknown>)[k] !== undefined)
    .map((k) => (k === 'set_tags' || k === 'add_tags' || k === 'remove_tags' || k === 'add_link_tags' || k === 'remove_link_tags') ? 'tags'
      : k === 'add_link_names' ? 'link_names'
      : (k === 'made_link_tags' || k === 'made_links_at' || k === 'forget_links') ? 'link_record'
      : (k === 'set_depends_on' || k === 'add_depends_on' || k === 'remove_depends_on') ? 'depends_on'
      : k)
    .flatMap((k) => (k === 'status' ? ['status', 'phase'] : [k]));
  const targets = ['web-ui', ...(eventOptions?.extraTargets ?? [])];
  // by: who wrote it, forwarded with the write by a companion (user-ask-park.ts TaskWriter).
  bus.emit(EventNames.TASK_UPDATED, { task, fields: [...new Set(touchedFields)], by: writerOf(eventOptions) }, targets, { source: eventOptions?.source ?? 'internal' });
  emitPhaseChanged(task, oldPhase, eventOptions?.source ?? 'internal', eventOptions?.actorSid);

  // When a task's cwd changes, migrate JSONL history for each linked session so
  // `claude --resume` still finds the conversation under the new cwd-encoded dir.
  // Fire-and-forget: session hooks + UI callers don't await updateTask's internal
  // side-effects, and blocking on filesystem moves would stall unrelated TASK_UPDATED
  // propagation. Remote sessions skipped — their JSONL lives on the remote host and
  // requires a daemon-side fs.rename RPC (future work).
  if (cwdChanged && oldCwd && task.cwd) {
    const capturedOldCwd = oldCwd;
    const capturedNewCwd = task.cwd;
    const capturedTaskId = task.id;
    trackFollowUp((async () => {
      try {
        const { getSessionsForTask } = await import('./session-tracker.js');
        const { migrateSessionJsonlForCwd } = await import('./session-jsonl-migration.js');
        const { updateSessionRecord } = await import('./session-tracker.js');
        const sessions = await getSessionsForTask(capturedTaskId);
        for (const s of sessions) {
          if (s.archived) continue;
          if (s.host) continue;
          if (!s.claudeSessionId) continue;
          await migrateSessionJsonlForCwd(
            s.claudeSessionId, capturedOldCwd, capturedNewCwd,
          ).catch(err => log.task.warn('session JSONL migration failed', {
            sessionId: s.claudeSessionId, taskId: capturedTaskId,
            error: err instanceof Error ? err.message : String(err),
          }));
          // Keep SessionRecord.cwd in sync so resume uses the new path.
          if (s.cwd === capturedOldCwd) {
            await updateSessionRecord(s.claudeSessionId, { cwd: capturedNewCwd })
              .catch(err => log.task.warn('session-record cwd sync failed', {
                sessionId: s.claudeSessionId, taskId: capturedTaskId,
                error: err instanceof Error ? err.message : String(err),
              }));
          }
        }
      } catch (err) {
        log.task.warn('post-cwd-change JSONL migration failed', {
          taskId: capturedTaskId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })());
  }

  return { task };
}

/**
 * Add an entry to a task's note by partial ID match: dated, at the end of the note's kept entries,
 * which the turn-end summary never rewrites (note-sections.ts appendNoteEntry). With `walnutLine`, for a
 * notice Walnut itself writes (a routine that did not run, a watch that closed the task), the line goes to
 * the end of the sections instead, where the next summary reads and folds it. An entry with no text
 * writes nothing and answers the task as it is (the frozen /api/v1 route answered 200 for one).
 */
export async function addNote(idPrefix: string, content: string, opts: { walnutLine?: boolean } = {}): Promise<{ task: Task }> {
  if (typeof content !== 'string' || !content.trim()) return { task: await getTask(idPrefix) };
  // Lock-internal: validate + persist. Push is moved outside the lock to prevent
  // self-deadlock (autoPushIfConfigured re-acquires this same lock).
  let entry = content;
  const task = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    runPluginContentValidation(t, 'note', content);
    // Under its time, at the end of the kept entries: the part of the note no summary rewrites (note-sections.ts).
    entry = opts.walnutLine ? content.trim() : datedEntry(content, new Date());
    t.note = maskTaskText(t.id, 'note', opts.walnutLine ? appendToSections(t.note, entry) : appendNoteEntry(t.note, entry));
    t.updated_at = new Date().toISOString();

    await writeStore(store);
    return t;
  });

  // Sync push (outside lock). Failure propagates to caller.
  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }

  // fields/appendNote (additive): on a REPLICA the outbox subscriber scopes the
  // op to the note and ships the appended ENTRY, so the primary concatenates
  // onto its own note (the replica's note copy is projection-blind). The entry goes as it was stored
  // here, under its time, so both ends hold the same words.
  bus.emit(EventNames.TASK_UPDATED, { task, fields: ['note'], appendNote: entry }, ['web-ui'], { source: 'internal' });
  // Someone's entry (the task page's own box writes here): found at once. Walnut's own line waits.
  if (!opts.walnutLine) requeueTaskSearch(task.id);
  return { task };
}

/**
 * Build the `### YYYY-MM-DD HH:MM` heading prepended to both conversation_log and
 * milestone entries. The format is shared on purpose so the UI can reverse/render
 * both with the same helper — keep it here as the single source of truth so a tweak
 * can't drift the two logs apart (which would silently break that shared render).
 */
function logTimestampHeading(now: Date): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  return `### ${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

/**
 * Append an entry to a task's conversation_log by partial ID match.
 * Auto-prepends a timestamp heading (### YYYY-MM-DD HH:MM).
 */
export async function appendConversationLog(idPrefix: string, entry: string): Promise<{ task: Task }> {
  // Lock-internal: validate + persist. Push moved outside lock to avoid self-deadlock.
  const task = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    runPluginContentValidation(t, 'conversation_log', entry);
    const now = new Date();
    const fullEntry = `${logTimestampHeading(now)}\n${entry}`;

    t.conversation_log = t.conversation_log
      ? t.conversation_log + '\n\n' + fullEntry
      : fullEntry;
    t.updated_at = now.toISOString();

    await writeStore(store);
    return t;
  });

  // Sync push (outside lock). Failure propagates to caller.
  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }

  bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'internal' });
  return { task };
}

// appendMilestone was removed 2026-07-18: the note's Work Log section (session
// self-report) replaced the milestones field. See docs/decision/summarizer-self-report.md.

/**
 * Replace the note on a task by partial ID match. The person editing the note itself sets all of it. With
 * `keepEntries` (an agent's task_note_write, a plugin) `content` sets the summary's part and the kept entries
 * stay as they were, unless `content` carries the kept header itself (note-sections.ts replaceKeepingEntries);
 * the entry lines such a content leaves out go to the memory folder's left-out file first, and a replace that
 * cannot keep them writes nothing. The entries it is judged against are the ones the write replaces: a note
 * that changed between the read and the write is read again. `expectedHash`: the note the edit was made from
 * (text-version.ts); another one there is a TextMovedError.
 */
export async function updateNote(idPrefix: string, content: string, opts: { keepEntries?: boolean; expectedHash?: unknown } = {}): Promise<{ task: Task }> {
  // getTask resolves the prefix (and throws on none / ambiguous); the write is
  // one row. Push stays outside the lock to avoid self-deadlock.
  const target = await getTask(idPrefix);
  runPluginContentValidation(target, 'note', content);
  let written: Task | undefined;
  for (let attempt = 0, base = target.note ?? ''; ; attempt++) {
    const next = opts.keepEntries ? replaceKeepingEntries(base, content) : content;
    if (opts.keepEntries) {
      const gone = linesLeftOut(splitNote(base).entries, next);
      if (gone.length) {
        const { keepNoteLinesLeftOut } = await import('./artifacts/node-memory.js');
        await keepNoteLinesLeftOut(target.id, gone);
      }
    }
    let moved: string | undefined;
    let refused: TextMovedError | null = null;
    ({ task: written } = await updateTaskRaw(target.id, (current) => {
      refused = maskedTextMoved(target.id, 'note', current.note, next, opts.expectedHash);
      if (refused) return null;
      if (opts.keepEntries && (current.note ?? '') !== base) { moved = current.note ?? ''; return null; }
      return { note: maskTaskText(target.id, 'note', next), updated_at: new Date().toISOString() };
    }));
    if (refused) throw refused;
    if (moved === undefined) break;
    if (attempt >= 3) throw new Error('The note kept changing while it was being replaced; nothing was written. Read it and write again.');
    base = moved;
  }
  if (!written) throw new Error(missingIdMessage(idPrefix));
  const task = written;

  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }
  bus.emit(EventNames.TASK_UPDATED, { task, fields: ['note'] }, ['web-ui'], { source: 'internal' });
  // Written by someone (not the summary at a turn's end, compareAndSetNote): found at once.
  requeueTaskSearch(task.id);
  return { task };
}

export interface CompareAndSetNoteResult {
  updated: boolean;
  task: Task;
}

/**
 * Replace a task note only when it still equals the caller's merge base.
 * The comparison and write happen under the task-store lock so self-report
 * persistence cannot overwrite a human or another session's concurrent edit.
 */
export async function compareAndSetNote(
  idPrefix: string,
  expectedContent: string,
  content: string,
): Promise<CompareAndSetNoteResult> {
  const target = await getTask(idPrefix);
  runPluginContentValidation(target, 'note', content);
  // The compare runs against the row as stored, inside the lock, so a concurrent
  // edit between the read above and this write is seen and refused.
  let stale: Task | undefined;
  const { task: written } = await updateTaskRaw(target.id, (current) => {
    if ((current.note ?? '').trim() !== expectedContent.trim()) {
      stale = cloneTask(current);
      return null;
    }
    return { note: maskTaskText(current.id, 'note', content), updated_at: new Date().toISOString() };
  });
  if (stale) return { updated: false, task: stale };
  if (!written) throw new Error(missingIdMessage(idPrefix));
  const result: CompareAndSetNoteResult = { updated: true, task: written };
  const syncResult = await autoPushIfConfigured(result.task);
  if (!syncResult.success) {
    throw new TaskSyncError(result.task.source, syncResult.error);
  }
  bus.emit(EventNames.TASK_UPDATED, { task: result.task, fields: ['note'] }, ['web-ui'], { source: 'internal' });
  return result;
}

/**
 * Set/update the description field on a task by partial ID match. `expectedHash`: as in updateNote.
 */
export async function updateDescription(idPrefix: string, content: string, expectedHash?: unknown): Promise<{ task: Task }> {
  // Lock-internal: validate + persist. Push moved outside lock to avoid self-deadlock.
  const task = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    const refused = textMoved(t.description, content, expectedHash);
    if (refused) throw refused;
    runPluginContentValidation(t, 'description', content);
    t.description = content;
    t.updated_at = new Date().toISOString();

    await writeStore(store);
    return t;
  });

  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }
  bus.emit(EventNames.TASK_UPDATED, { task, fields: ['description'] }, ['web-ui'], { source: 'internal' });
  return { task };
}

/**
 * Set/update the summary field on a task by partial ID match. `expectedHash`: as in updateNote.
 */
export async function updateSummary(idPrefix: string, content: string, source: { sessionId?: string; expectedHash?: unknown } = {}): Promise<{ task: Task }> {
  // Lock-internal: validate + persist. Push moved outside lock to avoid self-deadlock.
  const task = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);

    if (matches.length === 0) {
      throw new Error(missingIdMessage(idPrefix));
    }
    if (matches.length > 1) {
      throw new Error(
        ambiguousIdMessage(idPrefix, matches),
      );
    }

    const t = matches[0];
    runPluginContentValidation(t, 'summary', content);
    // Only a real text change names a writer (or clears one): the same words keep their author.
    const refused = maskedTextMoved(t.id, 'summary', t.summary, content, source.expectedHash);
    if (refused) throw refused;
    content = maskTaskText(t.id, 'summary', content);
    if (t.summary !== content) {
      const sid = source.sessionId?.trim();
      if (sid) t.summary_session_id = sid;
      else delete t.summary_session_id;
    }
    t.summary = content;
    t.updated_at = new Date().toISOString();

    await writeStore(store);
    return t;
  });

  const syncResult = await autoPushIfConfigured(task);
  if (!syncResult.success) {
    throw new TaskSyncError(task.source, syncResult.error);
  }
  bus.emit(EventNames.TASK_UPDATED, { task, fields: ['summary'] }, ['web-ui'], { source: 'internal' });
  // Written by someone, not by a session's turn end: found at once.
  if (!source.sessionId) requeueTaskSearch(task.id);
  return { task };
}

/**
 * Get a single task by partial ID match.
 */
/**
 * Batch lookup by exact ids, predicate pushed into SQL. For periodic callers
 * (health monitor) that only need the tasks referenced by their active session
 * set — avoids materializing the whole store per tick.
 */
export async function listTasksByIds(ids: string[]): Promise<Task[]> {
  if (ids.length === 0) return [];
  await ensureInit();
  // Off the cached snapshot, one shallow copy a task, as getTask: a `SELECT *` here decoded every
  // asked row's whole text and JSON again, about 2 MB a call, 180 MB in a few minutes on the Mac
  // (2026-12-06, the server's sqlite caller note: 81 calls, the largest reader after a boot).
  if (STORE_CACHE_ENABLED) {
    const index = await taskIndex();
    const out: Task[] = [];
    for (const id of new Set(ids)) {
      const task = index.get(id);
      if (task) out.push(cloneTask(task));
    }
    return handed(out);
  }
  const db = getDb()!;
  const out: Task[] = [];
  // SQLite parameter limit is 999; chunk defensively.
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM tasks WHERE id IN (${placeholders})`).all(...chunk) as Record<string, any>[];
    for (const row of rows) out.push(rowToTask(row));
  }
  return out;
}

/**
 * A synchronous lookup over the cached snapshot, for the focus-scope rule
 * (focus-spaces/scope.ts): read-only, never hand its rows to a caller.
 */
export async function scopeTaskLookup(): Promise<(id: string) => Pick<Task, 'id' | 'project' | 'parent_task_id'> | undefined> {
  await ensureInit();
  const index = await taskIndex();
  return (id) => index.get(id);
}

/**
 * The task an id (or an unambiguous prefix) names: a shallow clone (cloneTask), its own fields the
 * caller's, its nested arrays and objects the cache's frozen ones. Throws when none or several match.
 */
export async function getTask(idPrefix: string): Promise<Task> {
  // An exact id is the common case (every route and hook passes a full id) and
  // costs one map lookup; only a real prefix scans the snapshot.
  const exact = (await taskIndex()).get(idPrefix);
  if (exact) return meterSlot[HAND_OUT_METER] ? handed([cloneTask(exact)])[0]! : cloneTask(exact);
  const store = await readStoreView();
  const matches = matchIdRef(store.tasks, idPrefix);

  if (matches.length === 0) {
    throw new Error(missingIdMessage(idPrefix));
  }
  if (matches.length > 1) {
    throw new Error(
      ambiguousIdMessage(idPrefix, matches),
    );
  }

  return cloneTask(matches[0]);
}

/**
 * Error thrown when a task's source conflicts with the target project's claim —
 * e.g. adding an ms-todo task to a project another plugin owns. Same shape as
 * the retired category-level conflict error so the 409 payload is unchanged.
 */
export class ProjectSourceConflictError extends Error {
  public readonly status = 409;
  public readonly code = 'conflict';
  public readonly project: string;
  public readonly intendedSource: TaskSource;
  public readonly existingSource: TaskSource;
  constructor(message: string, project: string, intendedSource: TaskSource, existingSource: TaskSource) {
    super(message);
    this.name = 'ProjectSourceConflictError';
    this.project = project;
    this.intendedSource = intendedSource;
    this.existingSource = existingSource;
  }
}

/**
 * Validate that a task's source is consistent with the target project's claim.
 *
 * Rules, in priority order:
 *  1. The Inbox (inbox-project.ts; '' too) is structurally local-only — its row is local and
 *     no provider can claim it. This replaces the old config-level local
 *     reservation entirely (an unclaimable bucket is now a property of the model,
 *     not a config field the user has to maintain).
 *  2. A `plugins.<id>.project` reservation is a HARD block for any other source.
 *  3. The registry row's `source` is the claim of record — a mismatch is a SOFT
 *     conflict, i.e. updateTask migrates the task onto the project's source.
 *
 * Note it does NOT scan tasks: with a NOCASE registry the row is authoritative,
 * and pull-created drift (sync bypasses validation) must not block new creates.
 */
export type ProjectValidationReason = 'inbox_local_only' | 'config_plugin' | 'registry';

export function validateProjectSource(
  project: string,
  intendedSource: TaskSource,
  config: unknown,
  storeProjects?: Record<string, { source: TaskSource }>,
): { ok: true } | { ok: false; error: string; existingSource: TaskSource; reason: ProjectValidationReason } {
  const name = (project ?? '').trim();
  const cfg = config as Record<string, unknown>;

  if (isInboxProject(name)) {
    if (intendedSource !== 'local') {
      return {
        ok: false,
        error: `Inbox cannot be claimed by ${intendedSource} — provider-synced tasks need a project. Pass a project name.`,
        existingSource: 'local',
        reason: 'inbox_local_only',
      };
    }
    return { ok: true };
  }

  const lower = name.toLowerCase();

  // Plugin config reservation — a hard block (user-explicit constraint).
  const plugins = (cfg?.plugins ?? {}) as Record<string, Record<string, unknown>>;
  for (const [pluginId, pluginCfg] of Object.entries(plugins)) {
    if (pluginId === intendedSource) continue;
    const reserved = pluginCfg?.project as string | undefined;
    if (reserved && lower === reserved.toLowerCase()) {
      return {
        ok: false,
        error: `Project "${name}" is reserved for ${pluginId} sync (plugins.${pluginId}.project). Only ${pluginId} tasks can use this project.`,
        existingSource: pluginId,
        reason: 'config_plugin',
      };
    }
  }

  // Registry claim — soft (migratable) conflict.
  if (storeProjects) {
    const key = Object.keys(storeProjects).find((k) => k.toLowerCase() === lower);
    if (key && storeProjects[key].source !== intendedSource) {
      return {
        ok: false,
        error: `Project "${name}" is claimed by ${storeProjects[key].source}. Cannot add a ${intendedSource} task to it.`,
        existingSource: storeProjects[key].source,
        reason: 'registry',
      };
    }
  }

  return { ok: true };
}

/**
 * Error thrown when attempting to delete a task that has active sessions.
 */
export class ActiveSessionError extends Error {
  public readonly status = 409;
  public readonly code = 'conflict';
  public readonly activeSessionIds: string[];
  constructor(taskId: string, activeSessionIds: string[]) {
    super(
      `Cannot delete task "${taskId}": has ${activeSessionIds.length} active session(s): ${activeSessionIds.join(', ')}`,
    );
    this.name = 'ActiveSessionError';
    this.activeSessionIds = activeSessionIds;
  }
}

/**
 * Error thrown when a dependency mutation names an unusable target: the task
 * itself, or an id no task carries. Distinct from a plain Error so a caller can
 * treat it as "the edit is rejected, retrying changes nothing" without also
 * swallowing lock timeouts and disk failures under the same catch.
 */
export class DependencyValidationError extends Error {
  /** The caller's input is wrong: the web error handler answers 400, never a 500 route card. */
  public readonly status = 400;
  public readonly code = 'bad_request';
  public readonly taskId: string;
  public readonly depId: string;
  constructor(message: string, taskId: string, depId: string) {
    super(message);
    this.name = 'DependencyValidationError';
    this.taskId = taskId;
    this.depId = depId;
  }
}

/**
 * Error thrown when a dependency mutation would create a circular dependency chain.
 */
export class CircularDependencyError extends Error {
  public readonly status = 409;
  public readonly code = 'conflict';
  public readonly taskId: string;
  public readonly depId: string;
  constructor(taskId: string, depId: string, taskTitle?: string, depTitle?: string) {
    // Titles when the store has them: the person reads this in a toast (2026-11-04 review).
    super(taskTitle && depTitle
      ? `Circular dependency detected: "${depTitle}" already depends on "${taskTitle}", directly or through other tasks, so "${taskTitle}" cannot depend on it. Remove that dependency first.`
      : `Circular dependency detected: adding dependency on "${depId}" from task "${taskId}" creates a cycle.`);
    this.name = 'CircularDependencyError';
    this.taskId = taskId;
    this.depId = depId;
  }
}

function slotSessionIds(task: Task): string[] {
  // The slots mirror one session now (one-session-per-task.ts): name it once.
  return [...new Set([task.session_id, task.plan_session_id, task.exec_session_id].filter(Boolean) as string[])];
}

/**
 * The linked session ids that provably cannot be running, so a delete need not
 * wait on them: the record is missing, archived, stopped or error. A task keeps
 * its primary session_id after the session ends (the durable link to its
 * conversation), so the delete guard asks the session store instead of treating
 * every linked id as active.
 *
 * An unreadable session store proves nothing, so the answer is the empty set and
 * every linked id keeps blocking (fail closed): a delete that cannot tell whether
 * a CLI is still working in the task must not remove the task from under it.
 * ?force=true stays the way out, since it stops the sessions first.
 *
 * Callers read this BEFORE the task write lock: session-tracker has its own store
 * and the two locks must never nest. An id that reaches a slot after this read is
 * not in the set, so it blocks.
 */
async function sessionIdsProvenStopped(ids: string[]): Promise<Set<string>> {
  const stopped = new Set<string>();
  if (ids.length === 0) return stopped;
  try {
    const { getSessionByClaudeId } = await import('./session-tracker.js');
    for (const id of new Set(ids)) {
      const record = await getSessionByClaudeId(id);
      if (!record || endedForDelete(record)) stopped.add(id);
    }
  } catch (err) {
    log.task.warn('delete guard: session store unreadable, linked sessions count as active', {
      sessionIds: ids,
      error: err instanceof Error ? err.message : String(err),
    });
    return new Set();
  }
  return stopped;
}

/**
 * Delete a task by partial ID match.
 * Throws ActiveSessionError if a linked session may still be running (see
 * sessionIdsProvenStopped: a stopped, errored or archived session does not block).
 * Fire-and-forget deletes from MS To-Do / external plugins if applicable.
 *
 * On a follower the sessions are the ones it knows of (leader/delete-check.ts): the same rule, the same refusal.
 * `ended`: sessions known to have ended though a record here may not say so yet: stopped a moment ago by the caller
 * (?force=true), or named by the companion that made this delete; answered back for the leader to be told.
 * `byLeader`: the leader deleted it already, and this is its copy.
 */
export async function deleteTask(idPrefix: string, o: { ended?: readonly string[]; byLeader?: true } = {}): Promise<{ task: Task; ended?: string[] }> {
  const here = await getTask(idPrefix).catch(() => null); // the locked read below reports it
  const stoppedIds = await sessionIdsProvenStopped(here ? slotSessionIds(here) : []);
  const known = here && !o.byLeader && isFollower() ? await sessionsForDelete(here.id) : { running: [], ended: [] };
  const ended = [...new Set([...o.ended ?? [], ...known.ended])];
  const result = await withWriteLock(async () => {
  const store = await readStore();
  const matches = matchIdRef(store.tasks, idPrefix);

  if (matches.length === 0) {
    throw new Error(missingIdMessage(idPrefix));
  }
  if (matches.length > 1) {
    throw new Error(
      ambiguousIdMessage(idPrefix, matches),
    );
  }

  const task = matches[0];

  // Block deletion while a linked session may still be running
  const activeIds = [...new Set([...slotSessionIds(task).filter((id) => !stoppedIds.has(id)), ...known.running])].filter((id) => !ended.includes(id));
  if (activeIds.length > 0) {
    throw new ActiveSessionError(task.id, activeIds);
  }

  // Does another LIVE task hold any of this task's remote ids? Computed BEFORE
  // the row is removed, because the answer decides whether the remote twin and
  // the ledger row belong to us at all. A shared id ⇒ local-only delete.
  const shared = await findSharedRemoteIdClaimants(task);

  // Remove from store. The task's folder (if any) stays — folders are never
  // auto-pruned; an emptied folder persists until explicitly deleted.
  store.tasks = store.tasks.filter((t) => t.id !== task.id);
  await writeStore(store);

  // Ledger the remote id as deleted BEFORE attempting the remote delete: even
  // if the network call fails, no pull may ever re-import this id. The sync
  // tick retries unconfirmed deletes until the provider acknowledges.
  recordDeletedRemoteIds([task], new Set(shared.map((s) => s.remoteId)));

  if (shared.length > 0) {
    // Local-only delete: the remote item is the OTHER task's twin. Deleting it
    // (or tombstoning the id) would damage a task the user is keeping.
    log.task.warn('local-only delete: remote id is held by another live task', {
      taskId: task.id, source: task.source,
      sharedWith: shared.map((s) => `${s.taskId}:${s.remoteId.slice(-12)}`),
    });
  } else {
    // Fire-and-forget: delete from remote provider via plugin
    deleteRemoteCopy(task).catch((err) => {
      log.task.warn('failed to delete task from remote', {
        taskId: task.id,
        source: task.source,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return { task };
  });

  // Clear session-side task links so no session is left pointing at a task id
  // that no longer exists (dangling task_id = session invisible on any task —
  // 275 sessions were orphaned this way before 2026-08-20). Outside the task
  // write lock: session-tracker takes its own lock and the two must never
  // nest. Best-effort: a failure here must not undo the delete itself.
  await dropTestRunSessionRecords([result.task]);
  await removeDeletedTaskFolders([result.task.id]);
  try {
    const { unlinkSessionsFromTasks } = await import('./session-tracker.js');
    await unlinkSessionsFromTasks([result.task.id]);
  } catch (err) {
    log.task.warn('failed to clear session links for deleted task', {
      taskId: result.task.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  return ended.length ? { ...result, ended } : result;
}

/**
 * A deleted task's memory folder (sessions/memory-folder.ts: what a cap moved out of its prompt,
 * its own notes) goes with it; nothing reads a folder whose task is gone. Every delete path calls
 * this (deleteTask, deleteTasksByIds, which the test-run sweep uses, deleteTasksBulk). Best-effort.
 */
async function removeDeletedTaskFolders(ids: readonly string[]): Promise<void> {
  if (!ids.length) return;
  const { removeMemoryFolder } = await import('./sessions/memory-folder.js');
  for (const id of ids) await removeMemoryFolder(id);
}

/**
 * A deleted test task (test-run.ts) takes its session records with it: nobody will open them,
 * and unlinked they sat in the session lists with no task (2026-10-27: an acceptance run's
 * cleanup left three). A real task's sessions are only unlinked, as before. Best-effort.
 */
async function dropTestRunSessionRecords(deleted: readonly Task[]): Promise<void> {
  const tests = deleted.filter(isTestRunTask);
  if (!tests.length) return;
  try {
    const { getSessionsForTask, getSessionByClaudeId, deleteSessionRecords } = await import('./session-tracker.js');
    const ids = new Set<string>();
    for (const task of tests) {
      const born = Date.parse(task.created_at);
      const linked = new Set([...slotSessionIds(task), ...(task.session_ids ?? [])]);
      for (const rec of await getSessionsForTask(task.id)) linked.add(rec.claudeSessionId);
      for (const sid of linked) {
        // Only the test run's own sessions: one started before the task (an existing session
        // a test linked to it) is someone's real work and is only unlinked.
        const rec = await getSessionByClaudeId(sid);
        const started = rec?.startedAt ? Date.parse(rec.startedAt) : Number.NaN;
        if (rec && Number.isFinite(started) && !(started < born)) ids.add(sid);
      }
    }
    const removed = await deleteSessionRecords(ids, 'test-run-task-deleted');
    log.task.info('test-run task sessions removed', { taskIds: tests.map((t) => t.id), removed });
  } catch (err) {
    log.task.warn('failed to remove test-run task sessions', {
      taskIds: tests.map((t) => t.id),
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface BatchDeleteResult {
  deleted: Task[];
  failed: BatchTaskOutcome[];
}

/**
 * Delete MANY tasks in ONE store write (multi-select "Delete"). Same reasoning as
 * setPhaseBulk: a loop over deleteTask() would take the write lock and rewrite the
 * whole store per task.
 *
 * Per-task active-session guard is enforced individually and only skips that task
 * (reported in `failed`) — partial success, so one busy task doesn't void the rest.
 * `force` mirrors DELETE /api/tasks/:id?force=true: stop the task's sessions first,
 * then delete. Emptied groups are pruned once at the end.
 */
export async function deleteTasksByIds(
  idPrefixes: string[],
  opts?: { force?: boolean },
): Promise<BatchDeleteResult> {
  if (!idPrefixes.length) return { deleted: [], failed: [] };

  // Resolve first (read-only) so force-mode can stop sessions BEFORE taking the
  // write lock — completeTaskSessions/clearSessionSlot re-enter it.
  const resolved = await withWriteLock(async () => {
    const store = await readStore();
    const found: Task[] = [];
    const skipped: BatchTaskOutcome[] = [];
    for (const prefix of [...new Set(idPrefixes)]) {
      const matches = matchIdRef(store.tasks, prefix);
      if (matches.length === 0) {
        skipped.push({ id: prefix, ok: false, error: missingIdMessage(prefix) });
        continue;
      }
      if (matches.length > 1) {
        skipped.push({ id: prefix, ok: false, error: ambiguousIdMessage(prefix, matches) });
        continue;
      }
      found.push(matches[0]);
    }
    return { found, skipped };
  });

  const failed = [...resolved.skipped];
  const targets: Task[] = [];
  // Same rule as deleteTask: only a session that may still be running blocks.
  const stoppedIds = await sessionIdsProvenStopped(resolved.found.flatMap(slotSessionIds));
  for (const task of resolved.found) {
    const activeIds = slotSessionIds(task).filter((id) => !stoppedIds.has(id));
    if (activeIds.length === 0) { targets.push(task); continue; }
    if (!opts?.force) {
      failed.push({ id: task.id, title: task.title, ok: false, error: new ActiveSessionError(task.id, activeIds).message });
      continue;
    }
    // Force: stop the sessions and clear the slots, then the task is deletable.
    const { completeTaskSessions } = await import('./session-tracker.js');
    await completeTaskSessions(activeIds, { why: 'task_deleted' });
    for (const sid of activeIds) {
      try { await clearSessionSlot(task.id, sid); } catch { /* best-effort */ }
    }
    targets.push(task);
  }

  if (targets.length === 0) return { deleted: [], failed };

  const deleted = await withWriteLock(async () => {
    const store = await readStore();
    const targetIds = new Set(targets.map((t) => t.id));
    const removed = store.tasks.filter((t) => targetIds.has(t.id));
    store.tasks = store.tasks.filter((t) => !targetIds.has(t.id));
    // Folders are never auto-pruned — an emptied folder persists until deleted.
    await writeStore(store);
    return removed;
  });

  // Clear session-side task links (same reasoning as deleteTask; best-effort).
  if (deleted.length) {
    await dropTestRunSessionRecords(deleted);
    await removeDeletedTaskFolders(deleted.map((t) => t.id));
    try {
      const { unlinkSessionsFromTasks } = await import('./session-tracker.js');
      await unlinkSessionsFromTasks(deleted.map((t) => t.id));
    } catch (err) {
      log.task.warn('failed to clear session links for deleted tasks', {
        taskIds: deleted.map((t) => t.id),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Ledger first (same reasoning as deleteTask), then fire-and-forget remote
  // deletes — skipping any id another live task still owns (see
  // findSharedRemoteIdClaimants: tombstoning it would mark the SURVIVOR deleted
  // and delete the survivor's remote twin).
  for (const task of deleted) {
    const shared = await findSharedRemoteIdClaimants(task);
    recordDeletedRemoteIds([task], new Set(shared.map((s) => s.remoteId)));
    if (shared.length > 0) {
      log.task.warn('local-only delete: remote id is held by another live task', {
        taskId: task.id, source: task.source,
        sharedWith: shared.map((s) => `${s.taskId}:${s.remoteId.slice(-12)}`),
      });
      continue;
    }
    deleteRemoteCopy(task).catch((err) => {
      log.task.warn('failed to delete task from remote', {
        taskId: task.id,
        source: task.source,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return { deleted, failed };
}

/** The merges waiting and running (mergeTaskInto), and how many there are. */
let mergeQueue: Promise<unknown> = Promise.resolve();
let mergesInFlight = 0;
/** Tests only: how many merges are waiting or running. */
export function _mergesInFlightForTesting(): number {
  return mergesInFlight;
}

/**
 * A merge whose survivor or victim is not in the store when its turn comes: it
 * was deleted, or merged into another task, while the merge waited in the
 * queue, or never existed. Nothing was merged. mergeTasksInto lists it, and
 * the merge route answers 404 when nothing was merged, not 500 (r5 gate, L-29).
 */
export class MergeTaskMissingError extends Error {
  public readonly status = 404;
  public readonly code = 'not_found';
  public readonly role: 'survivor' | 'victim';
  public readonly taskId: string;
  constructor(role: 'survivor' | 'victim', taskId: string) {
    super(`mergeTaskInto: ${role} "${taskId}" not found`);
    this.name = 'MergeTaskMissingError';
    this.role = role;
    this.taskId = taskId;
  }
}

/** Whether the task row is in the DB now: a committed, synchronous read. */
function taskRowExists(id: string): boolean {
  return getDb()!.prepare('SELECT 1 FROM tasks WHERE id = ?').pluck().get(id) !== undefined;
}

/**
 * A merge refused because the survivor or the victim is incoming-item area work (or its scope
 * could not be read). The area registry and its ledger keep the victim's exact id for good, and
 * a merge moves sessions, children and history, which is no area migration: such a merge is
 * refused before anything is written, within one area too.
 */
export class AreaMergeRefusedError extends Error {
  public readonly code = 'area_merge_refused';
  public readonly status = 409;
  public readonly role: 'survivor' | 'victim';
  public readonly taskId: string;
  /**
   * Set by mergeTasksInto when the refusal came after earlier victims of the batch were already
   * merged (a task classified into an area meanwhile): what really happened, never rolled back.
   * `notAttempted` are the victims after the refused one.
   */
  public readonly partial?: MergeAreaPartial;
  constructor(role: 'survivor' | 'victim', taskId: string, partial?: MergeAreaPartial) {
    super(partial && partial.mergedIds.length > 0
      ? `mergeTaskInto: ${role} "${taskId}" is incoming-item area work, or its area could not be read. `
        + `${partial.mergedIds.length} earlier ${partial.mergedIds.length === 1 ? 'victim was' : 'victims were'} already merged; this one and the rest were not.`
      : `mergeTaskInto: ${role} "${taskId}" is incoming-item area work, or its area could not be read. Nothing was merged.`);
    this.name = 'AreaMergeRefusedError';
    this.role = role;
    this.taskId = taskId;
    if (partial) this.partial = partial;
  }
}

export interface MergeAreaPartial {
  mergedIds: string[];
  sessionsRelinked: number;
  notMerged: Array<{ id: string; reason: 'survivor_gone' | 'victim_gone' }>;
  notAttempted: string[];
}

/**
 * Before any write: both tasks must read as ordinary work by the full area rule (router/context-
 * sharing.ts: marker, registry, router assignment, every session profile; a failed read refuses).
 * A task missing here keeps MergeTaskMissingError. Runs outside the task write lock: the rule
 * reads tasks through getTask.
 */
async function refuseAreaMerge(survivorId: string, victimId: string): Promise<void> {
  const { mayShareTaskContext } = await import('./router/context-sharing.js');
  for (const [role, id] of [['survivor', survivorId], ['victim', victimId]] as const) {
    if (!taskRowExists(id)) throw new MergeTaskMissingError(role, id);
    if (await mayShareTaskContext(id, undefined)) continue;
    // Deleted meanwhile reads as a refusal there: it is still a missing task.
    if (!taskRowExists(id)) throw new MergeTaskMissingError(role, id);
    throw new AreaMergeRefusedError(role, id);
  }
}

/**
 * Merge one task into another, then delete the victim. Session links are the
 * point: `session_ids` are unioned, empty session slots are filled from the
 * victim, and every sessions.task_id row pointing at the victim is re-pointed
 * at the survivor BEFORE the victim row disappears. Dedup cleanups that simply
 * deleted "the extra copy" destroyed whichever links that copy held (the
 * 2026-08 orphaned-sessions incident) — this is the sanctioned replacement.
 *
 * The victim's remote id is ledgered as deleted (via the normal delete path's
 * recordDeletedRemoteIds), so the surviving remote twin can never re-import.
 * Content fields are NOT merged — the survivor's content wins; callers choose
 * the survivor accordingly.
 *
 * Merges run one at a time, in call order. A merge moves the victim's sessions
 * in slices after its task commit, and a merge meanwhile that took the survivor
 * away (A into B while B goes into C) would find B gone and clear those links,
 * where they must follow B to C. A merge whose survivor or victim is gone when
 * its turn comes throws MergeTaskMissingError and changes nothing.
 */
export async function mergeTaskInto(
  survivorId: string,
  victimId: string,
): Promise<MergeTaskResult> {
  return enqueueMerge(() => mergeTaskIntoNow(survivorId, victimId));
}

/** Run `fn` as the next turn of the merge queue. */
function enqueueMerge<T>(fn: () => Promise<T>): Promise<T> {
  mergesInFlight++;
  const run = mergeQueue.then(fn);
  const settled = () => { mergesInFlight--; };
  mergeQueue = run.then(settled, settled);
  return run;
}

/**
 * What a merge of several victims did (mergeTasksInto). `survivor` is the
 * survivor as stored at the end of the merge, null when it is gone: deleted
 * meanwhile, since no other merge runs inside one. `notMerged` lists victims
 * not merged: the victim was gone when its turn came, or the survivor was.
 */
export interface MergeTasksResult {
  survivor: Task | null;
  mergedIds: string[];
  notMerged: Array<{ id: string; reason: 'survivor_gone' | 'victim_gone' }>;
  sessionsRelinked: number;
}

/**
 * Merge several victims into one survivor in ONE turn of the merge queue, in
 * order. Another merge queued meanwhile, one that takes the survivor away (B
 * into C), waits for all of them: between two victims it would leave the rest
 * with no survivor, and the answer would call a merge a delete (r6 review). A
 * survivor or victim gone (deleted, or merged into another task, before its
 * turn) is listed in `notMerged`, not thrown; any other error is thrown.
 */
export async function mergeTasksInto(
  survivorId: string,
  victimIds: readonly string[],
): Promise<MergeTasksResult> {
  return enqueueMerge(() => mergeTasksIntoNow(survivorId, victimIds));
}

async function mergeTasksIntoNow(survivorId: string, victimIds: readonly string[]): Promise<MergeTasksResult> {
  const mergedIds: string[] = [];
  const notMerged: MergeTasksResult['notMerged'] = [];
  let sessionsRelinked = 0;
  let survivorGone = false;
  // An area task anywhere in the batch refuses the whole batch before its first merge; a
  // missing task is still listed below as not merged.
  await ensureInit();
  for (const victimId of victimIds) {
    if (victimId === survivorId) continue;
    try {
      await refuseAreaMerge(survivorId, victimId);
    } catch (err) {
      if (!(err instanceof MergeTaskMissingError)) throw err;
    }
  }
  for (const [index, victimId] of victimIds.entries()) {
    if (survivorGone) {
      notMerged.push({ id: victimId, reason: 'survivor_gone' });
      continue;
    }
    try {
      const one = await mergeTaskIntoNow(survivorId, victimId);
      mergedIds.push(victimId);
      sessionsRelinked += one.sessionsRelinked;
      if (one.survivorDeleted) survivorGone = true;
    } catch (err) {
      // Classified into an area after the check above: the batch stops here, and the refusal
      // says what was already merged (kept, never rolled back) and what was not tried.
      if (err instanceof AreaMergeRefusedError) {
        throw new AreaMergeRefusedError(err.role, err.taskId, {
          mergedIds: [...mergedIds], sessionsRelinked, notMerged: [...notMerged], notAttempted: victimIds.slice(index + 1),
        });
      }
      if (!(err instanceof MergeTaskMissingError)) throw err;
      if (err.role === 'survivor') survivorGone = true;
      notMerged.push({ id: victimId, reason: err.role === 'survivor' ? 'survivor_gone' : 'victim_gone' });
    }
  }
  let survivor: Task | null = null;
  if (!survivorGone) {
    try {
      survivor = await getTask(survivorId);
    } catch (err) {
      if (!(err instanceof Error) || !err.message.includes('No task found matching')) throw err;
    }
  }
  return { survivor, mergedIds, notMerged, sessionsRelinked };
}

/**
 * What a merge did. `survivorDeleted`: the survivor was deleted while the
 * victim's sessions moved (by someone else). The victim is gone all the same,
 * and the sessions not moved yet were left with no task, so none points at a
 * deleted task.
 */
export interface MergeTaskResult {
  survivor: Task;
  sessionsRelinked: number;
  survivorDeleted: boolean;
}

async function mergeTaskIntoNow(
  survivorId: string,
  victimId: string,
): Promise<MergeTaskResult> {
  if (survivorId === victimId) throw new Error('mergeTaskInto: survivor and victim are the same task');
  await ensureInit();
  await refuseAreaMerge(survivorId, victimId);

  let detachedVictimSessions: string[] = [];
  let inheritedLegacySessions: string[] = [];
  const merged = await withWriteLock(async () => {
    const store = await readStore();
    const survivor = store.tasks.find((t) => t.id === survivorId);
    const victim = store.tasks.find((t) => t.id === victimId);
    if (!survivor) throw new MergeTaskMissingError('survivor', survivorId);
    if (!victim) throw new MergeTaskMissingError('victim', victimId);
    // Marked between the check above and this lock: nothing is written.
    if (areaMarked(survivor)) throw new AreaMergeRefusedError('survivor', survivorId);
    if (areaMarked(victim)) throw new AreaMergeRefusedError('victim', victimId);

    // One session per task (sessions/one-session-per-task.ts): the survivor keeps
    // its own session; the victim's follows only when the survivor has none. A
    // victim session that cannot follow is detached and listed as history.
    const owned = (taskId: string) => taskSessionIdsSync(taskId);
    // A slot naming a session another task now owns is history, not the
    // survivor's conversation (a slot with no row at all still counts).
    const ownedByOther = (sid: string): boolean => {
      const row = getSessionDb()?.prepare('SELECT task_id FROM sessions WHERE claude_session_id = ?').get(sid) as { task_id?: string | null } | undefined;
      return !!row && row.task_id !== survivorId;
    };
    const survivorSid: string | undefined = owned(survivorId)[0]
      ?? (survivor.session_id && !ownedByOther(survivor.session_id) ? survivor.session_id : undefined);
    const victimSids = owned(victimId);
    const follows = !survivorSid && victimSids.length > 0 ? victimSids[0] : undefined;
    const keep = survivorSid ?? follows;
    detachedVictimSessions = victimSids.filter((sid) => sid !== follows);
    const survivorOldSlots = [survivor.session_id, survivor.plan_session_id, survivor.exec_session_id, ...(survivor.session_ids ?? [])];
    // The one link rule (sessions/task-session-link.ts); with no session left, every field is cleared.
    if (keep) pointTaskAtSession(survivor, keep);
    else { survivor.session_id = undefined; survivor.session_ids = []; survivor.plan_session_id = undefined; survivor.exec_session_id = undefined; }
    const legacy = new Set([
      ...(survivor.legacy_session_ids ?? []), ...(victim.legacy_session_ids ?? []), ...detachedVictimSessions,
      ...[victim.session_id, victim.plan_session_id, victim.exec_session_id, ...(victim.session_ids ?? []),
        ...survivorOldSlots].filter((sid): sid is string => !!sid && sid !== keep),
    ]);
    // The victim's own history now lives on the survivor; its rows say so below.
    inheritedLegacySessions = victim.legacy_session_ids ?? [];
    if (legacy.size > 0) survivor.legacy_session_ids = [...legacy];
    // Keep the earliest birth time so the merged task's history stays honest.
    if (victim.created_at && (!survivor.created_at || victim.created_at < survivor.created_at)) {
      survivor.created_at = victim.created_at;
    }
    survivor.updated_at = new Date().toISOString();

    // Re-home the victim's children: what the victim kept, the move does not open (holdMoved).
    let before: ReadonlyMap<string, Task> | undefined;
    for (const t of store.tasks) {
      if (t.parent_task_id !== victimId) continue;
      const held = inheritedHold(t) ? holdMoved(t, before ??= rowMapOf(store.tasks), survivorId) : t.sync_hold;
      t.parent_task_id = survivorId;
      if (held !== t.sync_hold) t.sync_hold = held ?? undefined;
    }

    const victimSnapshot = structuredClone(victim);
    store.tasks = store.tasks.filter((t) => t.id !== victimId);
    await writeStore(store);
    return { survivor: structuredClone(survivor), victim: victimSnapshot };
  });

  // Ledger the victim's remote ids so its remote twin can't re-import as a
  // third copy — EXCEPT ids the survivor itself still holds (two local rows
  // can share one remote id; tombstoning it would queue the SURVIVOR's remote
  // twin for deletion). Unconfirmed: the sync tick's retry loop performs the
  // actual remote deletion.
  try {
    const survivorIds = new Set(remoteIdsFromExt(merged.survivor.source, merged.survivor.ext).ids);
    const { ids, remoteList } = remoteIdsFromExt(merged.victim.source, merged.victim.ext);
    for (const remoteId of ids) {
      if (survivorIds.has(remoteId)) continue;
      recordRemoteLink({
        source: merged.victim.source, remoteId, taskId: merged.victim.id, remoteList,
        state: 'deleted', reason: 'merged-duplicate',
      });
    }
  } catch (err) {
    log.task.warn('mergeTaskInto: failed to ledger victim remote ids', {
      survivorId, victimId, error: err instanceof Error ? err.message : String(err),
    });
  }

  // Re-point sessions OUTSIDE the task write lock (session-tracker has its own).
  // It moves them in slices and asks, inside each one, whether the survivor is
  // still here: a delete of it meanwhile must not strand the rest on it.
  let sessionsRelinked = 0;
  try {
    const { relinkSessionsToTask, updateSessionRecord } = await import('./session-tracker.js');
    for (const sid of detachedVictimSessions) {
      await updateSessionRecord(sid, { taskId: '', legacyTaskId: survivorId });
    }
    for (const sid of inheritedLegacySessions) {
      await updateSessionRecord(sid, { legacyTaskId: survivorId }).catch(() => { /* row gone */ });
    }
    sessionsRelinked = await relinkSessionsToTask(victimId, survivorId, {
      toTaskExists: () => taskRowExists(survivorId),
    });
  } catch (err) {
    log.task.warn('mergeTaskInto: failed to re-point session links', {
      survivorId, victimId, error: err instanceof Error ? err.message : String(err),
    });
  }

  // A survivor deleted while the sessions moved is gone: an update for it now
  // would come after its delete and put it back on every open board.
  let survivorDeleted = false;
  try { survivorDeleted = !taskRowExists(survivorId); } catch { /* keep the update */ }
  if (!survivorDeleted) bus.emit(EventNames.TASK_UPDATED, { task: merged.survivor }, ['web-ui'], { source: MERGE_EVENT_SOURCE });
  // The board removes a row by the event's id: without it every other open
  // window kept the merged task until a reload (r5 gate, L-27). `mergedInto`
  // lets a page open on the victim say where its work went and link there
  // (r6 gate, MED-1); a survivor deleted meanwhile is nowhere to go.
  const mergedInto: TaskMergedInto | undefined = survivorDeleted
    ? undefined
    : { id: merged.survivor.id, title: merged.survivor.title };
  bus.emit(EventNames.TASK_DELETED, { id: merged.victim.id, task: merged.victim, mergedInto }, ['web-ui'], { source: MERGE_EVENT_SOURCE });
  log.task.info('merged duplicate task into survivor', {
    survivorId, victimId, sessionsRelinked, survivorDeleted,
    sessionIds: merged.survivor.session_ids,
  });
  return { survivor: merged.survivor, sessionsRelinked, survivorDeleted };
}

// ─────────────────────────────────────────────────────────────────────────────
// Virtual task groups (local-only)
//
// A FOLDER (storage name: "group" — Task.group_id + store.task_groups) is a
// local sub-folder inside ONE project: tasks sharing a group_id render inside
// the folder, and folders can nest (parent_id → another folder in the same
// project, depth-capped). This is NOT a parent/subtask relationship — foldered
// tasks stay flat and fully independent (separate lifecycles, no inherited
// fields). The group_id lives on each task (round-trips via the SQLite payload
// blob); the folder record (label, project, parent_id, hidden) lives in
// store.task_groups. Nothing here is ever pushed to external sync backends.
//
// Invariants (schema v9, the group→folder cutover):
// - A folder belongs to exactly one project ('' = Inbox). Joining requires the
//   same project; moving a task to another project auto-clears its group_id
//   (a folder is the project's private structure — it doesn't follow the task).
// - Folders are NEVER auto-pruned. An EMPTY folder is valid (create first, drag
//   tasks in later; emptying one leaves it in place, like a real directory).
//   Only an explicit deleteFolder removes one — members fall back to the
//   project in place, child folders re-parent to the deleted folder's parent,
//   and no task is ever deleted.
// - Joining/leaving a folder never changes task.project, unless the caller asks
//   for `move` (a board drop into another project's folder): then the task
//   moves into the folder's project first, through updateTask.
// - moveFolderToProject is the inverse of that last rule and the only op that
//   changes a folder's project: the FOLDER moves, so its members (and its whole
//   descendant subtree) move with it and KEEP their group_id.
// ─────────────────────────────────────────────────────────────────────────────

/** Nesting ceiling: a parent chain longer than this is rejected on write. */
export const FOLDER_MAX_DEPTH = 5;

/**
 * The ONLY way to read a folder record by id. `store.task_groups[gid]` is a
 * plain-object index, so a caller-supplied id resolves through
 * Object.prototype: `task_groups['__proto__']` / `['constructor']` returned a
 * truthy non-record, which passed every `if (!rec) throw not found` existence
 * check and then let the op write fields onto Object.prototype — after which
 * `updates.project !== undefined` was true on EVERY later update and the
 * corruption persisted store-wide. An own-property check makes an id that isn't
 * a real key simply "not found", which is what the caller contract already
 * says. Never index task_groups with an untrusted id directly.
 */
function folderRecord(store: TaskStore, groupId: string): TaskGroupRecord | undefined {
  const groups = store.task_groups;
  if (!groups || typeof groupId !== 'string') return undefined;
  if (!Object.prototype.hasOwnProperty.call(groups, groupId)) return undefined;
  return groups[groupId];
}

/** Depth of a folder = 1 + number of ancestors. Broken/cyclic chains count as
 *  the walked length (the cycle guard rejects them separately on write). */
function folderDepth(store: TaskStore, groupId: string): number {
  let depth = 1;
  const seen = new Set<string>([groupId]);
  let cur = folderRecord(store, groupId)?.parent_id;
  while (cur && !seen.has(cur)) {
    depth += 1;
    seen.add(cur);
    cur = folderRecord(store, cur)?.parent_id;
  }
  return depth;
}

/** The project a folder belongs to. Falls back to deriving from the first live
 *  member for records that predate the v9 backfill (defensive only). */
function folderProject(store: TaskStore, groupId: string): string {
  const rec = folderRecord(store, groupId);
  if (rec?.project !== undefined) return projectOrInbox(rec.project);
  return projectOrInbox(store.tasks.find((t) => t.group_id === groupId)?.project);
}


/** Resolve a list of id-prefixes to full tasks, erroring on miss/ambiguity. */
function resolveTasksByPrefix(store: TaskStore, idPrefixes: string[]): Task[] {
  const resolved: Task[] = [];
  for (const prefix of idPrefixes) {
    const matches = matchIdRef(store.tasks, prefix);
    if (matches.length === 0) throw new Error(missingIdMessage(prefix));
    if (matches.length > 1) throw new Error(ambiguousIdMessage(prefix, matches));
    resolved.push(matches[0]);
  }
  return resolved;
}

export interface GroupResult {
  group_id: string;
  label: string;
  member_ids: string[];
}

/**
 * Create a new folder from ≥2 tasks (by id or prefix). All tasks must belong to
 * the SAME project — a folder is a project's private sub-structure. If any task
 * is already in a folder, its existing folder is merged in (all those members
 * are absorbed) — this is what lets a multi-select that mixes already-foldered
 * and loose tasks "add to the existing folder" rather than fragment it. The
 * label is set synchronously to the provided value, or a placeholder (the lead
 * task's title) the caller can refine asynchronously via summarizeGroupLabel +
 * renameGroup (see the fork handler / the task_group agent tool). Returns the
 * new folder id + member ids.
 *
 * `move` (a drop onto a card in another project): the FIRST task names the
 * folder's project, and every other task outside it moves there first, through
 * updateTask like any project move. Without it a cross-project mix is refused.
 */
export async function groupTasks(
  idPrefixes: string[],
  label?: string,
  opts: { move?: boolean; source?: string } = {},
): Promise<GroupResult> {
  if (opts.move) {
    const plan = resolveTasksByPrefix(await readStore(), [...new Set(idPrefixes)]);
    if (plan.length < 2) throw new Error('A group needs at least 2 tasks.');
    const home = plan[0].project ?? '';
    for (const t of plan.slice(1)) {
      if (sameProject(t.project, home)) continue;
      await updateTask(t.id, { project: home }, { source: opts.source ?? 'api', asyncPush: true });
    }
  }
  return withWriteLock(async () => {
    const store = await readStore();
    const seed = resolveTasksByPrefix(store, [...new Set(idPrefixes)]);
    if (seed.length < 2) throw new Error('A group needs at least 2 tasks.');
    const project = seed[0].project ?? '';
    const stray = seed.find((t) => !sameProject(t.project, project));
    if (stray) {
      throw new Error(
        `A folder belongs to one project: "${stray.title}" is in "${stray.project || 'Inbox'}", not "${project || 'Inbox'}". Move the task first or pick same-project tasks.`,
      );
    }

    // Absorb any pre-existing folders the seed tasks belong to (merge semantics).
    // Post-v9 those folders are same-project by invariant.
    const absorbedGroupIds = new Set(seed.map((t) => t.group_id).filter(Boolean) as string[]);
    const memberSet = new Set(seed.map((t) => t.id));
    for (const t of store.tasks) {
      if (t.group_id && absorbedGroupIds.has(t.group_id)) memberSet.add(t.id);
    }
    const members = store.tasks.filter((t) => memberSet.has(t.id));

    const groupId = `g_${generateId()}`;
    for (const t of members) t.group_id = groupId;
    // Drop absorbed folder records (their members now live under groupId).
    if (store.task_groups) {
      for (const old of absorbedGroupIds) delete store.task_groups[old];
    }
    const resolvedLabel = (label?.trim()) || members[0].title;
    store.task_groups = { ...(store.task_groups ?? {}), [groupId]: { label: resolvedLabel, project } };

    await writeStore(store);
    return { group_id: groupId, label: resolvedLabel, member_ids: members.map((t) => t.id) };
  });
}

/**
 * Put `newTaskId` beside `sourceId`: into the folder the source sits in, or,
 * when it sits in none, into a NEW folder holding both (labelled `label`).
 *
 * One write lock, and never a merge. groupTasks absorbs any folder a seed
 * already belongs to; reading the source's folder first and grouping after
 * lets a folder the user made in between be swallowed (label and nesting
 * lost), and two concurrent creates from one folderless caller each mint a
 * folder. Here the read and the write see the same store. A source membership
 * pointing at a folder that no longer exists (no record, no other member)
 * counts as no folder. Used by forks and by work filed from inside a task.
 *
 * `nest` (a subtask): the source's folder is joined only when everything in it
 * (its subfolders included) is the source or the source's own subtasks. A folder
 * shared with other work gets a SUBFOLDER named `label` instead, and the source
 * (with the subtasks it already had in that folder) moves into it beside the new
 * one, so the folder tree follows the subtask tree. At the depth cap the subtask
 * joins the folder as it is.
 */
export async function placeInFolderBeside(
  sourceId: string,
  newTaskId: string,
  label: string,
  opts: { nest?: boolean } = {},
): Promise<GroupResult & { created: boolean; parent_id?: string }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const source = store.tasks.find((t) => t.id === sourceId);
    const born = store.tasks.find((t) => t.id === newTaskId);
    if (!source) throw new Error(`No task found matching ID "${sourceId}"`);
    if (!born) throw new Error(`No task found matching ID "${newTaskId}"`);
    if (!sameProject(source.project, born.project)) {
      throw new Error(
        `A folder belongs to one project: "${born.title}" is in "${born.project || 'Inbox'}", not "${source.project || 'Inbox'}".`,
      );
    }
    let groupId = source.group_id;
    if (groupId && !folderRecord(store, groupId)
        && !store.tasks.some((t) => t.id !== source.id && t.group_id === groupId)) {
      groupId = undefined;
    }
    let created = false;
    let parentId: string | undefined;
    let resolvedLabel: string;
    // The folder made for the source's family stays its home whatever lands in
    // it later; one that holds only the family becomes its home now.
    const familyHome = Boolean(groupId && opts.nest && folderRecord(store, groupId)
      && (source.family_group_id === groupId || folderHoldsOnlyLineOf(store, groupId, source.id, born.id)));
    if (groupId && opts.nest && folderRecord(store, groupId) && !familyHome
        && folderDepth(store, groupId) < FOLDER_MAX_DEPTH) {
      parentId = groupId;
      groupId = `g_${generateId()}`;
      created = true;
      resolvedLabel = label.trim() || source.title;
      store.task_groups = {
        ...(store.task_groups ?? {}),
        [groupId]: { label: resolvedLabel, project: projectOrInbox(folderRecord(store, parentId)?.project ?? source.project), parent_id: parentId },
      };
      // The source's earlier subtasks filed flat beside it move in with it, so
      // the family stays together (the ones already in their own subfolder stay).
      const inLine = lineOf(store, source.id);
      for (const t of store.tasks) {
        if (t.group_id === parentId && (t.id === source.id || inLine(t))) t.group_id = groupId;
      }
      source.family_group_id = groupId;
    } else if (groupId) {
      resolvedLabel = folderRecord(store, groupId)?.label ?? source.title;
      if (!folderRecord(store, groupId)) {
        store.task_groups = { ...(store.task_groups ?? {}), [groupId]: { label: resolvedLabel, project: projectOrInbox(source.project) } };
      }
      if (familyHome) source.family_group_id = groupId;
    } else {
      groupId = `g_${generateId()}`;
      created = true;
      resolvedLabel = label.trim() || source.title;
      store.task_groups = { ...(store.task_groups ?? {}), [groupId]: { label: resolvedLabel, project: projectOrInbox(source.project) } };
      source.group_id = groupId;
      if (opts.nest) source.family_group_id = groupId;
    }
    born.group_id = groupId;
    await writeStore(store);
    const members = store.tasks.filter((t) => t.group_id === groupId).map((t) => t.id);
    return { group_id: groupId, label: resolvedLabel, member_ids: members, created, ...(parentId ? { parent_id: parentId } : {}) };
  });
}

/**
 * A test for "is `rootId` or one of its subtasks (any depth)". A parent link may
 * be a legacy id prefix, so a miss on the exact id falls back to a unique prefix
 * match; the walk is bounded and cycle-safe.
 */
function lineOf(store: TaskStore, rootId: string): (task: Task) => boolean {
  const byId = new Map(store.tasks.map((t) => [t.id, t]));
  const resolve = (ref: string): Task | undefined => {
    const exact = byId.get(ref);
    if (exact) return exact;
    const hits = matchIdRef(store.tasks, ref);
    return hits.length === 1 ? hits[0] : undefined;
  };
  return (task) => {
    const seen = new Set<string>();
    for (let cur: Task | undefined = task; cur && !seen.has(cur.id) && seen.size <= 32;) {
      if (cur.id === rootId) return true;
      seen.add(cur.id);
      cur = cur.parent_task_id ? resolve(cur.parent_task_id) : undefined;
    }
    return false;
  };
}

/**
 * True when every OPEN task filed directly in `groupId` is `rootId` or one of
 * its subtasks: the folder is that family's, as the board shows it. A finished
 * task is not anyone's work in progress (the board hides it), and work already in
 * a subfolder is filed apart, so neither makes the folder shared. Counting them
 * nested a leader once per subtask under a folder of finished tickets: three
 * folders of one name, the outer two showing nothing (2026-10-07).
 * `ignoreId` (the task being placed) never counts.
 */
function folderHoldsOnlyLineOf(store: TaskStore, groupId: string, rootId: string, ignoreId: string): boolean {
  const inLine = lineOf(store, rootId);
  return store.tasks.every((t) => t.group_id !== groupId || t.phase === 'COMPLETE' || t.id === ignoreId || inLine(t));
}

/**
 * Add tasks to an existing folder. Every task must be in the folder's project
 * (join never changes task.project — move the task first if you want it in).
 * No-op-safe: tasks already in the folder are skipped. Donor folders the tasks
 * came from are left in place even when emptied (folders are never auto-pruned).
 *
 * `move` (a drop into another project's folder): a task outside the folder's
 * project moves into it through updateTask (claims, migration, remote cleanup)
 * and joins the folder in that same write.
 */
export async function addToGroup(
  groupId: string,
  idPrefixes: string[],
  opts: { move?: boolean; source?: string } = {},
): Promise<GroupResult> {
  if (opts.move) {
    const plan = await readStore();
    if (!folderRecord(plan, groupId) && !plan.tasks.some((t) => t.group_id === groupId)) {
      throw new Error(`Group "${groupId}" not found.`);
    }
    const home = folderProject(plan, groupId);
    for (const t of resolveTasksByPrefix(plan, [...new Set(idPrefixes)])) {
      if (sameProject(t.project, home)) continue;
      await updateTask(t.id, { project: home }, { source: opts.source ?? 'api', asyncPush: true, joinGroupId: groupId });
    }
  }
  return withWriteLock(async () => {
    const store = await readStore();
    const existing = store.tasks.filter((t) => t.group_id === groupId);
    if (existing.length === 0 && !folderRecord(store, groupId)) {
      throw new Error(`Group "${groupId}" not found.`);
    }
    const project = folderProject(store, groupId);
    const toAdd = resolveTasksByPrefix(store, [...new Set(idPrefixes)]);
    const stray = toAdd.find((t) => !sameProject(t.project, project));
    if (stray) {
      throw new Error(
        `A folder belongs to one project: "${stray.title}" is in "${stray.project || 'Inbox'}", but this folder lives in "${project || 'Inbox'}". Move the task first.`,
      );
    }
    for (const t of toAdd) t.group_id = groupId;
    const members = store.tasks.filter((t) => t.group_id === groupId);
    const label = folderRecord(store, groupId)?.label ?? members[0]?.title ?? groupId;
    if (!folderRecord(store, groupId)) {
      store.task_groups = { ...(store.task_groups ?? {}), [groupId]: { label, project } };
    }
    await writeStore(store);
    return { group_id: groupId, label, member_ids: members.map((t) => t.id) };
  });
}

/**
 * One task for fileTasksIntoFolder / fileTasksIntoProject: the tags to add and the title to set, if any.
 * `expect_project` / `expect_title` make the write conditional on what the caller
 * planned from, so a task someone moved or renamed in the meantime is left alone.
 */
export interface TaskFilingItem {
  id: string;
  add_tags?: string[];
  title?: string;
  expect_project?: string;
  expect_title?: string;
  /** fileTasksIntoProject only: a task already in the project leaves its folder too. */
  top_level?: boolean;
  /** Tags to take off (a tag the task does not carry is ignored). Removals apply before
   *  additions, so one item can swap a tag for another. */
  remove_tags?: string[];
  /** Where the task is pinned: a board tier (focus | satellite | wait | a custom tier id;
   *  the retired backlog reads as wait) pins an open task there (one pinned elsewhere moves tier, keeping its place in
   *  the pinned order), `null` unpins it, and an omitted field leaves pins alone. A completed
   *  task is never pinned. */
  pin_tier?: string | null;
  /** The pin's place in the pinned order: the bottom or the top. A new pin goes to the
   *  bottom when this is omitted; an existing pin keeps its place unless this is given. */
  pin_at?: 'top' | 'bottom';
  /** Set the task's creation time (ISO 8601, not in the future): an imported task's
   *  `created_at` is the import, and a plugin that knows when the work really began may
   *  say so. Invalid values are ignored. */
  created_at?: string;
}
export type TaskFilingSkip = { id: string; reason: 'missing' | 'synced' | 'rejected' | 'changed' };

/**
 * File many tasks into a folder in ONE transaction: each task moves into the
 * folder's project when it is elsewhere, joins the folder, and takes the given
 * tags (added to the ones it has at write time) and title. Writes only the
 * changed rows, like updateTasksBulk: a caller filing hundreds of tasks through
 * updateTask would pay a whole-store read and write per task.
 *
 * The folder's project goes through the registry like any project write: a
 * renamed one follows its redirect (and the folder record with it), a deleted one
 * refuses, and a name with no row gets a local one.
 *
 * Only LOCAL tasks change beyond joining the folder. Moving, retagging or renaming
 * a synced task has to reach the other service, which is updateTask's job, so such
 * a task is filed only when it already sits in the folder's project. A skipped task
 * is reported with why. The caller emits the task and folder events.
 */
export async function fileTasksIntoFolder(
  groupId: string,
  items: TaskFilingItem[],
): Promise<{ group_id: string; label: string; project: string; filed: Task[]; skipped: TaskFilingSkip[] }> {
  await ensureInit();
  let createdProject: { name: string; source: TaskSource } | undefined;
  const result = await withWriteLock(async () => {
    let filing: { filed: Task[]; skipped: TaskFilingSkip[] } = { filed: [], skipped: [] };
    let label = '';
    let project = '';
    // The folder record itself changed (it followed a project redirect).
    let createdGroup = false;
    dbTransaction((handle) => {
      const folder = handle.prepare('SELECT label, project FROM task_groups WHERE id = ?').get(groupId) as
        { label: string; project: string | null } | undefined;
      if (!folder) throw new Error(`Group "${groupId}" not found.`);
      label = folder.label;
      project = folder.project ?? '';
      if (project) {
        const row = ensureProjectRowLocked(project, 'local', 'fileTasksIntoFolder');
        if (row.blocked) throw new Error(`Project "${project}" was deleted; file into a folder of a live project.`);
        if (row.created) createdProject = { name: row.name, source: row.source };
        if (row.name !== project) {
          handle.prepare('UPDATE task_groups SET project = ? WHERE id = ?').run(row.name, groupId);
          project = row.name;
          createdGroup = true;
        }
      }
      filing = fileTasksLocked(handle, items, { project, groupId });
    });
    // Rows are patched in place.
    // The folder or project registry rows it wrote: the cached registry is read again with them.
    patchStoreCacheRows(filing.filed.map((t) => t.id), { registry: createdGroup || createdProject !== undefined });
    return { group_id: groupId, label, project, ...filing };
  });
  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);
  return result;
}

/**
 * fileTasksIntoFolder's twin for a project with no folder: each task moves into
 * the project when it is elsewhere and lands at its top level (its old folder
 * belongs to the old project, so it stays behind), and takes the given tags and
 * title. A task already in the project keeps whatever folder it sits in there
 * (it is filed already, and the folder is the user's call) unless its item asks
 * for `top_level`. Same registry rules
 * (redirect followed, deleted project refused, unknown name minted local), same
 * synced-task rule, same skips. The caller emits the task events.
 */
export async function fileTasksIntoProject(
  projectName: string,
  items: TaskFilingItem[],
): Promise<{ project: string; filed: Task[]; skipped: TaskFilingSkip[] }> {
  await ensureInit();
  const asked = (projectName ?? '').trim();
  if (!asked) throw new Error('Project name cannot be empty.');
  let createdProject: { name: string; source: TaskSource } | undefined;
  const result = await withWriteLock(async () => {
    let filing: { filed: Task[]; skipped: TaskFilingSkip[] } = { filed: [], skipped: [] };
    let project = asked;
    dbTransaction((handle) => {
      const row = ensureProjectRowLocked(asked, 'local', 'fileTasksIntoProject');
      if (row.blocked) throw new Error(`Project "${asked}" was deleted; file into a live project.`);
      if (row.created) createdProject = { name: row.name, source: row.source };
      project = row.name;
      filing = fileTasksLocked(handle, items, { project });
    });
    patchStoreCacheRows(filing.filed.map((t) => t.id), { registry: createdProject !== undefined });
    return { project, ...filing };
  });
  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);
  return result;
}

/** The row writes both filing calls share, inside their open transaction. With a
 *  `groupId` every task joins that folder; without one, a task keeps its folder
 *  unless it changes project (prepareRawUpdate then drops it) or asks for the top level. */
/**
 * A write's statements by their SQL, each prepared once (a loop over rows whose columns are mostly
 * the same). Each prepare of a task row write compiles the change log's triggers into it: prepared
 * for each of 8,853 rows, they cost a write of every row about 500 ms of CPU (measured 2026-12-16).
 */
function statementsOn(handle: Parameters<Parameters<typeof dbTransaction>[0]>[0]): (sql: string) => ReturnType<typeof handle.prepare> {
  const prepared = new Map<string, ReturnType<typeof handle.prepare>>();
  return (sql) => {
    let stmt = prepared.get(sql);
    if (!stmt) { stmt = handle.prepare(sql); prepared.set(sql, stmt); }
    return stmt;
  };
}

function fileTasksLocked(
  handle: Parameters<Parameters<typeof dbTransaction>[0]>[0],
  items: TaskFilingItem[],
  place: { project: string; groupId?: string },
): { filed: Task[]; skipped: TaskFilingSkip[] } {
  const filed: Task[] = [];
  const skipped: TaskFilingSkip[] = [];
  const sel = handle.prepare('SELECT * FROM tasks WHERE id = ?');
  const statement = statementsOn(handle);
  const now = new Date().toISOString();
  const seen = new Set<string>();
  // Tiers are checked before any row is written: a tier that does not exist is the
  // caller's mistake, and the whole chunk refuses rather than pinning some of it.
  // A plugin built against an older Walnut may still file into 'backlog'; that is
  // the Parked tier now, not a mistake.
  const tiers = new Set(items.map((item) => item?.pin_tier).filter((tier): tier is string => typeof tier === 'string'));
  if (tiers.size) {
    const custom = new Set((handle.prepare('SELECT id FROM custom_tiers').all() as Array<{ id: string }>).map((row) => row.id));
    for (const tier of tiers) {
      if (tier !== 'satellite' && !BUILTIN_TIER_VALUES.includes(migrateFocusTier(tier)) && !custom.has(tier)) {
        throw new Error(`unknown pin tier "${tier}". Valid tiers: satellite, ${[...BUILTIN_TIER_VALUES, ...custom].join(', ')}`);
      }
    }
  }
  // New pins keep item order: at the bottom of the pinned order (togglePin's rule), or in a
  // block above every pin so far when asked for the top. The block is sized by the items
  // that ask (an item skipped leaves a gap, which the order does not mind), so the batch's
  // first item is its topmost.
  let nextPin: number | undefined;
  let topPin: number | undefined;
  const topAsked = items.filter((item) => typeof item?.pin_tier === 'string' && item.pin_at === 'top').length;
  const pinBounds = (): { n: number; max: number; min: number } => {
    const row = handle.prepare(
      "SELECT COUNT(*) AS n, MAX(COALESCE(CAST(json_extract(payload, '$.pin_order') AS INTEGER), 0)) AS mx, "
      + "MIN(COALESCE(CAST(json_extract(payload, '$.pin_order') AS INTEGER), 0)) AS mn FROM tasks WHERE pinned = 1",
    ).get() as { n: number; mx: number | null; mn: number | null };
    return { n: row.n, max: row.mx ?? 0, min: row.mn ?? 0 };
  };
  const takePinOrder = (at: 'top' | 'bottom'): number => {
    if (at === 'top') {
      if (topPin === undefined) { const b = pinBounds(); topPin = b.n > 0 ? b.min - topAsked : 0; }
      return topPin++;
    }
    if (nextPin === undefined) { const b = pinBounds(); nextPin = b.n > 0 ? b.max + 1 : 0; }
    return nextPin++;
  };
  const createdAtOf = (item: TaskFilingItem): string | undefined => {
    if (typeof item.created_at !== 'string') return undefined;
    const at = Date.parse(item.created_at);
    if (!Number.isFinite(at) || at > Date.now()) return undefined;
    return new Date(at).toISOString();
  };
  for (const item of items) {
    if (typeof item?.id !== 'string' || seen.has(item.id)) continue;
    seen.add(item.id);
    const row = sel.get(item.id) as Record<string, any> | undefined;
    if (!row) { skipped.push({ id: item.id, reason: 'missing' }); continue; }
    assertTaskHistoryRowReadable(row);
    const task = rowToTask(row);
    if (item.expect_project !== undefined && !sameProject(task.project, item.expect_project)) {
      skipped.push({ id: task.id, reason: 'changed' }); continue;
    }
    const moving = !sameProject(task.project, place.project);
    const unfiling = !place.groupId && item.top_level === true && !!task.group_id;
    // Tags in stored form (tag-model.ts), so a plain word names the label it is stored as.
    // A program run's marker is no tag a filing changes (types.ts PLUGIN_RUN_TAG).
    const removes = new Set(normalizeTags(item.remove_tags).filter((tag) => tag !== PLUGIN_RUN_TAG && (task.tags ?? []).includes(tag)));
    const adds = normalizeTags(item.add_tags).filter((tag) => tag !== PLUGIN_RUN_TAG && (removes.has(tag) || !(task.tags ?? []).includes(tag)));
    for (const tag of adds) removes.delete(tag);
    const asked = typeof item.title === 'string' ? item.title.trim() : '';
    const title = asked && asked !== task.title
      && (item.expect_title === undefined || item.expect_title === task.title) ? asked : '';
    const createdAt = createdAtOf(item);
    if (task.source !== 'local' && (moving || adds.length || removes.size || title || createdAt)) {
      skipped.push({ id: task.id, reason: 'synced' }); continue;
    }
    if (title && validatePluginContent(task, 'title', title)) { skipped.push({ id: task.id, reason: 'rejected' }); continue; }
    const patch: Partial<Task> = {};
    if (moving) patch.project = place.project;
    if (moving && task.sync_hold) {
      const row = handle.prepare('SELECT source FROM task_projects WHERE name = ? COLLATE NOCASE').get(place.project) as { source?: string } | undefined;
      const target = row?.source && row.source !== 'local' ? row.source as TaskSource : null;
      const followed = holdForProject(task.sync_hold, target);
      if (followed !== task.sync_hold) patch.sync_hold = followed ?? (null as unknown as undefined);
    }
    if (place.groupId && task.group_id !== place.groupId) patch.group_id = place.groupId;
    // null is the raw path's explicit-clear marker for a payload field.
    if (unfiling) patch.group_id = null as unknown as undefined;
    if (adds.length || removes.size) patch.tags = [...new Set([...(task.tags ?? []).filter((tag) => !removes.has(tag)), ...adds])];
    if (title) patch.title = maskTaskText(task.id, 'title', title);
    if (createdAt && createdAt !== task.created_at) patch.created_at = createdAt;
    // Pin state is the board's, not the task's content: a synced task may take it too.
    if (item.pin_tier === null && task.pinned) {
      patch.pinned = false;
      patch.pin_order = null as unknown as undefined;
      if (task.focus_tier) patch.focus_tier = null as unknown as undefined;
    } else if (item.pin_tier && task.phase !== 'COMPLETE') {
      if (!task.pinned) {
        patch.pinned = true;
        patch.pin_order = takePinOrder(item.pin_at === 'top' ? 'top' : 'bottom');
      } else if (item.pin_at === 'top' || item.pin_at === 'bottom') {
        patch.pin_order = takePinOrder(item.pin_at);
      }
      const tier = item.pin_tier === 'satellite' ? undefined : migrateFocusTier(item.pin_tier);
      if (tier && task.focus_tier !== tier) patch.focus_tier = tier;
      // Satellite is stored as no tier; a leftover one would read as its old tier.
      else if (!tier && task.focus_tier) patch.focus_tier = null as unknown as undefined;
    }
    const prepared = prepareRawUpdate(task, patch);
    if (!prepared) continue;
    // Per-field change times (task-field-times.ts), from the row as stored.
    const filedTimes = stampedFieldTimes(task, { ...task, ...prepared });
    if (filedTimes) prepared.field_at = filedTimes;
    if (dropsTurnEnd(task, prepared)) prepared.turn_end = null as never;
    prepared.updated_at = now;
    const patchRow = taskToRow(prepared);
    // group_id rides the payload column: rebuild it from the merged task so the
    // other payload fields survive (see updateTasksBulk).
    if ('payload' in patchRow) patchRow.payload = taskToRow({ ...task, ...prepared }).payload ?? null;
    const changes = rowChanges(row, patchRow);
    // history-write exempt: a filing patch sets only project, folder, sync hold and pin fields.
    if (changes) statement(`UPDATE tasks SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id: task.id });
    Object.assign(task, prepared);
    normalizeNullClears(task);
    filed.push(task);
  }
  return { filed, skipped };
}

/**
 * Remove tasks from their folder (clears group_id; the tasks fall back to the
 * project in place). Folders are never auto-pruned — emptying one leaves it in
 * place. `dissolved_group_ids` is kept in the return shape for API compat and
 * is always empty (explicit deleteFolder is the only way a folder dies).
 */
export async function removeFromGroup(idPrefixes: string[]): Promise<{ removed_ids: string[]; dissolved_group_ids: string[] }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const tasks = resolveTasksByPrefix(store, [...new Set(idPrefixes)]);
    const removedIds: string[] = [];
    for (const t of tasks) {
      if (t.group_id) {
        delete t.group_id;
        removedIds.push(t.id);
      }
    }
    await writeStore(store);
    return { removed_ids: removedIds, dissolved_group_ids: [] };
  });
}

/**
 * Create an EMPTY folder under a project (''= Inbox), optionally nested inside
 * a parent folder in the same project. This is the "project + → New folder"
 * entry point — no members required; drag tasks in later.
 */
export async function createFolder(
  label: string,
  project: string,
  parentId?: string,
): Promise<{ group_id: string; label: string; project: string; parent_id?: string }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const trimmed = label.trim();
    if (!trimmed) throw new Error('Folder name cannot be empty.');
    // '' is the Inbox (every folder, as every task, has a project).
    const proj = isInboxProject(project) ? inboxKeyOf(store.projects) : project.trim();
    if (parentId !== undefined) {
      const parent = folderRecord(store, parentId);
      if (!parent) throw new Error(`Parent folder "${parentId}" not found.`);
      if (!sameProject(folderProject(store, parentId), proj)) {
        throw new Error('A folder can only nest inside a folder of the same project.');
      }
      if (folderDepth(store, parentId) >= FOLDER_MAX_DEPTH) {
        throw new Error(`Folders can nest at most ${FOLDER_MAX_DEPTH} levels deep.`);
      }
    }
    const groupId = `g_${generateId()}`;
    store.task_groups = {
      ...(store.task_groups ?? {}),
      [groupId]: { label: trimmed, project: proj, ...(parentId ? { parent_id: parentId } : {}) },
    };
    await writeStore(store);
    return { group_id: groupId, label: trimmed, project: proj, ...(parentId ? { parent_id: parentId } : {}) };
  });
}

/**
 * Delete a folder. Consequence-free by design: member tasks fall back to the
 * project in place (group_id cleared), child folders re-parent to the deleted
 * folder's parent, and no task is ever deleted.
 */
export async function deleteFolder(
  groupId: string,
): Promise<{ group_id: string; released_task_ids: string[]; reparented_folder_ids: string[] }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const rec = folderRecord(store, groupId);
    const members = store.tasks.filter((t) => t.group_id === groupId);
    if (!rec && members.length === 0) throw new Error(`Group "${groupId}" not found.`);
    const released: string[] = [];
    for (const t of members) {
      delete t.group_id;
      released.push(t.id);
    }
    const reparented: string[] = [];
    if (store.task_groups) {
      for (const [gid, child] of Object.entries(store.task_groups)) {
        if (child.parent_id === groupId) {
          if (rec?.parent_id) child.parent_id = rec.parent_id;
          else delete child.parent_id;
          reparented.push(gid);
        }
      }
      delete store.task_groups[groupId];
      if (Object.keys(store.task_groups).length === 0) delete store.task_groups;
    }
    await writeStore(store);
    return { group_id: groupId, released_task_ids: released, reparented_folder_ids: reparented };
  });
}

/**
 * Move a folder under another folder (or to the top level with parentId=null).
 * Same-project only; cycles rejected (a folder can't become its own ancestor);
 * combined depth capped at FOLDER_MAX_DEPTH.
 */
export async function setFolderParent(
  groupId: string,
  parentId: string | null,
): Promise<{ group_id: string; parent_id?: string }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const rec = folderRecord(store, groupId);
    if (!rec) throw new Error(`Group "${groupId}" not found.`);
    if (parentId === null) {
      delete rec.parent_id;
      await writeStore(store);
      return { group_id: groupId };
    }
    if (parentId === groupId) throw new Error('A folder cannot be its own parent.');
    const parent = folderRecord(store, parentId);
    if (!parent) throw new Error(`Parent folder "${parentId}" not found.`);
    if (!sameProject(folderProject(store, parentId), folderProject(store, groupId))) {
      throw new Error('A folder can only nest inside a folder of the same project.');
    }
    // Cycle guard: walking up from the new parent must never reach groupId.
    let cur: string | undefined = parentId;
    const seen = new Set<string>();
    while (cur) {
      if (cur === groupId) throw new Error('That move would make the folder its own ancestor.');
      if (seen.has(cur)) break;
      seen.add(cur);
      cur = folderRecord(store, cur)?.parent_id;
    }
    // Depth cap: the subtree rooted at groupId must still fit under the parent.
    const subtreeDepth = (gid: string, guard: Set<string>): number => {
      if (guard.has(gid)) return 1;
      guard.add(gid);
      let deepest = 1;
      for (const [cid, child] of Object.entries(store.task_groups ?? {})) {
        if (child.parent_id === gid) deepest = Math.max(deepest, 1 + subtreeDepth(cid, guard));
      }
      return deepest;
    };
    if (folderDepth(store, parentId) + subtreeDepth(groupId, new Set()) > FOLDER_MAX_DEPTH) {
      throw new Error(`Folders can nest at most ${FOLDER_MAX_DEPTH} levels deep.`);
    }
    rec.parent_id = parentId;
    await writeStore(store);
    return { group_id: groupId, parent_id: parentId };
  });
}

/** A folder plus every descendant folder, root first, walked from the CURRENT
 *  parent links. Cycle-guarded so a corrupt chain can't spin forever. */
function folderSubtree(store: TaskStore, groupId: string): string[] {
  const out: string[] = [groupId];
  const seen = new Set<string>([groupId]);
  for (let i = 0; i < out.length; i += 1) {
    const parent = out[i];
    for (const [gid, rec] of Object.entries(store.task_groups ?? {})) {
      if (rec.parent_id === parent && !seen.has(gid)) {
        seen.add(gid);
        out.push(gid);
      }
    }
  }
  return out;
}

export interface FolderMoveResult {
  group_id: string;
  project: string;
  moved_task_ids: string[];
  moved_folder_ids: string[];
  /** Per-task failures. Present ONLY when non-empty: the folder still moved, and
   *  re-running the same call retries exactly these rows. `code`: the move was refused
   *  by design (a coded refusal, lib/coded-refusal.ts), not broken. */
  failed?: Array<{ id: string; error: string; code?: string }>;
}

/**
 * Move a folder — and its whole subtree — to another project ('' = Inbox).
 *
 * A folder belongs to exactly ONE project, so re-projecting it means moving the
 * folder record, every DESCENDANT folder record, and every member task of that
 * subtree. This is the one project move where the folder DOES follow the tasks:
 * the folder itself is what the user moved, so members KEEP their group_id
 * instead of being auto-unfoldered (updateTask's internal `keepGroupId`).
 *
 * Members are partitioned BY SOURCE, and only the provider-sourced ones ride
 * updateTask:
 *
 * - LOCAL members move in the SAME write lock that rewrites the folder records:
 *   one targeted project rewrite per row, ONE store write, ONE bulk
 *   `task:updated` event. Deliberately NOT a loop over updateTask, for the
 *   reason setPhaseBulk already documents: that pays a full write-lock +
 *   whole-store rewrite per task and emits one WS frame per row, so a 20-member
 *   folder cost 20 lock cycles and made the board redraw row by row. It also
 *   made the op non-atomic — the first failure aborted the batch with half the
 *   members in the new project and the folder still in the old one. The bulk
 *   event shape (`task: null` + `taskIds`) is the codebase's established one
 *   (see task-pin-retirement.ts): the browser collapses it into a single
 *   debounced refetch. A local member needs nothing else — updateTask's project
 *   branch for a local row is a plain assignment (it stays local even under a
 *   provider-claimed destination) plus an updated_at bump.
 * - PROVIDER-SOURCED members keep the full per-task updateTask, because the
 *   whole project-move contract lives there: destination claim rules,
 *   moveOffService, the released-remote-id ledger, remote mark-moved. They
 *   run with `asyncPush` so a slow or failing remote can't stall the local move,
 *   and a push failure stamps sync_error instead of throwing.
 *
 * Failures NEVER abort the batch. Each bad row is collected into `failed` and
 * the folder-record phase still runs: leaving the folder behind because one
 * provider rejected one task is the worse outcome (the user's drag visibly did
 * nothing), and the folder record is the thing the UI reads.
 *
 * Order matters. Member tasks move FIRST, folder records LAST, and the final
 * lock RE-WALKS the subtree from a fresh read before writing: a task that joined
 * the folder during the (unlocked) planning window is swept along instead of
 * being stranded in the old project, and re-running the call actually converges.
 * Member selection compares projects EXACTLY (not case-insensitively) so a
 * case-only re-spelling normalizes the members too.
 *
 * The root's parent_id clears when that parent is no longer in the destination
 * project — its old parent stays behind — while descendants keep their parent
 * links, so the subtree's shape survives.
 */
export async function moveFolderToProject(
  groupId: string,
  project: string,
): Promise<FolderMoveResult> {
  // Planning read only — readStore hands back a clone, and the authoritative
  // re-read happens under the final lock below.
  const store = await readStore();
  const plannedRoot = folderRecord(store, groupId);
  const hasLiveMembers = store.tasks.some((t) => t.group_id === groupId);
  if (!plannedRoot && !hasLiveMembers) throw new Error(`Group "${groupId}" not found.`);

  const requested = isInboxProject(project) ? inboxKeyOf(store.projects) : project.trim();
  const current = folderProject(store, groupId);
  // Canonical spelling wins so two casings can't split one project, and a name
  // about to mint a NEW registry row passes the shape gate (same rule as addTask).
  const projects = store.projects ?? {};
  const registryKey = requested
    ? Object.keys(projects).find((k) => k.toLowerCase() === requested.toLowerCase())
    : undefined;
  if (requested && !registryKey) assertValidProjectName(requested);
  const target = registryKey ?? requested;

  const plannedSubtree = folderSubtree(store, groupId);
  const inSubtree = new Set(plannedSubtree);
  const strays = store.tasks.filter(
    (t) => t.group_id && inSubtree.has(t.group_id) && t.project !== target,
  );
  const recordsToMove = plannedSubtree.filter((gid) => {
    const rec = folderRecord(store, gid);
    return !rec || rec.project !== target;
  });

  // Already there — but ONLY when the records AND every member match the target
  // EXACTLY. A case-only difference in either place is real drift to normalize,
  // not a no-op: returning early there left members spelled two ways in one
  // project, which is exactly what the registry's NOCASE identity can't express.
  if (strays.length === 0 && recordsToMove.length === 0) {
    return { group_id: groupId, project: target, moved_task_ids: [], moved_folder_ids: [] };
  }

  const failed: Array<{ id: string; error: string; code?: string }> = [];
  const failedIds = new Set<string>();
  const movedTaskIds: string[] = [];

  /** Provider-sourced member: the full contract, one updateTask, never fatal. */
  const moveProviderMember = async (id: string): Promise<void> => {
    try {
      await updateTask(
        id,
        { project: target },
        { source: 'folder-move', keepGroupId: true, asyncPush: true },
      );
      movedTaskIds.push(id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // A refusal by design keeps its code: real use counts it as the caller's side (ops/folders.ts).
      const refused = codedRefusalOf(err);
      failedIds.add(id);
      failed.push({ id, error: message, ...(refused ? { code: refused.code } : {}) });
      log.task.warn('folder move: member task failed to move (batch continues)', {
        groupId, taskId: id, to: target, error: message,
      });
    }
  };

  // 1. Provider-sourced members, outside any lock (updateTask takes its own).
  for (const t of strays) {
    if (t.source === 'local') continue;
    await moveProviderMember(t.id);
  }

  // 2. Local members + folder records + destination registry row, in ONE lock.
  //    The subtree is re-walked from a FRESH read here: the store changed under
  //    us (step 1, and any concurrent addToGroup), so the planning snapshot is
  //    both stale to write back and incomplete to act on.
  const { movedFolderIds, sweptTaskIds, deferredProviderIds, createdProject } = await withWriteLock(async () => {
    const fresh = await readStore();
    let root = folderRecord(fresh, groupId);
    if (!root) {
      // Record-less legacy folder with live members: mint the registry row as
      // part of the move (same tolerance as addToGroup / deleteFolder) rather
      // than refusing to move tasks that plainly belong to a folder.
      const members = fresh.tasks.filter((t) => t.group_id === groupId);
      if (members.length === 0) throw new Error(`Group "${groupId}" not found.`);
      fresh.task_groups = {
        ...(fresh.task_groups ?? {}),
        [groupId]: { label: members[0].title || groupId, project: target },
      };
      root = folderRecord(fresh, groupId)!;
      log.task.info('folder move: minted a missing registry row for a legacy folder', {
        groupId, members: members.length, project: target,
      });
    }

    const subtreeIds = folderSubtree(fresh, groupId);
    const freshSubtree = new Set(subtreeIds);

    // Sweep every member still outside the destination. EXACT compare so a
    // re-spelling normalizes; `group_id` is deliberately untouched (the folder
    // is what moved).
    const swept: string[] = [];
    const deferred: string[] = [];
    const now = new Date().toISOString();
    for (const t of fresh.tasks) {
      if (!t.group_id || !freshSubtree.has(t.group_id)) continue;
      if (t.project === target) continue;
      if (failedIds.has(t.id)) continue;           // already reported — don't churn
      if (t.source !== 'local') { deferred.push(t.id); continue; }
      t.project = target;
      if (t.sync_hold) {
        const followed = holdForProject(t.sync_hold, projectSyncSource(fresh, target));
        if (followed) t.sync_hold = followed;
        else delete t.sync_hold;
      }
      t.updated_at = now;
      swept.push(t.id);
    }

    const moved: string[] = [];
    for (const gid of subtreeIds) {
      const rec = folderRecord(fresh, gid);
      if (!rec) continue;
      rec.project = target;
      moved.push(gid);
    }
    // The root leaves its old parent behind when that parent lives in a
    // different project; a pure re-spelling keeps the nesting intact.
    if (root.parent_id) {
      const parentProject = folderRecord(fresh, root.parent_id)?.project;
      if (parentProject === undefined || !sameProject(parentProject, target)) delete root.parent_id;
    }
    // Registry row for the destination ('' = Inbox never gets one). This is the
    // normal path now: the local sweep above writes rows directly, so nothing
    // else mints the row (only a provider member's updateTask can, and then it
    // already exists and keeps its own claim).
    let created: { name: string; source: TaskSource } | undefined;
    const freshProjects = fresh.projects ?? {};
    if (target && !Object.keys(freshProjects).some((k) => k.toLowerCase() === target.toLowerCase())) {
      fresh.projects = { ...freshProjects, [target]: { source: 'local' } };
      created = { name: target, source: 'local' };
    }
    await writeStore(fresh);
    return { movedFolderIds: moved, sweptTaskIds: swept, deferredProviderIds: deferred, createdProject: created };
  });
  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);

  movedTaskIds.push(...sweptTaskIds);
  if (sweptTaskIds.length > 0) {
    // ONE bulk event for every locally-moved row (see the docblock): `task: null`
    // + `taskIds` is the shape the browser coalesces into a single debounced
    // refetch, and the indexers re-enqueue exactly these ids.
    bus.emit(
      EventNames.TASK_UPDATED,
      { task: null, taskIds: sweptTaskIds, fields: ['project'] },
      ['web-ui'],
      { source: 'folder-move' },
    );
  }

  // A provider-sourced member the planning read missed (it joined mid-move, or
  // its own move failed earlier) can't be swept by a raw project rewrite — that
  // would skip the claim/migration contract — so it gets the same per-task path.
  for (const id of deferredProviderIds) await moveProviderMember(id);

  log.task.info('folder moved to another project', {
    groupId, from: current, to: target,
    tasksMoved: movedTaskIds.length, foldersMoved: movedFolderIds.length,
    swept: sweptTaskIds.length, failed: failed.length,
  });
  return {
    group_id: groupId,
    project: target,
    moved_task_ids: movedTaskIds,
    moved_folder_ids: movedFolderIds,
    ...(failed.length > 0 ? { failed } : {}),
  };
}

/** Rename a group's label. */
export async function renameGroup(groupId: string, label: string): Promise<{ group_id: string; label: string }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const trimmed = label.trim();
    if (!trimmed) throw new Error('Group label cannot be empty.');
    const hasMembers = store.tasks.some((t) => t.group_id === groupId);
    const existing = folderRecord(store, groupId);
    if (!hasMembers && !existing) throw new Error(`Group "${groupId}" not found.`);
    // Preserve project/parent_id/hidden — a rename must not flatten the folder.
    store.task_groups = {
      ...(store.task_groups ?? {}),
      [groupId]: { ...(existing ?? { project: folderProject(store, groupId) }), label: trimmed },
    };
    await writeStore(store);
    return { group_id: groupId, label: trimmed };
  });
}

/**
 * Show/hide a group in the Focus (pinned) area. Hiding is a pure rendering flag —
 * membership and the tasks themselves are untouched, and the group still renders on
 * the /tasks page. Unhide via the same call with hidden=false (surfaced in a
 * member's kebab menu). Returns the group id + resulting hidden state.
 */
export async function setGroupHidden(groupId: string, hidden: boolean): Promise<{ group_id: string; hidden: boolean }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const hasMembers = store.tasks.some((t) => t.group_id === groupId);
    const existing = folderRecord(store, groupId);
    if (!hasMembers && !existing) throw new Error(`Group "${groupId}" not found.`);
    // Preserve the label (default: lead member's title) and the folder fields.
    const label = existing?.label ?? store.tasks.find((t) => t.group_id === groupId)?.title ?? groupId;
    const base = existing ?? { label, project: folderProject(store, groupId) };
    const next: TaskGroupRecord = { ...base, label };
    if (hidden) next.hidden = true;
    else delete next.hidden;
    store.task_groups = { ...(store.task_groups ?? {}), [groupId]: next };
    await writeStore(store);
    return { group_id: groupId, hidden };
  });
}

export interface FolderListing {
  group_id: string;
  label: string;
  hidden: boolean;
  member_ids: string[];
  project: string;
  parent_id?: string;
}

/** List all folders: the UNION of registry records (so EMPTY folders show — an
 *  explicitly created folder must be visible before its first task arrives) and
 *  membership-derived groups (defensive: a record the registry somehow lost). */
/**
 * Folder id → label, straight from the registry table.
 *
 * The cheap half of listGroups(), for callers that only need to NAME a folder a
 * task already points at (the session projection stamps `group_label` on every
 * row). listGroups() pays a whole-store read + a per-task membership scan to
 * answer "who is in each folder", which the session list is built inline on
 * polled routes and must not pay for a handful of short strings.
 */
export async function listFolderLabels(): Promise<Map<string, string>> {
  await ensureInit();
  const db = getDb();
  if (!db) return new Map();
  const rows = db.prepare('SELECT id, label FROM task_groups').all() as { id: string; label: string }[];
  return new Map(rows.map((r) => [r.id, r.label]));
}

export async function listGroups(): Promise<FolderListing[]> {
  const store = await readStoreView();
  const byGroup = new Map<string, string[]>();
  for (const t of store.tasks) {
    if (t.group_id) {
      if (!byGroup.has(t.group_id)) byGroup.set(t.group_id, []);
      byGroup.get(t.group_id)!.push(t.id);
    }
  }
  const out: FolderListing[] = [];
  const emitted = new Set<string>();
  for (const [gid, rec] of Object.entries(store.task_groups ?? {})) {
    const ids = byGroup.get(gid) ?? [];
    out.push({
      group_id: gid,
      label: rec.label,
      hidden: !!rec.hidden,
      member_ids: ids,
      project: projectOrInbox(rec.project ?? (ids.length ? store.tasks.find((t) => t.id === ids[0])?.project : '')),
      ...(rec.parent_id ? { parent_id: rec.parent_id } : {}),
    });
    emitted.add(gid);
  }
  for (const [gid, ids] of byGroup) {
    if (emitted.has(gid)) continue;
    out.push({
      group_id: gid,
      label: store.tasks.find((t) => t.id === ids[0])?.title ?? ids[0],
      hidden: false,
      member_ids: ids,
      project: projectOrInbox(store.tasks.find((t) => t.id === ids[0])?.project),
    });
  }
  return out;
}

/**
 * The one writer of a task's session links (the six below): the task `idPrefix` names, `change`
 * applied to it, the store written. A session this host runs for its leader (judge-of.ts
 * taskSideOnLeader) is linked on the leader from the facts it applies: nothing is written here
 * (the store is a read-only copy), and the task answers as it is.
 */
async function writeSessionLink(idPrefix: string, sessionIds: ReadonlyArray<string | undefined>, change: (task: Task) => void): Promise<{ task: Task }> {
  if (sessionIds.some((sid) => taskSideOnLeader(sid))) return { task: await getTask(idPrefix) };
  return withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);
    if (matches.length === 0) throw new Error(missingIdMessage(idPrefix));
    if (matches.length > 1) throw new Error(ambiguousIdMessage(idPrefix, matches));
    const task = matches[0];
    change(task);
    task.updated_at = new Date().toISOString();
    await writeStore(store);
    return { task };
  });
}

/**
 * Link a session to a task's typed slot (plan or exec).
 * Also pushes to session_ids history. Replaces old linkActiveSession().
 */
export async function linkSessionSlot(
  idPrefix: string,
  sessionId: string,
  slot: 'plan' | 'exec',
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [sessionId], (task) => {
    assertSessionBelongsToTask(task.id, sessionId);
    // The one link rule (sessions/task-session-link.ts), which a host's reader fold shows too.
    pointTaskAtSession(task, sessionId, slot);
  });
}

/** The session rows that belong to `taskId` (one, once the legacy split ran). */
function taskSessionIdsSync(taskId: string): string[] {
  const db = getSessionDb();
  if (!db) return [];
  return db.prepare(`SELECT claude_session_id FROM sessions WHERE task_id = ? AND ${TASK_SESSION_ROW_SQL} ORDER BY last_active_at DESC`)
    .pluck().all(taskId) as string[];
}

/** A session already owned by another task is never linked to this one, and a
 *  task that owns another session row never points at a second one. */
function assertSessionBelongsToTask(taskId: string, sessionId: string): void {
  const other = taskSessionIdsSync(taskId).find((sid) => sid !== sessionId);
  if (other) throw new TaskSessionTakenError(taskId, other, sessionId);
  const db = getSessionDb();
  const row = db?.prepare('SELECT task_id FROM sessions WHERE claude_session_id = ?').get(sessionId) as { task_id?: string | null } | undefined;
  const owner = row?.task_id;
  if (owner && owner !== taskId) {
    throw new SessionOwnedByOtherTaskError(sessionId, owner, taskId);
  }
}

export class SessionOwnedByOtherTaskError extends Error {
  readonly status = 409;
  readonly code = 'session_has_task';
  constructor(readonly sessionId: string, readonly ownerTaskId: string, readonly taskId: string) {
    super(`Session ${sessionId} belongs to task ${ownerTaskId}; a session belongs to exactly one task.`);
    this.name = 'SessionOwnedByOtherTaskError';
  }
}

/**
 * Clear a session slot from a task by partial ID match.
 * If sessionId is provided, only clears the slot if it matches that session.
 * If slot is omitted, clears whichever plan/exec slot matches the sessionId;
 * the primary session_id is kept (clearSession() owns it).
 * If neither sessionId nor slot is provided, clears every slot, primary included.
 */
export async function clearSessionSlot(
  idPrefix: string,
  sessionId?: string,
  slot?: 'plan' | 'exec',
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [sessionId], (task) => {
    if (sessionId) {
      // Clear the specific session from whichever plan/exec slot it occupies.
      // The primary slot (session_id) is deliberately left alone: it is the
      // task's durable link to its conversation, and the terminal-status callers
      // (runner result handler, reconciler, health monitor) call this for every
      // stopped/error session. Clearing it here unlinked every task whose session
      // had ever died. A caller that must drop the primary link as well (archive,
      // retry, force-delete) pairs this call with clearSession().
      if (task.plan_session_id === sessionId && (!slot || slot === 'plan')) {
        task.plan_session_id = undefined;
      }
      if (task.exec_session_id === sessionId && (!slot || slot === 'exec')) {
        task.exec_session_id = undefined;
      }
    } else if (slot) {
      // Clear a specific slot
      if (slot === 'plan') task.plan_session_id = undefined;
      else task.exec_session_id = undefined;
    } else {
      // Clear all slots (primary included)
      task.session_id = undefined;
      task.plan_session_id = undefined;
      task.exec_session_id = undefined;
    }
  });
}

/**
 * Add a session ID to task.session_ids for UI visibility, WITHOUT occupying
 * a session slot (plan/exec). Used by embedded subagent sessions that should
 * appear in the task's session list but not block new CLI sessions.
 */
export async function addSessionToHistory(
  idPrefix: string,
  sessionId: string,
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [sessionId], (task) => {
    assertSessionBelongsToTask(task.id, sessionId);
    if (task.session_ids?.length !== 1 || task.session_ids[0] !== sessionId) task.session_ids = [sessionId];
  });
}

/**
 * Replace one logical session's provider ID across every task link atomically.
 * Used when ACP session/load fails and the provider issues a fresh thread ID.
 */
export async function replaceSessionIdLinks(
  idPrefix: string,
  oldSessionId: string,
  newSessionId: string,
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [oldSessionId, newSessionId], (task) => {
    const linked = task.session_id === oldSessionId
      || task.plan_session_id === oldSessionId
      || task.exec_session_id === oldSessionId
      || (task.session_ids ?? []).includes(oldSessionId);
    if (task.session_id === oldSessionId) task.session_id = newSessionId;
    if (task.plan_session_id === oldSessionId) task.plan_session_id = newSessionId;
    if (task.exec_session_id === oldSessionId) task.exec_session_id = newSessionId;
    task.session_ids = [...new Set(
      (task.session_ids ?? []).map((id) => id === oldSessionId ? newSessionId : id),
    )];
    if (linked && !task.session_ids.includes(newSessionId)) {
      task.session_ids.push(newSessionId);
    }
  });
}

/**
 * Link a session to the task's single session slot (new 1-slot model).
 * Also pushes to session_ids history.
 */
export async function linkSession(
  idPrefix: string,
  sessionId: string,
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [sessionId], (task) => {
    assertSessionBelongsToTask(task.id, sessionId);
    pointTaskAtSession(task, sessionId);
    // Separate from updated_at: updated_at is bumped by any field change (plugin sync,
    // notes, phase changes) which would pollute "Recent" sort. last_session_update only
    // tracks actual user session interactions.
    task.last_session_update = new Date().toISOString();
  });
}

/**
 * Lightweight touch: update last_session_update without full updateTask() validation.
 * Used on session resume (handleSend) to keep "Recent" sort accurate.
 *
 * INVARIANT: session activity updates ONLY this timestamp — it must never
 * change pin_order or focus_tier. Pinned order is the user's hand ordering;
 * the old "chatting bumps the task to its tier front" behavior was removed
 * deliberately (it kept shuffling the manually-ordered sprint). Don't re-add it.
 */
export async function touchLastSessionUpdate(taskIdPrefix: string): Promise<void> {
  // One row: this runs on every session activity, and the whole-store
  // read + write it used to take cost a fingerprint of every task each time.
  const found = matchIdRef((await readStoreView()).tasks, taskIdPrefix)[0];
  if (!found) return;
  const { changed, task } = await updateTaskRaw(found.id, { last_session_update: new Date().toISOString() });
  if (changed && task) bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'session-touch' });
}

/**
 * Clear the task's single session slot (new 1-slot model).
 * If sessionId is provided, only clears if it matches.
 */
export async function clearSession(
  idPrefix: string,
  sessionId?: string,
): Promise<{ task: Task }> {
  return writeSessionLink(idPrefix, [sessionId], (task) => {
    if (!sessionId || task.session_id === sessionId) task.session_id = undefined;
  });
}

/**
 * Get child tasks of a parent task by partial ID match: shallow clones (cloneTask), their nested
 * values the cache's frozen ones.
 */
export async function getChildTasks(taskIdPrefix: string): Promise<Task[]> {
  const parent = await getTask(taskIdPrefix);
  const store = await readStoreView();
  return store.tasks.filter((t) => t.parent_task_id === parent.id).map(cloneTask);
}

/**
 * Get dashboard summary data.
 */
export async function getDashboardData(): Promise<DashboardData> {
  const store = await readStoreView();
  // A plugin's own task (Task.plugin_only) is in no general count.
  const tasks = store.tasks.filter((t) => !t.plugin_only);

  const active = tasks.filter((t) => t.status === 'todo' || t.status === 'in_progress');
  const urgent = active.filter((t) => t.priority === 'immediate');

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const todayTasks = active.filter((t) => {
    if (!t.due_date) return false;
    const d = new Date(t.due_date);
    return d >= today && d < tomorrow;
  });

  const doneTasks = tasks
    .filter((t) => t.status === 'done')
    // Null-safe: legacy rows (JSON→SQLite migration) can have an undefined
    // updated_at; coalesce so the sort never throws on a missing field.
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, 5);

  const stats = {
    total: tasks.length,
    todo: tasks.filter((t) => t.status === 'todo').length,
    in_progress: tasks.filter((t) => t.status === 'in_progress').length,
    done: tasks.filter((t) => t.status === 'done').length,
  };

  return {
    urgent_tasks: urgent.map(cloneTask),
    today_tasks: todayTasks.map(cloneTask),
    recent_tasks: doneTasks.map(cloneTask),
    recent_sessions: [],
    stats,
  };
}

// ── Pin helpers (task-level pin state) ──

/**
 * Toggle pin on a task (by exact ID). Returns ordered list of pinned task IDs.
 * When pinning: sets pinned=true, pin_order = max existing + 1 (lands at the BOTTOM,
 * so an arriving pin never disturbs an order the user arranged by hand).
 * When unpinning: clears pinned & pin_order, compacts remaining orders.
 */
export async function togglePin(taskId: string): Promise<{ pinned: boolean; pinned_tasks: string[] }> {
  const family = await pinFamilySwitch.on();
  return withWriteLock(async () => {
    const store = await readStore();
    const task = store.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    const moves = pinMoves(store);

    // Reject NEW pins on completed tasks (the tier view hides done pins outside
    // search, so a fresh pin would be invisible); an EXISTING pin now survives
    // completion (auto-unpin removed 2026-08-26) — unpin stays allowed.
    if (!task.pinned && (task.phase === 'COMPLETE' || task.status === 'done')) {
      throw new Error(`Cannot pin a completed task: ${task.title}`);
    }

    const now = new Date().toISOString();
    if (task.pinned) {
      // Unpin
      task.pinned = false;
      delete task.pin_order;
      delete task.focus_tier;
      task.updated_at = now;
    } else {
      // Pin — new pins land at the BOTTOM (highest pin_order sorts last).
      //
      // This used to be `min - 1` (top of the list). That looked helpful for a
      // manual pin but wrecked every hand-arranged order, because pinning is also
      // AUTOMATIC: a fork inherits its source's pin (session-controls.ts) and a
      // launcher can pin with a preset tier (quick-start.ts). Worse, the pinned
      // area clusters a group at its FIRST member's slot, so a fork that joined an
      // existing group dragged that whole group to the very top the moment it was
      // created, so a new conversation or fork jumped ahead of every other row.
      // Bottom placement keeps a new member the LAST of its group, which leaves the
      // group's anchor (and every other row) exactly where the user put it.
      // Matches the quick-add path, which has always appended (useFocusBar.addLocalPin).
      task.pinned = true;
      task.pin_order = nextPinOrder(store.tasks);
      task.updated_at = now;
    }
    const followers = family ? moves.follow([task]) : [];
    // After an unpin (the task's and its family's): the remaining pin orders, 0..n-1.
    if (!task.pinned) moves.compact();

    await writeStore(store);
    // fields (additive): scopes the replica→primary op to the pin state so an
    // unpin's DELETED pin_order/focus_tier travel as explicit clears.
    for (const moved of [task, ...followers]) {
      bus.emit(EventNames.TASK_UPDATED, { task: moved, fields: ['pinned', 'pin_order', 'focus_tier'] }, ['web-ui'], { source: 'internal' });
    }
    const ordered = store.tasks.filter((t) => t.pinned).sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0));
    return { pinned: !!task.pinned, pinned_tasks: ordered.map((t) => t.id) };
  });
}

/**
 * Reorder pinned tasks. The listed IDs take slots 0..n-1 in the order given;
 * every OTHER pinned task keeps its relative position and is renumbered after
 * them, so the whole set always ends up with unique, gap-free pin_orders.
 *
 * That renumbering keeps the pinned order stable across unrelated writes. Touching
 * only the listed ids is not enough, because callers legitimately pass a SUBSET:
 * the panel builds its order from the rendered tiers, which exclude the members of
 * a hidden group. Excluded rows would keep their old pin_order and collide with
 * the freshly assigned 0..n-1. Once two tasks share a pin_order, the sort is
 * decided by their physical order in the store file, so any unrelated write could
 * reshuffle the list.
 *
 * Returns the FULL tier snapshot (not just pinned_tasks). A reorder never
 * touches focus_tier, but the client's applyFocusData() treats any missing
 * tier array as "empty" — so returning a pinned-only payload made it wipe
 * every task's focus_tier to satellite (Focus/Wait tasks silently vanished
 * until refetch). Returning the complete split keeps the client's snapshot
 * apply lossless.
 */
export async function reorderPins(orderedIds: string[]): Promise<TierResult> {
  return withWriteLock(async () => {
    const store = await readStore();
    const now = new Date().toISOString();
    const listed = new Set(orderedIds);
    // Listed pinned tasks first, in the caller's order; then the pinned tasks the
    // caller didn't mention, in their current relative order.
    const byId = new Map(store.tasks.filter((t) => t.pinned).map((t) => [t.id, t]));
    const final: Task[] = [];
    for (const id of orderedIds) {
      const t = byId.get(id);
      if (t) final.push(t);
    }
    const rest = store.tasks
      .filter((t) => t.pinned && !listed.has(t.id))
      .sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0));
    final.push(...rest);
    final.forEach((t, i) => {
      if (t.pin_order !== i) {
        t.pin_order = i;
        t.updated_at = now;
      }
    });
    await writeStore(store);
    return splitTiers(store);
  });
}

/**
 * Return pinned tasks sorted by pin_order.
 */
export async function getPinnedTasks(): Promise<Task[]> {
  const store = await readStoreView();
  // Completed pins are INCLUDED: completion does not unpin, and the done card
  // stays in its tier until the user unpins.
  return store.tasks
    .filter((t) => t.pinned)
    .sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0))
    .map(cloneTask);
}

// Focus tiers: focus (current sprint) → satellite (needs doing soon; the
// default) → wait (parked: someday, or blocked on something), plus
// user-defined custom tiers (ct_* ids, managed below). The Backlog tier that
// sat between satellite and wait was retired in 2026-10 (v13 migration); its
// name still reads and writes as 'wait' (migrateFocusTier).
// No cap on tasks per tier — users decide how many tasks per tier.

export interface TierResult {
  pinned_tasks: string[];
  focus_tasks: string[];
  satellite_tasks: string[];
  /** Always empty since the Backlog tier was retired. Kept on the wire because
   *  API v1 clients (the phone app) decode the field; new readers ignore it. */
  backlog_tasks: string[];
  wait_tasks: string[];
  /** Per registered custom tier id: pinned task ids in that tier (pin_order). */
  custom_tier_tasks: Record<string, string[]>;
}

// Non-default built-in focus_tier values (satellite = the undefined default).
const BUILTIN_TIER_VALUES = ['focus', 'wait'];

// ── A pin's family moves with it (pin-family.ts) ──

const pinFamilySwitch = experimentCache('pin_family_moves');

/**
 * One store's pin moves, inside a write: the per-task rules togglePin, setFocusTier,
 * setPinTierBulk and followPinMove share, and the family that follows a moved task.
 */
function pinMoves(store: TaskStore) {
  const customIds = new Set((store.custom_tiers ?? []).map((t) => t.id));
  const now = new Date().toISOString();
  /** What a pinned task's tier is stored as today, by splitTiers' rule (undefined = Satellite). */
  const storedTier = (t: Task): string | undefined => {
    const stored = migrateFocusTier(t.focus_tier);
    return stored && (BUILTIN_TIER_VALUES.includes(stored) || customIds.has(stored)) ? stored : undefined;
  };
  /** `null` unpins; a stored tier (undefined = Satellite) pins at the bottom or moves the pin. */
  const move = (task: Task, target: string | undefined | null): 'changed' | 'same' | 'complete' => {
    if (target === null) {
      if (!task.pinned) return 'same';
      task.pinned = false;
      delete task.pin_order;
      delete task.focus_tier;
      task.updated_at = now;
      return 'changed';
    }
    if (task.pinned) {
      if (storedTier(task) === target) return 'same';
    } else {
      // Same rule as togglePin: no NEW pin on a completed task.
      if (task.phase === 'COMPLETE' || task.status === 'done') return 'complete';
      task.pinned = true;
      task.pin_order = nextPinOrder(store.tasks);
    }
    if (target === undefined) delete task.focus_tier;
    else task.focus_tier = target;
    task.updated_at = now;
    return 'changed';
  };
  /**
   * The family of `roots`, which this write already moved, taken to where they are now (one
   * place: a write moves every task it names to the same tier). Returns the followers that
   * changed. Followers are pinned already, so none is a new pin and none is refused (a
   * completed one keeps moving with its parent; unpinned, it cannot be pinned again).
   */
  const follow = (roots: readonly Task[]): Task[] => {
    if (roots.length === 0) return [];
    const target = roots[0].pinned ? storedTier(roots[0]) : null;
    const followers = pinFollowers(store.tasks, roots.map((t) => t.id));
    const changed = followers.filter((follower) => move(follower, target) === 'changed');
    if (changed.length > 0) log.task.info('pin family moved', { roots: roots.map((t) => t.id), followers: changed.length });
    return changed;
  };
  /** After an unpin: the remaining pin orders, 0..n-1. */
  const compact = (): void => {
    const pinned = store.tasks.filter((t) => t.pinned).sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0));
    pinned.forEach((t, i) => { t.pin_order = i; });
  };
  return { customIds, storedTier, move, follow, compact };
}

/** Helper: split pinned tasks into tier arrays (includes pinned_tasks for full state sync).
 *  Completed pins are included — completion no longer unpins (2026-08-26). */
function splitTiers(store: FrozenStore): TierResult {
  const pinned = store.tasks
    .filter((t) => t.pinned)
    .sort((a, b) => (a.pin_order ?? 0) - (b.pin_order ?? 0));
  const customIds = new Set((store.custom_tiers ?? []).map((t) => t.id));
  const customTierTasks: Record<string, string[]> = {};
  for (const id of customIds) {
    customTierTasks[id] = pinned.filter((t) => t.focus_tier === id).map((t) => t.id);
  }
  // Stored values are read through migrateFocusTier so a row another door
  // wrote with a retired name ('backlog') is counted in its successor's bucket.
  const tierOf = (t: FrozenTask): string | undefined => migrateFocusTier(t.focus_tier);
  return {
    pinned_tasks: pinned.map((t) => t.id),
    focus_tasks: pinned.filter((t) => tierOf(t) === 'focus').map((t) => t.id),
    // Satellite is the default tier: anything not a non-default built-in and not
    // a REGISTERED custom tier (incl. the retired 'next' value on legacy tasks
    // and stale ids of deleted custom tiers) falls here.
    satellite_tasks: pinned
      .filter((t) => { const tier = tierOf(t); return !(tier && (BUILTIN_TIER_VALUES.includes(tier) || customIds.has(tier))); })
      .map((t) => t.id),
    backlog_tasks: [],
    wait_tasks: pinned.filter((t) => tierOf(t) === 'wait').map((t) => t.id),
    custom_tier_tasks: customTierTasks,
  };
}

/** Read-only tier snapshot for the GET /api/focus/tasks route — one definition
 *  of the three-bucket split (satellite excludes REGISTERED custom ids only). */
export async function getTierSplit(): Promise<TierResult> {
  return splitTiers(await readStoreView());
}

/** Per-tier row counts of the pinned board. */
export interface BoardTierCount {
  /** 'focus' | 'satellite' | 'wait' | a custom `ct_*` id. */
  tier: string;
  label: string;
  total: number;
  /** Rows whose phase is not COMPLETE. */
  active: number;
  completed: number;
}

export interface BoardCounts {
  pinned_total: number;
  pinned_active: number;
  pinned_completed: number;
  /** Board order: the built-in tiers, then the registered custom tiers. */
  tiers: BoardTierCount[];
}

/**
 * AUTHORITATIVE per-tier counts of the pinned board, computed on the server from
 * the whole store. A caller that buckets a task list itself can compare against
 * these and SEE a mismatch — the board review that reported 13 satellite tasks
 * out of 36 had no way to notice its own list was short.
 *
 * Satellite folds the same strays splitTiers folds (no stored tier, the retired
 * 'next', a stale id of a deleted custom tier), so the counts add up to
 * `pinned_total` exactly.
 */
export async function getBoardCounts(visible: (task: FrozenTask) => boolean = () => true): Promise<BoardCounts> {
  const store = await readStoreView();
  const pinned = store.tasks.filter((t) => t.pinned && !isRetiredSentinelTitle(t.title) && visible(t));
  const customTiers = store.custom_tiers ?? [];
  const customTierIds = new Set(customTiers.map((t) => t.id));
  const entries: { tier: string; label: string }[] = [
    ...PIN_TIER_POLICY.map((entry) => ({ tier: entry.tier as string, label: entry.label })),
    ...customTiers.map((t) => ({ tier: t.id, label: t.label })),
  ];

  const isComplete = (task: FrozenTask): boolean => task.phase === 'COMPLETE';
  const tiers: BoardTierCount[] = entries.map(({ tier, label }) => {
    // focusTierMatches is the SHARED tier predicate (task-query.ts) — the same one
    // the ?focus_tier= filter uses, so a count can never disagree with the list it
    // is meant to validate.
    const rows = pinned.filter((t) => focusTierMatches(t.focus_tier, [tier], customTierIds));
    const completed = rows.filter(isComplete).length;
    return { tier, label, total: rows.length, active: rows.length - completed, completed };
  });

  const pinnedCompleted = pinned.filter(isComplete).length;
  return {
    pinned_total: pinned.length,
    pinned_active: pinned.length - pinnedCompleted,
    pinned_completed: pinnedCompleted,
    tiers,
  };
}

// ── Custom tier registry ──
// User-defined pin tiers alongside the built-ins. Registry lives in the
// custom_tiers table (store.custom_tiers, ordered); membership lives on
// tasks.focus_tier as the tier's ct_* id.

const CUSTOM_TIER_MAX = 20;
const CUSTOM_TIER_LABEL_MAX = 40;
// 'parked' is the wait tier's display name; 'backlog' is free again now that the
// built-in tier of that name is gone (a user may want their own).
const BUILTIN_TIER_LABELS = ['focus', 'satellite', 'wait', 'parked'];

/** Generate a fresh `ct_` + 8 random [a-z0-9] chars id, avoiding collisions.
 *  The id FORMAT is a cross-layer contract — change it and the frontend breaks:
 *  the `ct_` prefix is the web client's type discriminator (startsWith checks in
 *  TodoPanel/TodoSectionTabs/task-meta-constants), the id must contain no ':'
 *  (group drag sentinels are `group:<gid>:<tier>` and parseGroupSentinelGid
 *  splits on colons), and it's embedded raw in localStorage keys + CSS classes. */
function generateCustomTierId(existing: CustomTierRecord[]): string {
  const taken = new Set(existing.map((t) => t.id));
  for (;;) {
    let suffix = '';
    for (let i = 0; i < 8; i++) {
      suffix += '0123456789abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 36)];
    }
    const id = `ct_${suffix}`;
    if (!taken.has(id)) return id;
  }
}

// Frontend section tabs the tier tabs share a strip with (TodoSectionTabs) — a
// custom tier named "Recent" would render two identical tabs.
const RESERVED_SECTION_LABELS = ['all', 'recent', 'tasks', 'pinned', 'notes'];

/** Validate a custom tier label. Returns the trimmed label; throws on violation. */
function validateTierLabel(label: string, existing: CustomTierRecord[], excludeId?: string): string {
  // Collapse ALL whitespace (incl. newlines/tabs) to single spaces: labels are
  // interpolated into the quick-parse system prompt line-by-line, so an embedded
  // newline would break its rule structure.
  const trimmed = (label ?? '').replace(/\s+/g, ' ').trim();
  if (!trimmed) throw new Error('Tier label cannot be empty');
  if (trimmed.length > CUSTOM_TIER_LABEL_MAX) {
    throw new Error(`Tier label too long (max ${CUSTOM_TIER_LABEL_MAX} chars)`);
  }
  const lower = trimmed.toLowerCase();
  // Not just UI hygiene: the agent tool (tools.ts) and quick-task parse resolve
  // tiers BY LABEL with built-ins matched first — a custom tier named "Focus"
  // would be permanently shadowed and unreachable on those paths.
  if (BUILTIN_TIER_LABELS.includes(lower)) {
    throw new Error(`Tier label "${trimmed}" conflicts with a built-in tier`);
  }
  if (RESERVED_SECTION_LABELS.includes(lower)) {
    throw new Error(`Tier label "${trimmed}" is a reserved section name`);
  }
  // A label shaped like a tier ID would collide with the id space in the agent
  // tool's id-or-label resolution (ids match first — such a label would be
  // unreachable) — reject the whole ct_ prefix.
  if (lower.startsWith('ct_')) {
    throw new Error(`Tier label "${trimmed}" cannot start with the reserved prefix "ct_"`);
  }
  if (existing.some((t) => t.id !== excludeId && t.label.trim().toLowerCase() === lower)) {
    throw new Error(`Tier label "${trimmed}" already exists`);
  }
  return trimmed;
}

/** List registered custom tiers (ordered). */
export async function getCustomTiers(): Promise<CustomTierRecord[]> {
  const store = await readStoreView();
  return (store.custom_tiers ?? []).map((t) => ({ ...t }));
}

/** Create a custom tier. Appends to the end of the registry. */
export async function createCustomTier(label: string): Promise<{ tier: CustomTierRecord; tiers: CustomTierRecord[] }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const existing = store.custom_tiers ?? [];
    if (existing.length >= CUSTOM_TIER_MAX) {
      throw new Error(`Too many custom tiers (max ${CUSTOM_TIER_MAX})`);
    }
    const trimmed = validateTierLabel(label, existing);
    const tier: CustomTierRecord = { id: generateCustomTierId(existing), label: trimmed };
    store.custom_tiers = [...existing, tier];
    await writeStore(store);
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_tiers' }, ['web-ui']);
    return { tier, tiers: store.custom_tiers };
  });
}

/** The custom tier with this label (labels are unique, compared case-insensitively), or a
 *  new one. The one way a plugin takes a pin group: one it ensured once stays the user's
 *  (renaming or deleting it is theirs), and a label the user already uses is reused, never
 *  doubled. */
export async function ensureCustomTier(label: string): Promise<{ tier: CustomTierRecord; created: boolean }> {
  const wanted = (label ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const existing = (await getCustomTiers()).find((t) => t.label.trim().toLowerCase() === wanted);
  if (existing) return { tier: existing, created: false };
  try {
    return { tier: (await createCustomTier(label)).tier, created: true };
  } catch (err) {
    // Two ensurers racing for one label: the loser finds the winner's tier.
    const again = (await getCustomTiers()).find((t) => t.label.trim().toLowerCase() === wanted);
    if (again) return { tier: again, created: false };
    throw err;
  }
}

/**
 * REPLICA-only order sync: permute the store so rows appear in `orderedIds`
 * order (the primary's projection order). Local-only rows (pending creates)
 * keep their current relative order, appended after the aligned block. No-op
 * when the order already matches — the import calls this on every projection
 * push, and a full-store rewrite (writeStore) is only worth it for a real
 * change. Never called on the primary.
 */
export async function alignTaskOrderFromSync(orderedIds: string[]): Promise<boolean> {
  if (orderedIds.length === 0) return false;
  return withWriteLock(async () => {
    const store = await readStore();
    const byId = new Map(store.tasks.map((t) => [t.id, t]));
    const aligned: Task[] = [];
    for (const id of orderedIds) {
      const t = byId.get(id);
      if (t) { aligned.push(t); byId.delete(id); }
    }
    for (const t of store.tasks) {
      if (byId.has(t.id)) aligned.push(t); // local-only rows keep relative order
    }
    const changed = aligned.some((t, i) => store.tasks[i]?.id !== t.id);
    if (!changed) return false;
    store.tasks = aligned;
    await writeStore(store);
    return true;
  });
}

/**
 * REPLICA-only registry sync: adopt the primary's custom-tier registry from
 * the pushed task projection. Whole-list replace, no label validation (the
 * primary already validated) and no CONFIG_CHANGED storm unless it changed.
 * Never called on the primary — its registry is user-owned.
 */
export async function replaceCustomTiersFromSync(tiers: CustomTierRecord[]): Promise<boolean> {
  return withWriteLock(async () => {
    const store = await readStore();
    const current = store.custom_tiers ?? [];
    const same = current.length === tiers.length
      && current.every((t, i) => t.id === tiers[i]?.id && t.label === tiers[i]?.label);
    if (same) return false;
    store.custom_tiers = tiers.map((t) => ({ id: t.id, label: t.label }));
    await writeStore(store);
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_tiers' }, ['web-ui']);
    return true;
  });
}

/** The registry half of the companion's task copy: projects, folders, custom tiers. */
export interface TaskReplicaRegistry {
  projects: Record<string, ProjectRecord>;
  task_groups: Record<string, TaskGroupRecord>;
  custom_tiers: CustomTierRecord[];
}

/**
 * PRIMARY: the canonical store as the companion's copy is made from it
 * (core/replication/task-replica.ts). Read-only: never mutate what this
 * returns. An unchanged row keeps its object identity between writes, so the
 * replica hashes only the rows that changed.
 */
let storeSnapshot: { gen: number; tasks: readonly Task[] } | null = null;
function snapshotOf(tasks: readonly Task[]): readonly Task[] {
  if (storeSnapshot?.gen !== taskStoreGen) storeSnapshot = { gen: taskStoreGen, tasks: sealedList([...tasks]) };
  return storeSnapshot.tasks;
}

/**
 * The canonical rows as a list that is never edited: the same sealed list (lib/frozen-list.ts) until the store changes,
 * then a new one (a copy of the row pointers, never of the rows). Read only. A memo keyed by a list
 * (task-tree-index.ts's tree index) holds for it, which taskStoreForReplica's list, patched in place,
 * cannot give. 2026-11-24: withTaskAsks copied every task (listTasks) on each threads read.
 */
export async function taskStoreSnapshot(): Promise<readonly Task[]> {
  const { tasks } = await readStoreView();
  return handed(snapshotOf(tasks as readonly Task[]));
}

/**
 * The canonical rows and registry for the replica and the host privacy pass: the cache's own frozen
 * task objects (FrozenTask), typed as Task for those modules' existing helpers. Read only: a change
 * throws (task-cache-rows.ts).
 */
export async function taskStoreForReplica(): Promise<{ tasks: readonly Task[]; registry: TaskReplicaRegistry }> {
  const store = await readStoreView();
  return {
    tasks: handed(store.tasks as readonly Task[]),
    registry: { projects: store.projects ?? {}, task_groups: store.task_groups ?? {}, custom_tiers: store.custom_tiers ?? [] },
  };
}

/**
 * REPLICA only (core/replication/task-replica-store.ts): make rows match the
 * primary's exactly. `rows` replace whole rows (no phase guard, no merge: the
 * primary's row is the truth), `removeIds` go, `order` is the primary's store
 * order (rows it does not name keep their relative order after it), and
 * `registry` replaces projects, folders and custom tiers. All of it is targeted
 * SQL in one transaction: an existing row keeps its place and a new one goes
 * last, an order moves only the rows out of place to the end
 * (replication/task-replica-order.ts), and a registry rewrites its own tables,
 * never the task rows. A row SQLite refuses (a constraint) is skipped and named
 * in `skipped`. Never called on the primary.
 */
export async function applyTaskReplica(change: {
  rows?: readonly Task[];
  removeIds?: readonly string[];
  order?: readonly string[];
  registry?: TaskReplicaRegistry;
}): Promise<{ written: number; removed: number; skipped: string[] }> {
  if (!isFollower()) throw new Error('Only a follower applies the leader task copy.');
  return taskReplicaApply.run(true, () => applyTaskReplicaNow(change));
}

async function applyTaskReplicaNow(change: Parameters<typeof applyTaskReplica>[0]): Promise<{ written: number; removed: number; skipped: string[] }> {
  await ensureInit();
  const rows = change.rows ?? [];
  const removeIds = change.removeIds ?? [];
  return withWriteLock(async () => {
    const out = { written: 0, removed: 0, skipped: [] as string[] };
    let moved: string[] = [];
    // On a host replica the apply connection is another connection than the shared one the cache is
    // checked on, so its commit moves the shared handle's data_version and would drop the whole cache
    // (a full rebuild of ~8,500 rows on the next read, on the host service's loop). The copy's one
    // writer in this process is this connection (replica/copy-guard.ts: the shared handle is
    // query_only), so when the cache was current while this transaction held the write lock, this
    // commit is the only change since: the cache takes it and stays. The check runs after this
    // transaction's first write (a deferred BEGIN takes the lock there): a foreign commit (a session's
    // stop hook writes the copy from its own process) that landed before it reads as a mismatch, and
    // the cache drops as before. Left open: a foreign commit in the microseconds between this commit
    // and the read after it (data_version cannot count commits).
    const shared = getDb();
    let ownCommitOnly = false;
    dbTransaction((handle) => {
      writeReplicaRows(handle, rows, removeIds, out);
      // The leader's order: only the rows out of place move (task-replica-order.ts), never the whole store.
      if (change.order) {
        const current = taskRowOrder(handle);
        moved = reappendRows(handle, rowsToReappend(current, change.order));
        // A leader permutation (or a row this side moved first) moves most rows: rare, and worth seeing.
        if (moved.length > 100) log.task.info('applyTaskReplica: the order moved many rows', { moved: moved.length, rows: current.length });
      }
      if (change.registry) writeRegistryTables(handle, change.registry);
      const wrote = out.written > 0 || out.removed > 0 || moved.length > 0 || !!change.registry;
      ownCommitOnly = wrote && inCopyApply() && shared !== null && taskStoreCache !== null
        && readDataVersion(shared) === taskStoreCacheDataVersion;
    });
    // The cached snapshot takes the same change (the rows, their new places, the registry) instead of a
    // full rebuild on the next read: a registry round alone used to drop all ~8,500 rows of it.
    if (ownCommitOnly && shared) {
      const now = readDataVersion(shared);
      if (rowShadowDataVersion === taskStoreCacheDataVersion) rowShadowDataVersion = now;
      taskStoreCacheDataVersion = now;
    }
    patchStoreCacheRows([...rows.map((r) => r.id), ...removeIds], { moveToEnd: moved, registry: !!change.registry });
    return out;
  });
}

/**
 * The copy's task ids in store order (rowid order), read from the id index alone. `SELECT id ...
 * ORDER BY rowid` walks the whole table (about 12,500 pages, 50 MB on a real copy) and, with the
 * pages cold, held a host service's loop 2.3 s inside the apply (2026-12-03 13:20Z, 630k page-ins);
 * the id index holds every (id, rowid) pair in a few hundred KB, so the read costs that instead.
 */
export function taskRowOrder(handle: Parameters<Parameters<typeof dbTransaction>[0]>[0]): string[] {
  const rows = handle.prepare('SELECT rowid AS r, id FROM tasks').all() as Array<{ r: number; id: string }>;
  rows.sort((a, b) => a.r - b.r);
  return rows.map((x) => x.id);
}

/** A replica's row copies, inside the caller's transaction: O(rows sent), every column bound (an absent field is a clear). */
function writeReplicaRows(
  handle: Parameters<Parameters<typeof dbTransaction>[0]>[0],
  rows: readonly Task[],
  removeIds: readonly string[],
  out: { written: number; removed: number; skipped: string[] },
): void {
  const select = handle.prepare('SELECT * FROM tasks WHERE id = ?');
  const statement = statementsOn(handle);
  const insert = handle.prepare(`INSERT INTO tasks (${INSERT_COLS.join(', ')}) VALUES (${INSERT_COLS.map((c) => `@${c}`).join(', ')})`);
  const del = handle.prepare('DELETE FROM tasks WHERE id = ?');
  for (const row of rows) {
    try {
      const bound = boundRow(rowFingerprint(row));
      const stored = select.get(row.id) as Record<string, unknown> | undefined;
      const changes = stored ? rowChanges(stored, bound) : null;
      if (changes) statement(`UPDATE tasks SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id: row.id });
      else if (!stored) insert.run(bound);
      out.written++;
    } catch (err) {
      out.skipped.push(row.id);
      log.task.warn('applyTaskReplica: row refused', { id: row.id, err: err instanceof Error ? err.message : String(err) });
    }
  }
  for (const id of removeIds) out.removed += del.run(id).changes;
}

/** Insert the named rows again, in order, so each takes the next highest rowid: the row's stored values, unchanged. */
function reappendRows(handle: Parameters<Parameters<typeof dbTransaction>[0]>[0], ids: readonly string[]): string[] {
  if (ids.length === 0) return [];
  const cols = (handle.prepare('PRAGMA table_info(tasks)').all() as Array<{ name: string }>).map((c) => c.name);
  const select = handle.prepare(`SELECT ${cols.join(', ')} FROM tasks WHERE id = ?`);
  const del = handle.prepare('DELETE FROM tasks WHERE id = ?');
  const insert = handle.prepare(`INSERT INTO tasks (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`);
  const moved: string[] = [];
  for (const id of ids) {
    const row = select.get(id) as Record<string, unknown> | undefined;
    if (!row) continue;
    del.run(id);
    insert.run(row);
    moved.push(id);
  }
  return moved;
}

/** Rename a custom tier. Same label validation as create (excluding self). */
export async function renameCustomTier(id: string, label: string): Promise<{ tier: CustomTierRecord; tiers: CustomTierRecord[] }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const existing = store.custom_tiers ?? [];
    const tier = existing.find((t) => t.id === id);
    if (!tier) throw new Error(`Tier not found: ${id}`);
    tier.label = validateTierLabel(label, existing, id);
    store.custom_tiers = existing;
    await writeStore(store);
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_tiers' }, ['web-ui']);
    return { tier, tiers: existing };
  });
}

/**
 * Delete a custom tier. Every task in it self-heals to satellite (focus_tier
 * cleared). Returns the remaining registry and how many tasks were moved.
 */
export async function deleteCustomTier(id: string): Promise<{ tiers: CustomTierRecord[]; moved: number }> {
  return withWriteLock(async () => {
    const store = await readStore();
    const existing = store.custom_tiers ?? [];
    if (!existing.some((t) => t.id === id)) throw new Error(`Tier not found: ${id}`);
    store.custom_tiers = existing.filter((t) => t.id !== id);

    const now = new Date().toISOString();
    const movedTasks: Task[] = [];
    for (const task of store.tasks) {
      if (task.focus_tier === id) {
        delete task.focus_tier;
        task.updated_at = now;
        movedTasks.push(task);
      }
    }

    await writeStore(store);
    // Three event channels, each with a distinct consumer — don't "simplify":
    // per-task TASK_UPDATED patches this client's task objects immediately;
    // focus_tiers makes every client refetch the REGISTRY (its handler returns
    // without pulling the pinned snapshot — see useFocusBar); focus_bar is what
    // drives cross-client membership/pin_order convergence. Delete is the only
    // registry op that changes membership, hence the extra emits vs create/rename.
    for (const task of movedTasks) {
      bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'internal' });
    }
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_tiers' }, ['web-ui']);
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_bar' }, ['web-ui']);
    return { tiers: store.custom_tiers, moved: movedTasks.length };
  });
}

/**
 * Set the focus tier for a pinned task.
 * 'focus' = current sprint, 'satellite' = needs doing soon (the default),
 * 'wait' = parked (someday, or blocked on something); a registered custom tier
 * id (ct_*) is also accepted, and a retired built-in name ('backlog') lands in
 * its successor. Anything else — including stale ids of deleted custom tiers —
 * self-heals to satellite (lenient by design: internal copy paths like session
 * fork pass through stale values and must not throw).
 */
export async function setFocusTier(taskId: string, requestedTier: string): Promise<TierResult> {
  const family = await pinFamilySwitch.on();
  return withWriteLock(async () => {
    const store = await readStore();
    const task = store.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (!task.pinned) throw new Error(`Task is not pinned: ${task.title}`);
    const moves = pinMoves(store);
    const tierBefore = moves.storedTier(task);

    const isCustom = (store.custom_tiers ?? []).some((t) => t.id === requestedTier);
    const tier = isCustom ? requestedTier : migrateFocusTier(requestedTier);
    if (BUILTIN_TIER_VALUES.includes(tier) || isCustom) {
      task.focus_tier = tier;
    } else {
      if (tier !== 'satellite') {
        log.task.warn('setFocusTier: unknown tier, self-healing to satellite', {
          taskId, tier,
        });
      }
      delete task.focus_tier;
    }
    task.updated_at = new Date().toISOString();
    // A write that leaves the task in its tier (a reorder's tier write) moves no family.
    const followers = family && moves.storedTier(task) !== tierBefore ? moves.follow([task]) : [];

    await writeStore(store);
    bus.emit(EventNames.TASK_UPDATED, { task, fields: ['focus_tier'] }, ['web-ui'], { source: 'internal' });
    for (const moved of followers) {
      bus.emit(EventNames.TASK_UPDATED, { task: moved, fields: ['pinned', 'pin_order', 'focus_tier'] }, ['web-ui'], { source: 'internal' });
    }
    bus.emit(EventNames.CONFIG_CHANGED, { key: 'focus_bar' }, ['web-ui']);

    return splitTiers(store);
  });
}

export interface PinTierBulkFailure {
  id: string;
  ok: false;
  /** 'not_found' (no task with that exact id) | 'complete' (a NEW pin on a done task). */
  error: string;
}

export interface PinTierBulkResult {
  /** Tasks whose pin state or tier actually changed (input order, deduped). */
  changed: Task[];
  failed: PinTierBulkFailure[];
  /** The full tier snapshot after the batch, same shape every focus route returns. */
  split: TierResult;
}

/**
 * Pin, retier or unpin many tasks in ONE store write: the folder/project menu's
 * "Pinned" row acts on every open task inside it (50+ is normal), and the
 * per-task routes would cost two requests each and starve the browser's
 * connection pool.
 *
 * `tier === null` unpins (togglePin's unpin branch per task, then one
 * compaction of the remaining pin_orders). A tier string pins the unpinned ones
 * at the bottom (nextPinOrder per task, so they keep the caller's order) and
 * retiers the pinned ones, with setFocusTier's storage rule (satellite = no
 * stored focus_tier). Unlike setFocusTier, an unknown tier THROWS before
 * anything is touched: this is a human request, not an internal copy path.
 *
 * Partial success by design: a missing id or a new pin on a completed task is
 * reported in `failed` and the rest still apply. A task already in the target
 * state is neither changed nor failed. Each named task's family follows it
 * (pin-family.ts) unless `family: false` asks for exactly these tasks (an Undo
 * putting back what one move took). Emits one TASK_UPDATED per changed task
 * (the replica outbox relays each as a pin-scoped op); CONFIG_CHANGED
 * 'focus_bar' is the route's job, once per batch.
 */
export async function setPinTierBulk(
  taskIds: string[],
  tier: string | null,
  opts: { family?: boolean } = {},
): Promise<PinTierBulkResult> {
  const ids = [...new Set(taskIds)];
  const family = opts.family !== false && await pinFamilySwitch.on();
  const result = await withWriteLock(async () => {
    const store = await readStore();
    const moves = pinMoves(store);
    const { customIds } = moves;

    // Resolve the stored value first: undefined = satellite (the default).
    let target: string | undefined | null = null;
    if (tier !== null) {
      const resolved = customIds.has(tier) ? tier : migrateFocusTier(tier);
      const known = customIds.has(resolved) || PIN_TIER_POLICY.some((entry) => entry.tier === resolved);
      if (!known) throw new Error(`Unknown tier "${tier}"`);
      target = BUILTIN_TIER_VALUES.includes(resolved) || customIds.has(resolved) ? resolved : undefined;
    }

    const byId = new Map(store.tasks.map((t) => [t.id, t]));
    const changed: Task[] = [];
    const failed: PinTierBulkFailure[] = [];
    // The named tasks this write moved: their families follow. One that was already where
    // the write wants it did not move, so its subtasks stay where they are.
    const roots: Task[] = [];

    for (const id of ids) {
      const task = byId.get(id);
      if (!task) {
        failed.push({ id, ok: false, error: 'not_found' });
        continue;
      }
      const outcome = moves.move(task, target);
      if (outcome === 'complete') {
        failed.push({ id, ok: false, error: 'complete' });
        continue;
      }
      if (outcome === 'changed') { roots.push(task); changed.push(task); }
    }
    if (family) changed.push(...moves.follow(roots));

    // Compact remaining pin orders, as togglePin's unpin does.
    if (tier === null && changed.length > 0) moves.compact();
    if (changed.length > 0) await writeStore(store);
    return { changed, failed, split: splitTiers(store) };
  });

  // fields: scopes the replica→primary op to the pin state, so a deleted
  // pin_order/focus_tier travels as an explicit clear (see togglePin).
  for (const task of result.changed) {
    bus.emit(EventNames.TASK_UPDATED, { task, fields: ['pinned', 'pin_order', 'focus_tier'] }, ['web-ui'], { source: 'internal' });
  }
  return result;
}

/**
 * A pin write that is not one of the three above (a queued write drained into its own row,
 * offline-merge/apply-fields.ts) moved `rootId`: its family follows it now. Returns the
 * followers that changed; the caller announces the board.
 */
export async function followPinMove(rootId: string): Promise<Task[]> {
  if (!await pinFamilySwitch.on()) return [];
  const followers = await withWriteLock(async () => {
    const store = await readStore();
    const root = store.tasks.find((t) => t.id === rootId);
    if (!root) return [];
    const moves = pinMoves(store);
    const changed = moves.follow([root]);
    if (changed.length === 0) return [];
    if (!root.pinned) moves.compact();
    await writeStore(store);
    return changed;
  });
  for (const task of followers) {
    bus.emit(EventNames.TASK_UPDATED, { task, fields: ['pinned', 'pin_order', 'focus_tier'] }, ['web-ui'], { source: 'internal' });
  }
  return followers;
}

// ── Tag helpers ──

/**
 * Scan all tasks and return unique tags sorted by frequency (for autocomplete).
 */
export async function getAllTags(): Promise<{ tag: string; count: number }[]> {
  const store = await readStoreView();
  const tagCounts = new Map<string, number>();
  for (const task of store.tasks) {
    if (task.tags) {
      for (const tag of task.tags) {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      }
    }
  }
  return [...tagCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);
}

// ── Reorder methods ──

/**
 * Reorder tasks within one project group ('' = Inbox).
 * `orderedIds` must contain exactly the IDs of all tasks matching the group.
 * Tasks are rearranged in-place at their original index slots in the store array.
 */
export async function reorderTasks(
  project: string,
  orderedIds: string[],
): Promise<void> {
  return withWriteLock(async () => {
  const store = await readStore();

  // Find tasks belonging to this group, preserving their store indices.
  // Case-INSENSITIVE: project identity ignores case everywhere else (NOCASE PK),
  // so an exact match here silently resolved to zero entries whenever the caller's
  // spelling differed from the stored one — and the reorder became a no-op.
  // '' (an older client's Inbox) and the Inbox's name are one group.
  const groupKey = projectOrInbox(project).toLowerCase();
  const groupEntries: { index: number; task: Task }[] = [];
  for (let i = 0; i < store.tasks.length; i++) {
    const t = store.tasks[i];
    if (projectOrInbox(t.project).toLowerCase() === groupKey) {
      groupEntries.push({ index: i, task: t });
    }
  }

  if (groupEntries.length === 0 && orderedIds.length > 0) {
    // Was a silent no-op: ids were supplied but nothing matched the group, so the
    // user's drag simply didn't persist and nothing said why.
    log.task.warn('reorderTasks: no tasks matched the project group, reorder dropped', {
      project, requestedIds: orderedIds.length,
    });
    return;
  }

  const groupIds = new Set(groupEntries.map((e) => e.task.id));

  // Deduplicate orderedIds (keep first occurrence)
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (const id of orderedIds) {
    if (!seen.has(id)) {
      seen.add(id);
      deduped.push(id);
    }
  }

  // Self-healing: reconcile orderedIds with actual group instead of throwing.
  // This handles transient inconsistencies from concurrent operations, race
  // conditions between frontend optimistic updates and backend state, etc.
  // - Drop IDs from orderedIds that aren't in the group (stale/removed tasks)
  // - Append group IDs missing from orderedIds at the end (newly added tasks)
  const reconciledIds: string[] = [];
  for (const id of deduped) {
    if (groupIds.has(id)) {
      reconciledIds.push(id);
    }
  }
  const reconciledSet = new Set(reconciledIds);
  for (const entry of groupEntries) {
    if (!reconciledSet.has(entry.task.id)) {
      reconciledIds.push(entry.task.id);
    }
  }

  if (reconciledIds.length !== groupEntries.length) {
    // Should never happen after reconciliation, but guard just in case
    log.task.warn('reorderTasks: reconciliation mismatch, skipping reorder', {
      project, reconciledCount: reconciledIds.length, groupCount: groupEntries.length,
    });
    return;
  }

  // Build a map from id → task for quick lookup
  const taskById = new Map(groupEntries.map((e) => [e.task.id, e.task]));

  // Place reordered tasks back into their original index slots
  const indices = groupEntries.map((e) => e.index);
  for (let i = 0; i < reconciledIds.length; i++) {
    store.tasks[indices[i]] = taskById.get(reconciledIds[i])!;
  }

  await writeStore(store);
  });
}

// ── Sync adapter methods ──

/**
 * Add a fully-formed task (used by sync pull to create local tasks from remote).
 * Bypasses defaults — caller provides all fields. Does NOT trigger auto-push.
 * Plugins use task.ext for deduplication via a lookup key convention.
 */
export async function addTaskFull(taskData: Omit<Task, 'id'>): Promise<Task> {
  await firstPushesSettled(taskData.source);
  return withWriteLock(async () => {
  // Guard: never create tasks with missing or empty titles (e.g. from partial delta responses)
  if (!taskData.title || taskData.title.trim() === '') {
    throw new Error('addTaskFull: refusing to create task with empty title');
  }
  // PERMANENT guard: the `.metadata_project` / `.metadata_category` sentinel task
  // shape is retired — project settings live in the task_projects registry row's
  // metadata blob. The v5 migration absorbed and DELETED those rows, but the
  // remote twins still exist in providers' lists, so every pull would re-import
  // them as phantom tasks. Refusing here (not filtering at read time) keeps the
  // shape uncreatable for good. Callers on the pull path already log-and-skip
  // a create rejection, which is exactly the desired outcome.
  if (isRetiredSentinelTitle(taskData.title)) {
    log.task.warn('addTaskFull: refusing retired .metadata sentinel task', {
      title: taskData.title, source: taskData.source, project: taskData.project,
    });
    throw new Error(
      `addTaskFull: refusing to create retired sentinel task "${taskData.title}" — ` +
      `project settings live in the task_projects registry, not a .metadata task`,
    );
  }

  const store = await readStore();

  // Plugin-generic dedup: find an existing task with matching ext data.
  // Plugins store a unique remote ID in task.ext (e.g. ext['ms-todo'].id). The id alone joins the two:
  // a title is no identity, two items of one list may share it.
  if (taskData.ext && Object.keys(taskData.ext).length > 0) {
    const pulledIds = remoteIdsFromExt(taskData.source, taskData.ext).ids;
    const existing = store.tasks.find((t) => {
      if (t.source !== taskData.source || !t.ext) return false;
      if (pulledIds.length && remoteIdsFromExt(t.source, t.ext).ids.some((id) => pulledIds.includes(id))) return true;
      // Match on first shared key with equal value
      for (const [key, val] of Object.entries(taskData.ext!)) {
        if (val != null && t.ext[key] != null && t.ext[key] === val) return true;
      }
      return false;
    });
    if (existing && pulledBeforeOwnPush(existing, pulledIds)) {
      existing.ext = { ...existing.ext, ...taskData.ext };
      if (taskData.external_url) existing.external_url = taskData.external_url;
      await writeStore(store);
      return existing;
    }
    if (existing) {
      const priorPhase = existing.phase;
      existing.title = taskData.title;
      if (taskData.phase) {
        applyPhase(existing, taskData.phase);
      } else if (taskData.status) {
        applyPhase(existing, phaseFromStatus(taskData.status));
      }
      existing.priority = sanitizePriority(taskData.priority);
      // Guarded like the date fields below: a pull partial with no/empty project
      // (e.g. mapToLocal's '' for an Inbox-routed list) must not move an existing
      // synced task to Inbox — '' is structurally local-only, so that write would
      // strand the task (pushTask refuses Inbox) with sync_error on every tick.
      // A pulled list named like the Inbox is the same: the Inbox takes no synced task.
      if (taskData.project !== undefined && !isInboxProject(taskData.project)) {
        existing.project = taskData.project.trim();
      }
      existing.ext = { ...existing.ext, ...taskData.ext };
      // Dedup-merge is a sync-pull write path too — a full pull re-imports the
      // remote twin, so the same day-precision echo guard applies here.
      if (taskData.due_date !== undefined &&
          !isDayPrecisionEcho(existing.due_date, taskData.due_date)) {
        existing.due_date = taskData.due_date;
      }
      if (taskData.start_date !== undefined &&
          !isDayPrecisionEcho(existing.start_date, taskData.start_date)) {
        existing.start_date = taskData.start_date;
      }
      if (taskData.end_date !== undefined &&
          !isDayPrecisionEcho(existing.end_date, taskData.end_date)) {
        existing.end_date = taskData.end_date;
      }
      if (taskData.completed_at !== undefined) existing.completed_at = taskData.completed_at;
      if (taskData.external_url) existing.external_url = taskData.external_url;
      existing.updated_at = taskData.updated_at ?? new Date().toISOString();
      await writeStore(store);
      emitPhaseChanged(existing, priorPhase, 'sync');
      return existing;
    }
  }

  // A remote item whose id a task here released (turned local, moved to another service) or
  // deleted is never imported again, whichever pull path asks (the reconciler checks the same;
  // a plugin's own delta pull reaches here through ctx.addTask).
  if (taskData.source && taskData.source !== 'local') {
    const blocked = remoteIdsFromExt(taskData.source, taskData.ext).ids.find((rid) => isRemoteIdBlocked(taskData.source, rid));
    if (blocked) {
      throw new Error(`addTaskFull: refusing to import ${taskData.source} item ${blocked}: a task here released or deleted it`);
    }
  }

  // Pull-guard, re-keyed to the project registry: a sync pull must not create a
  // task inside a project another provider owns (e.g. ms-todo rows landing in a
  // project reserved for a different plugin). Inbox is local-only by rule.
  const pulledProject = (taskData.project ?? '').trim();
  // Retired grouping names ('Quick Start'/'Inbox') are Inbox, never projects —
  // same rule as routePulledListToProject. Without this, a provider whose
  // remote side still carries the retired tag re-mints the registry row here
  // on every pull (observed 2026-08-05: 7 tasks + a claimed 'Quick Start' row
  // resurrected minutes after the v5 data repair deleted them).
  // A LOCAL import naming the Inbox is filed there like any local task (the Inbox is a
  // real project now); a synced one still needs another project (below).
  if (pulledProject &&
      (isRetiredQuickStartGroup(pulledProject) || (isLegacyInboxGroup(pulledProject) && taskData.source !== 'local'))) {
    throw new Error(
      `addTaskFull: refusing to create task "${taskData.title}" under retired group "${pulledProject}" — ` +
      `that name is Inbox now, and provider-synced tasks need a real project`,
    );
  }
  // Tombstone gate — the SAME rule, for a project the human deleted rather than
  // one the v5 migration retired. A pull naming it must not re-mint the row (that
  // is exactly how a project deleted at 21:15 came back at 21:21); a renamed one
  // is followed to its survivor.
  const pullDecision = resolveProjectForRegistryWrite(store.projects ?? {}, pulledProject, 'sync-pull');
  if (!isInboxProject(pulledProject) && pullDecision.blocked) {
    throw new Error(
      `addTaskFull: refusing to create task "${taskData.title}" under deleted project "${pulledProject}" — ` +
      `that project was removed here; re-create it if you want this item back`,
    );
  }
  const incomingProject = pullDecision.project;
  if (isInboxProject(incomingProject)) {
    if (taskData.source !== 'local') {
      throw new Error(
        `addTaskFull: refusing to create ${taskData.source} task "${taskData.title}" in Inbox — ` +
        `provider-synced tasks need a project`,
      );
    }
  } else if (store.projects) {
    const key = Object.keys(store.projects).find(
      (k) => k.toLowerCase() === incomingProject.toLowerCase(),
    );
    if (key && store.projects[key].source !== taskData.source) {
      throw new Error(
        `addTaskFull: project "${incomingProject}" is claimed by ${store.projects[key].source}, ` +
        `refusing to create ${taskData.source} task "${taskData.title}" in it`,
      );
    }
  }

  const task: Task = {
    id: generateId(),
    ...taskData,
    project: incomingProject,
    priority: sanitizePriority(taskData.priority),
  };

  // Register a project a pull just introduced, so its claim is recorded and the
  // UI/Personal AI see it as a real project rather than an implicit one.
  let createdProject: { name: string; source: TaskSource } | undefined;
  if (incomingProject) {
    const projects = store.projects ?? {};
    const key = Object.keys(projects).find((k) => k.toLowerCase() === incomingProject.toLowerCase());
    if (key) {
      // Canonical spelling wins so a remote casing change can't split the project.
      task.project = key;
    } else {
      store.projects = { ...projects, [incomingProject]: { source: task.source } };
      createdProject = { name: incomingProject, source: task.source };
    }
  }

  store.tasks.push(task);
  await writeStore(store);
  if (createdProject) emitProjectCreated(createdProject.name, createdProject.source);
  // Its text came from the service: pushing it back sends nothing new (private-tasks/push-check.ts).
  if (task.source && task.source !== 'local') {
    const { approveOutsideText } = await import('./private-tasks/push-check.js');
    await approveOutsideText(task.id, { title: task.title, description: task.description, note: task.note, summary: task.summary }, task.source);
  }
  return task;
  });
}

/** Compare update fields against current task state. */
function hasFieldChanges(task: Task, updates: Record<string, unknown>): boolean {
  for (const [key, value] of Object.entries(updates)) {
    if (key === 'id') continue;
    const current = (task as any)[key];
    // Fast path: identical references or both primitive-equal
    if (current === value) continue;
    // null and undefined both mean "field absent" (a patch uses null as the
    // explicit-clear marker; the store never holds it) — not a real change.
    if ((current === undefined || current === null) && (value === undefined || value === null)) continue;
    // Deep compare for objects (handles key-order differences in ext, etc.)
    if (typeof current === 'object' && typeof value === 'object') {
      if (stableStringify(current) !== stableStringify(value)) return true;
    } else {
      return true; // primitives that aren't === are different
    }
  }
  return false;
}

function stableStringify(v: unknown): string {
  if (v === null || v === undefined) return String(v);
  if (typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const sorted = Object.keys(v as Record<string, unknown>).sort();
  return '{' + sorted.map(k => JSON.stringify(k) + ':' + stableStringify((v as Record<string, unknown>)[k])).join(',') + '}';
}

/**
 * Post-Object.assign cleanup: a patch uses `null` as the explicit-clear marker
 * (written through to SQL NULL by taskToRow), but the in-memory Task contract
 * is "absent field = undefined". Keep the returned/emitted object consistent
 * with what rowToTask would produce on the next read.
 */
function normalizeNullClears(task: Task): void {
  const rec = task as unknown as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (rec[key] === null) delete rec[key];
  }
}

/**
 * True when an incoming day-precision date (due_date OR start_date) is just
 * the existing time-level value truncated to its UTC date part. External task
 * trackers only store day precision, so every push of a time-level value comes
 * back on the next pull as `YYYY-MM-DD` — an echo, not a user edit. Applying
 * it would strip the time the user set (e.g. the "8h" quick pill); for
 * start_date that instantly un-defers the task from the Now view.
 */
function isDayPrecisionEcho(existing: string | undefined, incoming: unknown): boolean {
  return typeof incoming === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(incoming) &&
    typeof existing === 'string' && existing.includes('T') &&
    existing.slice(0, 10) === incoming;
}

/**
 * Apply the terminal-phase guard + dirty check + phase↔status derivation to a
 * task/updates pair. Returns the canonicalized update dict that should be
 * persisted, or `null` if the update is a no-op (nothing changed).
 *
 * Extracted from the old updateTaskRaw body so both the single-row path and
 * the bulk path can reuse identical semantics. Must NEVER mutate `task` or
 * `updates` — it works on a shallow copy of the patch.
 */
function prepareRawUpdate(
  task: Task,
  updates: TaskRawPatch,
  opts?: { reopenTerminal?: boolean; leaveHeld?: boolean; pulledTags?: boolean; pluginRunMarker?: boolean; source?: string; writer?: Parameters<typeof parkOnUserAsk>[2]; closedAt?: string; byReport?: MovingReport },
): Partial<Task> | null {
  const { id: _ignoreId, ...safeUpdates } = updates as Record<string, unknown>;
  // A raw write never gives a task an outside service it was not on, because that would publish
  // its content without an explicit choice. Taking it off one (`'local'`) is allowed; only
  // releaseSyncHold, a person's Sync or the privacy gate's verdict, sends a task to a service.
  if (safeUpdates.source !== undefined && safeUpdates.source !== task.source && safeUpdates.source !== 'local') {
    log.task.warn('raw write tried to give a task another outside service: source dropped', {
      taskId: task.id, from: task.source, to: String(safeUpdates.source),
    });
    delete safeUpdates.source;
  }
  // The folder's place (Task.cwd_place) goes with its folder: a raw write that changes or clears the
  // folder without naming a host (a sync pull, a replica's queued write, an older caller) leaves it
  // not known, never the old folder's host. Named, it is normalized.
  if (safeUpdates.cwd !== undefined) {
    const next = (safeUpdates.cwd as string | null) || undefined;
    if (!next) safeUpdates.cwd_place = null;
    else if (!('cwd_place' in safeUpdates) && next !== task.cwd) safeUpdates.cwd_place = null;
  }
  if (safeUpdates.cwd_place && typeof safeUpdates.cwd_place === 'object') safeUpdates.cwd_place = placeOf(safeUpdates.cwd_place as FolderPlace);
  // Where an own-folder node runs (Task.node_place): normalized and stamped as a folder place is.
  if (safeUpdates.node_place && typeof safeUpdates.node_place === 'object') {
    const { cwd: _none, ...place } = placeOf({ ...(safeUpdates.node_place as FolderPlace), cwd: '' });
    safeUpdates.node_place = place;
  }
  if (safeUpdates.priority !== undefined) {
    safeUpdates.priority = sanitizePriority(safeUpdates.priority as string);
  }
  if (Array.isArray(safeUpdates.tags)) {
    const sync = opts?.pulledTags ? registry.get(task.source)?.sync : undefined;
    if (sync?.mergePulledTags) safeUpdates.tags = sync.mergePulledTags(task, safeUpdates.tags as string[]);
    safeUpdates.tags = normalizeTags(safeUpdates.tags as string[]);
  }
  // No raw tag write (a sync pull, the outbox, the offline merge) puts a program run's marker on or
  // takes it off (types.ts PLUGIN_RUN_TAG): kept as it is on the row this write is applied to, inside
  // its write lock. Only a program's takeover of its imported run passes `pluginRunMarker`.
  if (!opts?.pluginRunMarker && (Array.isArray(safeUpdates.tags) || safeUpdates.tags === null)) {
    const kept = keepPluginRunMarker(task.tags, (safeUpdates.tags ?? []) as string[]);
    if (kept.length || safeUpdates.tags !== null) safeUpdates.tags = kept;
  }
  // A watch stopped on any raw path (the offline merge, the outbox) takes the Org pins it was
  // carried over from too (org-pins.ts), as updateTask does, or the next boot watches it again.
  if ('watched_at' in safeUpdates && !safeUpdates.watched_at && task.org_pins?.length) {
    (safeUpdates as Record<string, unknown>).org_pins = null;
  }
  // Watching and Background hold a task one at a time on the raw paths too (a replica's outbox
  // carries only the field it touched): the mark written ends the other, as updateTask does.
  const raw = safeUpdates as Record<string, unknown>;
  if (raw.background_at && !('watched_at' in raw) && task.watched_at) {
    raw.watched_at = null;
    if (task.org_pins?.length) raw.org_pins = null;
  }
  if (raw.watched_at && !('background_at' in raw) && task.background_at) raw.background_at = null;
  // Day-precision echo guard: sync pull must not downgrade a time-level
  // due_date/start_date to its own truncated day (a genuinely different day
  // still applies). Human edits go through updateTask() and are unaffected.
  if (isDayPrecisionEcho(task.due_date, safeUpdates.due_date)) {
    delete safeUpdates.due_date;
  }
  if (isDayPrecisionEcho(task.start_date, safeUpdates.start_date)) {
    delete safeUpdates.start_date;
  }
  if (isDayPrecisionEcho(task.end_date, safeUpdates.end_date)) {
    delete safeUpdates.end_date;
  }
  // Terminal phase guard: sync pull cannot overwrite COMPLETE
  // (reopening a completed task takes a deliberate updateTask with source='api',
  // or the ONE session trigger that means "someone sent this task more work":
  // applySessionPhase('session:input') passes reopenTerminal — see phase.ts).
  const incomingPhase = (safeUpdates.phase as TaskPhase | undefined)
    ?? (safeUpdates.status ? phaseFromStatus(safeUpdates.status as TaskStatus) : undefined);
  if (TERMINAL_PHASES.has(task.phase) && incomingPhase && !TERMINAL_PHASES.has(incomingPhase)) {
    if (opts?.reopenTerminal) {
      // Leaving COMPLETE un-completes the task: applyPhase() clears completed_at
      // on the updateTask path, and a reopened row that still carries a
      // completion timestamp would keep counting as finished in every
      // completed_at-based query and "done on <date>" label. null is the
      // explicit-clear marker (SQL NULL); an explicit caller value wins.
      if (safeUpdates.completed_at === undefined) {
        (safeUpdates as Record<string, unknown>).completed_at = null;
      }
      if (safeUpdates.reopens === undefined) safeUpdates.reopens = (task.reopens ?? 0) + 1;
      // The first completion outlives the reopen (phaseDerivedFields' twin), also for a task completed before it was kept.
      if (safeUpdates.first_completed_at === undefined && task.completed_at && !task.first_completed_at) safeUpdates.first_completed_at = task.completed_at;
      // A Done status is no longer true either (phaseDerivedFields' twin); the sync derives it again.
      if (safeUpdates.user_status === undefined && task.user_status?.state === 'done') {
        (safeUpdates as Record<string, unknown>).user_status = null;
      }
      // Who closed it goes with the close (phaseDerivedFields' twin).
      if (task.completed_by_person) (safeUpdates as Record<string, unknown>).completed_by_person = null;
      if (task.person_closed_at) (safeUpdates as Record<string, unknown>).person_closed_at = null;
      // What its report asked before a close that stood is over (phaseDerivedFields' twin).
      if (safeUpdates.status_report === undefined) {
        const report = reportAfterReopen(task.status_report, task.completed_at, new Date().toISOString());
        if (report) safeUpdates.status_report = report;
      }
    } else {
      log.task.warn('terminal phase guard (raw): blocked sync phase change', {
        taskId: task.id, currentPhase: task.phase, requestedPhase: incomingPhase,
      });
      delete safeUpdates.phase;
      delete safeUpdates.status;
      delete safeUpdates.completed_at;
    }
  }
  // A raw write that completes the task stores it as Done, as applyPhase does (phaseDerivedFields):
  // a completed task is verified, and its last open words must not stay on the row.
  if (!TERMINAL_PHASES.has(task.phase) && incomingPhase && TERMINAL_PHASES.has(incomingPhase) && !task.first_completed_at
    && safeUpdates.first_completed_at === undefined) {
    safeUpdates.first_completed_at = (typeof safeUpdates.completed_at === 'string' && safeUpdates.completed_at) || task.completed_at || new Date().toISOString();
  }
  if (!TERMINAL_PHASES.has(task.phase) && incomingPhase && TERMINAL_PHASES.has(incomingPhase) && safeUpdates.completions === undefined) {
    safeUpdates.completions = withCompletion(task, (typeof safeUpdates.completed_at === 'string' && safeUpdates.completed_at) || new Date().toISOString());
  }
  if (!TERMINAL_PHASES.has(task.phase) && incomingPhase && TERMINAL_PHASES.has(incomingPhase) && safeUpdates.user_status === undefined) {
    (safeUpdates as Record<string, unknown>).user_status = { state: 'done' };
  }
  // Who closed it (applyPhase's twin): a person's own close, as his close on the companion or through
  // a host replays here. Only a write of this server's own says who wrote (`writer`).
  if (opts?.writer?.person && !TERMINAL_PHASES.has(task.phase) && incomingPhase && TERMINAL_PHASES.has(incomingPhase)) {
    safeUpdates.completed_by_person = true;
    safeUpdates.person_closed_at = opts.closedAt ?? new Date().toISOString();
  }
  // Their own park (applyPhase's twin), gone with the wait.
  if (opts?.writer?.person && incomingPhase === 'WAITING') safeUpdates.person_parked_at = opts.closedAt ?? new Date().toISOString();
  // Held-phase guard (raw twin of updateTask's heldPhaseBlocks): a pull may
  // close a WAITING task, never wake it. The session machine passes leaveHeld:
  // a new turn or a prompt for the human is exactly the wait's exit.
  if (HELD_PHASES.has(task.phase) && incomingPhase && incomingPhase !== task.phase
    && !TERMINAL_PHASES.has(incomingPhase) && !opts?.leaveHeld) {
    log.task.info('held phase guard (raw): blocked sync phase change', {
      taskId: task.id, currentPhase: task.phase, requestedPhase: incomingPhase,
    });
    delete safeUpdates.phase;
    delete safeUpdates.status;
  }
  // A task asking the user stays Needs you: a raw park is Walnut's or a session's, never his pick
  // (user-ask-park.ts; a phone's replayed pick names its source).
  // Judged only for a write of this server's own (updateTaskRaw), never a copy of rows another
  // server or service already wrote (updateTasksBulk: sync pulls, the follower's projection).
  const userAskPark = opts?.writer ? parkOnUserAsk(task, (safeUpdates.phase as TaskPhase | undefined)
    ?? (safeUpdates.status ? phaseFromStatus(safeUpdates.status as TaskStatus) : undefined), opts.writer) : null;
  if (userAskPark) {
    log.task.info('park not applied (raw): the task asks the user', { taskId: task.id, currentPhase: task.phase, source: opts?.source });
    // Its clock goes, and its unread mark stays as it was: a routine's fire turn ending here every
    // few minutes must not light it again each time (its thread is what he reads).
    delete safeUpdates.status;
    delete (safeUpdates as Record<string, unknown>).wait_until;
    delete (safeUpdates as Record<string, unknown>).unread;
    if (userAskPark === 'NEED_ACTION') safeUpdates.phase = 'NEED_ACTION';
    else delete safeUpdates.phase;
  }
  if (task.person_parked_at && typeof safeUpdates.phase === 'string' && !HELD_PHASES.has(safeUpdates.phase as TaskPhase)) {
    (safeUpdates as Record<string, unknown>).person_parked_at = null;
  }
  // wait_until belongs to WAITING alone (applyPhase does this on the other path),
  // and a task entering WAITING with no clock named gets the default one.
  if (task.phase === 'WAITING' && typeof safeUpdates.phase === 'string' && safeUpdates.phase !== 'WAITING'
    && safeUpdates.wait_until === undefined && task.wait_until !== undefined) {
    (safeUpdates as Record<string, unknown>).wait_until = null;
  } else if (task.phase !== 'WAITING' && safeUpdates.phase === 'WAITING' && safeUpdates.wait_until === undefined) {
    // Back to a wait a turn only interrupted: its own clock, not a new default (task-wait-resume.ts).
    (safeUpdates as Record<string, unknown>).wait_until = returningWaitUntil(task.id, defaultWaitUntil) ?? null;
  }

  // Every task has a project: a raw write clearing it files the task in the Inbox (the
  // row's own backstop is taskToRow; this keeps the in-memory task and its event the same).
  if ('project' in safeUpdates && (safeUpdates.project === null || (typeof safeUpdates.project === 'string' && isInboxProject(safeUpdates.project)))) {
    (safeUpdates as Record<string, unknown>).project = INBOX_PROJECT;
  }

  // A folder never follows a task across projects (raw twin of the updateTask
  // rule): a sync-driven project move drops the membership. `null` is the
  // payload explicit-clear marker (taskToRow drops the key from the blob).
  if (
    typeof safeUpdates.project === 'string' &&
    !sameProject(safeUpdates.project, task.project) &&
    task.group_id && safeUpdates.group_id === undefined
  ) {
    (safeUpdates as Record<string, unknown>).group_id = null;
  }

  // A summary another raw writer replaces (a sync pull, a replica op) no longer has the old writer.
  if (typeof safeUpdates.summary === 'string' && safeUpdates.summary !== task.summary
    && safeUpdates.summary_session_id === undefined && task.summary_session_id) {
    (safeUpdates as Record<string, unknown>).summary_session_id = null;
  }

  // A report of this server's own keeps the time each of its sentences was written; a copied row carries its own times.
  if (opts?.writer && safeUpdates.status_report) {
    safeUpdates.status_report = withWrittenTimes(safeUpdates.status_report as StatusReport, task.status_report);
  }

  // Dirty check: skip disk write + event if nothing actually changed
  if (!hasFieldChanges(task, safeUpdates)) {
    return null;
  }

  // Derive phase↔status consistency when only one side is provided. We don't
  // know the merged task's phase/status without applying the patch first, so
  // do a cheap Object.assign into a local copy to resolve the derivation.
  const merged: Task = { ...task, ...(safeUpdates as Partial<Task>) };
  if (safeUpdates.status && !safeUpdates.phase) {
    if (merged.status !== deriveStatusFromPhase(task.phase)) {
      safeUpdates.phase = phaseFromStatus(merged.status);
    }
  } else if (safeUpdates.phase && !safeUpdates.status) {
    merged.status = deriveStatusFromPhase(merged.phase);
    safeUpdates.status = merged.status;
  }
  if (safeUpdates.phase && safeUpdates.phase !== task.phase) {
    safeUpdates.phase_changed_at = new Date(Math.max(Date.now(), (Date.parse(task.phase_changed_at ?? '') || 0) + 1)).toISOString();
    const own = opts?.byReport && reportWithOwnMove(merged.status_report, opts.byReport, safeUpdates.phase_changed_at as string);
    if (own) safeUpdates.status_report = own;
  }
  return safeUpdates as Partial<Task>;
}

/** A task's text kept masked (credential-originals.ts): its title as written titles are, its note and summary as summaries are. */
/**
 * A title by the rule for written titles; a note and a summary keep the words a person or an agent wrote, and only
 * the lines masked before they came (the self-report's) stay masked, redone by a better rule (credential-originals.ts).
 */
const TASK_MASKED_FIELDS = { title: 'written', note: 'upstream', summary: 'upstream' } as const;

function maskTaskText(id: string, field: keyof typeof TASK_MASKED_FIELDS, text: string): string {
  return keepMasked({ kind: 'task', key: id, field }, text, TASK_MASKED_FIELDS[field]);
}

/** textMoved for a masked field. The stored text is the masked one, so a repeat of a save finds that; nothing is kept or dropped here. */
function maskedTextMoved(id: string, field: 'note' | 'summary', current: string | undefined, next: string, expectedHash: unknown): TextMovedError | null {
  return textMoved(current, next, expectedHash) && textMoved(current, maskedPreview({ kind: 'task', key: id, field }, next), expectedHash);
}

/** The task store's masked fields, for credential-originals.ts to redo when the rule changes. */
export const taskMaskedStore: MaskedStore = {
  kind: 'task',
  fields: TASK_MASKED_FIELDS,
  async *scan() {
    const store = await readStoreView();
    for (const t of store.tasks) {
      for (const field of Object.keys(TASK_MASKED_FIELDS) as Array<keyof typeof TASK_MASKED_FIELDS>) {
        const live = t[field];
        if (typeof live === 'string' && live) yield { key: t.id, field, live };
      }
    }
  },
  async write(key, field, expected, next) {
    const f = field as keyof typeof TASK_MASKED_FIELDS;
    const { changed } = await updateTaskRaw(key, (current) => (current[f] === expected ? { [f]: next } : null), { emitEvent: true });
    return changed;
  },
};

/** What a raw write may ask of updateTaskRaw (updateTasksRaw takes only emitEvent and source). */
export interface TaskRawWriteOptions {
  emitEvent?: boolean;
  push?: boolean;
  source?: string;
  shouldUpdate?: (current: Readonly<Task>) => boolean;
  /** Let this write move the task OUT of a terminal phase (and clear
   *  completed_at). Only applySessionPhase('session:input') sets it — a new
   *  message to a completed task's session reopens the task. Sync pulls and
   *  every other raw caller stay blocked by the terminal guard. */
  reopenTerminal?: boolean;
  /** Let this write move the task OUT of a held phase (WAITING) to something
   *  other than COMPLETE. The session machine sets it (a new turn, a prompt
   *  that needs the human); sync pulls stay blocked by the held-phase guard. */
  leaveHeld?: boolean;
  /** The write is a person's own (a phone's pick replayed): his park of a task that asks him applies (user-ask-park.ts). */
  byPerson?: boolean;
  /** Whether the task asks the user, read fresh by the caller (user-ask-park.ts asksUserFresh), over the stored row's. */
  asksUser?: boolean;
  /** The report whose own phase move this is: marked on it in this write (user-status.ts reportWithOwnMove). */
  byReport?: MovingReport;
  /** The session whose call made this write, carried on the phase event so a notice
   *  it causes skips its own author (updateTask's actorSid). */
  actorSid?: string;
  /** The time this ONE row's changed fields are stamped at (a journal replay's shifted
   *  time, task-field-times.ts), instead of now. Writes the events cause stamp now. */
  fieldTimes?: FieldStamp;
  /** A write that moves the task to COMPLETE ends its sessions the way completeTask
   *  does (autoCompleteTaskSessions; `actorSid`'s own session at its turn end). The
   *  offline drain replays a session's away task_complete through here. */
  completeSessions?: boolean;
  pulledTags?: boolean;
  /** INTERNAL: this write may put on or take off PLUGIN_RUN_TAG (prepareRawUpdate): only a
   *  program's takeover of its imported run (external-session-import.ts adoptImportedTask). */
  pluginRunMarker?: boolean;
}

/**
 * Update a task by exact ID with raw partial fields. O(1) single-row UPDATE —
 * no full-store rewrite (unlike updateTask).
 *
 * By default it is silent (no TASK_UPDATED event, no plugin push) so sync-pull
 * callers don't trigger sync loops. Pass `opts.emitEvent`/`opts.push` to opt in:
 * used by applySessionPhase so hot-path phase transitions stay O(1) yet still
 * notify the UI and sync to external trackers.
 *
 * Returns { changed, task } — `task` is the post-update row when changed.
 */
export async function updateTaskRaw(
  id: string,
  /** The patch, or a function of the CURRENT row for a read-modify-write of one
   *  row under the lock (a merge into `ext`, a clear conditioned on the stored
   *  value). Returning null writes nothing. */
  updates: TaskRawPatch | ((current: Readonly<Task>) => TaskRawPatch | null),
  opts?: TaskRawWriteOptions,
): Promise<{ changed: boolean; task?: Task }> {
  await ensureInit();
  await placeMachineReady();
  let rawOldPhase: TaskPhase | undefined;
  // The fields this write set, named on its event: the companion's outbox sends exactly these (phase.ts phaseWriteFields).
  let rawWritten: string[] = [];
  const updated = await withWriteLock(async () => {
    const db = getDb()!;
    const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!row) return undefined;
    const task = rowToTask(row);
    // Judged on the row as read under the lock, before any transaction: a write that changes no
    // column opens none.
    const judged = judgeRawRow(task, updates, opts);
    if (!judged) return undefined;
    rawOldPhase = judged.oldPhase;
    rawWritten = judged.written;
    dbTransaction((handle) => {
      const currentRow = handle.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      if (!currentRow) throw new Error(`Task ${id} disappeared before its update.`);
      assertTaskHistoryRowReadable(currentRow);
      const current = rowToTask(currentRow);
      judged.write((sql) => handle.prepare(sql), currentRow, current);
      Object.assign(task, current);
    });
    patchStoreCacheRows([id]); // targeted write on our own connection — see patchStoreCacheRows
    // Return the merged post-update task so callers can emit / push without re-reading.
    Object.assign(task, judged.prepared);
    normalizeNullClears(task);
    return task;
  });

  if (!updated) return { changed: false };

  // Optional side-effects (outside the lock — push re-acquires it). Defaults off
  // to preserve the silent contract for sync-pull callers.
  // Fire-and-forget (unlike updateTask which awaits + throws): callers here are
  // hot-path phase transitions that must not block on network. Push failures
  // stay visible because autoPushIfConfigured stamps task.sync_error and emits
  // its own TASK_UPDATED internally on every failure path — the UI still shows
  // "didn't sync" even though we swallow the rejection here.
  if (opts?.push && updated.source !== 'local') {
    pushInBackground(updated, null); // sync_error is stamped inside on failure
  }
  // Before the phase event, as completeTask orders them.
  if (opts?.completeSessions && updated.phase === 'COMPLETE' && rawOldPhase !== 'COMPLETE') {
    autoCompleteTaskSessions(updated, opts.actorSid, true);
  }
  if (opts?.emitEvent) announceRawWrite(updated, rawOldPhase, rawWritten, opts);

  return { changed: true, task: updated };
}

/** How prepareRawUpdate judges a raw write of this server's own (updateTaskRaw, updateTasksRaw). */
function rawPrepareOptions(opts: TaskRawWriteOptions | undefined): Parameters<typeof prepareRawUpdate>[2] {
  return {
    reopenTerminal: opts?.reopenTerminal, leaveHeld: opts?.leaveHeld, pulledTags: opts?.pulledTags, pluginRunMarker: opts?.pluginRunMarker, source: opts?.source,
    // Who writes: a park of a task that asks the user (user-ask-park.ts) is judged by it, for every raw
    // write of this server's own, and a close is kept as the person's own.
    writer: { person: opts?.byPerson === true && !opts.actorSid, asksUser: opts?.asksUser },
    // A replayed close's or park's own time.
    closedAt: opts?.fieldTimes?.fields?.phase ?? opts?.fieldTimes?.at,
    byReport: opts?.byReport,
  };
}

/** One raw row write as judged on its row: what it sets, and the write itself. */
interface JudgedRawRow {
  /** The row's phase before the write (undefined for a row stored without one). */
  oldPhase: TaskPhase | undefined;
  /** prepareRawUpdate's answer for the row, with its field times. */
  prepared: Partial<Task>;
  /** The fields the write sets, named on its event. */
  written: string[];
  /** The UPDATE, inside the caller's transaction, on `stored` (the row as read there) and `current`
   *  (the task it holds). `at.updating` turns true just before the statement runs: a throw after it is
   *  the statement's, never the row's checks. */
  write: (statement: (sql: string) => { run(params: Record<string, unknown>): unknown }, stored: Record<string, unknown>, current: Task, at?: { updating: boolean }) => void;
}

/**
 * The one judgement and row write of a raw update (updateTaskRaw, updateTasksRaw), synchronous, on
 * `task` as read under the write lock: its `shouldUpdate`, the patch (or the function of the row
 * giving it), prepareRawUpdate, the per-field change times (task-field-times.ts) and the columns
 * that change. Null when it writes nothing, before any transaction is needed. Its `write` checks the
 * history rule on the row as stored in the transaction and runs one UPDATE.
 */
function judgeRawRow(
  task: Task,
  updates: TaskRawPatch | ((current: Readonly<Task>) => TaskRawPatch | null),
  opts: TaskRawWriteOptions | undefined,
): JudgedRawRow | null {
  if (opts?.shouldUpdate && !opts.shouldUpdate(task)) return null;
  const patch = typeof updates === 'function' ? updates(task) : updates;
  if (!patch) return null;
  const prepared = prepareRawUpdate(task, patch, rawPrepareOptions(opts));
  if (!prepared) return null;
  // Per-field change times (task-field-times.ts), from the row as stored.
  // Only a write that may reopen a complete task, or a person's, is somebody asking for its phase (phaseAskedAt).
  const stamped = stampedFieldTimes(task, { ...task, ...prepared }, opts?.fieldTimes, !opts?.reopenTerminal && !opts?.byPerson);
  if (stamped) prepared.field_at = stamped;
  if (dropsTurnEnd(task, prepared)) prepared.turn_end = null as never;
  // A key whose value is undefined is not written (taskToRow skips it): never named as a clear.
  const written = Object.keys(prepared).filter((k) => k !== 'field_at' && k !== 'turn_end' && (prepared as Record<string, unknown>)[k] !== undefined);

  // Build the UPDATE dynamically from the fields that actually changed.
  // taskToRow() already handles column mapping + JSON encoding + payload spill.
  const patchRow = taskToRow(prepared);
  // payload is a SINGLE column holding ALL non-column fields (group_id,
  // unread, …). taskToRow(prepared) rebuilds it from the PATCH alone,
  // so a patch that touches any payload field (e.g. session phase transitions
  // set the read marker) would overwrite the whole column and silently drop
  // every untouched payload field — notably group_id, which made grouped
  // session tasks "lose" their group. `write` recomputes it from the fully-merged
  // row as stored in the transaction, so untouched payload fields survive the
  // partial update; here only that the column is written counts (one encode a row).
  // `?? null` is safe: a full merged Task never carries a literal `payload` key,
  // so taskToRow().payload is only ever a JSON string (has spill fields) or
  // undefined (none) — never an explicit-clear null we'd be collapsing.
  if ('payload' in patchRow) patchRow.payload = null;
  if (Object.keys(patchRow).length === 0) return null;
  return {
    oldPhase: task.phase, prepared, written,
    write: (statement, stored, current, at) => {
      const merged = { ...current, ...prepared } as Task;
      if (taskHistoryWriteNeedsCheck(current, merged)) assertTaskHistoryWrite(current, merged, historySessionDb());
      const next: Record<string, unknown> = { ...patchRow };
      if ('payload' in patchRow) next.payload = taskToRow(merged).payload ?? null;
      if (at) at.updating = true;
      const changes = rowChanges(stored, next);
      if (changes) statement(`UPDATE tasks SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id: current.id });
    },
  };
}

/** The events of one raw write, after its commit (updateTaskRaw, updateTasksRaw): the task's, then its phase move (none for a row stored without a phase). */
function announceRawWrite(updated: Task, oldPhase: TaskPhase | undefined, rawWritten: string[], opts: Pick<TaskRawWriteOptions, 'source' | 'byPerson' | 'actorSid'>): void {
  const eventName = updated.phase === 'COMPLETE' ? EventNames.TASK_COMPLETED : EventNames.TASK_UPDATED;
  bus.emit(eventName, { task: updated, fields: rawWritten, by: writerOf(opts) }, ['web-ui'], { source: opts.source ?? 'internal' });
  if (oldPhase !== undefined) emitPhaseChanged(updated, oldPhase, opts.source ?? 'session', opts.actorSid);
}

/** A SQLite error (a failed read or statement, I/O, a full disk): never one row's own check. */
function isSqliteError(error: unknown): boolean {
  const e = error as { name?: unknown; code?: unknown } | null;
  return e?.name === 'SQLiteError' || (typeof e?.code === 'string' && e.code.startsWith('SQLITE_'));
}

/**
 * The row as stored now still holds what a write set on it: its `written` fields, and only those. A
 * move of a field it did not write (another writer's phase at a turn end) leaves its follow-ups its
 * own; a completion rewrites user_status too (prepareRawUpdate), so a status write sees it.
 */
function rowStillAsWritten(id: string, task: Task, written: readonly string[]): boolean {
  const row = getDb()?.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  if (!row) return false;
  const now = rowToTask(row) as unknown as Record<string, unknown>;
  const was = task as unknown as Record<string, unknown>;
  return written.every((k) => JSON.stringify(now[k] ?? null) === JSON.stringify(was[k] ?? null));
}

/** One row of updateTasksRaw: its patch, and the check of the row as stored that lets it be written. */
export interface RawRowWrite {
  id: string;
  patch: TaskRawPatch;
  /** Judged under the lock on the row as stored, as updateTaskRaw's: false writes nothing. */
  shouldUpdate?: (current: Readonly<Task>) => boolean;
}

/**
 * What became of one row of updateTasksRaw: written (the row as written; `followedUp`: its row still
 * held that when its turn for `onWritten` came, so it was handed on), or not (with the error a check
 * of it threw).
 */
export type RawRowOutcome =
  | { id: string; changed: true; task: Task; followedUp: boolean }
  | { id: string; changed: false; error?: unknown };

/**
 * Raw writes of many rows under one write lock and in one transaction: each row judged and written
 * exactly as updateTaskRaw does it (judgeRawRow: its `shouldUpdate` on the row as stored inside the
 * lock, prepareRawUpdate, the same row write), so k rows cost one lock (the in-process chain and the
 * cross-process file lock) and one commit instead of k. A row whose own checks throw is skipped alone
 * (its outcome carries the error). A SQLite error, a failed statement or a transaction SQLite ended
 * itself rolls the whole transaction back and rejects: nothing of it written, nothing announced. Once
 * the transaction has committed it never rejects: a failure after it (the store cache's patch, the
 * lock's release) is logged and the written rows are announced and returned all the same.
 *
 * After the commit, in the same turn, every written row is announced in input order as updateTaskRaw
 * announces it (with `emitEvent`): no writer can commit between a row's commit and its event, as with
 * one updateTaskRaw per row. Then each row is handed to `onWritten`, the loop let go between rows, and
 * only while the row as stored still holds what this write set (a newer write's own follow-ups take
 * over; a row that cannot be read back is followed up, as updateTaskRaw's row always is). Only the options a status write needs; keep a batch small enough for the loop budget
 * (src/core/sqlite-loop-budget.ts): its transaction and its announcements each hold the loop for all its rows.
 */
export async function updateTasksRaw(
  rows: readonly RawRowWrite[],
  opts: Pick<TaskRawWriteOptions, 'emitEvent' | 'source'> = {},
  onWritten?: (task: Task, index: number) => void,
): Promise<RawRowOutcome[]> {
  const outcomes: RawRowOutcome[] = rows.map((r) => ({ id: r.id, changed: false }));
  if (!rows.length) return outcomes;
  await ensureInit();
  const wrote: Array<{ index: number; task: Task; oldPhase: TaskPhase | undefined; written: string[] }> = [];
  let committed = false;
  try {
    await withWriteLock(async () => {
      dbTransaction((handle) => {
        const select = handle.prepare('SELECT * FROM tasks WHERE id = ?');
        const statement = statementsOn(handle);
        rows.forEach((row, index) => {
          const at = { updating: false };
          try {
            const stored = select.get(row.id) as Record<string, unknown> | undefined;
            if (!stored) return;
            const task = rowToTask(stored);
            const judged = judgeRawRow(task, row.patch, { ...opts, shouldUpdate: row.shouldUpdate });
            if (!judged) return;
            assertTaskHistoryRowReadable(stored);
            judged.write(statement, stored, task, at);
            Object.assign(task, judged.prepared);
            normalizeNullClears(task);
            wrote.push({ index, task, oldPhase: judged.oldPhase, written: judged.written });
          } catch (error) {
            // The store itself failed (a read, the statement, a transaction SQLite rolled back on its
            // own): every row of the transaction goes with it, none written.
            if (at.updating || !handle.inTransaction || isSqliteError(error)) throw error;
            outcomes[index] = { id: row.id, changed: false, error };
          }
        });
      });
      committed = true;
      if (wrote.length) patchStoreCacheRows(wrote.map((w) => w.task.id)); // see patchStoreCacheRows
    });
  } catch (error) {
    if (!committed) throw error;
    // Committed: the rows are stored, and the lock's failure handler dropped the store cache
    // (withWriteLockNow), so a read loads them. Their events and follow-ups still go out.
    log.task.warn('updateTasksRaw: the write lock failed after the commit, the written rows announced', { rows: wrote.length, error: error instanceof Error ? error.message : String(error) });
  }
  for (const w of wrote) {
    outcomes[w.index] = { id: w.task.id, changed: true, task: w.task, followedUp: false };
    if (opts.emitEvent) announceRawWrite(w.task, w.oldPhase, w.written, opts);
  }
  if (!onWritten) return outcomes;
  for (const [n, w] of wrote.entries()) {
    // The loop is let go between rows' follow-ups, never between a commit and its events.
    if (n > 0) await new Promise<void>((resolve) => setImmediate(resolve));
    let still = true;
    try { still = rowStillAsWritten(w.task.id, w.task, w.written); } catch (error) {
      log.task.warn('updateTasksRaw: a written row could not be read back before its follow-up, followed up', { taskId: w.task.id, error: error instanceof Error ? error.message : String(error) });
    }
    if (!still) continue;
    (outcomes[w.index] as { followedUp: boolean }).followedUp = true;
    // The row is committed: a caller's follow-up that throws never keeps the rows after it unhandled.
    try { onWritten(w.task, w.index); } catch (error) {
      log.task.warn('updateTasksRaw: a written row\'s follow-up failed', { taskId: w.task.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return outcomes;
}

/**
 * Keep tasks to a plugin's own view, or give them back to the board (Task.plugin_only):
 * `walnut.tasks.keepInPlugin`. Only the tasks named: a subtask is its own work (addTask). A task another plugin keeps is skipped, never taken over,
 * and so is one this plugin does not keep when it gives tasks back. The source is left
 * alone: a task that already syncs keeps its remote twin; a pinned one is unpinned. No
 * event is emitted here; the caller sends them.
 */
export async function setTasksPluginOnly(
  ids: readonly string[],
  pluginId: string,
  keep: boolean,
): Promise<{ changed: Task[]; skipped: Array<{ id: string; reason: 'missing' | 'other-plugin' }> }> {
  const changed: Task[] = [];
  const skipped: Array<{ id: string; reason: 'missing' | 'other-plugin' }> = [];
  for (const id of ids) {
    let seen = false;
    let otherPlugin = false;
    const result = await updateTaskRaw(id, (current) => {
      seen = true;
      const owner = current.plugin_only || undefined;
      if (owner && owner !== pluginId) { otherPlugin = true; return null; }
      // A kept task leaves the pinned board too: every tier count and Focus list reads pins.
      if (keep) {
        return owner === pluginId ? null : {
          plugin_only: pluginId,
          ...(current.pinned ? { pinned: false, pin_order: null as unknown as undefined, focus_tier: null as unknown as undefined } : {}),
        };
      }
      return owner === pluginId ? { plugin_only: null as unknown as undefined } : null;
    });
    if (!seen) skipped.push({ id, reason: 'missing' });
    else if (otherPlugin) skipped.push({ id, reason: 'other-plugin' });
    else if (result.changed && result.task) changed.push(result.task);
  }
  return { changed, skipped };
}

// ── Plugin-declared task fields (manifest taskFields) ──────────────────────

/**
 * The registry check setPluginTaskField runs before any write: the plugin must
 * declare the field, and a non-clearable field refuses an empty value. Exported
 * so the batch route can reject a whole request up front with the same rule.
 */
export function assertPluginTaskFieldWritable(
  pluginId: string,
  fieldKey: string,
  value: string | null,
): import('./integration-types.js').TaskFieldSpec {
  const plugin = registry.get(pluginId);
  const spec = plugin?.taskFields?.find(f => f.key === fieldKey);
  if (!plugin || !spec) {
    throw new Error(`Plugin "${pluginId}" does not declare task field "${fieldKey}"`);
  }
  if (spec.clearable === false && (value === null || value === '')) {
    throw new Error(`Field "${fieldKey}" of plugin "${pluginId}" is not clearable`);
  }
  return spec;
}

/**
 * Set a plugin-declared per-task field (see TaskFieldSpec). The value lands on
 * the core column when the spec binds one (`coreField: 'sprint'`), otherwise in
 * ext.<pluginId>.<key>. `value: null` clears. Emits TASK_UPDATED and triggers
 * the plugin push (async — UI must not wait on the external round-trip).
 * Throws if the plugin/field isn't declared, so arbitrary ext writes are
 * impossible through this path.
 */
export async function setPluginTaskField(
  idPrefix: string,
  pluginId: string,
  fieldKey: string,
  value: string | null,
): Promise<{ task: Task }> {
  const spec = assertPluginTaskFieldWritable(pluginId, fieldKey, value);

  if (spec.coreField === 'sprint') {
    // Reuse the full updateTask path — sprint has existing semantics (tag
    // intercepts, projections) that must stay in one place.
    return updateTask(idPrefix, { sprint: value ?? '' }, { source: 'api', asyncPush: true });
  }

  const full = await getTask(idPrefix); // resolves prefix + throws on ambiguity
  const prevExt = (full.ext?.[pluginId] ?? {}) as Record<string, unknown>;
  const nextExt = { ...prevExt };
  if (value === null || value === '') delete nextExt[fieldKey];
  else nextExt[fieldKey] = value;
  const { changed, task } = await updateTaskRaw(
    full.id,
    { ext: { ...full.ext, [pluginId]: nextExt } },
    { emitEvent: true, push: true, source: 'api' },
  );
  return { task: changed && task ? task : full };
}

// ── Bulk APIs ───────────────────────────────────────────────────────────────
// sync-reconciler.applyDiff (task #3) and startPluginSyncPolling (task #7)
// used to call updateTaskRaw N times per tick, paying N full withWriteLock +
// writeStore cycles. The bulk APIs coalesce all changes into a single
// withWriteLock + single db.transaction, so the hot loop's main-thread cost
// scales with "number of changed rows" rather than "N × full-store write".
//
// Per-item semantics are identical to the single-row calls: terminal-phase
// guard, dirty check, phase↔status derivation all run inside the transaction.

/**
 * Apply raw field patches to many tasks in a single transaction.
 * Missing IDs are silently skipped. Returns only the tasks whose rows were
 * actually modified (dirty-check passed + write succeeded).
 */
export async function updateTasksBulk(
  updates: Array<{ id: string; patch: Partial<Task> }>,
  opts?: { pulledTags?: boolean },
): Promise<{ changed: Task[] }> {
  if (!updates.length) return { changed: [] };
  await ensureInit();
  await placeMachineReady();
  return withWriteLock(async () => {
    const changedTasks: Task[] = [];
    // Collect per-row work inside the transaction — read-modify-write for
    // each id, stopping the first time a patch turns out to be a no-op for
    // that id. One transaction, O(k) prepared statements where k = changed.
    dbTransaction((handle) => {
      const sel = handle.prepare('SELECT * FROM tasks WHERE id = ?');
      const statement = statementsOn(handle);
      for (const { id, patch } of updates) {
        const row = sel.get(id) as Record<string, any> | undefined;
        if (!row) continue;
        assertTaskHistoryRowReadable(row);
        const task = rowToTask(row);
        const prepared = prepareRawUpdate(task, patch, opts);
        if (!prepared) continue;
        // Per-field change times (task-field-times.ts), from the row as stored.
        const bulkTimes = stampedFieldTimes(task, { ...task, ...prepared });
        if (bulkTimes) prepared.field_at = bulkTimes;
        if (dropsTurnEnd(task, prepared)) prepared.turn_end = null as never;
        const patchRow = taskToRow(prepared);
        // See updateTaskRaw: recompute the payload column from the merged task so
        // a patch touching one payload field doesn't wipe the others (group_id …).
        if ('payload' in patchRow) {
          patchRow.payload = taskToRow({ ...task, ...prepared }).payload ?? null;
        }
        if (Object.keys(patchRow).length === 0) continue;
        const merged = { ...task, ...prepared } as Task;
        if (taskHistoryWriteNeedsCheck(task, merged)) assertTaskHistoryWrite(task, merged, historySessionDb());
        const changes = rowChanges(row, patchRow);
        if (changes) statement(`UPDATE tasks SET ${setClauseOf(changes)} WHERE id = @id`).run({ ...changes, id });
        // Apply the patch to the in-memory task object so callers see the
        // post-update view in the returned array.
        Object.assign(task, prepared);
        normalizeNullClears(task);
        changedTasks.push(task);
      }
    });
    patchStoreCacheRows(changedTasks.map((t) => t.id)); // see patchStoreCacheRows
    return { changed: changedTasks };
  });
}

/**
 * Insert many tasks in a single transaction. Assigns an id when the caller
 * didn't supply one (matches generateId() semantics the single-row code
 * path uses). Returns the inserted tasks in input order.
 *
 * NOTE: Unlike addTask(), this helper is for bulk-pull paths (sync-reconciler,
 * plugin import). It does NOT run the create-time validation chain
 * (project claim conflict, parent lookup, plugin content validation). Callers that
 * need those checks should use addTask() per row.
 */
export async function addTasksBulk(
  tasks: Array<Omit<Task, 'id'> & { id?: string }>,
): Promise<Task[]> {
  if (!tasks.length) return [];
  await ensureInit();
  await placeMachineReady();
  return withWriteLock(async () => {
    const insertCols = [...TASK_COLUMNS, 'payload'];
    // Plain INSERT, NOT `INSERT OR REPLACE`. Two silent data-loss modes hid
    // behind OR REPLACE, and with the ext-id UNIQUE index the second one becomes
    // catastrophic:
    //   1. generateId() is base36(now) + 2 random bytes, so a 50-row batch has a
    //      ~1.85% chance of an id collision (tests/core/generate-id-collision.test.ts).
    //      OR REPLACE overwrote the earlier row and reported success.
    //   2. A pulled row carrying a remote id a LIVE task already owns would
    //      REPLACE that task — deleting the survivor instead of merely forking it.
    // A collision on an id WE minted gets a fresh id (the caller asked for a new
    // task, any id will do); every other constraint violation is a loud per-row skip.
    const insertSql =
      'INSERT INTO tasks (' + insertCols.join(', ') + ') VALUES (' +
      insertCols.map((c) => '@' + c).join(', ') + ')';

    const created: Task[] = [];
    const nowIso = new Date().toISOString();
    dbTransaction((handle) => {
      const stmt = handle.prepare(insertSql);
      for (const td of tasks) {
        if (!td.title || td.title.trim() === '') continue;
        // Same permanent refusal as addTaskFull — the reconciler's fullPull is the
        // other pull path that would otherwise re-import remote sentinel twins.
        if (isRetiredSentinelTitle(td.title)) {
          log.task.warn('addTasksBulk: skipping retired .metadata sentinel task', {
            title: td.title, source: td.source,
          });
          continue;
        }
        const task: Task = {
          ...td,
          ...(td.cwd_place && typeof td.cwd_place === 'object' ? { cwd_place: placeOf(td.cwd_place) } : {}),
          id: td.id ?? generateId(),
          project: projectOrInbox(td.project),
          priority: sanitizePriority(td.priority),
          // Timestamps are non-optional: a row born without them has an LWW
          // threshold of 0, so every future remote echo beats it and the
          // reconciler re-updates it forever (1,551 NULL-created_at rows
          // accumulated this way before 2026-08-20).
          created_at: td.created_at ?? nowIso,
          updated_at: td.updated_at ?? nowIso,
        } as Task;
        if (taskHistoryWriteNeedsCheck(undefined, task)) assertTaskHistoryWrite(undefined, task, historySessionDb());
        const partial = taskToFullRow(task);
        const bound: Record<string, unknown> = {};
        for (const col of insertCols) {
          bound[col] = partial[col] === undefined ? null : partial[col];
        }
        let inserted = false;
        for (let attempt = 0; !inserted; attempt++) {
          try {
            stmt.run(bound);
            inserted = true;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (!td.id && attempt < 5 && /UNIQUE constraint failed: tasks\.id\b/i.test(message)) {
              task.id = generateId();
              bound.id = task.id;
              continue;
            }
            // A remote id a live task already owns (or an id collision that kept
            // recurring): do not write this row, and never take an existing task
            // with it. Skipping keeps the rest of the batch.
            if (/UNIQUE constraint failed/i.test(message)) {
              log.task.warn('addTasksBulk: skipped row on UNIQUE constraint', {
                title: task.title, source: task.source, taskId: task.id, error: message,
              });
              break;
            }
            throw err;
          }
        }
        if (inserted) created.push(task);
      }
    });
    patchStoreCacheRows(created.map((t) => t.id)); // see patchStoreCacheRows
    return created;
  });
}

/**
 * Delete many tasks by id in a single transaction. Returns the tasks that
 * were actually present and removed (missing ids silently skipped).
 */
export async function deleteTasksBulk(ids: string[]): Promise<{ deleted: Task[] }> {
  if (!ids.length) return { deleted: [] };
  await ensureInit();
  const result = await withWriteLock(async () => {
    const deleted: Task[] = [];
    dbTransaction((handle) => {
      const sel = handle.prepare('SELECT * FROM tasks WHERE id = ?');
      const del = handle.prepare('DELETE FROM tasks WHERE id = ?');
      for (const id of ids) {
        const row = sel.get(id) as Record<string, any> | undefined;
        if (!row) continue;
        deleted.push(rowToTask(row));
        del.run(id);
      }
    });
    patchStoreCacheRows(deleted.map((t) => t.id)); // see patchStoreCacheRows
    return { deleted };
  });
  // Ledger the remote ids. deleteTasksBulk's only caller is the reconciler
  // removing tasks whose remote twin is ALREADY gone, so these are born
  // confirmed — there is nothing left to delete remotely, but the id must
  // still never be re-importable (a stale delta echo can re-present it).
  if (result.deleted.length) {
    for (const task of result.deleted) {
      try {
        const { ids, remoteList } = remoteIdsFromExt(task.source, task.ext);
        for (const remoteId of ids) {
          recordRemoteLink({
            source: task.source, remoteId, taskId: task.id, remoteList,
            state: 'deleted', reason: 'remote-gone', remoteDeleteConfirmed: true,
          });
        }
      } catch (err) {
        log.task.warn('failed to record deleted remote id', {
          taskId: task.id, error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }
  // Clear session-side task links (same reasoning as deleteTask; best-effort).
  // Outside the task write lock — session-tracker has its own lock and the two
  // must not nest in this direction anywhere else either.
  if (result.deleted.length) {
    await removeDeletedTaskFolders(result.deleted.map((t) => t.id));
    try {
      const { unlinkSessionsFromTasks } = await import('./session-tracker.js');
      await unlinkSessionsFromTasks(result.deleted.map((t) => t.id));
    } catch (err) {
      log.task.warn('failed to clear session links for deleted tasks', {
        taskIds: result.deleted.map((t) => t.id),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return result;
}

// ── Plugin ext-id lookup ────────────────────────────────────────────────────
// Plugin sync ticks used to rebuild a 6000-entry per-plugin Map every tick by
// iterating listTasks() and reading ext. findTaskByExtId replaces that with a
// single indexed SELECT per remote delta row. Indexes are declared by each
// plugin via PluginApi.registerExtIndex and opened by task-db.ensureExtIndexes
// at load time — this module only reads the resulting registry.

/** Prepared-statement cache, keyed on `${source}|${jsonPath}` so multiple
 *  plugins (and multiple paths per plugin) share one cache without colliding. */
const findByExtIdStmts: Map<string, import('../lib/sqlite.js').Statement> = new Map();
/** The handle every cached statement above was prepared against. A prepared
 *  statement dies with its connection, so a cache that outlives a reopen hands
 *  back statements that throw "The database connection is not open" forever —
 *  which silently disables ext-id lookup, i.e. the join key the whole anti-fork
 *  contract depends on. Keyed on the handle so a reopen re-prepares instead. */
let findByExtIdStmtsDb: ReturnType<typeof getDb> | null = null;

function getFindByExtIdStmt(source: string, jsonPath: string) {
  const db = getDb()!;
  if (findByExtIdStmtsDb !== db) {
    findByExtIdStmts.clear();
    findByExtIdStmtsDb = db;
  }
  const cacheKey = `${source}|${jsonPath}`;
  const cached = findByExtIdStmts.get(cacheKey);
  if (cached) return cached;
  // source and jsonPath were validated when the spec was registered (see
  // PluginApi.registerExtIndex / ensureExtIndexes). The extId value is bound
  // through `?`, never interpolated.
  const sourceLiteral = source.replace(/'/g, "''");
  const pathLiteral = jsonPath.replace(/'/g, "''");
  const sql =
    `SELECT * FROM tasks WHERE source = '${sourceLiteral}' ` +
    `AND json_extract(ext, '${pathLiteral}') = ? LIMIT 1`;
  const stmt = db.prepare(sql);
  findByExtIdStmts.set(cacheKey, stmt);
  return stmt;
}

/**
 * Look up a single task by an id its owning plugin persists into `ext`.
 *
 * The plugin must have called `PluginApi.registerExtIndex` at load time to
 * declare the json paths it owns. This function tries each declared path in
 * order and returns the first row that matches.
 *
 * Returns undefined if the source has no registered ext-index (e.g. a local
 * task whose source is `local`), if extId is empty, or if no row matches.
 *
 * Hot path — called once per remote delta row inside every plugin's sync tick.
 */
export async function findTaskByExtId(source: string, extId: string): Promise<Task | undefined> {
  if (!extId) return undefined;
  await ensureInit();

  const spec = getExtIndexSpec(source);
  if (!spec) return undefined;

  for (const p of spec.paths) {
    const row = getFindByExtIdStmt(source, p.json).get(extId) as Record<string, any> | undefined;
    if (row) return rowToTask(row);
  }
  return undefined;
}

// ── Plugin sync tick helpers ────────────────────────────────────────────────
// startPluginSyncPolling's two retry loops used to call `await listTasks()`
// and filter in JS. These two helpers push the filter into SQL so the sync
// tick no longer materializes the full task table.

/** The "primary" json path inside `ext` owned by the plugin — used by the
 *  unsynced/error retry loops as the "is this row pushed yet?" probe. By
 *  convention this is the first entry in the plugin's registered ext-index
 *  paths; multi-path plugins (e.g. one with both id and short_id) should put
 *  the canonical id first. */
function pluginPrimaryExtPath(source: string): string {
  const spec = getExtIndexSpec(source);
  if (!spec || spec.paths.length === 0) {
    throw new Error(
      `listUnsyncedTasks/listSyncErrorTasks: no ext-index registered for source "${source}". ` +
      `The plugin must call PluginApi.registerExtIndex during load.`,
    );
  }
  return spec.paths[0].json;
}

/**
 * Tasks owned by `pluginId` that haven't been pushed yet (the plugin's primary
 * ext path is null or missing) and are still open. Used by the unsynced retry
 * loop inside startPluginSyncPolling — was previously `listTasks().filter(…)`.
 */
export async function listUnsyncedTasks(pluginId: string): Promise<Task[]> {
  await ensureInit();
  const extPath = pluginPrimaryExtPath(pluginId);

  const db = getDb()!;
  // extPath came from the plugin's registered spec — validated at registration time.
  const pathLiteral = extPath.replace(/'/g, "''");
  const sql = `SELECT * FROM tasks WHERE source = ? AND status != 'done'
    AND (ext IS NULL OR json_extract(ext, '${pathLiteral}') IS NULL)`;
  const rows = db.prepare(sql).all(pluginId) as Record<string, any>[];
  return rows.map(rowToTask);
}

/**
 * Tasks owned by `pluginId` that have a non-null `sync_error` and have been pushed at
 * least once, completed ones included. Used by the errorRetries loop inside
 * startPluginSyncPolling.
 */
export async function listSyncErrorTasks(pluginId: string): Promise<Task[]> {
  await ensureInit();
  const extPath = pluginPrimaryExtPath(pluginId);

  const db = getDb()!;
  const pathLiteral = extPath.replace(/'/g, "''");
  // Done tasks are deliberately INCLUDED. A task closed while its plugin was down (or
  // while the remote was throttling) carries the most visible unsynced edit there is:
  // the whole team still sees it open in the tracker. The old `status != 'done'` filter
  // excluded exactly those, so a lost close was never retried until the user touched
  // the task again. The caller spaces retries out (SyncRetrySchedule), so a permanent
  // failure on an old completed task costs a call every few hours, not every minute.
  // Newest edit first: with a backlog, the close the user made yesterday matters more
  // than a stale error from a month ago (the caller's batch keeps this order).
  const sql = `SELECT * FROM tasks WHERE source = ?
    AND sync_error IS NOT NULL
    AND json_extract(ext, '${pathLiteral}') IS NOT NULL
    ORDER BY updated_at DESC`;
  const rows = db.prepare(sql).all(pluginId) as Record<string, any>[];
  return rows.map(rowToTask);
}

/**
 * Run a bulk mutation over the task array, persisting the result via SQLite.
 * Used by one-shot plugin migrations at startup — the caller receives a
 * snapshot of all tasks, returns the (possibly mutated) list, and the write
 * is held under the normal write lock to serialize with other writers.
 * Returns true if anything changed.
 *
 * Every start and plugin reload runs it over all tasks and nearly none changes one, so the copies and the
 * comparison go task by task and let the loop go in between: the whole list as two texts held it about 300 ms.
 */
export async function bulkMigrateTasks(
  mutate: (tasks: Task[]) => Promise<Task[]> | Task[],
): Promise<boolean> {
  return withWriteLock(async () => {
    const store = await readStore();
    const rows = store.tasks;
    // A migration changes the tasks in place: its own copies, none of them a frozen cached value. Switched
    // off, it gets readStore's clones, as before, so what they said is kept as text.
    const copies: Task[] = [];
    const texts: string[] = [];
    await inLoopSlices(rows.length, (i) => {
      if (STORE_FREEZE_ENABLED) copies.push(pluginTaskCopy(rows[i]!));
      else texts.push(JSON.stringify(rows[i]));
    });
    const next = await mutate(STORE_FREEZE_ENABLED ? copies : [...rows]);
    let changed = next.length !== rows.length;
    if (!changed) {
      await inLoopSlices(next.length, (i) => {
        changed = STORE_FREEZE_ENABLED ? !sameStoredTask(rows[i]!, next[i]!) : texts[i] !== JSON.stringify(next[i]);
        return !changed;
      });
    }
    if (!changed) return false;
    store.tasks = next;
    await writeStore(store);
    return true;
  });
}

/** `step` for 0 to `count`, with a turn of the loop after every few ms; it ends early when `step` returns false. */
async function inLoopSlices(count: number, step: (i: number) => boolean | void): Promise<void> {
  let since = performance.now();
  for (let i = 0; i < count; i++) {
    if (step(i) === false) return;
    if (performance.now() - since < BOOT_DECODE_SLICE_MS) continue;
    await yieldLoopTurn();
    since = performance.now();
  }
}

/** Whether two tasks are stored the same. The text only where they differ: a key set to undefined is not stored. */
function sameStoredTask(a: Task, b: Task): boolean {
  return isDeepStrictEqual(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

// ── Private tasks: a task kept local in a project that syncs (src/core/private-tasks/) ──

/** The outside source `project` syncs to now, or null (Inbox, a local project). */
export async function projectSyncSourceOf(project: string | undefined): Promise<TaskSource | null> {
  return projectSyncSource(await readStore(), project);
}

/**
 * Where a task made in `project` would sync, or null when it stays here: the project's row, else, for
 * a name with no row yet, the service the user set up to own it (the order addTask decides it in).
 */
export async function projectSyncTargetOf(project: string | undefined): Promise<TaskSource | null> {
  const name = (project ?? '').trim();
  const known = Object.keys((await readStore()).projects ?? {}).some((k) => k.toLowerCase() === name.toLowerCase());
  return known ? projectSyncSourceOf(name) : (await registry.getNamedClaimFor(name))?.id ?? null;
}

/** The outside source a task's project syncs to, or null (Inbox, a local project). */
function projectSyncSource(store: TaskStore, project: string | undefined): TaskSource | null {
  const name = (project ?? '').trim();
  if (isInboxProject(name)) return null;
  const projects = store.projects ?? {};
  const key = Object.keys(projects).find((k) => k.toLowerCase() === name.toLowerCase());
  const source = key ? projects[key].source : undefined;
  return source && source !== 'local' ? source : null;
}

/**
 * Set, replace or clear (null) the hold of a LOCAL task. `when` is a compare-and-set on the
 * current hold (the gate writes its verdict only while the task is still `checking`). Returns the
 * task after the write, or null when nothing was written (gone, synced, or `when` refused).
 */
export async function setTaskSyncHold(
  id: string,
  hold: SyncHold | null | ((current: Readonly<Task>) => SyncHold | null),
  when?: (current: Readonly<Task>) => boolean,
): Promise<Task | null> {
  return (await setTaskSyncHolds([id], hold, when))[0] ?? null;
}

/** setTaskSyncHold for several tasks in one write: a reader sees all of them set, or none. Returns those written. */
export async function setTaskSyncHolds(
  ids: readonly string[],
  hold: SyncHold | null | ((current: Readonly<Task>) => SyncHold | null),
  when?: (current: Readonly<Task>) => boolean,
): Promise<Task[]> {
  const written = await withWriteLock(async () => {
    const store = await readStore();
    const wanted = new Set(ids);
    const tasks = store.tasks.filter((t) => wanted.has(t.id) && t.source === 'local' && (!when || when(t)));
    if (!tasks.length) return [];
    for (const task of tasks) {
      const next = typeof hold === 'function' ? hold(task) : hold;
      if (next) task.sync_hold = next;
      else delete task.sync_hold;
    }
    await writeStore(store);
    return tasks;
  });
  for (const task of written) bus.emit(EventNames.TASK_UPDATED, { task, fields: ['sync_hold'] }, ['web-ui'], { source: 'private-tasks' });
  return written;
}

/**
 * Give a held (or plain local) task its project's outside source and push it: the gate passed it,
 * or a person chose "Sync to …". `when` as in setTaskSyncHold. The plugin's defaults ride the
 * first push as for a fresh create. Returns the task and whether it was released.
 */
export async function releaseSyncHold(
  id: string,
  when?: (current: Readonly<Task>) => boolean,
  /** Who let its current text out: `model` after a work verdict, `user` when the user sent it
   *  (which also accepts the private words it matches). The push check then lets that text pass. */
  approvedBy?: 'user' | 'model',
  /** The text the model judged (a work verdict covers that text only; an edit made while it
   *  judged is judged again by the push check). Default: the task as released. */
  approvedText?: Pick<Task, 'title' | 'description' | 'note' | 'summary'>,
): Promise<{ task: Task | null; released: boolean; reason?: string; detail?: string; syncResult?: SyncResult }> {
  const out = await withWriteLock(async () => {
    const store = await readStore();
    const task = store.tasks.find((t) => t.id === id);
    if (!task) return { task: null, released: false, reason: 'not_found' };
    if (task.source !== 'local') return { task, released: false, reason: 'already_synced' };
    if (when && !when(task)) return { task, released: false, reason: 'hold_moved' };
    const target = projectSyncSource(store, task.project);
    if (!target) {
      // Its project no longer syncs (moved, or the project went local): nothing is sent. Only a
      // hold still being judged, or one a project step made, goes; the task's own hold stays.
      if (!task.sync_hold || (task.sync_hold.state !== 'checking' && !projectOwnsHold(task.sync_hold))) {
        return { task, released: false, reason: 'project_local' };
      }
      delete task.sync_hold;
      await writeStore(store);
      return { task, released: false, reason: 'project_local', wrote: true };
    }
    // A person's Sync (or a hold a person made) goes to the service its hold names, which the
    // UI showed: when the project now syncs elsewhere, the hold is set to that service and
    // nothing is sent, so the next Sync is a choice of the service it really goes to.
    if (task.sync_hold && task.sync_hold.target !== target && (approvedBy === 'user' || task.sync_hold.state === 'chosen')) {
      task.sync_hold = holdForProject(task.sync_hold, target) ?? task.sync_hold;
      await writeStore(store);
      return { task, released: false, reason: 'target_changed', wrote: true };
    }
    const validation = validateProjectSource(task.project ?? '', target, await getConfig(), store.projects);
    if (!validation.ok) {
      // Asking the model again would change nothing: it waits for a person, saying why.
      if (task.sync_hold?.state !== 'checking') return { task, released: false, reason: 'project_conflict' };
      task.sync_hold = { ...ownHold(task.sync_hold), state: 'unjudged', reason: 'Its project is reserved for another service', at: new Date().toISOString() };
      await writeStore(store);
      return { task, released: false, reason: 'project_conflict', wrote: true };
    }
    // Its text must meet the service's content rule before it goes: pushed anyway, the service
    // refuses the create on every sync tick and the task never arrives. A hold still `checking`
    // (text written before writes were judged by its target) stops being judged again at every
    // boot: it waits, saying why, until a person edits it and chooses Sync.
    const refusal = pluginContentRefusal(target, task);
    if (refusal) {
      if (task.sync_hold?.state === 'checking') {
        task.sync_hold = { ...ownHold(task.sync_hold), state: 'unjudged', reason: `Its ${refusal.field} breaks the rule of its project's service: ${refusal.error}`, at: new Date().toISOString() };
        await writeStore(store);
        return { task, released: false, reason: 'content_rejected', detail: refusal.error, wrote: true };
      }
      return { task, released: false, reason: 'content_rejected', detail: refusal.error };
    }
    // A task turned local whose outside copy is still known links to that copy again (no second
    // item there); its remote id goes back to owned in the ledger.
    const outside = task.sync_hold?.outside;
    const relink = outside && outside.source === target ? outside.ext : undefined;
    task.source = target;
    delete task.sync_hold;
    if (relink) {
      task.ext = structuredClone(relink);
      const url = registry.get(target)?.display?.getExternalUrl?.(task);
      if (url) task.external_url = url;
    }
    task.updated_at = new Date().toISOString();
    await writeStore(store);
    if (relink) {
      const { ids, remoteList } = remoteIdsFromExt(target, task.ext);
      for (const remoteId of ids) recordRemoteLink({ source: target, remoteId, taskId: task.id, remoteList, state: 'owned' });
    }
    return { task, released: true };
  });
  if (!out.task) return out;
  if (out.released || ('wrote' in out && out.wrote)) {
    bus.emit(EventNames.TASK_UPDATED, { task: out.task, fields: ['source', 'sync_hold'] }, ['web-ui'], { source: 'private-tasks' });
  }
  if (!out.released) {
    const detail = 'detail' in out ? out.detail : undefined;
    if (detail) log.task.warn('private tasks: not released, its text breaks the service\'s rule', { taskId: out.task.id, error: detail });
    return { task: out.task, released: false, reason: out.reason, ...(detail ? { detail } : {}) };
  }
  log.task.info('private tasks: task released to its project\'s service', { taskId: out.task.id, source: out.task.source, approvedBy });
  if (approvedBy) {
    const { approveTaskText } = await import('./private-tasks/push-check.js');
    await approveTaskText({ id: out.task.id, ...(approvedText ?? out.task) }, approvedBy, (await syncRulesFor(await getConfig(), out.task.source)).words, out.task.source);
  }
  await applyPluginTaskDefaults(out.task, 'created');
  const syncResult = await autoPushIfConfigured(out.task);
  const fresh = await getTask(out.task.id).catch(() => out.task);
  return { task: fresh, released: true, syncResult };
}

/** What happens to the outside copy of a task turned local. */
export type OutsideCopyAction = 'keep' | 'archive' | 'neutralize';

/** The title a neutralized outside copy carries: nothing of the task, and the moved marker
 *  (`[Moved] … [open-walnut:<id>]`) every pull already reads as "never import". */
export function neutralTitle(taskId: string): string {
  return `[Moved] (title removed) [open-walnut:${taskId}]`;
}

export interface MadeLocal {
  task: Task;
  /** False when it was local already (only its hold was set). */
  unlinked: boolean;
  /** The source it was synced to. */
  from?: TaskSource;
  /** Same-source subtasks turned local with it. */
  children: string[];
  /** What happened to the outside copies: done, or why not. */
  outside: { action: OutsideCopyAction; done: boolean; error?: string };
}

/**
 * Turn a task local in the same project, with no move needed: it stops syncing and keeps every
 * bit of its content.
 * Its remote identity is released in the ledger, so no pull imports the outside copy again, and
 * the outside copy is kept as it is, archived (completed there), or neutralized (its title,
 * description and notes replaced, then completed). Its subtasks synced to the same service go
 * with it. A task already local only gets the hold (a person chose Local).
 */
export async function makeTaskLocal(
  idPrefix: string,
  hold: Omit<SyncHold, 'target'>,
  action: OutsideCopyAction = 'keep',
): Promise<MadeLocal> {
  const locked = await withWriteLock(async () => {
    const store = await readStore();
    const matches = matchIdRef(store.tasks, idPrefix);
    if (matches.length !== 1) throw new Error(matches.length ? `Ambiguous task id "${idPrefix}"` : missingIdMessage(idPrefix));
    const task = matches[0];
    if (task.source === 'local') {
      const target = task.sync_hold?.target ?? projectSyncSource(store, task.project);
      // A copy it left outside stays known: a later Sync links that one again, never a second.
      const outside = task.sync_hold?.outside;
      // A project that syncs nowhere: the task's own choice is its mark there too; a project step makes none.
      if (target || hold.via !== 'project') task.sync_hold = { ...hold, target: target ?? 'local', ...(outside ? { outside } : {}) };
      await writeStore(store);
      return { task, migrated: [] as MigratedTask[] };
    }
    const now = new Date().toISOString();
    const oldSource = task.source;
    const family = [task, ...store.tasks.filter((t) => t.parent_task_id === task.id && t.source === oldSource)];
    const migrated: MigratedTask[] = [];
    const rules = await syncRulesFor(await getConfig(), oldSource);
    const { textHeldOutside } = await import('./private-tasks/push-check.js');
    for (const t of family) {
      const oldExt = t.ext ? structuredClone(t.ext) : undefined;
      const said = oldExt ? await textHeldOutside(t, oldSource, { stopped: hold.by !== 'user', judged: rules.check && rules.ai }) : {};
      migrated.push({ task: t, oldSource, oldExt, oldTitle: t.title });
      t.source = 'local';
      t.ext = undefined;
      t.external_url = undefined;
      t.sync_error = undefined;
      t.sync_hold = {
        ...hold, target: oldSource,
        // A project step holds each of its tasks itself (`via`); any other hold is the parent's.
        ...(t === task ? {} : { reason: PARENT_MADE_LOCAL_REASON, no_answer: undefined, ...(hold.via ? {} : { from_parent: true as const }) }),
        ...(oldExt ? { outside: { source: oldSource, ext: oldExt, state: 'kept' as const, said } } : {}),
      };
      t.updated_at = now;
      // Ledgered inside the lock, before any network I/O: a pull never imports the copy again.
      recordReleasedRemoteId(t.id, oldSource, oldExt);
    }
    await writeStore(store);
    return { task, migrated };
  });
  for (const m of locked.migrated) bus.emit(EventNames.TASK_UPDATED, { task: m.task, fields: ['source', 'sync_hold'] }, ['web-ui'], { source: 'private-tasks' });
  if (!locked.migrated.length) {
    bus.emit(EventNames.TASK_UPDATED, { task: locked.task, fields: ['sync_hold'] }, ['web-ui'], { source: 'private-tasks' });
    return { task: locked.task, unlinked: false, children: [], outside: { action: 'keep', done: true } };
  }
  const from = locked.migrated[0].oldSource;
  log.task.info('private tasks: task made local', { taskId: locked.task.id, from, action, children: locked.migrated.length - 1 });
  let outside: MadeLocal['outside'] = { action, done: true };
  if (action !== 'keep') {
    for (const m of locked.migrated) {
      const r = await actOnOutsideCopy(m.task.id, action);
      if (!r.done) outside = { action, done: false, error: r.error };
    }
  }
  return {
    task: locked.task, unlinked: true, from,
    children: locked.migrated.slice(1).map((m) => m.task.id), outside,
  };
}

/**
 * Archive or neutralize the outside copy a task turned local left behind (its hold keeps the
 * copy's remote identity). The plugin gets a snapshot as it knew the task, never the local row:
 * for `neutralize` its title, description and notes are replaced first, then it is completed.
 */
export async function actOnOutsideCopy(
  id: string,
  action: Exclude<OutsideCopyAction, 'keep'>,
): Promise<{ done: boolean; error?: string; task?: Task }> {
  const task = await getTask(id);
  const outside = task.sync_hold?.outside;
  if (task.source !== 'local' || !outside) return { done: false, error: 'This task has no outside copy Walnut knows of' };
  if (outside.state === 'neutralized' || (outside.state === 'archived' && action === 'archive')) return { done: true, task };
  const plugin = registry.get(outside.source);
  if (!plugin) return { done: false, error: `${outside.source} is not loaded, so its copy was not changed` };
  const neutral = action === 'neutralize';
  // An archive closes the copy as it is: what the task says now that the copy never held (the edit
  // that made it private) is taken out, for a plugin may send the whole task to close it.
  const unsaid = neutral ? [] : await (await import('./private-tasks/push-check.js')).textNotOutside(task, outside.source, outside.said);
  const snapshot = {
    ...task, source: outside.source, ext: outside.ext, sync_hold: undefined,
    ...(neutral ? { title: neutralTitle(task.id), description: '', note: '', summary: '', conversation_log: undefined }
      : Object.fromEntries(unsaid.map((f) => [f, f === 'title' ? neutralTitle(task.id) : f === 'conversation_log' ? undefined : '']))),
  } as Task;
  try {
    if (neutral) {
      await plugin.sync.updateTitle(snapshot, snapshot.title);
      await plugin.sync.updateDescription(snapshot, '');
      await plugin.sync.updateNote(snapshot, '');
    }
    await plugin.sync.updatePhase(snapshot, 'COMPLETE');
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    log.task.warn('private tasks: the outside copy was not changed', { taskId: id, from: outside.source, action, error });
    return { done: false, error };
  }
  const state = neutral ? 'neutralized' as const : 'archived' as const;
  const saved = await setTaskSyncHold(id, (current) => current.sync_hold?.outside
    ? { ...current.sync_hold, outside: { ...current.sync_hold.outside, state } }
    : current.sync_hold ?? null);
  log.task.info('private tasks: outside copy changed', { taskId: id, from: outside.source, action });
  return { done: true, task: saved ?? task };
}
