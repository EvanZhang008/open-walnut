/**
 * GET /api/tasks query parsing: query-string text into a TaskQuery (core/task-query.ts). Its own module, so a host's
 * own server judges a task made there by the very filters the route applies to its rows (replica/away-reads.ts).
 */
import { LEGACY_STATUS_TO_COMPLETION, MAX_QUERY_LIMIT, TIME_BASES, type TaskQuery, type TaskQueryTime } from '../../core/task-query.js'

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

export const VALID_STATUSES = ['todo', 'in_progress', 'done']

/** Every param the parser reads (a follower's list folds in a task made there only when it can judge every filter: replica/away-reads.ts). */
export const TASK_QUERY_PARAMS = [
  'completion', 'status', 'phases', 'projects', 'project', 'priorities',
  'sources', 'source', 'sprints', 'sprint', 'tags_any', 'tags', 'tags_all', 'tag',
  'pinned', 'unread', 'blocked', 'working_set', 'focus_tier', 'q', 'ids', 'parent_task_id',
  'group_id', 'time_basis', 'last_hours', 'last_days', 'time_from',
  'time_until', 'sort', 'limit',
] as const

/** A rejected query param. Carries the message the route returns as 400. */
export class QueryParamError extends Error {}

/**
 * Read one query param as a string. Express 5's simple query parser turns
 * `?x=1&x=2` into an array, so a bare `.split()` on `req.query` values would
 * throw (→ 500) instead of answering 400. Repeats take the LAST value (matching
 * how a comma list would read). The object branch is purely defensive: the
 * simple parser never produces one, but a swapped-in extended parser would.
 */
export function queryString(value: unknown, name: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const last = value[value.length - 1]
    if (typeof last === 'string') return last
  }
  throw new QueryParamError(`${name} must be a single value`)
}

/** Comma-separated list → trimmed values. Empty entries are kept ('' = Inbox). */
export function csv(value: string): string[] {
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
export function parseTaskQueryParams(rawQuery: Record<string, unknown>): TaskQuery {
  const query: TaskQuery = {}
  // Normalize every param this parser reads to `string | undefined` up front, so
  // no branch below has to worry about Express's array/object shapes.
  const raw: Record<string, string | undefined> = {}
  for (const name of TASK_QUERY_PARAMS) {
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
