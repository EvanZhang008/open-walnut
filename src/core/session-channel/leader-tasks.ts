/**
 * The task side of a session its host runs and judges, done on the leader
 * (docs/plan/one-service-every-host.md, phase 2). Tasks are the leader's data: a host cannot write
 * them (until the machine credential lets it call the leader's API, it gets needs_leader), so the
 * leader does from what it sees what its runner does for a session of its own:
 *
 *   start      the start the host answered, or its `born` row when that came first (leader-side.ts
 *              says it as a session:started; a native start on the host says its own with no id
 *              yet; a born row applies only for a session the leader handed that host,
 *              handed-sessions.ts): the task's exec (or plan) slot and its session link, and
 *              its phase to IN_PROGRESS (handleStart does both for a session of the leader's). One
 *              session:started per session on this bus, whoever says it first (claimHostStarted).
 *   send       a message the leader forwarded: the phase edge of an input (session:input, with the
 *              send's source) and the task's last session update (handleSend does both)
 *   turn end   nothing here: server.ts applies the phase of every session:result and session:error
 *              on this bus, the forwarded facts included
 */
import { log } from '../../logging/index.js'
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { sessionStartPhase } from '../phase.js'
import { judgingHostOf } from '../sessions/judge-of.js'
import { hostTookModeOf } from '../sessions/host-took-mode.js'

/** Sessions whose start effects ran here (a start answered, then its started fact). */
const linked = new Set<string>()
const LINKED_MAX = 5_000

/** Sessions whose session:started this leader said (the start it handed on, or the channel's first word of it). */
const said = new Set<string>()
const SAID_MAX = 5_000

/**
 * Take the one session:started of a host-run session on this bus: true the first time (the caller
 * says it now), false after. The start the leader handed on, the host's born row of it and the
 * host's own session:started fact all ask, in whatever order they come.
 */
export function claimHostStarted(sid: string): boolean {
  if (!sid || said.has(sid)) return false
  if (said.size >= SAID_MAX) said.delete(said.values().next().value!)
  said.add(sid)
  return true
}

/** A claim made for a hand-over that did not go (a resume that fell back): its session:started is no longer said for. */
export function unclaimHostStarted(sid: string): void {
  said.delete(sid)
}

/** Was the session:started of `sid` said on this bus already? */
export function hostStartedSaid(sid: string): boolean {
  return said.has(sid)
}

/** The links still being written, by session (hostSessionLinking). */
const linking = new Map<string, Promise<void>>()

/**
 * Link a host-judged session to its task and move the task to IN_PROGRESS, once per session: a
 * second ask while the first still writes gets that same work, so whoever must come after the link
 * (a mode told to its host, which moves the task's slots) waits for it whoever asked first.
 * `idle`: the start carried no message, as its caller knows (a row whose id the engine named says nothing of it).
 * `phase: false` (a rename): only the slot and the link follow; the task's phase is the turn's.
 */
export function noteHostSessionStarted(sid: string, taskId: string | undefined, mode?: string, o: { phase?: boolean; idle?: boolean } = {}): Promise<void> {
  if (!sid || !taskId) return Promise.resolve()
  if (linked.has(sid)) return hostSessionLinking(sid)
  if (linked.size >= LINKED_MAX) linked.clear()
  linked.add(sid)
  const work: Promise<void> = linkToTask(sid, taskId, mode, o).finally(() => { if (linking.get(sid) === work) linking.delete(sid) })
  linking.set(sid, work)
  return work
}

/** The link itself (noteHostSessionStarted). Never throws: a link that failed is asked again by the next fact. */
async function linkToTask(sid: string, taskId: string, mode: string | undefined, o: { phase?: boolean; idle?: boolean }): Promise<void> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const { addSessionToHistory, linkSession, linkSessionSlot, updateTask } = await import('../task-manager.js')
    const record = await getSessionByClaudeId(sid)
    // An archived session goes to the task's history only, as handleStart does.
    if (record?.archived) { await addSessionToHistory(taskId, sid); return }
    // By the mode its host took last from this server, when it took one already (a mode that waited
    // for the hand-over and went to the host before this link: sessions/host-took-mode.ts); else by
    // the mode the start named, else the row's.
    await linkSessionSlot(taskId, sid, (hostTookModeOf(sid) ?? mode ?? record?.mode) === 'plan' ? 'plan' : 'exec')
    const { task } = await linkSession(taskId, sid)
    bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: 'session-link' })
    const phase = o.phase === false ? null : sessionStartPhase(task.phase, o.idle ?? record?.startedIdle === true)
    if (phase) await updateTask(taskId, { phase }, { source: 'session-start' })
  } catch (err) {
    linked.delete(sid)
    log.session.warn('host-run session: linking it to its task failed', { sessionId: sid, taskId, error: err instanceof Error ? err.message : String(err) })
  }
}

/** The link of `sid` to its task while it is still being written (noteHostSessionStarted); settled when none is. */
export function hostSessionLinking(sid: string): Promise<void> {
  return linking.get(sid) ?? Promise.resolve()
}

/**
 * A host session's CLI answered under another id (resume, fork) and the channel renamed its row
 * here: the task's slot and link follow the new id, as they do for a session this server runs
 * (claude-code-session.ts persists the renamed record, then links it).
 */
export async function noteHostSessionRenamed(from: string, to: string): Promise<void> {
  // Its saved messages (Save for later) follow the new id, as a session this server runs moves them
  // with its queue (session-queue-park.ts migrateSessionQueue): none is left under the old one.
  await (await import('../sessions/saved-messages.js')).moveSaved(from, to).catch((err: unknown) => {
    log.session.warn('host-run session: its saved messages did not move to the new id', { from, to, error: err instanceof Error ? err.message : String(err) })
  })
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const row = await getSessionByClaudeId(to)
    // A new id of a running session, not a start: a finished task stays finished.
    if (row?.taskId) await noteHostSessionStarted(to, row.taskId, row.mode, { phase: false })
  } catch (err) {
    log.session.warn('host-run session: moving its task link to the new id failed', { from, to, error: err instanceof Error ? err.message : String(err) })
  }
}

/** A message the leader sent to a host-judged session: the task's input edge and its last update. */
export async function noteHostSessionSend(sid: string, source: string, endsWait: boolean, sentAt?: number): Promise<void> {
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const record = await getSessionByClaudeId(sid)
    if (!record?.taskId) return
    const { applySessionPhase, sendSourceReopensTerminal } = await import('../phase.js')
    await applySessionPhase(record.taskId, 'session:input', 'host-judged:send', {
      sessionId: sid, reopenTerminal: sendSourceReopensTerminal(source), sendSource: source, sendEndsWait: endsWait, ...(sentAt !== undefined ? { sentAt } : {}),
    })
    const { touchLastSessionUpdate } = await import('../task-manager.js')
    await touchLastSessionUpdate(record.taskId)
  } catch (err) {
    log.session.warn('host-run session: the task side of a send failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) })
  }
}

const SUBSCRIBER = 'host-session-tasks'

/** A `session:started` fact of a session its host runs: link it, whoever started it. */
function onStarted(event: BusEvent): void {
  const d = event.data as { sessionId?: string; claudeSessionId?: string; taskId?: string } | null
  const sid = d?.sessionId ?? d?.claudeSessionId
  if (!sid || !judgingHostOf(sid)) return
  void noteHostSessionStarted(sid, d?.taskId)
}

export function startHostSessionTasks(): () => void {
  bus.subscribe(SUBSCRIBER, onStarted, { global: true, interest: [EventNames.SESSION_STARTED] })
  return () => bus.unsubscribe(SUBSCRIBER)
}

export function _resetHostSessionTasksForTesting(): void {
  linked.clear()
  linking.clear()
  said.clear()
}
