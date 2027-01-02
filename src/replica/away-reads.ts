/**
 * Reads over the overlay on a host replica (docs/plan/walnut-replica-servers-impl.md,
 * sections 4 and 5; WP10): an answer made from the copies while the Mac is away
 * shows every write this host's journal holds (overlay.ts) and its mark.
 *
 * Mounted on a host replica only. It touches an answer only when the dispatcher
 * answered it from the copies (x-walnut-answered-via: replica), and only the
 * reads a person sees a task or a Board through:
 *
 *   GET /tasks, /tasks/enriched, /v1/tasks          each row folded, tasks made
 *                                                   here added when it matches the
 *                                                   query (the route's own filters);
 *                                                   the copy's order
 *   GET /tasks/:id, /v1/tasks/:id                   the row folded; a task made
 *                                                   here answers 200, not 404
 *   GET /v1/tasks/:id/board[?team=1]                the Board it answers (the team
 *                                                   owner's) with its records
 *   GET /focus/tasks, /v1/focus/tasks               the Focus bar with pins, tier
 *                                                   changes and moves folded in
 *   GET /tasks/bulk                                 each projected row folded; a task
 *                                                   made here projected, not "not found"
 *   GET /v1/tasks/:id/sessions                      a task made here: its sessions here
 *   GET /sessions/:id, /v1/sessions/:id,            the live state of the sessions here is read
 *       /sessions/task/:taskId                      first (away-live-rows.ts); the route answers
 *   GET /tasks/:id/<any other>, /v1/...             a task made here that the route cannot
 *                                                   find: 503 needs_leader, never "not found"
 *   any read of one task, or a bulk read naming it,  this host has no copy, and the task may
 *   that neither the copy nor the overlay holds      exist (row-source.ts copyMayLackTasks), so
 *                                                   503 needs_leader `made_while_away`, which the
 *                                                   daemon asks the companion; never "not found"
 *   GET /v1/sessions                                this host's sessions with their live state
 *                                                   (follower.sessions), a task made here named
 *   GET /v1/search                                  the tasks made here that match, first
 *   GET /v1/status, from this host's own call       walnut_status with `away`: the leader is away,
 *                                                   what waits for it, the ops answered here
 *                                                   (away-op-decisions.ts)
 *
 * A task whose session this host started alone (away-starts.ts, ask-launch.ts) carries that
 * session as the Mac will link it (overlay.ts folds it: task-row-fold.ts foldAwayStart), with
 * its live state read first (`fresh`). A row only the overlay holds (a task made here) gets the
 * Mac's session enrichment on the reads where the Mac's route gives it (`enrich`: GET /tasks/:id
 * and the GET /tasks list, tasks.ts enrichTasksWithSessionStatus), so task_get says what its
 * session does in the Mac's words (execution running, idle, waiting).
 *
 * A row or Board with a write still on its way carries `replica_sync`:
 * `pending` (in the journal) or `awaiting` (the Mac took it, its copy round has
 * not come yet). The console shows "Syncs when your Mac is back" on it. An
 * answer the Mac makes never carries the field, so the Mac's DOM is unchanged.
 */

import { matchesTaskQuery, normalizeTaskQuery } from '../core/task-query.js'
import { normalizeTags } from '../core/tag-model.js'
import type { Task } from '../core/types.js'
import { parseTaskQueryParams, TASK_QUERY_PARAMS } from '../web/routes/task-query-params.js'
import type { Request, Response, NextFunction, RequestHandler } from 'express'
import { createBoardOffline, type OfflineSliceBoard } from '../providers/offline-board-core.js'
import type { Overlay } from './overlay.js'
import { createdRow } from './write-port.js'
import { NEEDS_LEADER_HEADERS, needsLeaderBody } from '../core/replication/needs-leader.js'
import { MADE_WHILE_AWAY_MESSAGE, MADE_WHILE_AWAY_ROW } from './row-source.js'
import { awayStatus, withHostSessions, withTasksMadeHere } from './away-read-folds.js'
import type { HostSessionsNow } from './ask-launch.js'
import { withShownStatus } from './away-status.js'
import type { UserStatus } from '../core/user-status.js'

export const SYNC_FIELD = 'replica_sync'

export interface AwayReadsDeps {
  overlay: Overlay
  /** Whether this answer is made from the copies (the dispatcher's answered-via header). */
  answeredAway(res: Response): boolean
  /** How long a read waits for the daemon's pending records at most. */
  refreshWaitMs?: number
  /** The live state of this host's sessions, read for the rows a route takes (ask-launch.ts fresh); absent: as last known. */
  fresh?(): Promise<void>
  /** The Mac's session enrichment of task rows (tasks.ts enrichTasksWithSessionStatus); absent: rows as folded. */
  enrich?(rows: Row[]): Promise<Row[]>
  /** The sessions a task held, as the Mac's route answers them (engine-switch-v1.ts taskSessionsAnswer). */
  taskSessions?(task: Row): Promise<Record<string, unknown>>
  /** The Mac's name for this host: walnut_status says who answers, the session list whose live state is read here. */
  hostKey?: string | null
  /** The live state of every session of this Walnut on this host (follower.sessions), by id; null: not known now. */
  hostSessions?(): Promise<HostSessionsNow | null>
  /** The user status shown now for the tasks whose sessions this host runs (away-status.ts); absent: as the copy says. */
  shownStatus?(): Promise<ReadonlyMap<string, UserStatus>>
  /** A service that keeps no copy (kinds/gate.ts keepsNoCopy): its status says so, and a task list says whose tasks it holds. */
  noCopy?: boolean
  /**
   * Whether a task neither the copy nor the overlay holds may exist all the same (row-source.ts
   * copyMayLackTasks: the leader is away); absent: never.
   */
  mayLackTasks?(): boolean
  /** Whether the cloud companion leads, and makes tasks of its own meanwhile: a list says so. */
  companionLeads?(): boolean
  /**
   * Whether the copy holds the task (an id or the start of one): a 404 of a read UNDER one task
   * (its memory file, its sessions) is the companion's only when the task itself is not here.
   * Absent: such a read keeps its own answer.
   */
  holdsTask?(id: string): Promise<boolean>
}

/** What a task list answered without a copy says of its rows (task_list shows it as `visibility_note`). */
export const NO_COPY_LIST_NOTE = 'Your Mac is away and this host keeps no copy of your data: only the tasks of the sessions on this host (with their parents and children) are listed.'

/** What a task list says of its rows while the cloud companion leads (a copy lacks what it made). */
export const COMPANION_LIST_NOTE = 'Your Mac is away and the cloud companion leads meanwhile: a task it made or changed since is not listed here until your Mac takes it in. task_get reads one by its id.'

type Row = Record<string, unknown> & { id: string }

const BOARD_KIT = createBoardOffline()

function q(req: Request, key: string): string | undefined {
  const v = req.query[key]
  const s = Array.isArray(v) ? v[0] : v
  return typeof s === 'string' ? s : undefined
}

/** What a task list's query may name beside its filters: how the rows are shown, and a window a new task is always in. */
const NOT_FILTERS: ReadonlySet<string> = new Set(['fields', 'slim', 'include_completed', 'completedWithinDays'])
const JUDGED_PARAMS: ReadonlySet<string> = new Set<string>([...TASK_QUERY_PARAMS, 'phase', ...NOT_FILTERS])

/**
 * Whether a task made here belongs in this list: judged by the route's own filters (task-query-params.ts,
 * core/task-query.ts matchesTaskQuery), so a tag, a search or a folder finds it as it finds the copy's rows.
 * A query naming anything else leaves it out: what it asks for is not known here.
 */
export function createdMatches(req: Request, row: Row): boolean {
  for (const k of Object.keys(req.query)) if (!JUDGED_PARAMS.has(k)) return false
  const phase = q(req, 'phase')
  if (phase !== undefined && !phase.split(',').includes(String(row.phase ?? ''))) return false
  try {
    const query = normalizeTaskQuery(parseTaskQueryParams(req.query as Record<string, unknown>), new Date())
    // Tags as the leader stores them (`garden` is `label:garden`): the query's are in that form.
    const tags = Array.isArray(row.tags) ? normalizeTags(row.tags as string[]) : undefined
    return matchesTaskQuery({ ...row, ...(tags ? { tags } : {}) } as unknown as Task, query)
  } catch {
    // The route refused the query with the same words.
    return false
  }
}

/** A list answer with the overlay folded in. */
export function overlayList(req: Request, rows: Row[], overlay: Overlay): Row[] {
  const out: Row[] = []
  const seen = new Set<string>()
  for (const r of rows) {
    if (!r || typeof r.id !== 'string') { out.push(r); continue }
    seen.add(r.id)
    const folded = overlay.taskForReaders(r.id, r) as Row | null
    out.push(folded ?? r)
  }
  // A plugin's own task (Task.plugin_only) is in no general list, as on the Mac (tasks.ts
  // hidePluginOnly, api-v1.ts phoneListedTasks): only a console list naming its ids gets it.
  const keptShown = req.path !== '/v1/tasks' && q(req, 'ids') !== undefined
  for (const id of overlay.createdTaskIds()) {
    if (seen.has(id)) continue
    const row = overlay.taskForReaders(id, null) as Row | null
    if (row && row.plugin_only && !keptShown) continue
    if (row && createdMatches(req, row)) { out.unshift(row); seen.add(id) }
  }
  // No moves here: a move's anchor is a place in the pinned order (the Focus bar,
  // overlayTiers), and means nothing in a project's or a search's list.
  return out
}

/** A Board answer with the overlay's records applied (the kit the daemon checks writes with). */
export function overlayBoard(taskId: string, body: Record<string, unknown>, overlay: Overlay): Record<string, unknown> {
  const records = overlay.boardRecords(taskId)
  if (!records.length) return body
  // A kanban-only answer (?fields=kanban) carries no document: it gets the mark alone.
  if (!('board' in body)) {
    const m = overlay.markOf('boards', taskId)
    return m ? { ...body, [SYNC_FIELD]: m } : body
  }
  const pub = (body.board ?? null) as { html?: string; version?: number; updated_at?: string; updated_by?: string; updated_session_id?: string; html_sources?: OfflineSliceBoard['html_sources'] } | null
  let board: OfflineSliceBoard | undefined = pub && typeof pub.html === 'string'
    ? { taskId, html: pub.html, version: Number(pub.version) || 0, ...(typeof pub.updated_at === 'string' ? { updated_at: pub.updated_at } : {}), ...(typeof pub.updated_by === 'string' ? { updated_by: pub.updated_by } : {}), ...(typeof pub.updated_session_id === 'string' ? { updated_session_id: pub.updated_session_id } : {}), ...(Array.isArray(pub.html_sources) ? { html_sources: pub.html_sources } : {}), threads: { ...(body.threads as Record<string, never> ?? {}) }, marks: { ...(body.marks as Record<string, never> ?? {}) }, projects: { ...(body.projects as Record<string, never> ?? {}) }, choices: { ...(body.choices as Record<string, never> ?? {}) } }
    : undefined
  for (const r of records) {
    const op = String(r.op ?? '')
    const args = (r.args ?? {}) as Record<string, unknown>
    const actor = r.actor as { kind?: string; name?: string; deviceId?: string } | undefined
    const by = actor?.kind === 'device' ? `device:${actor.name ?? actor.deviceId}` : 'task:'
    const postId = typeof r.postId === 'string' ? r.postId : `bm-offline-${r.seq}`
    try { board = BOARD_KIT.apply(board, op, args, by, new Date(r.at).toISOString(), taskId, () => postId) } catch { /* a record the kit cannot apply shows nothing */ }
  }
  if (!board) return body
  // A post a person made here reads as theirs (the kit names the device).
  const threads: Record<string, unknown> = {}
  for (const [t, list] of Object.entries(board.threads ?? {})) {
    threads[t] = (list ?? []).map((m) => (m.author.startsWith('device:') ? { ...m, author: 'user' } : m))
  }
  const mark = overlay.markOf('boards', taskId)
  return {
    ...body,
    board: { html: board.html, version: board.version, ...(board.updated_at ? { updated_at: board.updated_at } : {}), ...(board.updated_by ? { updated_by: board.updated_by } : {}), ...(board.updated_session_id ? { updated_session_id: board.updated_session_id } : {}), ...(board.html_sources ? { html_sources: board.html_sources } : {}) },
    threads, marks: board.marks ?? {}, projects: board.projects ?? {}, choices: board.choices ?? {},
    board_version: board.version,
    ...(mark ? { [SYNC_FIELD]: mark } : {}),
  }
}

/** The Focus bar's tiers (task-manager.ts TierResult), as GET /api/focus/tasks answers them. */
export interface TierBody {
  pinned_tasks: string[]
  focus_tasks: string[]
  satellite_tasks: string[]
  backlog_tasks: string[]
  wait_tasks: string[]
  custom_tier_tasks: Record<string, string[]>
  [k: string]: unknown
}

const ids = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/**
 * The Focus bar with the overlay folded in: pins and unpins, tier changes and moves
 * still on their way to the Mac, one record at a time in seq order, as the Mac's
 * drain applies them (offline-merge/apply-v2.ts: a move places a pinned task at its
 * anchor, a missing anchor appends it at the end; a pin appends). The split is
 * task-manager.ts splitTiers': satellite is every pinned task in no other
 * registered tier.
 */
export function overlayTiers(body: Record<string, unknown>, overlay: Overlay): TierBody {
  const custom = (body.custom_tier_tasks && typeof body.custom_tier_tasks === 'object' ? body.custom_tier_tasks : {}) as Record<string, unknown>
  const customIds = Object.keys(custom)
  const tierOf = new Map<string, string | undefined>()
  for (const id of ids(body.focus_tasks)) tierOf.set(id, 'focus')
  for (const id of ids(body.wait_tasks)) tierOf.set(id, 'wait')
  for (const t of customIds) for (const id of ids(custom[t])) tierOf.set(id, t)
  let pinned = ids(body.pinned_tasks)
  const records = overlay.entries().filter((e) => e.kind.startsWith('task-') && typeof e.record.taskId === 'string').sort((a, b) => a.seq - b.seq)
  for (const e of records) {
    const id = e.record.taskId as string
    const r = e.record
    if (e.kind === 'task-create') {
      // A task made away lands where the Mac's create puts it: pinned (a person's default,
      // or a tier) at the bottom of the board, in its tier.
      const placement = (r.placement ?? {}) as { tier?: string }
      const row = createdRow(id, (r.fields ?? {}) as Record<string, unknown>, placement, e.at, r.actor, r)
      if (row.pinned === true && !pinned.includes(id)) {
        pinned = [...pinned, id]
        tierOf.set(id, typeof placement.tier === 'string' && placement.tier ? placement.tier : undefined)
      }
      continue
    }
    const fields = (e.kind === 'task-fields' ? r.fields : null) as Record<string, { value?: unknown }> | null
    const tier = e.kind === 'task-move' ? r.tier : fields?.focus_tier ? fields.focus_tier.value : undefined
    if (e.kind === 'task-move' ? typeof tier === 'string' : !!fields?.focus_tier) tierOf.set(id, typeof tier === 'string' && tier ? tier : undefined)
    if (fields?.pinned) {
      if (fields.pinned.value === true && !pinned.includes(id)) pinned = [...pinned, id]
      if (fields.pinned.value !== true) pinned = pinned.filter((x) => x !== id)
    }
    const anchor = (e.kind === 'task-move' ? r.anchor : null) as { after?: string; before?: string } | null
    if (anchor && pinned.includes(id)) {
      const rest = pinned.filter((x) => x !== id)
      const ref = anchor.after ?? anchor.before
      const at = ref ? rest.indexOf(ref) : -1
      if (at === -1) rest.push(id)
      else rest.splice(anchor.after ? at + 1 : at, 0, id)
      pinned = rest
    }
  }
  const inTier = (t: string) => pinned.filter((id) => tierOf.get(id) === t)
  return {
    ...body,
    pinned_tasks: pinned,
    focus_tasks: inTier('focus'),
    satellite_tasks: pinned.filter((id) => { const t = tierOf.get(id); return !(t === 'focus' || t === 'wait' || (t !== undefined && customIds.includes(t))) }),
    backlog_tasks: [],
    wait_tasks: inTier('wait'),
    custom_tier_tasks: Object.fromEntries(customIds.map((t) => [t, inTier(t)])),
  }
}

/**
 * A bulk answer (tasks.ts GET /tasks/bulk, task-bulk-get.ts) with the overlay folded in: a row
 * keeps the fields it projects, with the folded values; an id that matched nothing in the copy
 * and names a task made here is projected from its folded row by the Mac's own projection.
 */
export function overlayBulk(body: Record<string, unknown>, overlay: Overlay, project: (row: Row, fields: string[]) => Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(body.tasks)) return body
  const fields = Array.isArray(body.fields) ? body.fields.filter((f): f is string => typeof f === 'string') : []
  let errors = 0
  const tasks = (body.tasks as Array<Record<string, unknown>>).map((item) => {
    const id = typeof item?.id === 'string' ? item.id : ''
    if (!id) return item
    if (typeof item.error === 'string') {
      const made = item.error === 'not found' ? overlay.taskForReaders(id, null) as Row | null : null
      if (!made) { errors++; return item }
      const mark = made[SYNC_FIELD]
      return { ...project(made, fields), ...(mark ? { [SYNC_FIELD]: mark } : {}) }
    }
    const folded = overlay.taskForReaders(id, item as Row)
    if (!folded || folded === item) return item
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(item)) out[k] = folded[k]
    if (folded[SYNC_FIELD]) out[SYNC_FIELD] = folded[SYNC_FIELD]
    return out
  })
  return { ...body, tasks, ...(typeof body.errors === 'number' ? { errors } : {}) }
}

const NOT_KNOWN = { state: 'unknown', error: 'the Mac is away: its sessions\' state is not known here' }

/** A bulk answer whose tasks made here say what their sessions do, by the reading the route gives the others (tasks.ts, task-execution.ts). */
async function withExecutions(body: Record<string, unknown>, overlay: Overlay, enrich: (rows: Row[]) => Promise<Row[]>): Promise<Record<string, unknown>> {
  const rows = (Array.isArray(body.tasks) ? body.tasks : []) as Row[]
  const made = rows.flatMap((t) => ((t?.execution as { state?: unknown } | undefined)?.state === NOT_KNOWN.state ? [overlay.taskForReaders(t.id, null) as Row | null] : [])).filter((t): t is Row => !!t)
  if (!made.length) return body
  const { taskExecution } = await import('../ops/task-execution.js')
  const now = new Map((await enrich(made)).map((t) => [t.id, taskExecution(t)]))
  return { ...body, tasks: rows.map((t) => (now.has(t?.id) ? { ...t, execution: now.get(t.id) } : t)) }
}

const STATUS_PATH = '/v1/status'
const SESSIONS_LIST_PATH = '/v1/sessions'
const SEARCH_PATH = '/v1/search'

const FOCUS_PATHS = new Set(['/focus/tasks', '/v1/focus/tasks'])
const LIST_PATHS = new Set(['/tasks', '/tasks/enriched', '/v1/tasks'])
const ONE_RE = /^\/(?:v1\/)?tasks\/([^/]+)$/
const BOARD_RE = /^\/v1\/tasks\/([^/]+)\/board$/
const BULK_PATH = '/tasks/bulk'
/** The sessions a task held (engine-switch-v1.ts, task_history's `sessions`). */
const SESSIONS_RE = /^\/v1\/tasks\/([^/]+)\/sessions$/
/** Any other read of one task: a task made here that its route cannot find needs the Mac (a 404 would say it does not exist). */
const SUB_RE = /^\/(?:v1\/)?tasks\/([^/]+)\/(?!board(?:\/|$)).+$/
/** A session's record, by id (not a session's own data: away-session-reads.ts), and a task's session list. */
const SESSION_RECORD_RE = /^\/(?:v1\/)?sessions\/([^/]+)$/
const TASK_SESSIONS_RE = /^\/sessions\/task\/([^/]+)$/
/** Collection paths the one-task patterns would take for an id. */
const NOT_IDS = new Set(['enriched', 'bulk', 'groups', 'board-counts', 'meta', 'suggest-accuracy', 'reorder'])
/** The reads whose Mac route enriches its rows with their sessions' status (tasks.ts). */
const ENRICHED_PATHS = new Set(['/tasks'])
const ENRICHED_ONE_RE = /^\/tasks\/([^/]+)$/
export const TASK_MADE_HERE_NEEDS_MAC = 'task_made_here_needs_mac'

/** The Mac's bulk projection (task-bulk-get.ts), loaded once a bulk read is folded. */
let bulkProject: ((row: Row, fields: string[]) => Record<string, unknown>) | null = null
async function loadBulkProject(): Promise<(row: Row, fields: string[]) => Record<string, unknown>> {
  if (!bulkProject) {
    const { bulkGetFromTasks } = await import('../core/task-bulk-get.js')
    bulkProject = (row, fields) => {
      const item = bulkGetFromTasks([row.id], [row as never], fields.length ? fields : undefined).items[0] as Record<string, unknown>
      // Read from its session's row below (withExecutions); until then it says that it is not known, never left out.
      if (fields.includes('execution') && !item.error && item.execution === undefined) item.execution = NOT_KNOWN
      return item
    }
  }
  return bulkProject
}

export function awayReads(deps: AwayReadsDeps): RequestHandler {
  const waitMs = deps.refreshWaitMs ?? 1_500
  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method !== 'GET' || !deps.answeredAway(res)) { next(); return }
    const path = req.path
    // A session's record, or the sessions of a task (sessions.ts, session-lifecycle-v1.ts): the live
    // state of this host's sessions first, then the route answers as it does.
    if (TASK_SESSIONS_RE.test(path) || SESSION_RECORD_RE.test(path)) {
      if (!deps.fresh) { next(); return }
      const t = new Promise<void>((r) => { const h = setTimeout(r, waitMs); h.unref?.() })
      void Promise.race([deps.fresh().catch(() => {}), t]).then(() => next(), () => next())
      return
    }
    // walnut_status from this host's own call (a session's or a plugin job's): it says the leader is
    // away, what waits for it, and what answers here (the daemon's own away status said as much).
    if (path === STATUS_PATH && (req.get?.('x-walnut-caller-sid') || req.get?.('x-walnut-plugin-id'))) {
      const t = new Promise<void>((r) => { const h = setTimeout(r, waitMs); h.unref?.() })
      void Promise.race([deps.overlay.refresh(1_000), t]).then(() => {
        const json = res.json.bind(res)
        res.json = ((b: unknown) => (b && typeof b === 'object' && !Array.isArray(b) && res.statusCode < 300
          ? json({ ...(b as Record<string, unknown>), away: awayStatus(deps) })
          : json(b))) as Response['json']
        next()
      }, () => next())
      return
    }
    // The session list (session_list, the phone's list): this host's sessions say what they do now.
    if (path === SESSIONS_LIST_PATH && deps.hostSessions) {
      // The route would filter `status` on the copy's states, before the fold: the fold applies it.
      const status = typeof req.query?.status === 'string' && req.query.status ? req.query.status : undefined
      if (status) {
        const { status: _status, ...rest } = req.query
        Object.defineProperty(req, 'query', { value: rest, configurable: true, enumerable: true, writable: true })
      }
      const t = new Promise<null>((r) => { const h = setTimeout(() => r(null), waitMs); h.unref?.() })
      const live = deps.hostSessions().catch(() => null)
      void Promise.race([Promise.all([live, deps.overlay.refresh(1_000)]).then(([m]) => m), t]).then((m) => {
        const json = res.json.bind(res)
        res.json = ((b: unknown) => json(res.statusCode < 300 ? withHostSessions(b, m, deps, status) : b)) as Response['json']
        next()
      }, () => next())
      return
    }
    // search: the tasks made here that the search copy does not hold yet.
    if (path === SEARCH_PATH) {
      const t = new Promise<void>((r) => { const h = setTimeout(r, waitMs); h.unref?.() })
      void Promise.race([deps.overlay.refresh(1_000), t]).then(() => {
        const json = res.json.bind(res)
        res.json = ((b: unknown) => json(res.statusCode < 300 ? withTasksMadeHere(b, req.query, deps.overlay) : b)) as Response['json']
        next()
      }, () => next())
      return
    }
    const bulk = path === BULK_PATH
    const one = LIST_PATHS.has(path) || bulk ? null : ONE_RE.exec(path)
    const boardHit = BOARD_RE.exec(path)
    const focus = FOCUS_PATHS.has(path)
    const sessionsHit = SESSIONS_RE.exec(path)
    const sub = !boardHit && !sessionsHit ? SUB_RE.exec(path) : null
    if (!LIST_PATHS.has(path) && !one && !boardHit && !focus && !bulk && !sessionsHit && !sub) { next(); return }
    const idOf = one ?? sessionsHit ?? sub
    if (idOf && NOT_IDS.has(idOf[1]!)) { next(); return }
    const decode = (s: string) => { try { return decodeURIComponent(s) } catch { return s } }
    const enrichHere = !!deps.enrich && (ENRICHED_PATHS.has(path) || ENRICHED_ONE_RE.test(path))
    // The status of a task whose session runs here, derived now (away-status.ts), for a task read or list.
    let shown: ReadonlyMap<string, UserStatus> | null = null
    // Never longer than `waitMs`: a slow daemon leaves the answer as the copy has it.
    const ready = Promise.all([
      deps.overlay.refresh(1_000),
      deps.fresh?.().catch(() => {}),
      bulk ? loadBulkProject() : undefined,
      (one || LIST_PATHS.has(path)) && deps.shownStatus ? deps.shownStatus().then((m) => { shown = m }, () => {}) : undefined,
    ])
    const fresh = Promise.race([ready, new Promise<void>((r) => { const t = setTimeout(r, waitMs); t.unref?.() })])
    fresh.then(() => {
      const json = res.json.bind(res)
      /** An answer made after the route's (its words as given when that fails). */
      const later = (make: () => Promise<unknown>, fallback: unknown): Response => {
        make().then((b) => { if (!res.headersSent) json(b) }, () => { if (!res.headersSent) json(fallback) })
        return res
      }
      /** A task this host does not hold: whoever may answers it (the daemon asks the companion where that leads). */
      const companionBody = (): unknown => {
        res.status(503)
        for (const [k, v] of Object.entries(NEEDS_LEADER_HEADERS)) res.setHeader(k, v)
        return needsLeaderBody('made_while_away', MADE_WHILE_AWAY_MESSAGE)
      }
      const companionHolds = (): Response => json(companionBody())
      /** Rows only the overlay holds, with the Mac's session enrichment, then the answer (its rows as folded when that fails). */
      const sendEnriched = (rows: Row[], answer: (enriched: Row[]) => unknown, fallback: unknown): Response => {
        if (!enrichHere || !rows.length) return json(fallback)
        return later(async () => answer(await deps.enrich!(rows)), fallback)
      }
      res.json = ((b: unknown) => {
        try {
          if (!b || typeof b !== 'object' || Array.isArray(b)) return json(b)
          const out = { ...(b as Record<string, unknown>) }
          if (bulk) {
            const folded = res.statusCode < 300 && bulkProject ? overlayBulk(out, deps.overlay, bulkProject) : out
            // An id still not found after the fold may exist elsewhere. Every id missing: whoever may answers
            // the whole read. Some held: those rows stay, and each missing row says that it may exist.
            const rows = Array.isArray(folded.tasks) ? folded.tasks as Array<Record<string, unknown>> : []
            const missing = rows.filter((t) => t?.error === 'not found')
            const lacks = missing.length > 0 && deps.mayLackTasks?.() === true
            if (lacks && missing.length === rows.length) return companionHolds()
            const said = lacks ? { ...folded, tasks: rows.map((t) => (t?.error === 'not found' ? { ...t, ...MADE_WHILE_AWAY_ROW } : t)) } : folded
            return deps.enrich ? later(() => withExecutions(said, deps.overlay, deps.enrich!), said) : json(said)
          }
          if (boardHit) {
            // `?team=1` answers the team owner's Board (board-v1.ts board_task_id), and the
            // console writes to that id, so the overlay is keyed by it, not by the URL's task.
            const owner = typeof out.board_task_id === 'string' && out.board_task_id ? out.board_task_id : decode(boardHit[1]!)
            return json(res.statusCode < 300 ? overlayBoard(owner, out, deps.overlay) : out)
          }
          if (focus) return json(res.statusCode < 300 ? overlayTiers(out, deps.overlay) : out)
          // A task made here is not in the copy its route reads: answered from the overlay, or the Mac's.
          const made = idOf && res.statusCode === 404 ? deps.overlay.taskForReaders(decode(idOf[1]!), null) as Row | null : null
          // Neither the copy nor the overlay holds it, and it may exist: never "not found".
          if (idOf && res.statusCode === 404 && !made && deps.mayLackTasks?.() === true) {
            // The task's own read: not found means the task is not here.
            if (one) return companionHolds()
            // A read under it: only when the task itself is not here (a missing file of a held task stays 404).
            if (deps.holdsTask) {
              const id = decode(idOf[1]!)
              return later(async () => ((await deps.holdsTask!(id)) ? out : companionBody()), out)
            }
          }
          if (sessionsHit) {
            if (!made || !deps.taskSessions) return json(out)
            res.status(200)
            return later(() => deps.taskSessions!(made), out)
          }
          if (sub) {
            if (!made) return json(out)
            res.status(503)
            for (const [k, v] of Object.entries(NEEDS_LEADER_HEADERS)) res.setHeader(k, v)
            return json(needsLeaderBody(TASK_MADE_HERE_NEEDS_MAC, 'This task was made here while your Mac is away; this part of it needs your Mac.'))
          }
          if (one) {
            const id = decode(one[1]!)
            if (res.statusCode === 404) {
              if (!made) return json(out)
              res.status(200)
              return sendEnriched([made], (e) => ({ task: e[0] ?? made }), { task: made })
            }
            if (out.task && typeof out.task === 'object') out.task = withShownStatus((deps.overlay.taskForReaders(id, out.task as Row) ?? out.task) as Row, shown)
            return json(out)
          }
          if (Array.isArray(out.tasks)) {
            const note = !LIST_PATHS.has(path) ? null : deps.noCopy ? NO_COPY_LIST_NOTE : deps.companionLeads?.() === true ? COMPANION_LIST_NOTE : null
            if (note) out.visibility_note = typeof out.visibility_note === 'string' && out.visibility_note ? `${out.visibility_note} ${note}` : note
            const fromCopy = new Set((out.tasks as Row[]).map((r) => r?.id))
            const tasks = overlayList(req, out.tasks as Row[], deps.overlay).map((r) => (r && typeof r.id === 'string' ? withShownStatus(r, shown) : r))
            out.tasks = tasks
            const added = tasks.filter((r) => r && !fromCopy.has(r.id))
            // The route counted the copy's matches (`total`, before its limit): this host's own rows count too.
            if (added.length && typeof out.total === 'number') out.total += added.length
            return sendEnriched(added, (e) => {
              const byId = new Map(e.map((r) => [r.id, r]))
              return { ...out, tasks: tasks.map((r) => (r && byId.get(r.id)) || r) }
            }, out)
          }
          return json(out)
        } catch {
          return json(b)
        }
      }) as Response['json']
      next()
    }, () => next())
  }
}
