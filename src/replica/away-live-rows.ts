/**
 * What this host's process manager knows of a session that runs here, laid over the row every reader gets
 * while the primary is away: one source for task_get, task_get_bulk, the session reads and the session list
 * (session-tracker.ts installLiveSessionRows). A row the primary judges is a copy from before it left, and
 * the row of a session this host started alone holds only its start: both say what runs now, who stopped it
 * and how its last turn ended only from here. A session this host judges writes its own row: left as it is, but
 * for the start of a turn its runner was not there for (the process manager started the session again itself).
 *
 * The facts are `follower.sessions`' (follower-entry-core.ts sessions), read at most once a second
 * (ask-launch.ts look).
 */
import { isAcpEngine } from '../core/agents/engine-registry.js'
import { judgedByHost } from '../core/sessions/session-row-owner.js'
import { askerFrom } from '../core/sessions/end-cause.js'
import { waitsForPerson, type SessionStopFact } from '../providers/session-stop-facts.js'
import type { MoveState, TurnEnd, TurnMove } from '../providers/turn-moves-core.js'
import type { SessionRecord, StatusTransition } from '../core/types.js'

export interface LiveSession {
  /** working, idle, stopped; absent: the process manager does not know what it does now. */
  state?: string
  /** Its engine's own worker said it, not a look among the Claude Code processes here. */
  worker?: boolean
  lastActiveAt?: string
  lastTurn?: TurnEnd
  /** When it went to work, came to rest and ended, newest first, as the process manager saw it. */
  moves?: readonly TurnMove[]
  /** The stop that stands over it, while the primary has not taken it. */
  stop?: SessionStopFact
  prompt?: { requestId: string; toolName?: string }
}

/**
 * A session's process status from the state this host's process manager reports for it, in the words the
 * Mac's session record uses. The one mapping.
 */
export function hostSessionStatus(state: unknown): SessionRecord['process_status'] {
  return state === 'working' ? 'running' : state === 'idle' ? 'idle' : 'stopped'
}

/**
 * Whether what was told of a session is what it does now. No state is none. Of a session of another engine than
 * Claude Code, only its worker's word is: an older process manager looks for every session among its Claude Code
 * processes, and calls one it does not find there stopped.
 */
export function saysState(live: LiveSession | undefined, engine: unknown): live is LiveSession & { state: string } {
  return live?.state !== undefined && (live.worker === true || !isAcpEngine(engine))
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const MOVE_STATES: readonly unknown[] = ['working', 'idle', 'stopped'] satisfies MoveState[]
const TURN_ENDS: readonly unknown[] = ['completed', 'interrupted', 'failed'] satisfies TurnEnd[]

/** One session of a `follower.sessions` answer; an older process manager sends its state and write time alone. */
export function liveSessionOf(x: Record<string, unknown>): LiveSession {
  const stop = x.stop as Partial<SessionStopFact> | undefined
  const prompt = x.prompt as { requestId?: unknown; toolName?: unknown } | null | undefined
  const at = str(x.lastActiveAt)
  const requestId = str(prompt?.requestId)
  const state = str(x.state)
  return {
    ...(state ? { state } : {}),
    ...(x.worker === true ? { worker: true } : {}),
    ...(at ? { lastActiveAt: at } : {}),
    ...(TURN_ENDS.includes(x.lastTurn) ? { lastTurn: x.lastTurn as TurnEnd } : {}),
    ...(Array.isArray(x.moves) ? { moves: (x.moves as TurnMove[]).filter((m) => str(m?.at) && MOVE_STATES.includes(m.state)) } : {}),
    ...(stop && str(stop.id) && (stop.how === 'turn' || stop.how === 'session') ? { stop: { id: stop.id!, at: str(stop.at) ?? '', ...(str(stop.by) ? { by: stop.by } : {}), how: stop.how } } : {}),
    ...(requestId ? { prompt: { requestId, ...(str(prompt?.toolName) ? { toolName: String(prompt!.toolName) } : {}) } } : {}),
  }
}

const ENDED_AS = { completed: 'turn_completed', interrupted: 'turn_interrupted', failed: 'api_error' } as const satisfies Record<TurnEnd, string>
/** The moves a row keeps (session-tracker.ts). */
const MAX_HISTORY = 10

/**
 * The row's `status_history` with what happened here since: a turn's start is its move to `running`, its end
 * the move out of it. The copy's moves stay; one seen here is added when it is later than all of them and
 * changes the status. Where no move seen here brought the row to what it is now (a process manager restarted
 * since, or two clocks apart), the last write to the session's stream dates a turn's end; a start is not known.
 */
function historyOf(row: SessionRecord, live: LiveSession, now: { status: SessionRecord['process_status']; reason: SessionRecord['status_reason']; at: string }): StatusTransition[] {
  const kept = row.status_history ?? []
  const out = [...kept]
  const add = (timestamp: string, process_status: StatusTransition['process_status'], reason: StatusTransition['reason']) => out.unshift({ timestamp, process_status, reason, changed_by: 'daemon', message: null })
  for (const m of [...(live.moves ?? [])].reverse()) {
    const status = m.state === 'working' ? 'running' : m.state
    if (m.at <= (kept[0]?.timestamp ?? '') || out[0]?.process_status === status) continue
    add(m.at, status, m.state === 'working' ? 'message_sent' : m.state === 'idle' ? ENDED_AS[m.end ?? 'completed'] : 'daemon_reported_exit')
  }
  if (out[0]?.process_status !== now.status) { if (now.status !== 'running') add(now.at, now.status, now.reason ?? 'session_started') }
  // The newest move says why as the row does: a stop's asker is known by its record alone.
  else if (out[0] !== kept[0] && now.reason) out[0] = { ...out[0]!, reason: now.reason }
  return out.slice(0, MAX_HISTORY)
}

/** A row this host writes: the starts seen here that its moves lack, each between two moves of which neither is one. */
function withStarts(row: SessionRecord, moves: readonly TurnMove[] = []): SessionRecord {
  const out = [...(row.status_history ?? [])]
  for (const m of moves) {
    const older = out.findIndex((h) => h.timestamp <= m.at)
    const i = older < 0 ? out.length : older
    if (m.state !== 'working' || i === 0 || out[i - 1]!.process_status === 'running' || out[i]?.process_status === 'running') continue
    out.splice(i, 0, { timestamp: m.at, process_status: 'running', reason: 'message_sent', changed_by: 'daemon', message: null })
  }
  return out.length === (row.status_history ?? []).length ? row : { ...row, status_history: out.slice(0, MAX_HISTORY) }
}

/** Why the row is in the state it is in, as the primary's own rows say it. */
function reasonOf(row: SessionRecord, status: SessionRecord['process_status'], live: LiveSession): SessionRecord['status_reason'] {
  if (status === 'running') return 'message_sent'
  if (status === 'idle') return live.lastTurn ? ENDED_AS[live.lastTurn] : row.process_status === 'idle' ? row.status_reason : 'session_started'
  if (live.stop?.how === 'session') return waitsForPerson(live.stop) ? 'user_terminated' : 'expected_teardown'
  return row.process_status === 'stopped' && row.status_reason ? row.status_reason : 'daemon_reported_exit'
}

/** Two machines' clocks, and the last lines of a process that failed, are no work done since. */
const SAME_MOMENT_MS = 60_000

/**
 * Whether the error the primary recorded is still the session's last word: nothing of it runs here, or its engine's
 * worker only rests after the turn that failed, and it did nothing since. Of a worker this process manager took over
 * when it started again it does not know how that turn ended: what was recorded of it stands then too. The primary's
 * words of it stay; a stop made here since ends it, as the primary's own stop of an errored session does.
 */
function errorStands(row: SessionRecord, status: SessionRecord['process_status'], live: LiveSession): boolean {
  if (row.process_status !== 'error' || live.stop?.how === 'session') return false
  if (status !== 'stopped' && !(status === 'idle' && (live.lastTurn ?? 'failed') === 'failed' && row.status_reason === 'api_error')) return false
  const since = row.last_status_change ?? row.lastActiveAt ?? ''
  // A turn that began since, or one that ended since in any way but that failure.
  if (live.moves?.some((m) => m.at > since && (m.state === 'working' || (m.state === 'idle' && m.end !== 'failed')))) return false
  return !live.lastActiveAt || Date.parse(live.lastActiveAt) - Date.parse(since) <= SAME_MOMENT_MS
}

/** The row with what runs now: the same object where nothing is known of it here, or nothing changed it. */
export function withLiveSession(row: SessionRecord, live: LiveSession | undefined, now: () => number = Date.now): SessionRecord {
  if (!saysState(live, row.engine)) return row
  if (judgedByHost(row)) return withStarts(row, live.moves)
  const status = hostSessionStatus(live.state)
  if (errorStands(row, status, live)) return row
  const out: SessionRecord = { ...row, process_status: status }
  const reason = reasonOf(row, status, live)
  if (reason) out.status_reason = reason
  else delete out.status_reason
  if (live.lastActiveAt && live.lastActiveAt > (row.lastActiveAt ?? '')) out.lastActiveAt = live.lastActiveAt
  // What the copy said of a turn, an error or a prompt that is over.
  if (status !== 'running') delete out.activity
  if (status !== row.process_status) for (const k of ['errorMessage', 'errorKind', 'endCause'] as const) delete out[k]
  if (live.prompt) {
    const known = row.pendingPermission?.requestId === live.prompt.requestId ? row.pendingPermission : undefined
    out.pendingPermission = known ?? { requestId: live.prompt.requestId, receivedAt: new Date(now()).toISOString(), ...(live.prompt.toolName ? { toolName: live.prompt.toolName } : {}) }
  } else delete out.pendingPermission
  const { stop } = live
  const at = status === 'stopped' && stop?.how === 'session' ? stop.at : live.lastActiveAt ?? new Date(now()).toISOString()
  const history = historyOf(row, live, { status, reason, at })
  if (history.length) Object.assign(out, { status_history: history, last_status_change: history[0]!.timestamp })
  if (!stop) return out
  const by = askerFrom(stop.by)
  if (stop.how === 'session') {
    out.stopRequest = { id: stop.id, requestedAt: stop.at, state: 'confirmed', by, why: 'asked' }
    if (status === 'stopped' && !waitsForPerson(stop)) out.endCause = { by, why: 'asked' }
  }
  if (waitsForPerson(stop)) out.personStop = { id: stop.id, at: stop.at, by: by === 'human' ? 'person' : 'unknown', how: stop.how }
  return out
}
