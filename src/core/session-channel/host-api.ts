/**
 * The wire of the routes a leader calls on a host that runs and judges its sessions
 * (docs/plan/one-service-every-host.md, phase 2): the paths, the bodies and the answers, and the
 * live state a `live` channel record carries. One file both sides build against; the host's
 * routes are host-routes.ts, its records host-emitter.ts.
 *
 *   POST /host-api/sessions/start   StartBody -> StartAnswer
 *   POST /host-api/sessions/send    SESSION_SEND payload -> {ok:true} once queued on the host
 *   POST /host-api/sessions/interrupt SESSION_INTERRUPT payload -> {ok:true}
 *   POST /host-api/sessions/call    CallBody -> {ok:true, value} | {ok:false, error}
 *   POST /host-api/sessions/drop    DropBody -> {ok:true, dropped} once each is a `drop` record
 *                                   (sessions the leader deleted: leader-drops.ts)
 *   GET  /host-api/session-channel  WebSocket upgrade; frames are channel.ts ChannelFrame JSON
 *
 * Every route of a host whose switch is off answers `{ok:false, error:'host_runs_sessions_off'}`.
 */
import type { SessionStartEvent, SessionSendEvent, SessionInterruptEvent } from '../event-types.js'
import type { SessionProfile, SessionRecord, Task } from '../types.js'
import type { HostCallTarget } from './host-calls.js'
import type { HistoryReadTag } from '../sessions/host-history-answer.js'

export const HOST_SESSIONS_PATH = '/host-api/sessions'
export const HOST_CHANNEL_PATH = '/host-api/session-channel'
export const HOST_SESSIONS_OFF = 'host_runs_sessions_off'
/** A send's lines were not queued: this host's row still calls the session replaced and the leader's rows are not in yet. No refusal: they go again. */
export const HOST_ROWS_LATE = 'host_task_rows_late'
/** A host's answer to a command for a session it does not own (host-routes.ts). */
export const NOT_OWN_SESSION = 'not_own_session'

/**
 * May a host's answer to a command for one session (send, interrupt, call; never a start) mean the
 * host holds none of that session? It says so (NOT_OWN_SESSION), or its session routes are not up
 * (HOST_SESSIONS_OFF). Never a refusal: the caller asks again (host-judged-send.ts
 * confirmHostDisowns), and that ask decides. NOT_OWN_SESSION is a no; HOST_SESSIONS_OFF is a no only
 * from a host with no session side at all (a daemon rolled back to a plain one, 2026-11-30): a
 * one-service host answers it for a few seconds of every start and stop while its runtime still runs
 * the CLIs it judges (host-sessions-off.ts). Every leader-side check of such an answer asks this or
 * hostSessionsOff (tests/core/session-channel/host-holds-none-ratchet.test.ts).
 */
export function hostHoldsNone(error: unknown): boolean {
  return error === NOT_OWN_SESSION || error === HOST_SESSIONS_OFF
}

/** Is it the "session routes not up" answer (hostHoldsNone's second code), which only a second look reads as none? */
export function hostSessionsOff(error: unknown): boolean {
  return error === HOST_SESSIONS_OFF
}

/** A call on a session the host refused (leader-side.ts callHost): its words stay `<member> on <host>: <error>`. */
export class HostCallError extends Error {
  constructor(readonly member: string, readonly host: string, readonly error: string) {
    super(`${member} on ${host}: ${error}`)
    this.name = 'HostCallError'
  }
}

/** hostHoldsNone, read from a call's throw (a HostCallError, or its words passed on as a plain Error). */
export function hostHoldsNoneErr(err: unknown): boolean {
  if (err instanceof HostCallError) return hostHoldsNone(err.error)
  const m = err instanceof Error ? err.message : ''
  return m.endsWith(`: ${NOT_OWN_SESSION}`) || m.endsWith(`: ${HOST_SESSIONS_OFF}`)
}

/**
 * Leader data a host needs to assemble one start, computed on the leader by today's code (its
 * session port). The host's port answers from it first for the start it came with
 * (host-port.ts), then from its own copies.
 */
export interface StartBundle {
  /** The task row as the leader holds it (a task the host's copy may not hold yet). */
  task?: Task
  /** The task's project metadata (getProjectMetadata), null for none. */
  projectMetadata?: Record<string, unknown> | null
  /** buildSessionContext's answer for this start. */
  sessionContext?: { systemPrompt: string }
  /** The resolved launch place; `cwd` also rides the start body. */
  place?: { cwd: string; host?: string }
  /** The session profile (persona, MCP mounts minus the secrets the host has itself). */
  profile?: SessionProfile
  /** The names of the Walnut tool lists this session may start with, the best first (tool-listing-key.ts): the hub's to give, never the host's. */
  toolLists?: string[]
  /** The leader already ran prepareStartHints on the message: the host adds none. */
  hintsApplied?: boolean
  /**
   * A start that copies a session: what the leader read of that session's task, when it read
   * `shared` (the tasks and the areas are the leader's stores). The host takes it only where its
   * own copy of that task cannot say (a copy follows a task's creation by seconds); a host that
   * reads `scoped` itself still refuses. Left out, the host goes by its own copies alone.
   */
  sourceScope?: 'shared'
}

/**
 * The start body: the SESSION_START payload with its leader-only file replaced by its text, the
 * bundle, and the bus source the leader's start carried (`busSource`: it decides how the first
 * message is framed, sessions/send-frame.ts; not a task's sync source, which its bundle's task keeps).
 */
export type StartBody = Omit<SessionStartEvent, 'largePromptFile'> & {
  largePrompt?: string
  /** Where the leader spilled `largePrompt`: the path its `message` names, which the host points at its own file instead. */
  largePromptPath?: string
  startBundle?: StartBundle
  busSource?: string
  /**
   * The leader's hand of an unseeded start (handed-sessions.ts): the host echoes it on that start's
   * born row (`row` {born, hand}). A host older than this ignores it, and its born row then waits
   * for the start's answer.
   */
  startHand?: string
  /**
   * The leader's rows of the task (start-task-rows.ts), projected as the sessions copy sends them: the
   * host takes them before it judges the start or resume. A host older than this ignores them.
   */
  taskRows?: SessionRecord[]
  /** The leader's clock when it read `taskRows`: a copy round the host took after it is newer. */
  taskRowsAt?: number
} & Partial<ResumeFields>

/**
 * A start that resumes a session the leader ran until now and that no CLI runs anywhere (its
 * leader's providers/host-resume.ts): the host checks that no CLI of it runs here, makes its row
 * its own (session-db.ts claimStartingRow, from `resumeRow` when its copy has none yet), queues
 * `queued` as a send would and drains them, which resumes the same CLI session id (`--resume`).
 * Only to a host that names SESSION_RESUME_CAP (switch.ts): an older one would start a new session.
 */
export interface ResumeFields {
  resumeSessionId: string
  /** The leader's row of it, as the leader holds it now. */
  resumeRow: SessionRecord
  queued: QueuedLine[]
}

/** What a hand id looks like: the host echoes nothing else. */
export const HAND_ID = /^[0-9a-f]{18}$/

export type StartAnswer = { ok: true; sessionId: string; title: string } | { ok: false; error: string; why?: string }

/**
 * One queued line a send hands to the host (the leader's queue row, its hints already in the text):
 * the host queues it under the same id (a repeat of the same id is queued once) and drains it.
 */
export interface QueuedLine {
  id?: string; message: string; userUuid?: string; lineUuid?: string; closesPrompt?: true; sentBy?: 'person' | 'agent'
  /**
   * The stand-in that sent the row (QueuedMessage.standIn), so a hold the other side releases goes out
   * as that stand-in's own send. A host or leader too old to know it drops it: the row is then
   * released as a task's, as before.
   */
  standIn?: string
  /** What the row was sent as (QueuedMessage.sentAs), for the same release. */
  sentAs?: { source: string; endsWait?: true }
  /** A person's row as he sent it (QueuedMessage.asSent): a Stop on the host hands back these words. */
  asSent?: string
  /** The row's place in its line (QueuedMessage.lineAt): a resend on the host keeps the line's order. */
  lineAt?: number
  /**
   * A row the leader held (a message lined up for after the running turn, one held for a cold
   * session's next wake): the host keeps it held under the same reason and releases it itself
   * (its queue-after-turn, cold hold and a person's Stop). Only those reasons cross (HANDED_HOLD_REASONS).
   */
  held?: { reason: string; coldSend?: { source: string; endsWait?: true } }
  /**
   * The leader's quiet turn of held notes rides this line, the only one of its send (only to a host
   * that names SESSION_QUIET_NOTES_CAP; sessions/host-quiet-notes.ts). The host carries it in a quiet
   * turn of its own when it can, and its send answer says so (`quiet: true`); else `quiet: false`.
   */
  quiet?: 'held-notes'
}
/**
 * `queued`: the lines the leader had queued for this session, which go to the host's queue. A send
 * without it (one made on the host itself) queues its `message`. `holdOnly`: the lines are held
 * rows only, handed over with their hold; the host queues them and starts no delivery.
 */
export type SendBody = SessionSendEvent & { busSource?: string; queued?: QueuedLine[]; holdOnly?: true; /** The leader's rows of the task after a switch or a move (start-task-rows.ts withSwitchedRows). */ taskRows?: SessionRecord[]; taskRowsAt?: number }
export type InterruptBody = SessionInterruptEvent & { busSource?: string }

export interface CallBody {
  sid: string
  target: HostCallTarget
  member: string
  args?: unknown[]
  /** A `history` read only: its id (for a cancel), the version of its answer the leader holds, and what it takes (sessions/host-history-answer.ts). */
  read?: HistoryReadTag
  /** The positions of `args` the caller left undefined (host-calls.ts callArgsOut). */
  unset?: number[]
}

export type CallAnswer = { ok: true; value: unknown } | { ok: false; error: string }

/** Sessions of this host the leader deleted: the host drops its rows of them (leader-drops.ts). */
export interface DropBody { sids: string[] }

/**
 * What the leader reads of a running session at once (the proxy's sync getters), mirrored by the
 * host's `live` records: the newest one stands for every earlier one. A field the host cannot read
 * is absent.
 */
export interface LiveState {
  turnGen?: number
  processStatus?: string
  inTurn?: boolean | null
  turnRunning?: boolean
  turnStartedAt?: number
  pendingPermission?: boolean
  pendingPermissionRequests?: unknown[]
  mode?: string
  cliSlashCommands?: unknown
  appliedSettings?: unknown
  controlChannelState?: string
  backgroundTasks?: unknown
  outliving?: unknown[]
  /** False while the host's runner cannot see what outlives the turn (seesOutlivingWorkOf): `outliving` is no answer then. */
  outlivingKnown?: boolean
  cronArmed?: boolean
  teamActive?: boolean
  timestamps?: { lastClaudeOutputAt: number; lastMessageDeliveryAt: number }
  promptCache?: unknown
  controlRequestsPending?: number
  deliveryWait?: { reason: string; retryAt?: string } | null
  lastResultOrigin?: string
  teardownReason?: string
  consumedOffset?: number
  /** Why the host's own retriers continue this turn, and where they stopped (turn-run.ts TurnWait; turn-run-host.ts). */
  turnWaits?: Array<{ reason: string } & Record<string, unknown>>
  turnStops?: Array<{ reason: string } & Record<string, unknown>>
  acp?: { activity?: string; workerLive?: boolean; engineId?: string; sessionControls?: unknown; modelCatalog?: unknown }
  /** The host holds no live session for it now (it ended, or left the runner): nothing runs. */
  gone?: true
  /** Set on the leader, never sent: the host's link is gone past a bound, so what runs there is not known. */
  unknown?: true
}
