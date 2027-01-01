/**
 * The `local-tasks` copy kind: the ids of the tasks kept off this host (host-private.ts: held, and
 * running elsewhere, on a shared host; none on a host only the user uses; `keptOnly` cuts the list to them) and of their sessions, on each host replica, in `cache/replica/local-tasks.json` (file-copy.ts). Ids
 * only: no title, no text. A host holds none of those tasks' rows, so without this list a call
 * about one would read as "not found"; with it, the host's own answer while the Mac is away says
 * the task is kept on the Mac (replica/kept-local-calls.ts, why `task_kept_local`).
 *
 * Hosts only (the companion holds the tasks themselves: gate.ts COMPANION_COPY_KINDS leaves it
 * out, so an older or a newer companion is never sent it). No choice of its own: it goes with the
 * tasks, which no switch turns off. An older host answers `404 unknown_kind`, which rests the kind
 * there; it holds none of those rows either, since the filter is the Mac's. One row per task,
 * unordered, no digest, and no half rule: a task leaving the list loses nothing.
 */

import { matchIdRef } from '../../../lib/id-ref.js'
import { sha12 } from '../kind.js'
import { hostPrivacyNow, taskFree } from '../host-private.js'
import type { CopyKind } from './copy-kind.js'
import { createFileCopy } from './file-copy.js'
import { keepsCopies } from './gate.js'

export const LOCAL_TASKS_SCHEMA_VERSION = 1
/** No half rule: a task leaving the list is a task the host may now hold, never a loss. */
export const LOCAL_TASKS_REMOVAL_FLOOR = Number.MAX_SAFE_INTEGER
const MAX_SESSIONS = 500

export interface LocalTaskRow { id: string; sessions: string[] }

async function leaderRows(): Promise<LocalTaskRow[]> {
  const p = await hostPrivacyNow()
  if (p.tasks.size === 0) return []
  const byTask = new Map<string, Array<{ sid: string; at: string }>>([...p.tasks].sort().map((id) => [id, []]))
  const sessions = await (await import('../../session-tracker.js')).sessionRowsForReplica()
  for (const s of sessions) {
    if (!p.sessions.has(s.claudeSessionId)) continue
    // A session a newer one detached is kept through its old task: listed under it.
    const list = byTask.get(s.taskId) ?? (s.legacyTaskId ? byTask.get(s.legacyTaskId) : undefined)
    list?.push({ sid: s.claudeSessionId, at: s.lastActiveAt || s.startedAt || '' })
  }
  // The newest sessions when a task has more than the row holds; ids sorted, so the row's hash holds.
  return [...byTask].map(([id, list]) => ({
    id,
    sessions: [...new Map(list.map((x) => [x.sid, x])).values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_SESSIONS).map((x) => x.sid).sort(),
  }))
}

export const LOCAL_TASKS_KIND: CopyKind<LocalTaskRow> = {
  kind: 'local-tasks',
  schemaVersion: LOCAL_TASKS_SCHEMA_VERSION,
  key: (r) => r.id,
  // The follower's own hash of a put row (kind-follower.ts): the same, so a held row is never sent again.
  hash: (r) => sha12(JSON.stringify(r)),
  ordered: false,
  digest: false,
  keptOnly: true,
  owners: taskFree('the ids of the tasks kept off this host and of their sessions: ids only, the list that says so'),
  rows: leaderRows,
  watch: (soon) => {
    const name = `local-tasks-copy-${Math.random().toString(36).slice(2, 10)}`
    let stopped = false
    let stopSessions: (() => void) | null = null
    void import('../../event-bus.js').then(({ bus }) => {
      if (stopped) return
      bus.subscribe(name, (event) => { if (event.name.startsWith('task:')) soon() }, { global: true, interest: ['task:'] })
    })
    void import('../../session-tracker.js').then(({ onSessionStoreWrite }) => {
      if (!stopped) stopSessions = onSessionStoreWrite(soon)
    })
    return () => {
      stopped = true
      stopSessions?.()
      void import('../../event-bus.js').then(({ bus }) => bus.unsubscribe(name)).catch(() => {})
    }
  },
}

// --- Follower ---

function isRow(v: unknown): v is LocalTaskRow {
  const r = v as Record<string, unknown> | null
  return !!r && typeof r === 'object' && !Array.isArray(r) && Object.keys(r).length === 2 && typeof r.id === 'string' && r.id.length > 0
    && Array.isArray(r.sessions) && r.sessions.length <= MAX_SESSIONS && r.sessions.every((s) => typeof s === 'string' && s.length > 0)
}

const copy = createFileCopy<LocalTaskRow>({
  kind: 'local-tasks',
  schemaVersion: LOCAL_TASKS_SCHEMA_VERSION,
  label: 'local tasks list copy',
  removalFloor: LOCAL_TASKS_REMOVAL_FLOOR,
  isRow,
  key: (r) => r.id,
})

export const localTasksFollower = copy.follower

/**
 * What this host's copy says the Mac keeps to itself. `taskOf`: each listed session's task (the
 * copy's rows); absent (a list built without the rows), no session is known to be a task's own.
 */
export interface LocalTasksHere { tasks: ReadonlySet<string>; sessions: ReadonlySet<string>; taskOf?: ReadonlyMap<string, string> }

const EMPTY: LocalTasksHere = { tasks: new Set(), sessions: new Set() }
let here: { version: number; value: LocalTasksHere } | null = null

/**
 * The copy's lists, made again only when the copy changed here (file-copy.ts version: only this
 * process writes it), else what was made. Never throws.
 */
export async function refreshLocalTasksHere(): Promise<LocalTasksHere> {
  if (!keepsCopies('local-tasks')) return EMPTY
  const version = copy.version()
  if (here && here.version === version) return here.value
  const rows = await copy.read().catch(() => null)
  let value = EMPTY
  if (rows) {
    const tasks = new Set<string>()
    const sessions = new Set<string>()
    const taskOf = new Map<string, string>()
    for (const r of Object.values(rows)) {
      tasks.add(r.id)
      for (const s of r.sessions) { sessions.add(s); taskOf.set(s, r.id) }
    }
    value = { tasks, sessions, taskOf }
  }
  // Under the version it was asked at: a copy that changed during the read is read again next time.
  here = { version, value }
  return value
}

/** The shortest string read as an id prefix (a session may pass a task's short id). */
const ID_PREFIX_MIN = 6

/**
 * Whether `ref` names a task this host's copy says the Mac keeps local, or one of its sessions:
 * the id, a prefix of 6 or more (lib/id-ref.ts), or a path segment (`/tasks/<id>`).
 */
export function namesKeptLocal(ref: string, here: LocalTasksHere): boolean {
  if (here.tasks.size === 0) return false
  const one = (v: string): boolean => {
    if (here.tasks.has(v) || here.sessions.has(v)) return true
    if (v.length < ID_PREFIX_MIN || /\s/.test(v)) return false
    return matchIdRef(here.tasks, v, String).length > 0 || matchIdRef(here.sessions, v, String).length > 0
  }
  const v = ref.trim()
  if (one(v)) return true
  return !/\s/.test(v) && v.includes('/') && v.split(/[/?#]/).some((seg) => seg !== v && seg.length > 0 && one(seg))
}

/**
 * The one kept task `ref` names: its id, the id of one of its sessions, or a start of 6 or more of
 * exactly one of them. Null: it names none, or more than one (never guessed).
 */
export function keptTaskNamed(ref: string, here: LocalTasksHere): string | null {
  const v = ref.trim()
  if (!v || here.tasks.size === 0) return null
  if (here.tasks.has(v)) return v
  const bySession = here.taskOf?.get(v)
  if (bySession) return bySession
  if (v.length < ID_PREFIX_MIN || /\s/.test(v)) return null
  const named = new Set<string>(matchIdRef(here.tasks, v, String))
  for (const sid of matchIdRef(here.sessions, v, String)) {
    const task = here.taskOf?.get(sid)
    // A session of no known task: whose it is cannot be said.
    if (!task) return null
    named.add(task)
  }
  return named.size === 1 ? [...named][0]! : null
}

/**
 * Whether session `sid` is a session of the very kept task `target` names (a trigger's target, say):
 * the caller's OWN task, by this host's list alone. False whenever either side is unknown.
 */
export function isOwnKeptTask(sid: string, target: unknown, here: LocalTasksHere): boolean {
  const mine = here.taskOf?.get(sid)
  return !!mine && typeof target === 'string' && keptTaskNamed(target, here) === mine
}

/** The last read of the copy (refreshLocalTasksHere), empty before the first. */
export function localTasksHere(): LocalTasksHere {
  return here?.value ?? EMPTY
}

/** Tests only. */
export function _resetLocalTasksCopyForTesting(): void {
  copy.reset()
  here = null
}
