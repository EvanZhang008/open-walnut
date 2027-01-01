/**
 * Task projection — a slim JSON snapshot of the task list, kept in the
 * NON-git projection cache (`cache/projections/tasks.json`) and PUSHED to the
 * cloud companion over the daemon bridge (see core/projection-cache.ts;
 * tasks.sqlite itself is machine-local and gitignored/binary).
 *
 * Primary box: exportTaskProjection() rewrites the cache + pushes a
 * `projection-upsert` bridge frame when tasks change (debounced off task:*
 * bus events) and once at startup. While the config knob
 * `sync.legacy_projection_files` is true (off by default), it ALSO writes the
 * legacy git-tracked `tasks/projection.json` for cloud boxes still running
 * pre-cache code.
 * Cloud box: the pushed frames land in the same cache path (events-v1 →
 * projection-cache, which also triggers task-outbox's projection import);
 * readTaskProjection() serves GET /api/v1/tasks from the cache (legacy git
 * file as transition fallback) — the pushed projection IS the replica.
 *
 * Scope: everything except done tasks older than DONE_RETENTION_DAYS — recent
 * completions matter for a Reminders-style "Completed" section, ancient ones
 * only bloat the payload.
 */

import type { UserStatus } from './user-status.js'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { TASKS_DIR } from '../constants.js'
import { writeJsonFile } from '../utils/fs.js'
import { bus } from './event-bus.js'
import { log } from '../logging/index.js'
import {
  legacyProjectionFilesEnabled,
  pickFresherEnvelope,
  PROJECTION_PUSH_MAX_BYTES,
  pushProjectionToCloud,
  readProjectionCache,
  writeProjectionCache,
} from './projection-cache.js'
import type { Task } from './types.js'
import { v1ProjectName } from './inbox-project.js'
import { isPartial } from './peers/structured-reply.js'
import { threadsSwitchable } from './org/keeps-threads.js'

/** LEGACY git-synced path — dual-written while `sync.legacy_projection_files`
 *  is on (see projection-cache.ts); cache/projections/tasks.json is the live copy. */
export const PROJECTION_FILE = path.join(TASKS_DIR, 'projection.json')

const DONE_RETENTION_DAYS = 14
const DEBOUNCE_MS = 3_000
/**
 * Payload backstop, NOT the visibility rule (that is DONE_RETENTION_DAYS). This
 * list rides ONE bridge frame, and pushProjectionToCloud does not error on an
 * oversized payload — it SKIPS it, so the cloud replica silently freezes on its
 * last-pushed copy. That is exactly what happened: 3,079 rows × ~374B reached
 * 1,152,724 bytes, past the old 1MB transcript-lane cap, and every export since
 * was dropped.
 *
 * 80% of the list-lane frame budget, so the builder discovers the ceiling before
 * the wire does. At today's volume this does NOT bind (1.15MB of 3.35MB), which
 * is deliberate: trimming rows here would trim what GET /api/v1/tasks serves the
 * LOCAL phone too, and that route has no paging and filters (q/project/tag) over
 * these very rows — a cut row is a task the phone can neither list nor find. The
 * budget exists for the day the list triples, and when it engages, pinned rows
 * are the ones guaranteed to survive.
 */
const PROJECTION_BYTE_BUDGET = Math.floor(PROJECTION_PUSH_MAX_BYTES * 0.8)

/** Slim task shape shipped to the companion — v2 contract (category removed). */
export interface ProjectedTask {
  id: string
  title: string
  status: string
  phase: string
  priority: string
  /** Single grouping layer. '' = Inbox. */
  project: string
  /** The parent task's id, subtasks only (additive, omitted when unset): lets a
   *  client inherit the parent's start_date for the "Now" filter, as the console
   *  does. Older clients ignore it. */
  parent_task_id?: string
  due_date?: string
  start_date?: string
  end_date?: string
  /** WAITING rows only: when the wait ends by itself (additive, 0.5.2). */
  wait_until?: string
  created_at: string
  updated_at: string
  completed_at?: string
  pinned?: boolean
  /** Focus-bar order/tier (additive, pinned rows only) — lets the REPLICA's
   *  focus endpoints mirror the primary's tier split instead of dumping every
   *  pin into satellite in arbitrary order. */
  pin_order?: number
  focus_tier?: string
  /** Read/unread marker — true = agent output the human hasn't opened. Additive
   *  (omitted when false), so an older iOS build that doesn't decode it is fine. */
  unread?: boolean
  /** Watch (Task.watched_at, additive, 2026-10): when the user started watching the task,
   *  which keeps it in the Watching section on top of the task list whatever its phase.
   *  Omitted when not watched; older clients ignore it. */
  watched_at?: string
  /** Background (Task.background_at, additive, 2026-11): when the task was put in the Background
   *  group of the task list, which holds an open task there whatever its status. Omitted when
   *  not set; older clients ignore it. */
  background_at?: string
  tags?: string[]
  /** First 500 chars — enough for a detail preview without the full blob. */
  summary?: string
  /** Writer session of `summary` (additive); absent = unknown. */
  summary_session_id?: string
  /** Its last words with their session (Task.last_words; additive, open rows only): absent = none read. */
  last_words?: { text: string; at: string; session_id: string }
  /** The one status the user sees (src/core/user-status.ts), open rows only (additive,
   *  2026-10): state needs | working | waiting | done, plus ask / kind / waitingOn / now /
   *  next / at / stale. Older clients ignore it. */
  user_status?: UserStatus
  /** Its latest result left things not done and nobody took them up (peers/structured-reply.ts;
   *  additive, 2026-10): the phone shows Partial and the list. Omitted otherwise. */
  result_report?: { at: string; not_done: string[]; result?: string; by?: string; sessionId?: string; host?: 'local'; not_done_by?: 'unknown' }
  /** A team stop is in force under it (core/sessions/team-stop.ts; additive, 2026-10): the phone
   *  offers Resume the team. Omitted otherwise. */
  team_stop?: { at: string; by: string }
  /** When an Org node's Brief was last written (Task.brief.at; additive, 2026-11-25): the phone's
   *  Brief tab wears a dot for a rewrite not yet read there, as the web's does. Open Org nodes
   *  (Main, a lead) with a Brief only. */
  brief_at?: string
  /** The outside service the task syncs to; absent for a local task. Additive. */
  source?: string
  /** Why a task in a project that syncs is kept local (Task.sync_hold). Additive. */
  sync_hold?: { state: string; target: string; reason?: string; outside?: string }
  /** Kept to a plugin's own view (Task.plugin_only; additive, 2026-10): the v1 lists and the
   *  events feed leave such rows out, so a phone never shows them. */
  plugin_only?: string
  /** The CEO ("main") or a VP ("lead"): the phone's session menu offers its memory and
   *  instructions (additive, 2026-10; omitted on other tasks). */
  org_role?: string
  router_area_id?: string
  router_links?: string[]
  router_paused?: boolean
  /** A task listed among the routers because it routes by itself (Task.self_router; additive, 2026-11-11). */
  self_router?: { links: string[]; name?: string }
  /** A lead's projects (Task.org_leads; additive, 2026-10-29, lead rows only): the cloud
   *  companion lets a lead file work in each of them while the Mac is away. */
  org_leads?: string[]
  /** A Personal AI conversation (Task.walnut_agent; additive, 2026-10-29): the companion
   *  never places its work beside it, as the Mac does not. Omitted otherwise. */
  walnut_agent?: true
  /** The user turned Threads on (true) or off (false) for this task (Task.threads_on; additive,
   *  2026-11-18, false since 2026-11-19; Main's and a lead's since 2026-12-01, never a router's).
   *  Omitted when unset. */
  threads_on?: boolean
  /** The user set Threads only for this task (Task.threads_only; additive, 2026-11-30). Omitted when unset. */
  threads_only?: true
  /** The user's Director choice (Task.director; additive, 2026-11-20): 'yes' or 'no'. Omitted =
   *  auto (a task with an open subtask is a Director); never on an org node. */
  director?: 'yes' | 'no'
}

/**
 * Projection envelope. `version` is a HARD contract: the reader fail-closes on
 * anything other than PROJECTION_VERSION, so an old reader served a v2 file
 * returns an empty list instead of mis-parsing rows that lost `category`.
 */
export const PROJECTION_VERSION = 2 as const

export interface TaskProjection {
  version: typeof PROJECTION_VERSION
  exportedAt: string
  tasks: ProjectedTask[]
  /**
   * Set (additive, omitted when false) when the byte budget dropped eligible
   * rows. It exists because ABSENCE IS MEANINGFUL to one consumer: the
   * replica's importProjectionOnCloud reads "local row not in the projection"
   * as a primary-side delete and deletes its own copy. That inference is only
   * valid for a COMPLETE list, so a truncated envelope must disarm it —
   * otherwise the budget would not merely hide rows, it would DELETE them on
   * the replica.
   */
  truncated?: true
  /** Custom focus-tier registry (additive) — lets the REPLICA validate tier
   *  values and bucket its tier split like the primary. Absent on projections
   *  from an older primary. */
  custom_tiers?: Array<{ id: string; label: string }>
  /**
   * The two board-order inputs a replica cannot know on its own (additive, set by
   * the primary's export only). The pinned board's order is pin_order + the
   * hand-arranged project order + folder membership (web/src/utils/pinned-tier-order.ts,
   * twinned on the phone), and only pin_order rides the rows:
   *  - `project_order` is `ordering.projects`, which lives in the primary's
   *    machine-local config.yaml and never syncs;
   *  - `groups` is the folder listing: replica rows are built from this slim
   *    projection, which carries no group_id, so the replica's own store has none.
   * A replica serves both from GET /api/v1/ordering and GET /api/v1/tasks/groups.
   * Absent on projections from an older primary (the replica then answers from
   * its own store, as it always did).
   */
  project_order?: string[]
  groups?: ProjectedFolder[]
}

/** One folder as a replica serves it (GET /api/v1/tasks/groups shape): the
 *  primary's listing, `member_ids` narrowed to the rows this projection ships. */
export interface ProjectedFolder {
  group_id: string
  label: string
  hidden: boolean
  member_ids: string[]
  project: string
  parent_id?: string
}

const SUMMARY_MAX = 500

/** Exported: POST /api/v1/tasks answers with the same slim shape GET /tasks serves. */
export function projectTask(t: Task): ProjectedTask {
  const summary = (t.summary || '').trim()
  return {
    id: t.id,
    title: t.title,
    status: t.status,
    phase: t.phase,
    priority: t.priority,
    // The phone's contract: the Inbox's tasks say '' here (v1ProjectName).
    project: v1ProjectName(t.project),
    ...(t.parent_task_id ? { parent_task_id: t.parent_task_id } : {}),
    ...(t.due_date ? { due_date: t.due_date } : {}),
    ...(t.start_date ? { start_date: t.start_date } : {}),
    ...(t.end_date ? { end_date: t.end_date } : {}),
    ...(t.phase === 'WAITING' && t.wait_until ? { wait_until: t.wait_until } : {}),
    created_at: t.created_at,
    updated_at: t.updated_at,
    ...(t.completed_at ? { completed_at: t.completed_at } : {}),
    ...(t.pinned ? { pinned: true } : {}),
    // typeof check (not just != null): a null-clear can survive in the payload
    // blob; only a real number is an order.
    ...(t.pinned && typeof t.pin_order === 'number' ? { pin_order: t.pin_order } : {}),
    ...(t.pinned && t.focus_tier ? { focus_tier: t.focus_tier } : {}),
    ...(t.unread ? { unread: true } : {}),
    ...(t.watched_at ? { watched_at: t.watched_at } : {}),
    ...(t.background_at ? { background_at: t.background_at } : {}),
    ...(t.tags && t.tags.length > 0 ? { tags: t.tags } : {}),
    ...(summary ? { summary: summary.length > SUMMARY_MAX ? summary.slice(0, SUMMARY_MAX) + '…' : summary } : {}),
    ...(summary && t.summary_session_id ? { summary_session_id: t.summary_session_id } : {}),
    ...(t.status !== 'done' && t.phase !== 'COMPLETE' && t.last_words?.text && t.last_words.session_id
      ? { last_words: { text: t.last_words.text, at: t.last_words.at, session_id: t.last_words.session_id } } : {}),
    ...(t.user_status && t.status !== 'done' && t.phase !== 'COMPLETE' ? { user_status: t.user_status } : {}),
    ...(t.plugin_only ? { plugin_only: t.plugin_only } : {}),
    ...(t.org_role ? { org_role: t.org_role } : {}),
    ...(t.org_role && t.brief?.at && t.status !== 'done' && t.phase !== 'COMPLETE' ? { brief_at: t.brief.at } : {}),
    ...(t.router_area_id ? { router_area_id: t.router_area_id } : {}),
    ...(t.org_role === 'router' ? { router_links: t.router_links ?? [], router_paused: t.router_paused !== false } : {}),
    ...(t.self_router && !t.org_role ? { self_router: { links: [...(t.self_router.links ?? [])], ...(t.self_router.name ? { name: t.self_router.name } : {}) } } : {}),
    ...(t.org_role === 'lead' && t.org_leads?.length ? { org_leads: [...t.org_leads] } : {}),
    ...(t.walnut_agent ? { walnut_agent: true as const } : {}),
    // Main's and a lead's too: under threads_modes a leader's Threads can be turned off or set to
    // Threads only (core/org/keeps-threads.ts), and the phone reads its mode off this row. Never a
    // router's: its threads_on is not a user-facing switch.
    ...(typeof t.threads_on === 'boolean' && threadsSwitchable(t) ? { threads_on: t.threads_on } : {}),
    ...(t.threads_only === true && threadsSwitchable(t) ? { threads_only: true as const } : {}),
    ...((t.director === 'yes' || t.director === 'no') && !t.org_role ? { director: t.director } : {}),
    ...(isPartial(t.result_report) ? { result_report: {
      at: t.result_report!.at, not_done: t.result_report!.not_done!,
      ...(t.result_report!.result ? { result: t.result_report!.result } : {}),
      ...(t.result_report!.by ? { by: t.result_report!.by } : {}),
      ...(t.result_report!.sessionId ? { sessionId: t.result_report!.sessionId } : {}),
      ...(t.result_report!.host === 'local' ? { host: 'local' as const } : {}),
      ...(t.result_report!.not_done_by ? { not_done_by: t.result_report!.not_done_by } : {}),
    } } : {}),
    ...(t.team_stop ? { team_stop: { at: t.team_stop.at, by: t.team_stop.by } } : {}),
    // Additive (2026-11-01): the outside service a task syncs to, and why one in a project that
    // syncs is kept local (core/private-tasks/), so a client can offer Make local / Sync to.
    ...(t.source && t.source !== 'local' ? { source: t.source } : {}),
    ...(t.sync_hold ? { sync_hold: {
      state: t.sync_hold.state, target: t.sync_hold.target,
      ...(t.sync_hold.reason ? { reason: t.sync_hold.reason } : {}),
      ...(t.sync_hold.outside ? { outside: t.sync_hold.outside.state } : {}),
    } } : {}),
  }
}

/**
 * Each store row's projection and its serialized size (+1 for its comma in the array), kept by
 * the row object: the store hands out a new object for a row only when the row changed (a row
 * write, or a whole-store write that wrote it), so an unchanged row costs no new projection and
 * no JSON.stringify. 2026-12-02: about six exports a minute each projected and serialized every
 * eligible row again (about 9 MB a build). The rows are shared by every build: read only.
 */
const projectedRows = new WeakMap<object, { row: ProjectedTask; bytes: number }>()
const rowBytes = new WeakMap<object, number>()
function projectedRowOf(t: Task): { row: ProjectedTask; bytes: number } {
  let hit = projectedRows.get(t)
  if (!hit) {
    const row = projectTask(t)
    hit = { row, bytes: rowBytesOf(row) }
    projectedRows.set(t, hit)
  }
  return hit
}
function rowBytesOf(row: ProjectedTask): number {
  let n = rowBytes.get(row)
  if (n === undefined) {
    n = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    rowBytes.set(row, n)
  }
  return n
}

/**
 * Build the projection in memory. Shared by the file export below and the
 * mobile events feed's snapshot frame (events-v1), which needs the same rows
 * without a disk round trip. Works on both boxes (the replica has a real
 * local task store). This is the ONLY writer of the projection's contents.
 *
 * Eligibility is DONE_RETENTION_DAYS. On top of that sits a byte backstop
 * (PROJECTION_BYTE_BUDGET) which, when it engages, must never be the thing that
 * decides WHICH tasks the phone can see — so the fill is ordered: pinned rows
 * first (the board is the pinned set, in pin_order), then everything else by
 * `updated_at` newest-first. Emit order is the eligible set's original order, so
 * no consumer's ordering assumption changes.
 *
 * That ordered fill is only paid when the budget can ACTUALLY bite. This runs
 * inline per request on routes the phone polls (GET /api/v1/tasks on both boxes,
 * plus the events-v1 SSE snapshot on every connect) and the eligible set grows
 * without bound, so the common answer — "everything fits" — costs ONE whole-array
 * measurement instead of a per-row serialize, a wrapper object per row and two
 * extra sorts.
 */
export async function buildTaskProjection(): Promise<TaskProjection> {
  // Lazy import breaks the task-manager ↔ projection cycle risk.
  const { taskStoreSnapshot, getCustomTiers } = await import('./task-manager.js')
  // The store's own rows, read only: projectTask copies what it keeps, and a copy of every
  // task per export (about six a minute in active hours) was garbage for nothing.
  const all = await taskStoreSnapshot()
  const customTiers = await getCustomTiers().catch(() => [])
  const cutoff = Date.now() - DONE_RETENTION_DAYS * 24 * 60 * 60 * 1000
  // Done-retention applies to pinned rows too, DELIBERATELY: with completion
  // no longer unpinning (2026-08-26) the done-pin population only grows, and
  // an exemption here makes the projection (git-synced + pushed over the
  // bridge on every task change) converge on "every task ever". The phone's
  // working-set view shows open pins plus the last 14 days of finished ones.
  // A WATCHED task is the exception: the user keeps it in front of them whatever
  // its phase, and the watch list is a handful the user curates by hand.
  const eligible = all.filter((t) => {
    if (t.status !== 'done' || t.watched_at) return true
    const doneAt = Date.parse(t.completed_at ?? t.updated_at)
    return Number.isFinite(doneAt) && doneAt >= cutoff
  })

  const envelope = (tasks: ProjectedTask[], truncated: boolean): TaskProjection => ({
    version: PROJECTION_VERSION,
    exportedAt: new Date().toISOString(),
    tasks,
    // Tells the replica's importer that absence no longer implies deletion.
    ...(truncated ? { truncated: true as const } : {}),
    ...(customTiers.length > 0 ? { custom_tiers: customTiers.map((t) => ({ id: t.id, label: t.label })) } : {}),
  })

  // FAST PATH — prove the budget cannot bite, then skip the ordered fill. `rows`
  // is already in the emit order (the store's own), so this IS the answer. What
  // this saves is the ORDERING work, which measurement showed dominates: a
  // wrapper object per row, a priority sort and a re-sort (0.54ms of a 3.14ms
  // selection at 3,079 rows, p90 0.85ms). The accounting uses the same per-row
  // formula as the fill below, so both paths agree on the budget boundary.
  const rows: ProjectedTask[] = []
  let fastBytes = 0
  // A turn stopped from here while the primary is away (the companion): its copy of the status is older.
  const { stoppedTurns, statusWithStoppedTurn } = await import('./leader/stopped-turns.js')
  const { statusFactsHere, statusShownHere } = await import('./leader/status-here.js')
  const [stopped, here] = await Promise.all([stoppedTurns(), statusFactsHere()])
  for (const t of eligible) {
    const p = projectedRowOf(t)
    const sid = t.session_id ?? t.exec_session_id
    const status = here ? statusShownHere(t, here) : t.user_status
    const row = status !== t.user_status ? { ...p.row, user_status: status } : p.row
    rows.push(sid && stopped.has(sid) && row.user_status ? { ...row, user_status: statusWithStoppedTurn(row.user_status, sid, stopped) } : row)
    fastBytes += p.bytes
  }
  if (fastBytes <= PROJECTION_BYTE_BUDGET) {
    return envelope(rows, false)
  }

  // SLOW PATH — priority order for the budget only. Pinned rows go first, in
  // board order (pin_order asc, unordered pins last) so a budget that bites
  // inside the pinned set still keeps the TOP of the board. Unpinned rows follow
  // by updated_at, newest first (ISO-8601 is byte-ordered, so relational compare
  // is the same order localeCompare gives without the ICU collation cost).
  const pinOrder = (r: ProjectedTask) =>
    typeof r.pin_order === 'number' ? r.pin_order : Number.POSITIVE_INFINITY
  const ordered = rows.map((row, index) => ({ index, row })).sort((a, b) => {
    if (Boolean(a.row.pinned) !== Boolean(b.row.pinned)) return a.row.pinned ? -1 : 1
    if (a.row.pinned && b.row.pinned && pinOrder(a.row) !== pinOrder(b.row)) {
      return pinOrder(a.row) - pinOrder(b.row)
    }
    const x = a.row.updated_at ?? '', y = b.row.updated_at ?? ''
    return x < y ? 1 : x > y ? -1 : 0
  })

  const kept: Array<{ index: number; row: ProjectedTask }> = []
  let bytes = 0
  let dropped = 0
  let droppedPinned = 0
  for (const entry of ordered) {
    // +1 for the comma this row costs inside the serialized array.
    const rowBytes = rowBytesOf(entry.row)
    if (bytes + rowBytes > PROJECTION_BYTE_BUDGET) {
      // Keep counting instead of breaking — the warn is only useful if it says
      // how much of the list was actually lost.
      dropped++
      if (entry.row.pinned) droppedPinned++
      continue
    }
    kept.push(entry)
    bytes += rowBytes
  }
  // Back to the input's own order: the priority sort above is a budget device,
  // not a contract change.
  const tasks = kept.sort((a, b) => a.index - b.index).map((e) => e.row)

  if (dropped > 0) {
    // ONE warn per export (not per row). The session projection spent months
    // shrinking its own window in silence; this one must never do the same.
    log.task.warn('task projection truncated by budget', {
      eligible: eligible.length,
      shipped: tasks.length,
      dropped,
      droppedPinned,
      boundBy: 'bytes',
      byteBudget: PROJECTION_BYTE_BUDGET,
      bytes,
      retentionDays: DONE_RETENTION_DAYS,
    })
  }

  return envelope(tasks, dropped > 0)
}

/**
 * Export the current task list: keep it as the projection cache (its file is
 * written at most once every PROJECTION_FILE_GAP_MS, projection-cache.ts), push it
 * to the cloud over the bridge (fire-and-forget), and — while the
 * `sync.legacy_projection_files` knob is on — also rewrite the legacy
 * git-synced file (atomic writes throughout).
 */
export async function exportTaskProjection(): Promise<number> {
  const projection = await withBoardOrderInputs(await buildTaskProjection())
  await writeProjectionCache('tasks', projection, Date.now(), { spaced: true })
  if (await legacyProjectionFilesEnabled()) {
    await writeJsonFile(PROJECTION_FILE, projection)
  }
  pushProjectionToCloud('projection-upsert', { which: 'tasks', data: projection })
  return projection.tasks.length
}

/**
 * Attach `project_order` + `groups` (see TaskProjection). Export path only: the
 * inline builders (GET /api/v1/tasks, the events snapshot) serve rows, and on a
 * replica these inputs must come from the primary, never from its own store.
 * Each input is best-effort: a failed read omits that field, which a replica
 * reads as "older primary" and falls back to its local answer.
 */
async function withBoardOrderInputs(projection: TaskProjection): Promise<TaskProjection> {
  const { listGroups } = await import('./task-manager.js')
  const { getConfig } = await import('./config-manager.js')
  const [groups, config] = await Promise.all([
    listGroups().catch(() => null),
    getConfig().catch(() => null),
  ])
  const shipped = new Set(projection.tasks.map((t) => t.id))
  return {
    ...projection,
    ...(config ? { project_order: (config.ordering?.projects ?? []).map(v1ProjectName) } : {}),
    ...(groups
      ? {
        groups: groups.map((g) => ({
          group_id: g.group_id,
          label: g.label,
          hidden: g.hidden,
          member_ids: g.member_ids.filter((id) => shipped.has(id)),
          project: v1ProjectName(g.project),
          ...(g.parent_id ? { parent_id: g.parent_id } : {}),
        })),
      }
      : {}),
  }
}

/** Envelope gate shared by the cache and legacy sources — FAIL-CLOSED on a
 *  version mismatch: a v1 file (rows keyed by category) must never be handed
 *  to v2 readers, and vice versa. An empty list is a visibly degraded state,
 *  a mis-parsed one is silent data corruption. */
function parseTaskProjection(raw: unknown, source: string): TaskProjection | null {
  if (raw == null) return null
  const parsed = raw as TaskProjection
  if (parsed?.version !== PROJECTION_VERSION || !Array.isArray(parsed.tasks)) {
    // Loud: on a replica this payload is written by the PRIMARY, so a version
    // skew (primary still pre-v5, or rolled back) means every read fails
    // closed until the primary upgrades — without this line that presents
    // as "sync is slow" with no diagnosable cause.
    log.task.warn('task-projection: version mismatch, failing closed', {
      found: parsed?.version, expected: PROJECTION_VERSION, source,
    })
    return null
  }
  return parsed
}

/**
 * Read the task projection (both boxes): the projection cache (written
 * locally on the primary, bridge-pushed on the cloud) vs the legacy
 * git-synced file (transition fallback), fresher exportedAt wins — a long
 * bridge outage must not pin a replica to a stale cache while git-sync has
 * newer data. Null when absent/corrupt.
 */
export async function readTaskProjection(): Promise<TaskProjection | null> {
  const cached = parseTaskProjection(await readProjectionCache('tasks'), 'cache')
  let legacy: TaskProjection | null = null
  try {
    legacy = parseTaskProjection(JSON.parse(await fsp.readFile(PROJECTION_FILE, 'utf-8')), PROJECTION_FILE)
  } catch { /* absent/corrupt legacy file */ }
  return pickFresherEnvelope(cached, legacy)
}

let debounceTimer: NodeJS.Timeout | null = null
let exporting = false
let dirtyWhileExporting = false

function scheduleExport(): void {
  if (debounceTimer) clearTimeout(debounceTimer)
  debounceTimer = setTimeout(() => {
    debounceTimer = null
    if (exporting) { dirtyWhileExporting = true; return }
    exporting = true
    exportTaskProjection()
      .then((count) => log.task.debug('task projection exported', { count }))
      .catch((err) => log.task.warn('task projection export failed', { error: String(err) }))
      .finally(() => {
        exporting = false
        if (dirtyWhileExporting) { dirtyWhileExporting = false; scheduleExport() }
      })
  }, DEBOUNCE_MS)
}

/**
 * Primary-box wiring: export at startup, then re-export (debounced) whenever
 * any task event fires, or the project order changes (`project_order` rides the
 * envelope). Returns a stop function for clean shutdown.
 */
export function startTaskProjectionExport(): { stop: () => void } {
  scheduleExport() // initial export shortly after boot (debounce absorbs the startup storm)
  bus.subscribe('task-projection', (event) => {
    if (event.name === 'config:changed') {
      const key = (event.data as { key?: unknown } | null | undefined)?.key
      if (key !== undefined && key !== 'ordering') return
    }
    scheduleExport()
  }, { global: true, interest: ['task:', 'config:changed'] })
  return {
    stop: () => {
      bus.unsubscribe('task-projection')
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
    },
  }
}
