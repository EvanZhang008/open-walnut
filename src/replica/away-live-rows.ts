/**
 * What this host's process manager knows of a session that runs here, laid over the row every reader gets
 * while the primary is away: one source for task_get, task_get_bulk, the session reads and the session list
 * (session-tracker.ts installLiveSessionRows). A row the primary judges is a copy from before it left, and
 * the row of a session this host started alone holds only its start: both say what runs now, who stopped it
 * and how its last turn ended only from here. A session this host judges writes its own row: left as it is.
 *
 * The facts are `follower.sessions`' (follower-entry-core.ts sessions), read at most once a second
 * (ask-launch.ts look).
 */
import { judgedByHost } from '../core/sessions/session-row-owner.js'
import { askerFrom } from '../core/sessions/end-cause.js'
import { waitsForPerson, type SessionStopFact } from '../providers/session-stop-facts.js'
import type { SessionRecord } from '../core/types.js'

/** How the last turn that ended did. */
export type LastTurnEnd = 'completed' | 'interrupted' | 'failed'
export interface LiveSession {
  /** working, idle, stopped. */
  state: string
  lastActiveAt?: string
  lastTurn?: LastTurnEnd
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

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const TURN_ENDS: readonly unknown[] = ['completed', 'interrupted', 'failed'] satisfies LastTurnEnd[]

/** One session of a `follower.sessions` answer; an older process manager sends its state and write time alone. */
export function liveSessionOf(x: Record<string, unknown>): LiveSession {
  const stop = x.stop as Partial<SessionStopFact> | undefined
  const prompt = x.prompt as { requestId?: unknown; toolName?: unknown } | null | undefined
  const at = str(x.lastActiveAt)
  const requestId = str(prompt?.requestId)
  return {
    state: str(x.state) ?? 'stopped',
    ...(at ? { lastActiveAt: at } : {}),
    ...(TURN_ENDS.includes(x.lastTurn) ? { lastTurn: x.lastTurn as LastTurnEnd } : {}),
    ...(stop && str(stop.id) && (stop.how === 'turn' || stop.how === 'session') ? { stop: { id: stop.id!, at: str(stop.at) ?? '', ...(str(stop.by) ? { by: stop.by } : {}), how: stop.how } } : {}),
    ...(requestId ? { prompt: { requestId, ...(str(prompt?.toolName) ? { toolName: String(prompt!.toolName) } : {}) } } : {}),
  }
}

/** Why the row is in the state it is in, as the primary's own rows say it. */
function reasonOf(row: SessionRecord, status: SessionRecord['process_status'], live: LiveSession): SessionRecord['status_reason'] {
  if (status === 'running') return 'message_sent'
  if (status === 'idle') return live.lastTurn === 'interrupted' ? 'turn_interrupted' : live.lastTurn === 'failed' ? 'api_error' : live.lastTurn ? 'turn_completed' : row.process_status === 'idle' ? row.status_reason : 'session_started'
  if (live.stop?.how === 'session') return waitsForPerson(live.stop) ? 'user_terminated' : 'expected_teardown'
  return row.process_status === 'stopped' && row.status_reason ? row.status_reason : 'daemon_reported_exit'
}

/** The row with what runs now: the same object where nothing is known of it here. */
export function withLiveSession(row: SessionRecord, live: LiveSession | undefined, now: () => number = Date.now): SessionRecord {
  if (!live || judgedByHost(row)) return row
  const status = hostSessionStatus(live.state)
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
  if (!stop) return out
  const by = askerFrom(stop.by)
  if (stop.how === 'session') {
    out.stopRequest = { id: stop.id, requestedAt: stop.at, state: 'confirmed', by, why: 'asked' }
    if (status === 'stopped' && !waitsForPerson(stop)) out.endCause = { by, why: 'asked' }
  }
  if (waitsForPerson(stop)) out.personStop = { id: stop.id, at: stop.at, by: by === 'human' ? 'person' : 'unknown', how: stop.how }
  return out
}
