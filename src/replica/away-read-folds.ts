/**
 * What a host replica adds to three reads it answers from its copies while the Mac is away
 * (away-reads.ts mounts them), so a session's call there answers at least what the host
 * daemon's own away answer did (offline-host-core.ts opSessionList, opSearch, walnut_status):
 *
 *   session_list   this host's sessions with the state its daemon reads now (follower.sessions),
 *                  and the title of a task made here
 *   search         the tasks made here that match the words asked, first (the search copy holds
 *                  only what the Mac indexed)
 *   walnut_status  the leader is away, what waits for it in this host's journal, the ops
 *                  answered here and the ops held for it (away-op-decisions.ts)
 */
import type { Overlay } from './overlay.js'
import { opsAnsweredHere, opsHeldForLeader } from './away-op-decisions.js'
import { hostSessionStatus, type HostSessionsNow } from './ask-launch.js'
import { saysState } from './away-live-rows.js'
import { projectTask } from '../core/task-projection.js'
import type { Task } from '../core/types.js'

type Row = Record<string, unknown> & { id: string }
type LiveSessions = HostSessionsNow

/** What a held op gets here (heldForLeader): none of it is answered here. */
const HELD_NOTE = 'A write of an op in heldForLeader is kept whole and run by the Mac once it is back, as the session that made it; its reads still need the Mac.'

/** What walnut_status adds for this host's own call while the leader is away. */
export function awayStatus(deps: { overlay: Pick<Overlay, 'entries'>; hostKey?: string | null; noCopy?: boolean }): Record<string, unknown> {
  const queued = deps.overlay.entries().filter((e) => e.state === 'pending').length
  return {
    leader: 'away',
    ...(deps.hostKey ? { host: deps.hostKey } : {}),
    queuedForLeader: queued,
    answersHere: opsAnsweredHere(),
    heldForLeader: opsHeldForLeader(),
    // A service that keeps no copy (kinds/gate.ts keepsNoCopy): reads answer only for this host's sessions' rows.
    ...(deps.noCopy ? { copy: 'none' } : {}),
    note: deps.noCopy
      ? `Your Mac is away and this host keeps no copy of your data: it answers the ops in answersHere for the tasks, Boards and requests of its own sessions (writes are kept and reach the Mac when it is back); a read of anything else answers needs_leader (no_copy). ${HELD_NOTE}`
      : `Your Mac is away: this host's Walnut answers the ops in answersHere (writes are kept and reach the Mac when it is back). ${HELD_NOTE} Any other op answers needs_leader.`,
  }
}

/**
 * The session list with this host's sessions as they are now: the process status the daemon reads
 * (the copy holds the Mac's last word, which may be minutes old), the newer last write, and the
 * task title of a task made here (the task copy does not hold it). A session the copy says ended
 * in an error keeps it. The caller's own `you` row is folded the same way. `status` (the query's,
 * which away-reads.ts kept from the route so it filters the copy's stale states) is applied here,
 * after the fold, as the route applies it.
 */
export function withHostSessions(body: unknown, live: LiveSessions | null, deps: { overlay: Pick<Overlay, 'taskForReaders'>; hostKey?: string | null }, status?: string): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { sessions?: unknown }).sessions)) return body
  const fold = (r: Record<string, unknown>): Record<string, unknown> => {
    if (!r || typeof r !== 'object') return r
    let out = r
    const now = deps.hostKey && r.host === deps.hostKey && typeof r.id === 'string' ? live?.get(r.id) : undefined
    if (saysState(now, r.engine) && r.process_status !== 'error') {
      out = { ...out, process_status: hostSessionStatus(now.state) }
      if (now.lastActiveAt && (typeof r.last_active_at !== 'string' || now.lastActiveAt > r.last_active_at)) out.last_active_at = now.lastActiveAt
    }
    if (typeof r.task_id === 'string' && !r.task_title) {
      const made = deps.overlay.taskForReaders(r.task_id, null) as Row | null
      if (made && typeof made.title === 'string' && made.title) out = { ...out, task_title: made.title }
    }
    return out
  }
  const b = body as { sessions: Array<Record<string, unknown>>; you?: unknown }
  let sessions = b.sessions.map(fold)
  if (status) sessions = sessions.filter((r) => r?.process_status === status)
  const you = b.you && typeof b.you === 'object' ? { you: fold(b.you as Record<string, unknown>) } : {}
  return { ...(body as Record<string, unknown>), sessions, ...you }
}

/** The route's limit (search-memory-v1.ts GET /search): 1 to 100, 20 when not asked. */
function searchLimit(raw: unknown): number {
  return raw ? Math.max(1, Math.min(100, Number(raw) || 20)) : 20
}

/**
 * A search answer with the tasks made here whose title or description holds every word asked
 * (as the daemon's keyword search matched them), first, unless the answer has them already or
 * the search asked for no tasks. The merge keeps the route's `limit`; with `tasks=1` (the
 * phone's, core/search-hit-tasks.ts) the answer's `tasks` are those its kept rows name, in order,
 * the made ones projected as GET /api/v1/tasks projects them.
 */
export function withTasksMadeHere(body: unknown, query: Record<string, unknown>, overlay: Pick<Overlay, 'createdTaskIds' | 'taskForReaders'>): unknown {
  if (!body || typeof body !== 'object' || !Array.isArray((body as { results?: unknown }).results)) return body
  const q = typeof query.q === 'string' ? query.q : ''
  const rawTypes = query.types ?? query.type
  if (typeof rawTypes === 'string' && rawTypes && !rawTypes.split(',').includes('task')) return body
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return body
  const results = (body as { results: Array<Record<string, unknown>> }).results
  // Only a task result counts: a session result of the same task (its session is in the copy) is not it.
  const have = new Set(results.filter((r) => r?.type === 'task').map((r) => r.taskId).filter((id): id is string => typeof id === 'string'))
  const made: Array<Record<string, unknown>> = []
  const madeRows = new Map<string, Row>()
  for (const id of overlay.createdTaskIds()) {
    if (have.has(id)) continue
    const row = overlay.taskForReaders(id, null) as Row | null
    if (!row || row.plugin_only) continue
    const title = typeof row.title === 'string' ? row.title : ''
    const description = typeof row.description === 'string' ? row.description : ''
    const text = `${title}\n${description}`.toLowerCase()
    if (!words.every((w) => text.includes(w))) continue
    const inTitle = words.every((w) => title.toLowerCase().includes(w))
    madeRows.set(id, row)
    made.push({
      type: 'task', title, taskId: id, score: 1, matchField: inTitle ? 'title' : 'description',
      snippet: (inTitle ? description || title : description).slice(0, 200),
      ...(typeof row.parent_task_id === 'string' && row.parent_task_id ? { parentTaskId: row.parent_task_id } : {}),
    })
  }
  if (!made.length) return body
  const kept = [...made, ...results].slice(0, searchLimit(query.limit))
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>), results: kept }
  const tasks = (body as { tasks?: unknown }).tasks
  if (Array.isArray(tasks)) {
    const byId = new Map<string, unknown>()
    for (const t of tasks) if (t && typeof (t as { id?: unknown }).id === 'string') byId.set((t as { id: string }).id, t)
    for (const [id, row] of madeRows) byId.set(id, projectTask(row as unknown as Task))
    const named: unknown[] = []
    const seen = new Set<string>()
    for (const r of kept) {
      const id = r?.type !== 'memory' && typeof r?.taskId === 'string' ? r.taskId : null
      if (!id || seen.has(id)) continue
      seen.add(id)
      const t = byId.get(id)
      if (t) named.push(t)
    }
    out.tasks = named
  }
  return out
}
