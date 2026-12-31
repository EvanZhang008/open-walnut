/**
 * Task routes — thin pass-through to core task-manager functions.
 */

import { callerSidOrOutside } from './changed-by.js'
import { openedByCaller } from './opened-by-caller.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { log } from '../../logging/index.js'
import { registerTaskChangeRoutes } from './task-changes.js'
import { matchParentRef, refNamesId } from '../../lib/id-ref.js'
import { armKept, keepStoreWork, keptWork } from '../../lib/kept-work.js'
import { VALID_PHASES, phaseWriteFields } from '../../core/phase.js'
import { OrgNodeDirectorError, parseDirectorInput } from '../../core/task-director.js'
import { updateRefusalHere } from '../../core/leader/primary-task-fields.js'
import {
  addTask,
  listTasks,
  taskStoreSnapshot,
  queryTasksPage,
  queryTasksSlimPage,
  getTask,
  completeTask,
  toggleComplete,
  setPhaseBulk,
  updateTask,
  deleteTask,
  deleteTasksByIds,
  mergeTasksInto,
  AreaMergeRefusedError,
  ActiveSessionError,
  InvalidProjectNameError,
  InvalidFocusTierError,
  ProjectSourceConflictError,
  addNote,
  updateNote,
  updateDescription,
  updateSummary,
  reorderTasks,
  getAllTags,
  CircularDependencyError,
  isTaskBlocked,
  groupTasks,
  addToGroup,
  removeFromGroup,
  renameGroup,
  setGroupHidden,
  listGroups,
  createFolder,
  deleteFolder,
  setFolderParent,
  moveFolderToProject,
  getCustomTiers,
  getBoardCounts,
  setPluginTaskField,
  assertPluginTaskFieldWritable,
  newTaskPinDefault,
  type BatchTaskOutcome,
  type SlimTask,
} from '../../core/task-manager.js'
import { TextMovedError } from '../../core/text-version.js'
import { computeContentHash } from '../../utils/file-ops.js'
import { noteLeftOutOf } from '../../core/artifacts/node-memory.js'
import {
  bulkGetFromTasks,
  BulkGetError,
  type BulkGetResult,
} from '../../core/task-bulk-get.js'
import { listSessionsForTasks } from '../../core/session-tracker.js'
import { isFollower } from '../../core/server-role.js'
import { statusWithStoppedTurn } from '../../core/leader/stopped-turns.js'
import { SUMMARY_IS_HISTORY } from '../../core/user-status.js'
import { bus, EventNames } from '../../core/event-bus.js'
import {
  computeBlockedIds,
  LEGACY_STATUS_TO_COMPLETION,
  MAX_QUERY_LIMIT,
  TaskQueryError,
  TIME_BASES,
  type TaskQuery,
  type TaskQueryTime,
} from '../../core/task-query.js'
import { TASK_ROLES, VALID_PRIORITIES, isTaskRole, type Task, type ProcessStatus, type SessionMode } from '../../core/types.js'
import { applyPinPatch, checkPinPatch, parsePinPatch } from './task-pin-patch.js'
import { parseQuickTask, quickParseEnabled, unparsedTask } from '../../core/quick-task-parse.js'
import { buildProjectDigest, type ProjectDigest } from '../../core/quick-task-digest.js'
import { parseCompletedWithinDays } from '../../core/task-recent-completed.js'
import { projectOrInbox } from '../../core/inbox-project.js'
import { noSessionIsPerson } from './person-caller.js'
import {
  SUGGEST_FIELDS,
  recordSuggestDiff,
  summarizeSuggestAccuracy,
  type SuggestDiffEntry,
  type SuggestField,
} from '../../core/suggest-accuracy.js'

/** Session info used during enrichment (includes mode for slot inference). */
interface SessionInfo {
  startedAt?: string
  process_status: ProcessStatus
  status_reason?: import('../../core/types.js').StatusReason
  pid?: number
  errorMessage?: string
  activity?: string
  mode: SessionMode
  provider?: import('../../core/types.js').SessionProvider
  engine?: import('../../core/types.js').SessionEngine
  planCompleted?: boolean
  archived?: boolean
  /** Pending permission/AskUserQuestion prompt (record.pendingPermission). */
  pendingPermission?: { toolName?: string }
}

/** Map SessionInfo to the enriched status shape attached to tasks. */
function toSlotStatus(info: SessionInfo, slot?: 'plan' | 'exec'): { process_status: ProcessStatus; activity?: string; mode?: SessionMode; provider?: import('../../core/types.js').SessionProvider; engine?: import('../../core/types.js').SessionEngine; planCompleted?: boolean } {
  return {
    process_status: info.process_status,
    activity: info.activity,
    mode: info.mode,
    provider: info.provider,
    engine: info.engine,
    ...(info.planCompleted ? { planCompleted: true } : {}),
  }
}

/** Whether a session is still active (not in a terminal state). */
function isActiveSession(info: SessionInfo): boolean {
  return info.process_status !== 'error'
}

/** Enrich tasks that have slot sessions with session status info. */
// The enrichment heals on read and never writes, so the same poisoned slot is
// seen on every task list: warn once per task and session, not once per read.
const warnedPoisonedSlots = new Set<string>()
const WARNED_POISONED_SLOTS_MAX = 1000

function warnPoisonedSlotOnce(taskId: string, archivedSessionId: string, liveSessionId: string): void {
  const key = `${taskId}\u0000${archivedSessionId}`
  if (warnedPoisonedSlots.has(key)) return
  if (warnedPoisonedSlots.size >= WARNED_POISONED_SLOTS_MAX) warnedPoisonedSlots.clear()
  warnedPoisonedSlots.add(key)
  log.web.warn('healing archived session_id in enrichment — possible handleStart guard regression', {
    taskId, archivedSessionId, liveSessionId,
  })
}

/** Test seam: forget which poisoned slots were already reported. */
export function resetPoisonedSlotWarningsForTest(): void {
  warnedPoisonedSlots.clear()
}

export async function enrichTasksWithSessionStatus(tasks: Task[]): Promise<Task[]> {
  // Collect ALL session IDs needed across all tasks
  const sessionIds = new Set<string>()
  for (const t of tasks) {
    if (t.session_id) sessionIds.add(t.session_id)
    if (t.plan_session_id) sessionIds.add(t.plan_session_id)
    if (t.exec_session_id) sessionIds.add(t.exec_session_id)
    if (t.session_ids) for (const sid of t.session_ids) sessionIds.add(sid)
  }

  const taskIds = new Set(tasks.map((t) => t.id))

  // Single read of the session store: the store's own rows (read only) of the sessions these
  // tasks link or name (a superset of what the loops below keep).
  // Graceful degradation: if session store is unreadable, return tasks without enrichment.
  let allSessions: Awaited<ReturnType<typeof listSessionsForTasks>>
  try {
    allSessions = await listSessionsForTasks(taskIds, sessionIds)
    if (isFollower()) {
      // The companion's own store holds only its own sessions: the primary's are in its copy.
      const own = new Set(allSessions.map((s) => s.claudeSessionId))
      const { copiedSessionsOf } = await import('../../core/companion-sessions.js')
      const copied = await copiedSessionsOf(taskIds, sessionIds).catch((err: unknown) => {
        log.web.warn('session enrichment: the copy of the sessions could not be read', { error: err instanceof Error ? err.message : String(err) })
        return []
      })
      allSessions = [...copied.filter((s) => !own.has(s.claudeSessionId)), ...allSessions]
    }
  } catch (err) {
    log.web.warn('session enrichment skipped — failed to read session store', {
      error: err instanceof Error ? err.message : String(err),
    })
    return tasks.map((task) => ({ ...task, session_status_unavailable: true }))
  }

  // Build reverse map: taskId → session records that reference it.
  // This catches sessions linked via session record's taskId field even when
  // the task's session_ids/session_id fields are out of sync (e.g., linkSessionSlot
  // failed due to file lock contention or ambiguous prefix).
  // Excludes embedded subagent runs (triage, general agent) — these are high-volume
  // housekeeping sessions that should not appear in the session pill.
  const sessionsByTaskId = new Map<string, Array<(typeof allSessions)[number]>>()
  for (const rec of allSessions) {
    if (rec.taskId && taskIds.has(rec.taskId) && rec.provider !== 'embedded') {
      sessionIds.add(rec.claudeSessionId)
      let list = sessionsByTaskId.get(rec.taskId)
      if (!list) { list = []; sessionsByTaskId.set(rec.taskId, list) }
      list.push(rec)
    }
  }

  if (sessionIds.size === 0) return tasks
  const stopped = isFollower() ? await (await import('../../core/leader/stopped-turns.js')).stoppedTurns() : null

  const sessionMap = new Map<string, SessionInfo>()
  for (const rec of allSessions) {
    if (sessionIds.has(rec.claudeSessionId)) {
      sessionMap.set(rec.claudeSessionId, {
        startedAt: rec.startedAt,
        process_status: rec.process_status,
        status_reason: rec.status_reason,
        pid: rec.pid,
        errorMessage: rec.errorMessage,
        activity: rec.activity,
        mode: rec.mode,
        provider: rec.provider,
        engine: rec.engine,
        planCompleted: rec.planCompleted,
        archived: rec.archived,
        pendingPermission: rec.pendingPermission,
      })
    }
  }

  return tasks.map((t) => {
    const enriched: Task = { ...t, session_ids: [...(t.session_ids ?? [])] }

    // Merge sessions discovered via session record's taskId but missing from task fields.
    // This heals the data inconsistency where linkSessionSlot/linkSession failed (e.g., file
    // lock contention) but createSessionRecord succeeded — the session record has taskId set
    // but the task's session_ids/session_id were never updated.
    const taskSessions = sessionsByTaskId.get(t.id)
    if (taskSessions) {
      if (!enriched.session_ids) enriched.session_ids = []
      for (const rec of taskSessions) {
        if (!enriched.session_ids.includes(rec.claudeSessionId)) {
          enriched.session_ids.push(rec.claudeSessionId)
        }
      }
      // Backfill session_id with most recent non-archived session (iterate in reverse
      // since allSessions is in insertion/chronological order).
      // Also heal when session_id points to an archived session — this happens when
      // handleStart's link path wrote an archived sessionId back into the slot (see
      // the guard in claude-code-session.ts). Treat it the same as missing.
      // Note: sessionMap.get(...) returning undefined means "session record unknown" —
      // we treat that as "not archived" (safe default) and keep whatever was there.
      const currentSingle = enriched.session_id ? sessionMap.get(enriched.session_id) : undefined
      if (!enriched.session_id || currentSingle?.archived) {
        let replacement: string | undefined
        for (let i = taskSessions.length - 1; i >= 0; i--) {
          if (!taskSessions[i].archived) {
            replacement = taskSessions[i].claudeSessionId
            break
          }
        }
        // A slot naming an archived session is only poisoned when the task also
        // has a live session the slot should name. A task whose ONE session was
        // archived (a lost conversation keeps its row until the next start
        // replaces it: one-session-per-task.ts) names it by design, and this
        // read path runs on every task list, so it must not warn for that.
        if (currentSingle?.archived && replacement) {
          warnPoisonedSlotOnce(t.id, enriched.session_id!, replacement)
        }
        enriched.session_id = replacement
      }

      // Heal plan/exec slots if they point to archived sessions (same poisoning vector).
      // plan_session_id is cleared but NOT backfilled: plan is a per-run artifact,
      // and backfilling would surface stale plans as if they were the current plan.
      if (enriched.plan_session_id && sessionMap.get(enriched.plan_session_id)?.archived) {
        enriched.plan_session_id = undefined
      }
      if (enriched.exec_session_id && sessionMap.get(enriched.exec_session_id)?.archived) {
        enriched.exec_session_id = undefined
      }
      // Backfill exec_session_id from most recent non-plan active session —
      // exec is the default run-mode slot, so surfacing a live exec session is desired.
      if (!enriched.exec_session_id) {
        for (let i = taskSessions.length - 1; i >= 0; i--) {
          const s = taskSessions[i]
          if (!s.archived && s.mode !== 'plan') {
            enriched.exec_session_id = s.claudeSessionId
            break
          }
        }
      }
    }

    enriched.session_history_count = enriched.session_ids?.length ?? 0
    // Filter archived sessions early — all downstream logic only sees live sessions.
    if (enriched.session_ids) {
      enriched.session_ids = enriched.session_ids.filter(sid => !sessionMap.get(sid)?.archived)
    }

    // Enrich the new single-slot session_status from task.session_id
    const singleInfo = enriched.session_id ? sessionMap.get(enriched.session_id) : undefined
    if (singleInfo && !singleInfo.archived) {
      enriched.session_status = {
        startedAt: singleInfo.startedAt,
        process_status: singleInfo.process_status,
        status_reason: singleInfo.status_reason,
        pid: singleInfo.pid,
        errorMessage: singleInfo.errorMessage,
        activity: singleInfo.activity,
        mode: singleInfo.mode,
        provider: singleInfo.provider,
        engine: singleInfo.engine,
        ...(singleInfo.planCompleted ? { planCompleted: true } : {}),
        // Rides the task list so circles/pills can show the red waiting state
        // without a per-session status fetch (2026-08-14: Satellite list gave
        // zero signal for sessions blocked on a human click).
        ...(singleInfo.pendingPermission
          ? { pendingPermissionTool: singleInfo.pendingPermission.toolName ?? 'unknown' }
          : {}),
      }
    }

    // Enrich from explicit slot fields (strip mode before attaching) — backward compat.
    // Use enriched.* (healed) rather than t.* so archived sessions that were poisoning
    // the slot don't surface as a live plan/exec status.
    const planInfo = enriched.plan_session_id ? sessionMap.get(enriched.plan_session_id) : undefined
    if (planInfo && !planInfo.archived) enriched.plan_session_status = toSlotStatus(planInfo, 'plan')
    const execInfo = enriched.exec_session_id ? sessionMap.get(enriched.exec_session_id) : undefined
    if (execInfo && !execInfo.archived) enriched.exec_session_status = toSlotStatus(execInfo, 'exec')

    // Infer missing slot statuses from session_ids + session mode.
    // Covers: from_plan fallback (SESSION_SEND doesn't call linkSessionSlot),
    // sessionReady rejection, async gap before sessionReady resolves, and
    // older tasks created before exec_session_id tracking was added.
    // Only infer from non-terminal sessions (completed/error sessions fall
    // through to the "N sessions" history pill instead).
    if ((!enriched.plan_session_status || !enriched.exec_session_status) && enriched.session_ids?.length) {
      // Iterate in reverse so the most recent session wins (session_ids is chronological)
      for (let i = enriched.session_ids.length - 1; i >= 0; i--) {
        const sid = enriched.session_ids[i]
        // Skip sessions already covered by slot fields
        if (sid === enriched.plan_session_id || sid === enriched.exec_session_id) continue
        const info = sessionMap.get(sid)
        if (!info || !isActiveSession(info)) continue
        if (!enriched.plan_session_status && (info.mode === 'plan' || info.planCompleted)) {
          enriched.plan_session_status = toSlotStatus(info, 'plan')
        } else if (!enriched.exec_session_status && info.mode !== 'plan' && !info.planCompleted) {
          enriched.exec_session_status = toSlotStatus(info, 'exec')
        }
      }
    }

    if (stopped?.size && enriched.user_status) enriched.user_status = statusWithStoppedTurn(enriched.user_status, enriched.session_id ?? enriched.exec_session_id, stopped)
    return enriched
  })
}

/**
 * Sets is_blocked on every task that has dependencies, judged against the
 * listed tasks only (a dependency outside the list does not block). One id map
 * for the whole list: isTaskBlocked builds one per call.
 */
export function withBlockedFlags<T extends Task>(tasks: T[]): (T & { is_blocked?: boolean })[] {
  const blocked = computeBlockedIds(tasks)
  return tasks.map((t) => ({
    ...t,
    ...(t.depends_on?.length ? { is_blocked: blocked.has(t.id) } : {}),
  }))
}

export const tasksRouter = Router()

/** Extract a single string param (Express may return string | string[]). */
function param(value: string | string[]): string {
  return Array.isArray(value) ? value[0] : value
}

const VALID_STATUSES = ['todo', 'in_progress', 'done']
const VALID_PHASES_ARRAY = [...VALID_PHASES]

// ── GET /api/tasks query parsing ──
//
// The route is a THIN adapter: it turns query-string text into a TaskQuery and
// hands the semantics to queryTasks(). There are deliberately no route-local
// filter predicates any more — a second copy of "what does pinned mean" is
// exactly how REST, the agent tool and the two UIs drifted apart before.
//
// Legacy singulars (status/project/source/tags/sprint) fold into the canonical
// arrays. Canonical `completion` supersedes `status`; there is NO implicit
// hiding of COMPLETE on REST (that default lives only in the agent-tool adapter).
//
// There is also NO route-local default `limit`: no limit param means every
// matching row, which is what the web list and the whole pinned board need. A
// page-size default belongs to the adapter that wants one (the `task_list` op),
// and the response carries `total` / `truncated` so a capped answer is visible.

/** A rejected query param. Carries the message the route returns as 400. */
class QueryParamError extends Error {}

/**
 * Read one query param as a string. Express 5's simple query parser turns
 * `?x=1&x=2` into an array, so a bare `.split()` on `req.query` values would
 * throw (→ 500) instead of answering 400. Repeats take the LAST value (matching
 * how a comma list would read). The object branch is purely defensive: the
 * simple parser never produces one, but a swapped-in extended parser would.
 */
function queryString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const last = value[value.length - 1]
    if (typeof last === 'string') return last
  }
  throw new QueryParamError(`${name} must be a single value`)
}

/** Comma-separated list → trimmed values. Empty entries are kept ('' = Inbox). */
function csv(value: string): string[] {
  return value.split(',').map((v) => v.trim())
}

function parseBoolParam(value: string, name: string): boolean {
  if (value === 'true') return true
  if (value === 'false') return false
  throw new QueryParamError(`${name} must be "true" or "false"`)
}

function parsePositiveIntParam(value: string, name: string): number {
  if (!/^\d+$/.test(value)) throw new QueryParamError(`${name} must be a positive integer`)
  const parsed = Number(value)
  if (parsed < 1) throw new QueryParamError(`${name} must be a positive integer`)
  return parsed
}

/**
 * Query string → TaskQuery. Throws QueryParamError for shapes the shared
 * normalizer can't see (unknown time_basis without a window, last_hours AND
 * last_days together); every other invalid value is caught by
 * normalizeTaskQuery's TaskQueryError inside queryTasks().
 */
function parseTaskQueryParams(rawQuery: Record<string, unknown>): TaskQuery {
  const query: TaskQuery = {}
  // Normalize every param this parser reads to `string | undefined` up front, so
  // no branch below has to worry about Express's array/object shapes.
  const raw: Record<string, string | undefined> = {}
  for (const name of [
    'completion', 'status', 'phases', 'projects', 'project', 'priorities',
    'sources', 'source', 'sprints', 'sprint', 'tags_any', 'tags', 'tags_all', 'tag',
    'pinned', 'unread', 'blocked', 'working_set', 'focus_tier', 'q', 'ids', 'parent_task_id',
    'group_id', 'time_basis', 'last_hours', 'last_days', 'time_from',
    'time_until', 'sort', 'limit',
  ]) {
    raw[name] = queryString(rawQuery[name], name)
  }

  // completion wins over the legacy status alias when both are present.
  if (raw.completion !== undefined) {
    query.completion = csv(raw.completion) as TaskQuery['completion']
  } else if (raw.status !== undefined) {
    const statuses = csv(raw.status)
    const unknown = statuses.find((s) => !VALID_STATUSES.includes(s))
    if (unknown !== undefined) throw new QueryParamError(`status must be one of: ${VALID_STATUSES.join(', ')}`)
    query.completion = statuses.map((s) => LEGACY_STATUS_TO_COMPLETION[s])
  }
  if (raw.phases !== undefined) query.phases = csv(raw.phases) as TaskQuery['phases']

  // Legacy singulars fold into the canonical arrays. `project=''` is meaningful
  // (Inbox) so presence, not truthiness, decides.
  if (raw.projects !== undefined) query.projects = csv(raw.projects)
  else if (raw.project !== undefined) query.projects = [raw.project]
  if (raw.priorities !== undefined) query.priorities = csv(raw.priorities) as TaskQuery['priorities']
  if (raw.sources !== undefined) query.sources = csv(raw.sources)
  else if (raw.source !== undefined) query.sources = [raw.source]
  if (raw.sprints !== undefined) query.sprints = csv(raw.sprints)
  else if (raw.sprint !== undefined) query.sprints = [raw.sprint]

  // An empty value means NO CONDITION on every tag param (`?tags_any=`,
  // `?tags_all=`, legacy `?tags=` alike). Setting tagsAny to [] would instead
  // mean "match nothing" (`[].some` is false), which no caller asks for by
  // typing an empty value.
  if (raw.tags_any !== undefined) {
    const values = csv(raw.tags_any).filter(Boolean)
    if (values.length > 0) query.tagsAny = values
  } else if (raw.tags !== undefined) {
    const legacy = csv(raw.tags).filter(Boolean)
    if (legacy.length > 0) query.tagsAny = legacy
  }
  if (raw.tags_all !== undefined) {
    const values = csv(raw.tags_all).filter(Boolean)
    if (values.length > 0) query.tagsAll = values
  }
  // `tag` — single exact tag, the task_list op's legacy arg name. Lowest
  // precedence of the three tag spellings.
  if (query.tagsAny === undefined && raw.tag !== undefined && raw.tag !== '') {
    query.tagsAny = [raw.tag]
  }
  // Empty csv value = no condition, matching the tag params above.
  if (raw.focus_tier !== undefined) {
    const values = csv(raw.focus_tier).filter(Boolean)
    if (values.length > 0) query.focusTiers = values
  }
  if (raw.ids !== undefined) {
    const values = csv(raw.ids).filter(Boolean)
    if (values.length > 0) query.ids = values
  }
  if (raw.q !== undefined) query.q = raw.q

  for (const name of ['pinned', 'unread', 'blocked'] as const) {
    if (raw[name] !== undefined) query[name] = parseBoolParam(raw[name]!, name)
  }
  if (raw.working_set !== undefined) query.workingSet = parseBoolParam(raw.working_set, 'working_set')
  if (raw.parent_task_id !== undefined) query.parentTaskId = raw.parent_task_id
  if (raw.group_id !== undefined) query.groupId = raw.group_id

  if (raw.time_basis !== undefined) {
    if (raw.last_hours !== undefined && raw.last_days !== undefined) {
      throw new QueryParamError('last_hours and last_days are mutually exclusive')
    }
    const time: TaskQueryTime = { basis: raw.time_basis as TaskQueryTime['basis'] }
    if (raw.last_hours !== undefined) {
      time.last = { value: parsePositiveIntParam(raw.last_hours, 'last_hours'), unit: 'hours' }
    } else if (raw.last_days !== undefined) {
      time.last = { value: parsePositiveIntParam(raw.last_days, 'last_days'), unit: 'days' }
    }
    if (raw.time_from !== undefined) time.from = raw.time_from
    if (raw.time_until !== undefined) time.until = raw.time_until
    query.time = time
  } else if (raw.last_hours !== undefined || raw.last_days !== undefined
             || raw.time_from !== undefined || raw.time_until !== undefined) {
    throw new QueryParamError(`time_basis is required when a time window is given: ${TIME_BASES.join(', ')}`)
  }

  if (raw.sort !== undefined) query.sort = raw.sort as TaskQuery['sort']
  if (raw.limit !== undefined) {
    if (!/^\d+$/.test(raw.limit)) {
      throw new QueryParamError(`limit must be an integer from 1 to ${MAX_QUERY_LIMIT}`)
    }
    query.limit = Number(raw.limit)
  }
  return query
}

// GET /api/tasks — list with optional filters (see parseTaskQueryParams)
// ?slim=1 — omit note and conversation_log fields (~400KB savings)
// ?fields=list — slim + drop summary/description/ext (home list payload)
tasksRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const t0 = Date.now()
    const rawQuery = req.query as Record<string, unknown>

    let query: TaskQuery
    let isMinimal: boolean
    let isSlim: boolean
    let completedWithinDays: number | undefined
    try {
      const fields = queryString(rawQuery.fields, 'fields')
      // fields=list implies slim + drops summary/description/ext for the home
      // list payload (~2.6MB saved); the regular ?slim=1 path keeps them inline.
      isMinimal = fields === 'list'
      isSlim = queryString(rawQuery.slim, 'slim') === '1' || isMinimal
      query = parseTaskQueryParams(rawQuery)
      completedWithinDays = parseCompletedWithinDays(rawQuery.completedWithinDays)
    } catch (err) {
      if (err instanceof QueryParamError || err instanceof RangeError) { res.status(400).json({ error: err.message }); return }
      throw err
    }

    let queried: Task[] | SlimTask[]
    // Rows matched BEFORE `limit`, echoed back so a capped answer is detectable
    // (see the `total` / `truncated` fields on the response below).
    let total: number
    let truncated: boolean
    let completedHidden: number | undefined
    try {
      // A plugin's own tasks (Task.plugin_only) are in no general list: not the web
      // board's store, not an agent's task_list. A query naming ids still gets them, so a
      // plugin's own view can read the ones it knows.
      const hidePluginOnly = !query.ids?.length
      // The completed window is cut in the query, after every row-hiding filter and before the
      // limit, so only the rows this answer returns are copied out of the store.
      const page = isSlim
        ? await queryTasksSlimPage(query, { minimal: isMinimal, hidePluginOnly, completedWithinDays })
        : await queryTasksPage(query, { hidePluginOnly, completedWithinDays })
      queried = page.tasks
      total = page.total
      truncated = page.truncated
      completedHidden = page.completedHidden
    } catch (err) {
      if (err instanceof TaskQueryError) { res.status(400).json({ error: err.message }); return }
      throw err
    }
    const tList = Date.now()

    // enrichTasksWithSessionStatus reads session_id / session_ids / slot IDs
    // and writes session_status / plan_session_status / exec_session_status —
    // none of which overlap note/conversation_log. Safe to reuse on SlimTask
    // via a Task cast (the helper only reads/writes shared fields).
    const enriched = await enrichTasksWithSessionStatus(queried as unknown as Task[])
    const tEnrich = Date.now()
    const tasksWithBlocked = withBlockedFlags(enriched)
    // `total` / `truncated` are additive: `tasks` keeps its exact old shape, and
    // a caller that passed no limit always sees truncated=false.
    //
    // A board read also gets the AUTHORITATIVE per-tier counts, so a caller that
    // buckets the rows itself can compare and notice a short list instead of
    // reporting it as the board. Only computed for working_set — it is a second
    // store read no other query needs.
    const board = query.workingSet === true ? await getBoardCounts() : undefined
    res.json({
      tasks: tasksWithBlocked, total, truncated,
      ...(completedHidden !== undefined ? { completedHidden } : {}),
      ...(board ? { board } : {}),
    })
    const tDone = Date.now()
    const elapsed = tDone - t0
    if (elapsed > 200) {
      log.web.warn('GET /api/tasks slow', {
        totalMs: elapsed, queryMs: tList - t0, enrichMs: tEnrich - tList,
        serializeMs: tDone - tEnrich, taskCount: queried.length, slim: isSlim,
      })
    }
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/meta/tags — all unique tags with frequency counts (for autocomplete)
tasksRouter.get('/meta/tags', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tags = await getAllTags()
    res.json({ tags })
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/meta/sprints — all unique sprint names with task counts
tasksRouter.get('/meta/sprints', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tasks = (await listTasks({})).filter((t) => !t.title.startsWith('.metadata'))
    const sprintCounts = new Map<string, number>()
    for (const t of tasks) {
      if (t.sprint) {
        sprintCounts.set(t.sprint, (sprintCounts.get(t.sprint) ?? 0) + 1)
      }
    }
    const sprints = [...sprintCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
    res.json({ sprints })
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/enriched — tasks with computed fields
tasksRouter.get('/enriched', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const tasks = (await listTasks({})).filter((t) => !t.title.startsWith('.metadata') && !t.plugin_only)
    const now = Date.now()

    const enriched = tasks.map((t) => {
      const overdue = t.due_date ? new Date(t.due_date).getTime() < now && t.status !== 'done' : false

      return {
        ...t,
        overdue,
      }
    })

    res.json({ tasks: enriched })
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/groups — list all virtual groups. MUST be registered before
// GET /:id below, or Express treats "groups" as a task id (returns 404).
tasksRouter.get('/groups', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json({ groups: await listGroups() })
  } catch (err) {
    next(err)
  }
})

// POST /api/tasks/quick-parse — parse natural-language task metadata
tasksRouter.post('/quick-parse', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { text, timeZone } = req.body as { text?: unknown; timeZone?: unknown }
    if (typeof text !== 'string' || text.trim() === '') {
      res.status(400).json({ error: 'text must be a non-empty string' })
      return
    }
    if (text.length > 500) {
      res.status(400).json({ error: 'text must be at most 500 characters' })
      return
    }
    if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.length > 64) {
      res.status(400).json({ error: 'timeZone must be a valid IANA timezone' })
      return
    }
    // Relative dates resolve against the browser's timezone, not the server's.
    try {
      new Intl.DateTimeFormat('en-US', { timeZone })
    } catch {
      res.status(400).json({ error: 'timeZone must be a valid IANA timezone' })
      return
    }

    // Opt-in gate FIRST: buildProjectDigest walks every task, and the answer for a
    // disabled parse does not depend on it. Answering here also keeps a window
    // running a pre-gate bundle cheap (2ms) instead of letting it hold one of the
    // browser's six connection slots for the full 10s model timeout.
    if (!(await quickParseEnabled())) {
      const unparsed = unparsedTask(text)
      res.json({ ...unparsed.parse, legs: unparsed.legs })
      return
    }

    const startedAt = Date.now()
    let projectDigest: ProjectDigest = { digest: '', projects: [], summaries: {} }
    try {
      projectDigest = await buildProjectDigest()
    } catch (err) {
      log.web.warn('quick-parse project digest unavailable', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
    const { parse, parseMs, model, legs } = await parseQuickTask(text, {
      timeZone,
      projectDigest: projectDigest.digest,
      knownProjects: projectDigest.projects,
      projectSummaries: projectDigest.summaries,
      customTiers: await getCustomTiers(),
    })
    log.web.info('quick-parse', {
      parseMs,
      totalMs: Date.now() - startedAt,
      model,
      textLen: text.length,
      legs,
    })
    // `legs` rides this route only: the draft column needs it to tell "Walnut
    // changed its mind" from "a leg failed". The frozen /api/v1 twin omits it.
    res.json({ ...parse, legs })
  } catch (err) {
    next(err)
  }
})

// ─── Suggestion accuracy ledger ──────────────────────────────────────────────
// The draft column's background parse fills the launch pills while the user types.
// These two routes are the only way to tell whether it is any good: the client
// posts what was suggested vs. what the launch carried, and the summary turns it
// into per-field numbers. Registered BEFORE GET /:id, or Express reads the path as
// a task id.

/** Cap on entries per commit — seven fields exist; anything more is a client bug. */
const MAX_SUGGEST_ENTRIES = 20
/** Values are project names / tiers / dates / paths, never prose. */
const MAX_SUGGEST_VALUE_CHARS = 300
/** A rules tag is a short slug like 'visible-chips-v1'. */
const MAX_SUGGEST_RULES_CHARS = 40

// POST /api/tasks/suggest-feedback — record one commit's suggested-vs-chosen pairs
tasksRouter.post('/suggest-feedback', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { surface, entries, textLen, rules } = req.body as {
      surface?: unknown; entries?: unknown; textLen?: unknown; rules?: unknown
    }
    if (typeof surface !== 'string' || surface.trim() === '' || surface.length > 40) {
      res.status(400).json({ error: 'surface must be a short non-empty string' })
      return
    }
    if (!Array.isArray(entries) || entries.length > MAX_SUGGEST_ENTRIES) {
      res.status(400).json({ error: `entries must be an array of at most ${MAX_SUGGEST_ENTRIES} items` })
      return
    }
    // Unknown fields and over-long values are DROPPED, not 400: this is
    // best-effort telemetry riding a launch the user already committed, so a
    // client that learns a new field must never be able to fail the write.
    const clean: SuggestDiffEntry[] = []
    for (const raw of entries) {
      if (!raw || typeof raw !== 'object') continue
      const { field, suggested, chosen } = raw as Record<string, unknown>
      if (typeof field !== 'string' || !SUGGEST_FIELDS.includes(field as SuggestField)) continue
      if (typeof suggested !== 'string' || suggested === '' || suggested.length > MAX_SUGGEST_VALUE_CHARS) continue
      clean.push({
        field: field as SuggestField,
        suggested,
        ...(typeof chosen === 'string' && chosen.length <= MAX_SUGGEST_VALUE_CHARS ? { chosen } : {}),
      })
    }
    await recordSuggestDiff({
      surface: surface.trim(),
      entries: clean,
      ...(typeof textLen === 'number' && Number.isFinite(textLen) && textLen >= 0
        ? { textLen: Math.min(Math.round(textLen), 1_000_000) }
        : {}),
      // Rule-set tag (SUGGEST_RULES_CURRENT). Same drop-not-400 policy: a bad
      // tag files the record as legacy, it never fails the write.
      ...(typeof rules === 'string' && rules.length <= MAX_SUGGEST_RULES_CHARS && /^[a-z0-9-]+$/.test(rules)
        ? { rules }
        : {}),
    })
    res.status(204).end()
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/suggest-accuracy?limit=N — per-field accuracy + the newest diffs
tasksRouter.get('/suggest-accuracy', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const raw = req.query.limit
    const limit = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : 20
    res.json(await summarizeSuggestAccuracy(limit))
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/bulk?ids=a,b,c&fields=title,phase,progress — many tasks, few
// fields, ONE call. Declared BEFORE '/:id' or Express would read 'bulk' as an id.
//
// `fields` is a projection, not a hint: only the named fields come back, so a
// triage pass can ask for `progress` (the note's status bullets) without dragging
// the multi-KB Work Log along. An unresolvable id is a per-item error entry.
tasksRouter.get('/bulk', async (req: Request, res: Response, next: NextFunction) => {
  try {
    let ids: string[]
    let fields: string[] | undefined
    try {
      const rawIds = queryString(req.query.ids, 'ids')
      if (rawIds === undefined || csv(rawIds).filter(Boolean).length === 0) {
        throw new QueryParamError('ids is required — a comma list of task ids')
      }
      ids = csv(rawIds).filter(Boolean)
      const rawFields = queryString(req.query.fields, 'fields')
      fields = rawFields === undefined ? undefined : csv(rawFields).filter(Boolean)
    } catch (err) {
      if (err instanceof QueryParamError) { res.status(400).json({ error: err.message }); return }
      throw err
    }

    // ONE store read for the whole batch — that is the point of the route. Prefix
    // resolution needs every task anyway (an id may be a unique prefix). The store's own
    // rows, read only: the answer is built from their fields, never a copy of every row.
    const allTasks = await taskStoreSnapshot()
    let result: BulkGetResult
    try {
      result = bulkGetFromTasks(ids, allTasks, fields)
    } catch (err) {
      if (err instanceof BulkGetError) { res.status(400).json({ error: err.message }); return }
      throw err
    }
    // `execution` reads the sessions, only of the tasks this batch named (task_get's own reading).
    if (result.fields.includes('execution')) {
      const named = new Map(allTasks.map((t) => [t.id, t]))
      const rows = result.items.filter((i) => !i.error && named.has(i.id))
      const enriched = await enrichTasksWithSessionStatus(rows.map((i) => named.get(i.id)!))
      const { taskExecution } = await import('../../ops/task-execution.js')
      rows.forEach((item, i) => { item.execution = taskExecution(enriched[i] as unknown as Record<string, unknown>) })
    }
    res.json({
      count: result.items.length, errors: result.errors, fields: result.fields, tasks: result.items,
      ...(result.fields.includes('summary') ? { hint: SUMMARY_IS_HISTORY } : {}),
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/board-counts — authoritative per-tier counts of the pinned board
tasksRouter.get('/board-counts', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(await getBoardCounts())
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/:id
tasksRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const task = await getTask(id)
    openedByCaller(req, res, task.id)
    const [enriched] = await enrichTasksWithSessionStatus([task])
    // The store's own rows, read only (2026-12-15: each open of a task copied every row here).
    const allTasks = await taskStoreSnapshot()
    const taskWithDeps: Record<string, unknown> = { ...enriched }
    if (enriched.depends_on?.length) {
      taskWithDeps.is_blocked = isTaskBlocked(enriched, allTasks)
      taskWithDeps.resolved_dependencies = enriched.depends_on.map((depId: string) => {
        const dep = allTasks.find((t) => t.id === depId)
        return dep ? { id: dep.id, title: dep.title, phase: dep.phase } : { id: depId, title: '(not found)', phase: 'UNKNOWN' }
      })
    }
    const dependents = allTasks.filter((t) => t.depends_on?.includes(enriched.id))
    if (dependents.length > 0) {
      taskWithDeps.dependents = dependents.map((t) => ({ id: t.id, title: t.title, phase: t.phase }))
    }
    // Child tasks — handle both full-ID and prefix parent_task_id (legacy data)
    const ids = new Set(allTasks.map((t) => t.id))
    const children = allTasks.filter((t) => t.parent_task_id && refNamesId(t.parent_task_id, enriched.id, ids.has(t.parent_task_id), t.id))
    if (children.length > 0) {
      taskWithDeps.children = children.map((t) => ({
        id: t.id, title: t.title, phase: t.phase, status: t.status, priority: t.priority,
        // The one user status (user-status.ts): the page's dots read it, never the phase alone.
        ...(t.user_status ? { user_status: t.user_status } : {}),
      }))
    }
    // Parent task — resolve parent_task_id (may be prefix) to actual parent info
    if (enriched.parent_task_id) {
      const parent = matchParentRef(allTasks, enriched)
      if (parent) {
        taskWithDeps.parent = { id: parent.id, title: parent.title, phase: parent.phase, status: parent.status, ...(parent.user_status ? { user_status: parent.user_status } : {}) }
      }
    }
    res.json({ task: taskWithDeps })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('No task found matching')) {
      res.status(404).json({ error: msg })
      return
    }
    next(err)
  }
})

// POST /api/tasks — create
tasksRouter.post('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { title, priority, status, pinned, focus_tier: focusTier } = req.body
    // Everything else goes to addTask by name; the correlation id and the retired confirm fields never do.
    const { client_request_id: clientRequestId, confirm_new: _confirmNew, new_reason: _newReason,
      // An outside program's ownership comes only from its sender key (core/program-owner.ts), never a body.
      user_words: userWords, project_reason: _projectReason, program_owner: _programOwner, ...body } = req.body

    if (typeof title !== 'string' || title.trim() === '') {
      res.status(400).json({ error: 'title must be a non-empty string' })
      return
    }
    // Opaque correlation id an optimistic client minted for THIS create. It is
    // echoed on the task:created event (never stored) so the client can match the
    // broadcast to its in-flight request: the event is emitted before the HTTP
    // response is written and regularly reaches the same browser first, and a
    // client that only learns the real id from the response cannot tell that
    // echo from a stranger's create — it inserted a second row next to its own
    // optimistic one for the width of the response.
    if (clientRequestId !== undefined && (typeof clientRequestId !== 'string' || clientRequestId.length > 64)) {
      res.status(400).json({ error: 'client_request_id must be a string of at most 64 characters' })
      return
    }
    if (pinned !== undefined && typeof pinned !== 'boolean') {
      res.status(400).json({ error: 'pinned must be a boolean' })
      return
    }
    // null joins '' as "not specified" so a client can send its whole create
    // shape unconditionally (same tolerance the date fields have).
    if (focusTier !== undefined && focusTier !== null && typeof focusTier !== 'string') {
      res.status(400).json({ error: 'focus_tier must be a string ("" / null = not specified)' })
      return
    }
    if (priority !== undefined && !VALID_PRIORITIES.includes(priority)) {
      res.status(400).json({ error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` })
      return
    }
    if (status !== undefined && !VALID_STATUSES.includes(status)) {
      res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` })
      return
    }
    if (req.body.depends_on !== undefined) {
      if (!Array.isArray(req.body.depends_on) || !req.body.depends_on.every((d: unknown) => typeof d === 'string')) {
        res.status(400).json({ error: 'depends_on must be an array of strings' })
        return
      }
    }
    if (req.body.project !== undefined && typeof req.body.project !== 'string') {
      res.status(400).json({ error: 'project must be a string ("" = Inbox)' })
      return
    }
    // Born a Director or not (core/task-director.ts); 'auto' / null are the default, nothing stored.
    const director = parseDirectorInput(req.body.director)
    if (!director.ok) { res.status(400).json({ error: director.error }); return }
    body.director = director.value === 'yes' || director.value === 'no' ? director.value : undefined
    // Pure leader from the start (Task.pure_leader): true On, false Off; null or left out is Auto.
    if (req.body.pure_leader !== undefined && req.body.pure_leader !== null && typeof req.body.pure_leader !== 'boolean') {
      res.status(400).json({ error: 'pure_leader must be true, false or null' }); return
    }
    body.pure_leader = typeof req.body.pure_leader === 'boolean' ? req.body.pure_leader : undefined
    if (req.body.role !== undefined && !isTaskRole(req.body.role)) { res.status(400).json({ error: `role must be one of: ${TASK_ROLES.join(', ')}` }); return }
    // This is the web console's create, which sends no caller. A session that reaches
    // it anyway (the `api` op, a raw request) is told the related open tasks as by
    // POST /api/v1/tasks (related-open-tasks.ts), and a worker files in a project
    // that syncs outside only with the user's words naming it (caller-placement.ts).
    const rawSid = req.headers['x-walnut-caller-sid']
    const sid = Array.isArray(rawSid) ? rawSid[0] : rawSid
    let related: import('../../core/sessions/related-open-tasks.js').RelatedCandidate[] = []
    if (sid?.trim()) {
      const { resolveCallerPlacement, decidePlacement, projectElsewhereRefusal } = await import('../../core/sessions/caller-placement.js')
      const caller = await resolveCallerPlacement(sid).catch(() => ({ kind: 'unknown' as const }))
      const elsewhere = await projectElsewhereRefusal(
        { ...(typeof req.body.project === 'string' ? { project: req.body.project } : {}), user_words: userWords, source: req.body.source }, caller)
      if (elsewhere) { res.status(409).json({ error: { code: 'project_elsewhere', message: elsewhere } }); return }
      const { relatedOpenTasks } = await import('../../core/sessions/related-open-tasks.js')
      related = await relatedOpenTasks({
        caller,
        decision: decidePlacement(typeof req.body.project === 'string' ? { project: req.body.project } : {}, caller),
        title, description: typeof body.description === 'string' ? body.description : undefined,
      })
    }
    // source is passed through to addTask; validation happens in task-manager against
    // the project registry (a claimed project's source wins; Inbox is local-only).
    // asyncPush: the web UI is optimistic (renders the task immediately), so don't block the
    // HTTP response on an external sync round-trip — push runs in the background and backfills
    // ext/sync_error via TASK_UPDATED. Local-source tasks never push regardless.
    // pinned: this is the human create surface (Quick Add, the calendar popover,
    // "create task for later"), so the task lands on the board in Satellite
    // unless the client said otherwise — see newTaskPinDefault.
    // focus_tier: passed EXPLICITLY (not left to the req.body spread) so the
    // create-time tier is part of this route's contract, and so the tier lands
    // in the SAME store write as the pin — a create-then-setFocusTier pair
    // silently drops the task out of the picked tier when the second write
    // fails. addTask (resolveNewTaskTier) owns the value rules; an unknown tier
    // or a pinned:false + tier contradiction throws InvalidFocusTierError → 400
    // below, never a silent fall-through to Satellite.
    const result = await addTask({
      ...body,
      pinned: newTaskPinDefault(pinned),
      // Overwrite whatever the spread carried (`null` is a legal "not
      // specified" on the wire but not a legal AddTaskInput value).
      focus_tier: typeof focusTier === 'string' ? focusTier : undefined,
      asyncPush: true,
    })
    await (await import('../../core/recent-task-touch.js')).recordRecentTaskTouch(result.task.id, (await import('../../core/sessions/send-sent-by.js')).routeSource('ui', req), result.task.created_at)
    log.web.info('task created via REST', { taskId: result.task.id, project: result.task.project || '' })
    bus.emit(EventNames.TASK_CREATED, {
      task: result.task,
      ...((await import('../../core/sessions/send-sent-by.js')).routeSource('ui', req) === 'ui' ? { humanTouchAt: result.task.created_at } : {}),
      ...(typeof clientRequestId === 'string' ? { clientRequestId } : {}),
    }, ['web-ui'], { source: 'api' })
    res.status(201).json(related.length ? { ...result, related, related_hint: (await import('../../core/sessions/related-open-tasks.js')).RELATED_HINT } : result)
  } catch (err) {
    if (err instanceof ProjectSourceConflictError) {
      res.status(409).json({
        error: err.message,
        project: err.project,
        intended_source: err.intendedSource,
        existing_source: err.existingSource,
      })
      return
    }
    if (err instanceof InvalidProjectNameError) {
      res.status(400).json({ error: err.message, project: err.project })
      return
    }
    if (err instanceof InvalidFocusTierError) {
      res.status(400).json({ error: err.message, focus_tier: err.tier })
      return
    }
    if (err instanceof OrgNodeDirectorError) {
      res.status(400).json({ error: err.message, code: err.code })
      return
    }
    next(err)
  }
})

// PATCH /api/tasks/reorder — reorder tasks within ONE project group.
// `project: ''` is valid and means Inbox (the single grouping layer is optional),
// so the guard is a type check, NOT a truthiness check.
// (Must be before /:id to avoid matching "reorder" as an ID)
tasksRouter.patch('/reorder', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { project, taskIds } = req.body as { project: string; taskIds: string[] }

    if (typeof project !== 'string') {
      res.status(400).json({ error: "project must be a string ('' = Inbox)" })
      return
    }
    if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every((id: unknown) => typeof id === 'string')) {
      res.status(400).json({ error: 'taskIds must be a non-empty array of strings' })
      return
    }

    await reorderTasks(project, taskIds)
    // An older client's '' is the Inbox: every listener reads one name for one project.
    bus.emit(EventNames.TASK_REORDERED, { project: projectOrInbox(project), taskIds }, ['web-ui'], { source: 'api' })
    res.json({ ok: true })
  } catch (err) {
    next(err)
  }
})

// ── Batch (multi-select) operations ──
// Registered BEFORE the `/:id` routes so Express doesn't read "batch" as a task id
// (same reason the `/groups…` paths sit above `/:id`).
//
// Both endpoints are PARTIAL-SUCCESS by design: they always return 200 with
// { changed|deleted, failed[] }. A single bad id or busy task (active session)
// must not void the other 9 the user picked. The client
// applies `changed`/`deleted` and surfaces `failed` as a warning.

/** Validate a batch body's task_ids array. Returns the ids, or null after replying 400. */
function batchIds(req: Request, res: Response): string[] | null {
  const { task_ids: taskIds } = req.body as { task_ids?: unknown }
  if (!Array.isArray(taskIds) || taskIds.length === 0 || !taskIds.every((id) => typeof id === 'string')) {
    res.status(400).json({ error: 'task_ids must be a non-empty array of strings' })
    return null
  }
  return taskIds as string[]
}

// POST /api/tasks/batch/phase — set the phase of many tasks in one store write
tasksRouter.post('/batch/phase', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const taskIds = batchIds(req, res)
    if (!taskIds) return
    const { phase } = req.body as { phase?: string }
    if (typeof phase !== 'string' || !VALID_PHASES.has(phase)) {
      res.status(400).json({ error: `phase must be one of: ${VALID_PHASES_ARRAY.join(', ')}` })
      return
    }

    // A session parks only on a wait outside Walnut and the user (core/sessions/outside-wait.ts).
    const { splitSessionParks, callerSidOf } = await import('../../core/sessions/outside-wait.js')
    const gate = await splitSessionParks(taskIds, phase, callerSidOf(req.headers))
    // ...and closes no task that still holds something for the user (core/sessions/owed-to-user.ts).
    const { splitSessionCloses } = await import('../../core/sessions/owed-to-user.js')
    const closes = await splitSessionCloses(gate.ids, phase, callerSidOf(req.headers))
    // Who writes: only a person's park of a task that asks the user applies (user-ask-park.ts),
    // and the writer rides each event, so a companion forwards it to the Mac.
    const { writerOf } = await import('../../core/user-ask-park.js')
    const writer = { actorSid: callerSidOf(req.headers), byPerson: !callerSidOf(req.headers) && noSessionIsPerson(req) }
    const { settleBatch } = await import('../../core/sessions/owed-to-user.js')
    const bulk = closes.ids.length ? await settleBatch(closes.settles, () => setPhaseBulk(closes.ids, phase as Task['phase'], writer)) : { changed: [], failed: [], syncFailed: [] }
    const { changed, syncFailed } = bulk
    const failed = [...bulk.failed, ...gate.refused, ...closes.refused]
    // A person's NEED_ACTION is their own ask (core/sessions/person-needs.ts).
    const { markPersonNeeds } = await import('../../core/sessions/person-needs.js')
    await markPersonNeeds(changed.map((t) => t.id), phase, callerSidOf(req.headers))
    log.web.info('tasks batch phase via REST', { count: taskIds.length, changed: changed.length, failed: failed.length, syncFailed: syncFailed.length, phase })

    // Per-task events so every surface (web-ui lists) reconciles the
    // same way it does for a single complete — the bulk `{ }` form would force a
    // full refetch and blank the list mid-animation.
    const eventName = phase === 'COMPLETE' ? EventNames.TASK_COMPLETED : EventNames.TASK_UPDATED
    for (const task of changed) {
      bus.emit(eventName, { task, fields: phaseWriteFields(phase as Task['phase']), by: writerOf(writer) }, ['web-ui'], { source: 'api' })
    }
    // syncFailed is reported separately from failed — those tasks DID change locally,
    // only their external push failed, so the client must not roll them back.
    res.json({ changed, failed, syncFailed })
  } catch (err) {
    next(err)
  }
})

/** Deletes a page handed over as it went (`delay_ms`): an Undo still on screen there, which the
 *  page coming back (a reload) takes back or sends at the end of its window. A tab that never
 *  comes back is deleted for it when the delay ends. In memory: a restart drops them, and the
 *  tasks stay (the safe side). Each id maps to the request that scheduled it; one timer per
 *  request deletes what is still its own in one store write. */
const scheduledDeletes = new Map<string, { token: symbol; heldAt?: number }>()
/** Each schedule's cancel while it waits. Its wait and its run are kept work (src/lib/kept-work.ts):
 *  a test's end cancels one still waiting and waits out one running, so its store work (the task
 *  write, then the session links it clears) never reads a store a teardown removes (2026-12-20:
 *  tasks-batch.test.ts ended once the tasks were gone while unlinkSessionsFromTasks still opened
 *  sessions.sqlite, "disk I/O error"). */
const scheduleTimers = new Map<symbol, () => void>()
/** Each schedule's end (its run settled, or it was cancelled), for a test to wait on. */
const scheduleEnds = new Map<symbol, Promise<void>>()
const scheduledDeleteWork = keptWork('scheduledTaskDelete')

/** Resolves once every held delete scheduled so far has run to its end or been cancelled (tests). */
export async function _scheduledDeletesEndedForTesting(): Promise<void> {
  while (scheduleEnds.size > 0) await Promise.all([...scheduleEnds.values()])
}
/** How many held deletes still wait for their delay (tests). */
export function _scheduledDeletesPendingForTesting(): number {
  return scheduleTimers.size
}
/** The longest delay a page may ask for (its window plus the time a reload may take). */
const MAX_DELETE_DELAY_MS = 60_000
/** Most ids one scheduled delete may carry. */
const MAX_SCHEDULED_DELETE_BATCH = 500
/** Holds taken back (id -> the `held_at` of the hold): the going page's POST and the returning
 *  page's cancel travel on different connections, so a schedule for that hold arriving after
 *  its cancel is ignored. A later delete of the task (a newer `held_at`) still schedules. */
const cancelledHolds = new Map<string, { heldAt: number; until: number }>()
/** `upTo`: only a schedule of a hold asked no later than that (a cancel for one hold leaves a
 *  newer delete of the same task scheduled). */
function unscheduleDeletes(ids: readonly string[], upTo?: number): string[] {
  const cancelled: string[] = []
  for (const id of ids) {
    const entry = scheduledDeletes.get(id)
    if (!entry) continue
    if (upTo !== undefined && entry.heldAt !== undefined && entry.heldAt > upTo) continue
    const { token } = entry
    scheduledDeletes.delete(id)
    cancelled.push(id)
    if (![...scheduledDeletes.values()].some((e) => e.token === token)) scheduleTimers.get(token)?.()
  }
  return cancelled
}
function heldAtOf(req: Request): number | undefined {
  const v = req.body?.held_at
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}
function holdCancelled(id: string, heldAt: number | undefined, now: number): boolean {
  const hold = cancelledHolds.get(id)
  if (!hold) return false
  if (hold.until <= now) { cancelledHolds.delete(id); return false }
  return heldAt !== undefined && heldAt <= hold.heldAt
}

// POST /api/tasks/batch/delete — delete many tasks in one store write.
// POST (not DELETE) because the id list travels in the body; DELETE-with-body is
// poorly supported across proxies/clients. `delay_ms`: delete them after that long instead,
// unless /batch/delete/cancel or another delete of them comes first.
tasksRouter.post('/batch/delete', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const taskIds = batchIds(req, res)
    if (!taskIds) return
    const force = req.body?.force === true || req.query.force === 'true'
    const delay = req.body?.delay_ms
    if (delay !== undefined) {
      if (typeof delay !== 'number' || !Number.isFinite(delay) || delay <= 0 || delay > MAX_DELETE_DELAY_MS) {
        res.status(400).json({ error: `delay_ms must be a number of ms from 1 to ${MAX_DELETE_DELAY_MS}` })
        return
      }
      if (taskIds.length > MAX_SCHEDULED_DELETE_BATCH) {
        res.status(400).json({ error: `at most ${MAX_SCHEDULED_DELETE_BATCH} task_ids with delay_ms` })
        return
      }
      const now = Date.now()
      const heldAt = heldAtOf(req)
      // A hold the returning page already took back stays taken back.
      const ids = [...new Set(taskIds)].filter((id) => !holdCancelled(id, heldAt, now))
      unscheduleDeletes(ids)
      if (ids.length) {
        const token = Symbol('scheduled-delete')
        for (const id of ids) scheduledDeletes.set(id, { token, ...(heldAt !== undefined ? { heldAt } : {}) })
        let ended!: () => void
        scheduleEnds.set(token, new Promise<void>((r) => { ended = r }))
        const end = (): void => { scheduleEnds.delete(token); ended() }
        const cancel = armKept(scheduledDeleteWork, delay, async () => {
          scheduleTimers.delete(token)
          try {
            const due = ids.filter((id) => scheduledDeletes.get(id)?.token === token)
            for (const id of due) scheduledDeletes.delete(id)
            if (!due.length) return
            let result: Awaited<ReturnType<typeof deleteTasksByIds>>
            try {
              result = await deleteTasksByIds(due, { force })
            } catch (err) {
              log.web.warn('scheduled task delete failed', { count: due.length, error: err instanceof Error ? err.message : String(err) })
              return
            }
            // The delete is done here: a throw after it is the event or the log, not the delete.
            const { deleted, failed } = result
            try {
              for (const task of deleted) bus.emit(EventNames.TASK_DELETED, { id: task.id, task }, ['web-ui'], { source: 'api' })
              log.web.info('scheduled task delete ran', { count: due.length, deleted: deleted.length, failed: failed.length })
            } catch (err) {
              log.web.warn('scheduled task delete ran, but telling it failed', { deleted: deleted.length, error: err instanceof Error ? err.message : String(err) })
            }
          } finally {
            end()
          }
        }, () => {
          // Cancelled while it waited (a cancel, a delete sent now, a test's end): it never runs.
          scheduleTimers.delete(token)
          for (const id of ids) if (scheduledDeletes.get(id)?.token === token) scheduledDeletes.delete(id)
          end()
        })
        scheduleTimers.set(token, cancel)
      }
      log.web.info('tasks delete scheduled via REST', { count: ids.length, skipped: taskIds.length - ids.length, delayMs: delay, force })
      res.status(202).json({ scheduled: ids })
      return
    }
    unscheduleDeletes(taskIds)

    const { deleted, failed } = await deleteTasksByIds(taskIds, { force })
    log.web.info('tasks batch delete via REST', { count: taskIds.length, deleted: deleted.length, failed: failed.length, force })

    for (const task of deleted) {
      bus.emit(EventNames.TASK_DELETED, { id: task.id, task }, ['web-ui'], { source: 'api' })
    }
    res.json({ deleted, failed })
  } catch (err) {
    next(err)
  }
})

// POST /api/tasks/batch/delete/cancel — take back deletes scheduled with delay_ms (an Undo
// pressed on the page that came back). Answers which ids still had one. With `held_at`, a
// schedule for that hold that arrives later is ignored too.
tasksRouter.post('/batch/delete/cancel', (req: Request, res: Response) => {
  const taskIds = batchIds(req, res)
  if (!taskIds) return
  if (taskIds.length > MAX_SCHEDULED_DELETE_BATCH) {
    res.status(400).json({ error: `at most ${MAX_SCHEDULED_DELETE_BATCH} task_ids` })
    return
  }
  const now = Date.now()
  for (const [id, hold] of cancelledHolds) if (hold.until <= now) cancelledHolds.delete(id)
  const heldAt = heldAtOf(req)
  if (heldAt !== undefined) {
    for (const id of taskIds) {
      const prev = cancelledHolds.get(id)
      cancelledHolds.set(id, { heldAt: Math.max(heldAt, prev?.heldAt ?? heldAt), until: now + MAX_DELETE_DELAY_MS })
    }
  }
  const cancelled = unscheduleDeletes(taskIds, heldAt)
  log.web.info('scheduled task deletes cancelled via REST', { count: taskIds.length, cancelled: cancelled.length })
  res.json({ cancelled })
})

/** Most ids one POST /api/tasks/batch/plugin-field may carry. */
const MAX_PLUGIN_FIELD_BATCH = 500

// POST /api/tasks/batch/plugin-field — set one plugin-declared task field
// (manifest taskFields, e.g. a sprint) on many tasks. Body: { task_ids,
// pluginId, key, value } — value null/'' clears. The folder/project menu sends
// this once instead of one PUT /:id/plugin-field per task. The field is checked
// against the registry BEFORE the loop, so an undeclared field is a 400 for the
// whole request; per-task failures land in `failed`. Each task goes through the
// same setPluginTaskField as the single route (events + async plugin push).
tasksRouter.post('/batch/plugin-field', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const taskIds = batchIds(req, res)
    if (!taskIds) return
    if (taskIds.length > MAX_PLUGIN_FIELD_BATCH) {
      res.status(400).json({ error: `task_ids may hold at most ${MAX_PLUGIN_FIELD_BATCH} ids` })
      return
    }
    const { pluginId, key, value } = (req.body ?? {}) as { pluginId?: unknown; key?: unknown; value?: unknown }
    if (typeof pluginId !== 'string' || !pluginId || typeof key !== 'string' || !key) {
      res.status(400).json({ error: 'pluginId and key are required strings' })
      return
    }
    if (value !== null && value !== undefined && typeof value !== 'string') {
      res.status(400).json({ error: 'value must be a string or null' })
      return
    }
    const fieldValue = (value as string | null | undefined) ?? null
    try {
      assertPluginTaskFieldWritable(pluginId, key, fieldValue)
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) })
      return
    }

    const changed: Task[] = []
    const failed: BatchTaskOutcome[] = []
    for (const id of [...new Set(taskIds)]) {
      try {
        const { task } = await setPluginTaskField(id, pluginId, key, fieldValue)
        changed.push(task)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        failed.push({ id, ok: false, error: /No task found/.test(message) ? 'not_found' : message })
      }
    }
    log.web.info('tasks batch plugin field via REST', { count: taskIds.length, changed: changed.length, failed: failed.length, pluginId, key, cleared: !fieldValue })
    res.json({ changed, failed })
  } catch (err) {
    next(err)
  }
})

// ── Virtual task groups ──
// NOTE: the POST/PATCH `/groups…` paths are registered before the POST/PATCH
// `/:id` routes below so Express doesn't treat "groups" as a task id. The
// GET `/groups` listing is registered separately, above GET `/:id` (search for
// "GET /api/tasks/groups — list" earlier in this file), for the same reason.

// POST /api/tasks/groups — create a group from ≥2 tasks. `move: true` puts the
// folder in the FIRST task's project and moves the others into it.
tasksRouter.post('/groups', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { task_ids, label, move } = req.body as { task_ids?: string[]; label?: string; move?: unknown }
    if (!Array.isArray(task_ids) || task_ids.length < 2 || !task_ids.every((id) => typeof id === 'string')) {
      res.status(400).json({ error: 'task_ids must be an array of at least 2 task id strings' })
      return
    }
    if (move !== undefined && typeof move !== 'boolean') {
      res.status(400).json({ error: 'move must be a boolean' })
      return
    }
    const result = await groupTasks(task_ids, label, { move: move === true, source: 'api' })
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id, label: result.label }, ['web-ui'], { source: 'api' })
    // Refine the AI label in the background when the caller didn't supply one.
    if (!label?.trim()) {
      const gid = result.group_id
      const ids = result.member_ids
      void keepStoreWork((async () => {
        try {
          const titles: string[] = []
          for (const id of ids) {
            try { titles.push((await getTask(id)).title) } catch { /* skip */ }
          }
          const { summarizeGroupLabel } = await import('../../core/fork-title.js')
          const aiLabel = await summarizeGroupLabel(titles)
          if (!aiLabel) return
          const r = await renameGroup(gid, aiLabel)
          bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: r.group_id, label: r.label }, ['web-ui'], { source: 'api' })
        } catch (err) {
          log.web.warn('group label refine failed', { groupId: gid, error: err instanceof Error ? err.message : String(err) })
        }
      })())
    }
    res.json(result)
  } catch (err) {
    sendFolderError(res, err)
  }
})

// POST /api/tasks/groups/:groupId/add — add tasks to a group. `move: true` moves
// a task from another project into the folder's project as it joins.
tasksRouter.post('/groups/:groupId/add', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const groupId = param(req.params.groupId)
    const { task_ids, move } = req.body as { task_ids?: string[]; move?: unknown }
    if (!Array.isArray(task_ids) || task_ids.length < 1 || !task_ids.every((id) => typeof id === 'string')) {
      res.status(400).json({ error: 'task_ids must be a non-empty array of task id strings' })
      return
    }
    if (move !== undefined && typeof move !== 'boolean') {
      res.status(400).json({ error: 'move must be a boolean' })
      return
    }
    // A move into the folder's project is a project move: a lead's worker goes to a
    // project that syncs outside only with the user's words (caller-placement.ts workerMoveRefusal).
    const rawSid = req.headers['x-walnut-caller-sid']
    const callerSid = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim()
    if (move === true && callerSid) {
      const home = (await listGroups()).find((g) => g.group_id === groupId)?.project
      if (home !== undefined) {
        const { workerMoveRefusal, resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
        const caller = await resolveCallerPlacement(callerSid).catch(() => ({ kind: 'unknown' as const }))
        for (const id of task_ids) {
          const moved = await getTask(id).catch(() => undefined)
          const refusal = moved && await workerMoveRefusal({
            task: moved, project: home, caller, userWords: (req.body as { user_words?: unknown }).user_words,
          })
          if (refusal) { res.status(409).json({ error: { code: 'project_elsewhere', message: refusal } }); return }
        }
      }
    }
    const result = await addToGroup(groupId, task_ids, { move: move === true, source: 'api' })
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id, label: result.label }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    sendFolderError(res, err)
  }
})

// POST /api/tasks/groups/remove — remove tasks from their group(s)
tasksRouter.post('/groups/remove', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { task_ids } = req.body as { task_ids?: string[] }
    if (!Array.isArray(task_ids) || task_ids.length < 1 || !task_ids.every((id) => typeof id === 'string')) {
      res.status(400).json({ error: 'task_ids must be a non-empty array of task id strings' })
      return
    }
    const result = await removeFromGroup(task_ids)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { dissolved_group_ids: result.dissolved_group_ids }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// PATCH /api/tasks/groups/:groupId — rename a group
tasksRouter.patch('/groups/:groupId', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const groupId = param(req.params.groupId)
    const { label } = req.body as { label?: string }
    if (typeof label !== 'string' || !label.trim()) {
      res.status(400).json({ error: 'label must be a non-empty string' })
      return
    }
    const result = await renameGroup(groupId, label)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id, label: result.label }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// PATCH /api/tasks/groups/:groupId/hidden — show/hide a group in the Focus area.
// Registered as a distinct 3-segment path so it isn't shadowed by the 2-segment
// rename route above (`/groups/:groupId`).
tasksRouter.patch('/groups/:groupId/hidden', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const groupId = param(req.params.groupId)
    const { hidden } = req.body as { hidden?: boolean }
    if (typeof hidden !== 'boolean') {
      res.status(400).json({ error: 'hidden must be a boolean' })
      return
    }
    const result = await setGroupHidden(groupId, hidden)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id, hidden: result.hidden }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// ── Folders (the group model's v9 face: per-project, nestable, empty-valid) ──

/** Folder op errors: unknown ids → 404, everything else (same-project rule,
 *  nesting depth/cycle, empty label) is caller-fixable → 400. */
function sendFolderError(res: Response, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err)
  res.status(/not found/i.test(msg) ? 404 : 400).json({ error: msg })
}

/**
 * A folder id from the URL becomes an object key (`store.task_groups[gid]`), so
 * its SHAPE is validated before it ever reaches the store. Real ids are minted
 * as `g_<id>`; the pattern stays wider than that on purpose so legacy/imported
 * ids keep working, but it refuses anything that isn't a plain opaque key —
 * including the JS-magic names (`__proto__`) that used to resolve through
 * Object.prototype, pass the "does this folder exist" check, and let the op
 * write onto the prototype. The store layer refuses them too (own-property
 * lookups); this is the cheap outer gate that answers 400 instead of 404.
 */
const FOLDER_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/

function rejectBadFolderId(res: Response, groupId: string): boolean {
  if (FOLDER_ID_SHAPE.test(groupId)) return false
  res.status(400).json({ error: 'invalid folder id' })
  return true
}

// POST /api/tasks/folders — create an EMPTY folder under a project ('' = Inbox),
// optionally nested via parent_id. The "project + → New folder" entry point.
tasksRouter.post('/folders', async (req: Request, res: Response) => {
  try {
    const { label, project, parent_id } = req.body as { label?: string; project?: string; parent_id?: string }
    if (typeof label !== 'string' || !label.trim()) {
      res.status(400).json({ error: 'label must be a non-empty string' })
      return
    }
    if (typeof project !== 'string') {
      res.status(400).json({ error: "project must be a string ('' = Inbox)" })
      return
    }
    if (parent_id !== undefined && typeof parent_id !== 'string') {
      res.status(400).json({ error: 'parent_id must be a string when provided' })
      return
    }
    const result = await createFolder(label, project, parent_id)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id, label: result.label }, ['web-ui'], { source: 'api' })
    res.status(201).json(result)
  } catch (err) {
    sendFolderError(res, err)
  }
})

// PATCH /api/tasks/folders/:groupId — move a folder, either in the nesting tree
// or to another project. Body: { parent_id: string | null } (null = make it
// top-level) OR { project: string } ('' = Inbox). Exactly one per call — the two
// moves have different blast radius (a project move takes the whole subtree and
// its member tasks with it), so combining them in one request is a caller bug.
tasksRouter.patch('/folders/:groupId', async (req: Request, res: Response) => {
  try {
    const groupId = param(req.params.groupId)
    if (rejectBadFolderId(res, groupId)) return
    const { parent_id, project } = req.body as { parent_id?: string | null; project?: string }
    if (parent_id !== undefined && project !== undefined) {
      res.status(400).json({ error: 'pass parent_id or project, not both' })
      return
    }
    if (project !== undefined) {
      if (typeof project !== 'string') {
        res.status(400).json({ error: "project must be a string ('' = Inbox)" })
        return
      }
      // A partial move still moved the folder, so the listing changed and the
      // event fires either way; per-task failures ride the response body.
      const moved = await moveFolderToProject(groupId, project)
      bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: moved.group_id, project: moved.project }, ['web-ui'], { source: 'api' })
      res.json(moved)
      return
    }
    if (parent_id !== null && typeof parent_id !== 'string') {
      res.status(400).json({ error: 'parent_id must be a string or null' })
      return
    }
    const result = await setFolderParent(groupId, parent_id)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { group_id: result.group_id }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    sendFolderError(res, err)
  }
})

// DELETE /api/tasks/folders/:groupId — delete a folder. Consequence-free:
// members fall back to the project in place, child folders re-parent, no task
// is ever deleted.
tasksRouter.delete('/folders/:groupId', async (req: Request, res: Response) => {
  try {
    const groupId = param(req.params.groupId)
    if (rejectBadFolderId(res, groupId)) return
    const result = await deleteFolder(groupId)
    bus.emit(EventNames.TASK_GROUPS_CHANGED, { dissolved_group_ids: [result.group_id] }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    sendFolderError(res, err)
  }
})

// PUT /api/tasks/:id/plugin-field — set a plugin-declared task field
// (manifest taskFields). Body: { pluginId, key, value } — value null/'' clears.
// Generic UI path: the kebab menu's per-plugin field pickers write here; the
// plugin's own push logic translates the stored value for its remote API.
tasksRouter.put('/:id/plugin-field', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const { pluginId, key, value } = (req.body ?? {}) as { pluginId?: unknown; key?: unknown; value?: unknown }
    if (typeof pluginId !== 'string' || !pluginId || typeof key !== 'string' || !key) {
      res.status(400).json({ error: 'pluginId and key are required strings' })
      return
    }
    if (value !== null && value !== undefined && typeof value !== 'string') {
      res.status(400).json({ error: 'value must be a string or null' })
      return
    }
    const result = await setPluginTaskField(id, pluginId, key, (value as string | null | undefined) ?? null)
    log.web.info('plugin task field set via REST', { taskId: id, pluginId, key, cleared: !value })
    res.json({ task: result.task })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    if (/does not declare|not clearable/.test(message)) {
      res.status(400).json({ error: message })
      return
    }
    if (/No task found/.test(message)) {
      res.status(404).json({ error: message })
      return
    }
    next(err)
  }
})

// PATCH /api/tasks/:id — update fields
tasksRouter.patch('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    if (req.body.priority !== undefined && !VALID_PRIORITIES.includes(req.body.priority)) {
      res.status(400).json({ error: `priority must be one of: ${VALID_PRIORITIES.join(', ')}` })
      return
    }
    if (req.body.phase !== undefined && !VALID_PHASES.has(req.body.phase)) {
      res.status(400).json({ error: `phase must be one of: ${VALID_PHASES_ARRAY.join(', ')}` })
      return
    }
    if (req.body.phase === 'WAITING') {
      // A session parks only on a wait outside Walnut and the user (core/sessions/outside-wait.ts).
      const { admitSessionPark, callerSidOf } = await import('../../core/sessions/outside-wait.js')
      const admit = await admitSessionPark(id, callerSidOf(req.headers), req.body.waiting_on)
      if (!admit.ok) { res.status(409).json({ error: admit.message, code: admit.code }); return }
    }
    if (req.body.unread !== undefined && typeof req.body.unread !== 'boolean') {
      res.status(400).json({ error: 'unread must be a boolean' })
      return
    }
    if (req.body.walnut_agent !== undefined && typeof req.body.walnut_agent !== 'boolean') {
      res.status(400).json({ error: 'walnut_agent must be a boolean' })
      return
    }
    for (const field of ['pr_auto_complete', 'pr_wake', 'threads_on', 'threads_only', 'pure_leader'] as const) {
      if (req.body[field] !== undefined && req.body[field] !== null && typeof req.body[field] !== 'boolean') {
        res.status(400).json({ error: `${field} must be a boolean, or null for the default` })
        return
      }
    }
    const directorParse = parseDirectorInput(req.body.director)
    if (!directorParse.ok) { res.status(400).json({ error: directorParse.error }); return }
    const primaryOnly = updateRefusalHere(req.body)
    if (primaryOnly) { res.status(501).json({ error: primaryOnly, code: 'not_supported_cloud' }); return }
    if (req.body.wait_until !== undefined
        && !(typeof req.body.wait_until === 'string' && (req.body.wait_until === '' || Number.isFinite(Date.parse(req.body.wait_until))))) {
      res.status(400).json({ error: 'wait_until must be an ISO-8601 datetime, or "" to clear' })
      return
    }
    if (req.body.watched_at !== undefined
        && !(typeof req.body.watched_at === 'string' && (req.body.watched_at === '' || Number.isFinite(Date.parse(req.body.watched_at))))) {
      res.status(400).json({ error: 'watched_at must be an ISO-8601 datetime (when the user started watching), or "" to stop watching' })
      return
    }
    if (req.body.background_at !== undefined
        && !(typeof req.body.background_at === 'string' && (req.body.background_at === '' || Number.isFinite(Date.parse(req.body.background_at))))) {
      res.status(400).json({ error: 'background_at must be an ISO-8601 datetime (when the task was put in Background), or "" to take it out' })
      return
    }
    if (req.body.parent_task_id !== undefined && typeof req.body.parent_task_id !== 'string') {
      res.status(400).json({ error: 'parent_task_id must be a string (task ID or empty string to remove)' })
      return
    }
    // Tag validation
    for (const field of ['add_tags', 'remove_tags', 'set_tags'] as const) {
      if (req.body[field] !== undefined) {
        if (!Array.isArray(req.body[field]) || !req.body[field].every((t: unknown) => typeof t === 'string')) {
          res.status(400).json({ error: `${field} must be an array of strings` })
          return
        }
      }
    }
    // Sprint validation
    if (req.body.sprint !== undefined && typeof req.body.sprint !== 'string') {
      res.status(400).json({ error: 'sprint must be a string (sprint name or empty string to clear)' })
      return
    }
    if (req.body.project !== undefined && typeof req.body.project !== 'string') {
      res.status(400).json({ error: 'project must be a string ("" = Inbox)' })
      return
    }
    // Dependency validation
    for (const field of ['add_depends_on', 'remove_depends_on', 'set_depends_on'] as const) {
      if (req.body[field] !== undefined) {
        if (!Array.isArray(req.body[field]) || !req.body[field].every((d: unknown) => typeof d === 'string')) {
          res.status(400).json({ error: `${field} must be an array of strings` })
          return
        }
      }
    }
    // pinned / focus_tier are the pinned board's own write (task-pin-patch.ts), checked
    // here before anything is written: they used to be dropped with a 200.
    const pinParse = parsePinPatch(req.body)
    if (!pinParse.ok) { res.status(pinParse.status).json({ error: pinParse.error }); return }
    // Another task moving a task that asks the user off NEED_ACTION reads his words there first
    // (core/sessions/user-spoke.ts).
    let userSaid: import('../../core/sessions/user-spoke.js').UserSaid | undefined
    {
      const rawSid = req.headers['x-walnut-caller-sid']
      const { admitPhaseByOther } = await import('../../core/sessions/user-spoke.js')
      const check = await admitPhaseByOther(id, (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim() || undefined, req.body.phase, req.body.user_words)
      if (check?.refusal) { res.status(409).json({ error: check.refusal, code: 'user_spoke_since' }); return }
      userSaid = check?.said
    }
    let owedSettle: import('../../core/sessions/owed-to-user.js').CloseSettle | undefined
    // Once the patch is valid: a session's close of a task that still holds something for the user
    // keeps it open (core/sessions/owed-to-user.ts).
    if (req.body.phase === 'COMPLETE' || req.body.status === 'done') {
      const { callerSidOf } = await import('../../core/sessions/outside-wait.js')
      const { admitSessionClose } = await import('../../core/sessions/owed-to-user.js')
      const owed = await admitSessionClose(id, callerSidOf(req.headers), { force: req.body.force === true, reason: typeof req.body.reason === 'string' ? req.body.reason : undefined, userWords: typeof req.body.user_words === 'string' ? req.body.user_words : undefined })
      if (!owed.ok) { res.status(409).json({ error: owed.message, code: owed.code, items: owed.items }); return }
      owedSettle = owed.settle
    }
    // `undo_phase_changed_at`: this write takes back the task's last phase move (an Undo,
    // web/src/undo/TaskUndoContext.tsx restorePhase), and that move left a phase set at this
    // time: a NEED_ACTION it puts back is the person's own ask only if it was one then.
    const { pinned: _pinned, focus_tier: _focusTier, user_words: userWords, undo_phase_changed_at: undoChangedAt, ...fields } = (req.body ?? {}) as Record<string, unknown>
    const pinPatch = pinParse.patch
    // A session moving a worker to a project that syncs outside needs the user's words naming
    // it (caller-placement.ts workerMoveRefusal); the web console sends no caller.
    const rawSid = req.headers['x-walnut-caller-sid']
    const callerSid = (Array.isArray(rawSid) ? rawSid[0] : rawSid)?.trim()
    if (callerSid && typeof fields.project === 'string') {
      const moved = await getTask(id).catch(() => undefined)
      if (moved) {
        const { workerMoveRefusal, resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
        const caller = await resolveCallerPlacement(callerSid).catch(() => ({ kind: 'unknown' as const }))
        const refusal = await workerMoveRefusal({
          task: moved, project: fields.project, caller, userWords,
          ...(typeof fields.parent_task_id === 'string' ? { parentTaskId: fields.parent_task_id } : {}),
        })
        if (refusal) { res.status(409).json({ error: { code: 'project_elsewhere', message: refusal } }); return }
      }
    }
    let pinTarget: Task | undefined
    if (pinPatch) {
      pinTarget = await getTask(id)
      const refusal = await checkPinPatch(pinTarget, pinPatch, fields.phase === 'COMPLETE')
      if (refusal) { res.status(refusal.status).json({ error: refusal.error }); return }
    }
    // asyncPush: the UI's PATCH must ack as soon as the local write lands — awaiting
    // the external sync round-trip (2-3s each) held browser connections long enough
    // to saturate the 6-per-origin pool and time out every other request (2026-07-31).
    // Push failures still surface via sync_error + TASK_UPDATED, which the UI renders.
    // Phase-transition automation rides the task:phase-changed bus event emitted
    // inside updateTask — no inline executor.
    let result: { task: Task } | undefined
    if (!pinPatch || Object.keys(fields).length > 0) {
      // A settle of the user's items rides with the close and is put back if it fails (owed-to-user.ts).
      const { closeWithSettle } = await import('../../core/sessions/owed-to-user.js')
      result = await closeWithSettle(owedSettle, null, () => updateTask(id, fields, { source: 'api', asyncPush: true, ...(callerSid ? { tagsByAgent: true } : noSessionIsPerson(req) ? { byPerson: true } : {}) }))
      if (fields.phase === 'NEED_ACTION') {
        // A person's NEED_ACTION is their own ask (core/sessions/person-needs.ts); an Undo's is
        // what it was before the move it takes back (the mark is not touched by that move).
        const { markPersonNeeds, personMarkedNeeds } = await import('../../core/sessions/person-needs.js')
        const wasAsk = typeof undoChangedAt !== 'string'
          || personMarkedNeeds({ phase: 'NEED_ACTION', needs_marked_at: result.task.needs_marked_at, phase_changed_at: undoChangedAt })
        if (wasAsk) await markPersonNeeds([result.task.id], fields.phase, callerSid || undefined)
      }
    }
    if (pinPatch && pinTarget) {
      await applyPinPatch(result?.task ?? pinTarget, pinPatch)
      result = { task: await getTask(pinTarget.id) }
    }
    log.web.info('task updated via REST', { taskId: id, fields: Object.keys(req.body) })

    res.json(userSaid && result ? { ...result, userSaid } : result)
  } catch (err) {
    if (err instanceof ProjectSourceConflictError) {
      res.status(409).json({
        error: err.message,
        project: err.project,
        intended_source: err.intendedSource,
        existing_source: err.existingSource,
      })
      return
    }
    if (err instanceof InvalidProjectNameError) {
      res.status(400).json({ error: err.message, project: err.project })
      return
    }
    if (err instanceof CircularDependencyError) {
      res.status(409).json({ error: err.message, task_id: err.taskId, dep_id: err.depId })
      return
    }
    if (err instanceof OrgNodeDirectorError) {
      res.status(400).json({ error: err.message, code: err.code })
      return
    }
    next(err)
  }
})

// POST /api/tasks/:id/complete
tasksRouter.post('/:id/complete', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    // A session's close of a task that still holds something for the user keeps it open (core/sessions/owed-to-user.ts).
    const { callerSidOf } = await import('../../core/sessions/outside-wait.js')
    const { admitSessionClose, closeWithSettle } = await import('../../core/sessions/owed-to-user.js')
    const owed = await admitSessionClose(id, callerSidOf(req.headers), { force: req.body?.force === true, reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined, userWords: typeof req.body?.user_words === 'string' ? req.body.user_words : undefined })
    if (!owed.ok) { res.status(409).json({ error: owed.message, code: owed.code, items: owed.items }); return }
    // The person's own close is kept on the task (health-monitor never reopens it for an alarm).
    const byPerson = !callerSidOf(req.headers) && noSessionIsPerson(req)
    const { writerOf } = await import('../../core/user-ask-park.js')
    const result = await closeWithSettle(owed.settle, null, () => completeTask(id, byPerson ? { byPerson } : undefined))
    log.web.info('task completed via REST', { taskId: id })
    bus.emit(EventNames.TASK_COMPLETED, { task: result.task, fields: phaseWriteFields('COMPLETE'), by: writerOf({ byPerson, actorSid: callerSidOf(req.headers) }) }, ['web-ui'], { source: 'api' })
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// GET /api/tasks/:id/pull-requests: the task's linked pull requests with their live status
// (core/pull-requests/pr-watch.ts), the last read of each, and the switches in force.
tasksRouter.get('/:id/pull-requests', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const task = await getTask(param(req.params.id))
    const { taskPrView } = await import('../../core/pull-requests/pr-watch.js')
    res.json(await taskPrView(task))
  } catch (err) {
    next(err)
  }
})

// POST /api/tasks/:id/pull-requests/refresh: read them now (the card's Refresh), then answer as GET.
// A read queued behind a slow pass (gh has 60 s per call) answers what is stored after
// PR_REFRESH_DEADLINE_MS with `stale: true`; the read goes on and its result arrives as a task event.
const PR_REFRESH_DEADLINE_MS = 10_000
tasksRouter.post('/:id/pull-requests/refresh', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = (await getTask(param(req.params.id))).id
    const { prWatchRunning, refreshTaskPrs, taskPrView } = await import('../../core/pull-requests/pr-watch.js')
    if (!prWatchRunning()) { res.status(409).json({ error: 'This Walnut does not watch pull requests.', code: 'pr_watch_off' }); return }
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), PR_REFRESH_DEADLINE_MS) })
    const read = refreshTaskPrs(id).catch(() => null)
    const outcome = await Promise.race([read, late])
    clearTimeout(timer)
    const view = await taskPrView(await getTask(id))
    res.json(outcome === 'late' ? { ...view, stale: true } : view)
  } catch (err) {
    next(err)
  }
})

// The task's change links and their live status (core/changes/watch.ts): routes/task-changes.ts.
registerTaskChangeRoutes(tasksRouter)

// POST /api/tasks/:id/merge — merge duplicate tasks INTO :id (the survivor).
// Session links are the point: victims' session_ids/slots union into the
// survivor and sessions.task_id rows are re-pointed BEFORE the victim rows
// disappear. This is the sanctioned dedup path — a bare DELETE on a duplicate
// drops whichever links that copy held (the 2026-08 orphaned-sessions incident).
tasksRouter.post('/:id/merge', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const survivorPrefix = param(req.params.id)
    const victims: unknown = req.body?.victim_ids
    if (!Array.isArray(victims) || victims.length === 0 || !victims.every((v) => typeof v === 'string' && v.trim())) {
      res.status(400).json({ error: 'victim_ids must be a non-empty array of task ids' })
      return
    }
    // Resolve prefixes → full ids up front (getTask throws on unknown/ambiguous).
    const survivor = await getTask(survivorPrefix)
    const victimTasks = []
    for (const v of victims) victimTasks.push(await getTask(v))
    if (victimTasks.some((t) => t.id === survivor.id)) {
      res.status(400).json({ error: 'survivor cannot be one of the victims' })
      return
    }
    // A session on another host merges only its own work (merge-reach.ts);
    // the human and sessions on this box are not limited.
    const { requestOrigin } = await import('../middleware/request-origin.js')
    const { isRemoteHostOrigin } = await import('../../lib/caller-origin.js')
    if (isRemoteHostOrigin(requestOrigin(req))) {
      const { resolveCallerPlacement } = await import('../../core/sessions/caller-placement.js')
      const { mergeOutOfReach } = await import('../../core/sessions/merge-reach.js')
      const rawSid = req.headers['x-walnut-caller-sid']
      const caller = await resolveCallerPlacement(Array.isArray(rawSid) ? rawSid[0] : rawSid)
      const refusal = await mergeOutOfReach(caller, [survivor, ...victimTasks], (id) => getTask(id).catch(() => undefined))
      if (refusal) {
        log.web.warn('merge refused: out of the remote caller reach', {
          survivorId: survivor.id, victimIds: victimTasks.map((t) => t.id), outOfReach: refusal.ids, callerKind: caller.kind,
        })
        res.status(403).json({ error: { code: 'out_of_reach', message: refusal.message, out_of_reach: refusal.ids } })
        return
      }
    }
    // A merge deletes the private mark with the task that carries it, so no session merges one away.
    const { refusePrivateMerge } = await import('../../core/private-tasks/release-consent.js')
    const kept = await refusePrivateMerge(callerSidOrOutside(req), survivor, victimTasks)
    if (kept) {
      log.web.warn('merge refused: a task in it is kept private', { survivorId: survivor.id, kept: kept.ids })
      res.status(403).json({ error: { code: 'kept_private', message: kept.message, kept_private: kept.ids } })
      return
    }
    // A request merges its victims in one turn of the merge queue
    // (mergeTasksInto), but the survivor or a victim can be gone at its turn
    // (deleted, or merged by a request queued ahead), and the user can delete
    // the survivor while the sessions move. The answer says what really
    // happened: 404 when nothing was merged (r5 gate, L-29: a queued merge whose
    // survivor was gone answered 500), otherwise 200 with the victims merged,
    // the ones not merged and why, and `survivor_deleted` with no task when the
    // survivor is gone (L-28: that answered 404 though the victims were merged
    // and deleted).
    const victimIds = [...new Set(victimTasks.map((t) => t.id))]
    const result = await mergeTasksInto(survivor.id, victimIds)
    const notMerged = result.notMerged
    if (result.mergedIds.length === 0) {
      const survivorGone = notMerged.some((v) => v.reason === 'survivor_gone')
      const gone = survivorGone
        ? `survivor ${survivor.id} was`
        : `${notMerged.map((v) => v.id).join(', ')} ${notMerged.length === 1 ? 'was' : 'were'}`
      log.web.warn('merge found its tasks gone at its turn: nothing merged', {
        survivorId: survivor.id, notMerged,
      })
      res.status(404).json({
        error: `No task found to merge: ${gone} deleted, or merged into another task, before this merge ran. Nothing was merged.`,
        code: survivorGone ? 'survivor_gone' : 'victim_gone',
        merged: 0,
        not_merged: notMerged,
      })
      return
    }
    const survivorDeleted = result.survivor === null
    log.web.info('tasks merged via REST', {
      survivorId: survivor.id, victimIds, mergedIds: result.mergedIds, sessionsRelinked: result.sessionsRelinked,
      ...(survivorDeleted ? { survivorDeleted } : {}), ...(notMerged.length > 0 ? { notMerged } : {}),
    })
    res.json({
      task: result.survivor,
      merged: result.mergedIds.length,
      merged_ids: result.mergedIds,
      sessions_relinked: result.sessionsRelinked,
      ...(survivorDeleted ? { survivor_deleted: true } : {}),
      ...(notMerged.length > 0 ? { not_merged: notMerged } : {}),
    })
  } catch (err) {
    if (err instanceof AreaMergeRefusedError) {
      // 409 either way; a refusal after earlier victims merged says which ones (they stay merged).
      const partial = err.partial
      res.status(err.status).json({
        error: err.message, code: err.code, role: err.role, task_id: err.taskId,
        merged: partial?.mergedIds.length ?? 0,
        ...(partial && partial.mergedIds.length > 0 ? { merged_ids: partial.mergedIds, sessions_relinked: partial.sessionsRelinked } : {}),
        refused: [{ id: err.taskId, role: err.role }],
        ...(partial && partial.notMerged.length > 0 ? { not_merged: partial.notMerged } : {}),
        ...(partial && partial.notAttempted.length > 0 ? { not_attempted: partial.notAttempted } : {}),
      })
      return
    }
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('No task found matching')) {
      res.status(404).json({ error: msg })
      return
    }
    if (msg.includes('Ambiguous ID prefix')) {
      res.status(400).json({ error: msg })
      return
    }
    next(err)
  }
})

// POST /api/tasks/:id/toggle-complete
tasksRouter.post('/:id/toggle-complete', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    // A session's close of a task that still holds something for the user keeps it open (core/sessions/owed-to-user.ts).
    const { callerSidOf } = await import('../../core/sessions/outside-wait.js')
    const { admitSessionClose, closeWithSettle } = await import('../../core/sessions/owed-to-user.js')
    const owed = await admitSessionClose(id, callerSidOf(req.headers), { force: req.body?.force === true, reason: typeof req.body?.reason === 'string' ? req.body.reason : undefined, userWords: typeof req.body?.user_words === 'string' ? req.body.user_words : undefined })
    if (!owed.ok) { res.status(409).json({ error: owed.message, code: owed.code, items: owed.items }); return }
    // The person's own close is kept on the task (health-monitor never reopens it for an alarm).
    const byPerson = !callerSidOf(req.headers) && noSessionIsPerson(req)
    const result = await closeWithSettle(owed.settle, null, () => toggleComplete(id, byPerson ? { byPerson } : undefined))
    res.json(result)
  } catch (err) {
    next(err)
  }
})

// DELETE /api/tasks/:id — delete a task (blocked if active sessions exist, unless ?force=true)
tasksRouter.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const force = req.query.force === 'true'
    unscheduleDeletes([id])
    try {
      const result = await deleteTask(id)
      log.web.info('task deleted via REST', { taskId: id })
      bus.emit(EventNames.TASK_DELETED, { id: result.task.id, task: result.task }, ['web-ui'], { source: 'api' })
      res.status(204).end()
    } catch (err) {
      if (err instanceof ActiveSessionError && force) {
        // Force mode: stop sessions and retry
        const { completeTaskSessions } = await import('../../core/session-tracker.js')
        const { clearSessionSlot, clearSession } = await import('../../core/task-manager.js')
        await completeTaskSessions(err.activeSessionIds, { why: 'task_deleted' })
        // Release every slot deleteTask guards: plan/exec AND the primary
        // session_id, or the retry below throws the same ActiveSessionError.
        for (const sid of err.activeSessionIds) {
          try { await clearSessionSlot(id, sid) } catch { /* best-effort */ }
          try { await clearSession(id, sid) } catch { /* best-effort */ }
        }
        const result = await deleteTask(id)
        log.web.info('task force-deleted via REST (stopped sessions)', { taskId: id, stoppedSessions: err.activeSessionIds.length })
        bus.emit(EventNames.TASK_DELETED, { id: result.task.id, task: result.task }, ['web-ui'], { source: 'api' })
        res.status(204).end()
        return
      }
      if (err instanceof ActiveSessionError) {
        res.status(409).json({
          error: `Cannot delete task: has active sessions: ${err.activeSessionIds.join(', ')}`,
          active_session_ids: err.activeSessionIds,  // kept for API compat
        })
        return
      }
      throw err
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (msg.includes('No task found matching')) {
      res.status(404).json({ error: msg })
      return
    }
    next(err)
  }
})

// POST /api/tasks/:id/notes
tasksRouter.post('/:id/notes', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const { content } = req.body as { content: string }
    const result = await addNote(id, content)
    res.json({ ...result, ...(await noteLeftOutOf(result.task.id)) })
  } catch (err) {
    next(err)
  }
})

/** A save that names the text it was made from (`expectedHash`), refused: 409 with the text there now. */
function sendTextMoved(res: Response, err: unknown): boolean {
  if (!(err instanceof TextMovedError)) return false
  res.status(409).json({ error: err.message, ...err.answer })
  return true
}

// The three setters below take an optional `expectedHash` (core/text-version.ts) and answer with the
// `contentHash` of the text as stored, which can differ from the one sent (a masked secret).
// PUT /api/tasks/:id/note — replace entire note
tasksRouter.put('/:id/note', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    // keep_entries: the writer is not the person editing the note (an agent's task_note_write): the kept entries stay.
    const { content, keep_entries: keepEntries, expectedHash } = req.body as { content: string; keep_entries?: boolean; expectedHash?: unknown }
    const result = await updateNote(id, content, { keepEntries: keepEntries === true, expectedHash })
    res.json({ ...result, contentHash: computeContentHash(result.task.note ?? ''), ...(await noteLeftOutOf(result.task.id)) })
  } catch (err) {
    if (!sendTextMoved(res, err)) next(err)
  }
})

// PUT /api/tasks/:id/description — update description
tasksRouter.put('/:id/description', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const { content, expectedHash } = req.body as { content: string; expectedHash?: unknown }
    const result = await updateDescription(id, content, expectedHash)
    res.json({ ...result, contentHash: computeContentHash(result.task.description ?? '') })
  } catch (err) {
    if (!sendTextMoved(res, err)) next(err)
  }
})

// PUT /api/tasks/:id/summary — update summary
tasksRouter.put('/:id/summary', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const { content, expectedHash } = req.body as { content: string; expectedHash?: unknown }
    const { trustedCallerSessionId } = await import('../../core/sessions/session-send-core.js')
    const raw = req.headers['x-walnut-caller-sid']
    // A resolved session caller is the writer; a person or an unresolved header leaves it unknown.
    const sessionId = await trustedCallerSessionId((Array.isArray(raw) ? raw[0] : raw)?.trim() || undefined)
    const result = await updateSummary(id, content, { sessionId, expectedHash })
    res.json({ ...result, contentHash: computeContentHash(result.task.summary ?? '') })
  } catch (err) {
    if (!sendTextMoved(res, err)) next(err)
  }
})

// PUT /api/tasks/:id/depends-on — set dependencies directly
tasksRouter.put('/:id/depends-on', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = param(req.params.id)
    const { depends_on } = req.body as { depends_on: string[] }
    if (!Array.isArray(depends_on) || !depends_on.every((d: unknown) => typeof d === 'string')) {
      res.status(400).json({ error: 'depends_on must be an array of strings' })
      return
    }
    const result = await updateTask(id, { set_depends_on: depends_on }, { source: 'api' })
    res.json(result)
  } catch (err) {
    if (err instanceof CircularDependencyError) {
      res.status(409).json({ error: err.message, task_id: err.taskId, dep_id: err.depId })
      return
    }
    next(err)
  }
})
