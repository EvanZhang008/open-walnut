/**
 * The cloud companion's view of the Mac's sessions from its copies (stage 2c of
 * docs/plan/walnut-companion-unified-replica.md; the sessions copy is
 * replication/kinds/sessions.ts, in `cache/replica/home/sessions.sqlite`, the host
 * model catalogs replication/kinds/model-catalogs.ts).
 *
 * Once the sessions copy arrived whole, the view is the projection the Mac would
 * build (session-projection.ts buildSessionProjection: the same eligibility, order
 * and budgets) over the copy's rows, with the box's copy of the Mac's tasks for the
 * task fields, its copy of the Mac's config for the host labels, and its copy of the
 * hosts' model catalogs beside the rows. Every companion reader of the session
 * projection reads it (session-projection.ts readSessionProjection): the list, the
 * events snapshot, the model picker, the session controls, the stop fence, the
 * session's host lookups. Before the copy is held, null: the pushed projection
 * answers as before. Transcript tails are not here: they are still pushed.
 *
 * Once both copies are held, the box no longer reads the pushed session projection,
 * and it tells the Mac so in its answer to that push (companionReadsSessionsCopy,
 * web/routes/bridge-ingest.ts), so the Mac stops sending it (projection-push-state.ts).
 */

import type { SessionProjection } from './session-projection.js'
import type { SessionRecord, Task } from './types.js'

export interface CompanionSessionList { projection: SessionProjection; asOf: number }

/** The Mac's host labels as the box's config copy has them, or null without one. */
async function copiedHostLabels(): Promise<Map<string, string> | null> {
  const { readConfigCopy } = await import('./replication/kinds/config.js')
  const config = await readConfigCopy()
  if (!config) return null
  const out = new Map<string, string>()
  for (const [alias, def] of Object.entries((config.hosts ?? {}) as Record<string, unknown>)) {
    const label = (def as { label?: unknown } | undefined)?.label
    if (typeof label === 'string' && label.trim()) out.set(alias, label.trim())
  }
  return out
}

/**
 * The hosts' model catalogs: the box's copy, else the ones the last push carried
 * (a Mac too old to send the kind, or the kind resting: the box then still says it
 * reads the push, so that one stays current).
 */
async function hostModelCatalogs(): Promise<SessionProjection['host_model_catalogs'] | undefined> {
  const copied = await (await import('./replication/kinds/model-catalogs.js')).readModelCatalogsCopy()
  if (copied) return Object.keys(copied).length > 0 ? copied : undefined
  return (await (await import('./session-projection.js')).readPushedSessionProjection())?.host_model_catalogs
}

/**
 * When the box holds the whole sessions copy (ms, the Mac's clock), or null (not
 * held, filling in, not the companion, or no config copy yet). The view names each
 * host by the label in the config copy, and its kind can land after the sessions
 * copy: until it does the pushed projection answers, labels included, and keeps
 * coming (2026-10-26: a send in that window was held "for devbox" instead of the
 * host's label).
 */
async function sessionsCopyAsOf(): Promise<number | null> {
  const { followerKind } = await import('./server-role.js')
  if (followerKind() !== 'companion') return null
  const { copyKindAsOf, copyKindHeld } = await import('./replication/kinds/gate.js')
  if (!(await copyKindHeld('config'))) return null
  // 0: a first round still filling in (a partial list would hide sessions).
  return (await copyKindAsOf('sessions')) || null
}

/**
 * The primary's sessions as this companion knows them: its copy's rows, and the ones the copy does not name
 * yet, started while it leads: on its own machine (leader/own-started.ts), and on each other host it leads by
 * that host itself (leader/host-started.ts). Every reader of "which sessions are
 * there" and "how does this one run" takes one of the two functions below, never the copy alone: a task
 * started here read "Not started. Start when requested" to the lead that had just started it
 * (tests/core/leader/companion-session-readers-guard.test.ts).
 */
export async function companionSessionRows(): Promise<SessionRecord[]> {
  const copied = await (await import('./replication/kinds/sessions.js')).readCompanionSessions()
  return [...copied, ...await startedSince(copied)]
}

async function startedSince(copied: readonly SessionRecord[]): Promise<SessionRecord[]> {
  const [{ ownStarted }, { hostStarted }] = await Promise.all([import('./leader/own-started.js'), import('./leader/host-started.js')])
  const sids = new Set(copied.map((s) => s.claudeSessionId))
  const inCopy = (sid: string): boolean => sids.has(sid)
  return (await Promise.all([ownStarted().rows(inCopy), hostStarted().sessions(inCopy)])).flat()
}

/**
 * Whether session `sid` started with the primary away and the primary has not been told of it: it keeps
 * nothing of it, so what this companion and the session's machine know of it is all there is. False while
 * the copy of the primary's sessions is not whole here.
 */
export async function primaryNeverHeardOf(sid: string): Promise<boolean> {
  if (!(await sessionsCopyAsOf())) return false
  const copied = await (await import('./replication/kinds/sessions.js')).readCompanionSessions()
  const started = await startedSince(copied)
  return started.some((s) => s.claudeSessionId === sid) && !(await import('./leader/own-started.js')).startedByPrimary(sid)
}

/** Every session of one task, archived and long stopped ones too, oldest first. */
export async function companionTaskSessionRows(taskId: string): Promise<SessionRecord[]> {
  const [{ readCompanionTaskSessions }, rows] = await Promise.all([import('./replication/kinds/sessions.js'), companionSessionRows()])
  const shown = rows.filter((s) => s.taskId === taskId)
  const ids = new Set(shown.map((s) => s.claudeSessionId))
  // Before the list's: the newest of a task is its last row.
  return [...(await readCompanionTaskSessions(taskId)).filter((s) => !ids.has(s.claudeSessionId)), ...shown]
}

/**
 * One task's row on a follower as it stands here: with the session of it that this companion started, which
 * the row names only once the primary took it (what reads a conversation by the task asks the row for its
 * session), and with the status that is newer here (leader/status-here.ts). As it is on every other server.
 */
export async function taskRowHere<T extends Task>(task: T): Promise<T> {
  const { statusFactsHere, statusShownHere } = await import('./leader/status-here.js')
  const facts = await statusFactsHere()
  if (!facts) return task
  const status = statusShownHere(task, facts)
  const row = status === task.user_status ? task : { ...task, user_status: status }
  if (row.session_id || row.exec_session_id || row.session_ids?.length) return row
  const rows = await companionTaskSessionRows(task.id)
  const active = rows.filter((r) => !r.archived).at(-1)
  return active ? { ...row, session_id: active.claudeSessionId, session_ids: rows.map((r) => r.claudeSessionId) } : row
}

/** The view from the copy, or null while the copy is not held (or anywhere but the companion). */
export async function companionSessionList(): Promise<CompanionSessionList | null> {
  const asOf = await sessionsCopyAsOf()
  if (!asOf) return null
  const [sessions, { buildSessionProjection }, hostLabels, catalogs] = await Promise.all([
    companionSessionRows(), import('./session-projection.js'), copiedHostLabels(), hostModelCatalogs(),
  ])
  const projection = await buildSessionProjection({ sessions, ...(hostLabels ? { hostLabels } : {}) })
  // The view is as of the copy's round (the Mac's clock), not of this read.
  return { projection: { ...projection, exportedAt: new Date(asOf).toISOString(), ...(catalogs ? { host_model_catalogs: catalogs } : {}) }, asOf }
}

/**
 * The primary's sessions of these tasks (linked to one of `taskIds`, or named in `sessionIds`), the rows
 * the companion's session list shows; [] anywhere else. The companion's own session store holds none of
 * them, so a task read only from there says "unknown" of a session the list says runs. One task alone is
 * read whole, its archived and long stopped sessions too. Behind companion_own_machine.
 */
export async function copiedSessionsOf(taskIds: ReadonlySet<string>, sessionIds: ReadonlySet<string>): Promise<SessionRecord[]> {
  if (!(await (await import('./leader/companion-own-server.js')).ownMachineSwitchOn())) return []
  const rows = (await companionSessionRows()).filter((s) => (!!s.taskId && taskIds.has(s.taskId)) || sessionIds.has(s.claudeSessionId))
  if (taskIds.size !== 1) return rows
  const whole = await companionTaskSessionRows([...taskIds][0]!)
  const ids = new Set(whole.map((s) => s.claudeSessionId))
  return [...whole, ...rows.filter((s) => !ids.has(s.claudeSessionId))]
}

/**
 * True when no reader on this box reads the pushed session projection: the
 * companion holds the whole sessions copy and the model catalogs copy. Its answer
 * to the Mac's push of that projection says so (`unread: true`).
 */
export async function companionReadsSessionsCopy(): Promise<boolean> {
  if (!(await sessionsCopyAsOf())) return false
  const { copyKindHeld } = await import('./replication/kinds/gate.js')
  if (!(await copyKindHeld('model-catalogs'))) return false
  // A copy that cannot be read sends the readers to the pushed file: keep it coming.
  try {
    await (await import('./replication/kinds/sessions.js')).readCompanionSessions()
    return true
  } catch {
    return false
  }
}
