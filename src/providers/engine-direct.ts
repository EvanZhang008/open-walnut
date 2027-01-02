/**
 * A session of an engine other than Claude Code (every engine of the registry whose worker acp-daemon.ts
 * runs), reached on its own machine while its server is away: what the cloud companion's direct commands
 * (`status`, `send`, `bridgeResume`, `markers.find`, `leader.control`) and the leader's deliveries
 * (`leader.deliver`) do for it. The bridge hello says a process manager has this (ENGINE_DIRECT_CAPABILITY);
 * the companion asks for that word, never for the engine's name, and leaves the session to the server without it.
 *
 * The callers name the session by its record id; the server's copy on this host (offline-host-core.ts engineOf)
 * says which worker that is. Nothing here knows one engine from another: what a worker can do is asked of it.
 *
 * Once, on every road: a message goes to the worker under the command id the server itself gives it
 * (acp-session.ts sendAccepted, steer). The worker answers a second copy of a command from its journal, across
 * its own restarts, and a message its journal shows is never handed to it again under the other name. The
 * journal is also what the server reads when it is back, so the turn shows there as one it asked for itself.
 */
import { ACP_STEER_PREFIX, ACP_PROMPT_PREFIX } from './marker-find-core.js'
import { startedAfterStop, startedAgo } from './daemon-session-stop.js'
import { cliStartMs, hostBootTimeSec } from './daemon-leftover-group.js'
import type { StopMark } from './host-resume-core.js'
import type { TurnNow } from './session-act-core.js'
import type { FollowerLiveSession } from './follower-entry-core.js'
import type { PendingPermissionSnapshot, WorkerError, WorkerStateSnapshot } from './acp-worker/protocol.js'
import { permissionOptionFor } from './acp-permission-option.js'

export { ENGINE_DIRECT_CAPABILITY } from './engine-direct-capability.js'

/** One engine session of this host: the Walnut it belongs to and the worker that runs it. */
export interface EngineRow { home: string; sid: string; runtimeId: string }

type OpAnswer = { ok: true; result: unknown } | { ok: false; error: string; errorKind?: string }

/**
 * Who a message waits for that was certainly not written:
 *   passes    nobody: what kept it out ends by itself, and the same request here goes in then
 *   primary   the session's server: it alone can start the session or put it right, so the message is its to
 *             deliver as soon as it leads again (core/send-queue-sweep.ts gives it back to it)
 *   final     it never runs, whoever delivers it
 */
export type RefusalWaits = 'passes' | 'primary' | 'final'

/** How a start of an engine's worker can end with none (acp-daemon.ts acpStart, daemon-acp-sessions.ts startAgain). */
export type EngineStartRefusal =
  | WorkerError['kind']
  | 'worker_adopting' | 'worker_stopping' | 'budget_checking' | 'demo_stopping'
  | 'home_handed_over' | 'provider_missing' | 'acp_unsupported' | 'start_failed'
  | 'no_start_kept' | 'mode_changed' | 'setting_refused' | 'folder_gone'

/** Every reason this process manager gives for a message it did not write. */
export type EngineRefusal = EngineStartRefusal | 'session_stopped' | 'session_dead' | 'budget_paused'

/**
 * The one table of them: a new reason does not compile until it says who the message waits for. None of these is
 * said after the message went to a worker (deliverNow: the ones of an op are refused before the engine has a word).
 */
export const REFUSAL_WAITS: Readonly<Record<EngineRefusal, RefusalWaits>> = {
  // A turn, a budget, a worker on its way in or out, a process manager on its way out.
  turn_active: 'passes', no_turn: 'passes', steer_race: 'passes', steer_unsupported: 'passes',
  budget_paused: 'passes', budget_checking: 'passes', demo_stopping: 'passes',
  worker_adopting: 'passes', worker_stopping: 'passes',
  // Gone since it was looked at: the next try starts it.
  session_dead: 'passes', no_worker: 'passes',
  // What a start needs and only the server has: the environment, the mode, a folder, another conversation.
  no_start_kept: 'primary', mode_changed: 'primary', setting_refused: 'primary', folder_gone: 'primary', home_handed_over: 'primary',
  load_failed: 'primary', no_session: 'primary',
  // The engine did not start here.
  start_failed: 'primary', adapter_spawn_failed: 'primary', provider_missing: 'primary', provider_incompatible: 'primary', acp_unsupported: 'primary',
  auth_required: 'primary', protocol: 'primary', usage_limit: 'primary', rate_limited: 'primary', overloaded: 'primary', server_error: 'primary',
  connection: 'primary', context_window: 'primary', app_server_exited: 'primary', turn_stalled: 'primary', internal: 'primary',
  // A stop came after it.
  session_stopped: 'final',
}

/** The refusals of an op that leave the session's journal and its engine without the message. */
const OP_NOT_GIVEN = ['budget_paused', 'budget_checking', 'worker_adopting', 'worker_stopping', 'no_session', 'steer_unsupported'] as const satisfies readonly EngineRefusal[]

export interface EngineDirectDeps {
  /** The engine session `sid` names in a Walnut's copy here, or null (a Claude session, or none). */
  engineOf: (sid: string) => EngineRow | null
  /** One op of a live worker, behind the session's budget (daemon-acp-sessions.ts runOp). */
  runOp: (cmd: Record<string, unknown>, op: string) => Promise<OpAnswer>
  /** A stopped session's worker, started again as its server last started it. */
  startAgain: (runtimeId: string, sid: string) => Promise<{ ok: true } | { ok: false; error: string; errorKind: EngineStartRefusal }>
  stopWorker: (runtimeId: string) => Promise<void>
  /** What this process manager still holds of a worker (its process group's id), or null. */
  heldBy: (runtimeId: string) => { pid: number | null } | null
  /** The OS start time of the worker that runs now, once read. */
  startOf: (runtimeId: string) => string | null
  bootId: () => string | undefined
  /** The last stop of each session here and what it found (host-resume-core.ts), by its record id. */
  marks: { noteStop: (sid: string, mark: StopMark) => void; stopOf: (sid: string) => StopMark | null }
  turnOf: (runtimeId: string) => { active: boolean; control: boolean; ended: number; leftRunning: boolean; asks?: string; lastEnd?: { isError: boolean; aborted: boolean } } | null
  /** The worker's journal; `known`: it ran on this host, and is not one still being taken over after a restart here. */
  journalOf: (runtimeId: string) => { path: string; known: boolean }
  /** Which of `ids` the worker's journal shows as taken. */
  taken: (runtimeId: string, ids: string[]) => Promise<{ found: string[]; complete: boolean; size: number; scanned: number }>
  /** One start, delivery or stop of a worker at a time: the gate a server's own start of it takes. */
  gate: <T>(runtimeId: string, run: () => Promise<T>) => Promise<T>
  /** The last stop asked for here that the server has not taken yet (offline-host-core.ts pendingStopOf). */
  lastStop: (row: EngineRow) => string | undefined
  sleep: (ms: number) => Promise<void>
  now: () => number
  log: (level: 'info' | 'warn', msg: string, fields?: Record<string, unknown>) => void
}

/** `written`: it may be in the engine (daemon-core.ts SendResult); without it nothing is. `pid`: the worker's, when this delivery started it. */
export type EngineDelivery =
  | { ok: true; duplicate?: true; steered?: true; pid?: number }
  | { ok: false; reason: EngineRefusal; error: string; written?: undefined }
  | { ok: false; reason: string; error: string; written: 'line' }

/** `stop`: the stops of its worker when it came. `gone`: its prompt went to the worker. */
interface OnItsWay { runtimeId: string; stop: number; gone: boolean; answer: Promise<EngineDelivery> }

export type EngineAnswer = { ok: true; fields: Record<string, unknown> } | { ok: false; error: string; errorKind: string }

/** Why a mode of an engine session is not changed here. */
export const ENGINE_MODE_WAITS = 'what a permission mode means to this engine is kept on your Mac, so its mode changes once your Mac is back'

/** The turn runs and its engine takes no words into it: the sender keeps the message and sends it again. */
export const TURN_RUNS = 'turn_active' satisfies EngineRefusal

/** A request the engine waits on, in the shape of a Claude session's `pendingCtrl`, with the options its answer can name. */
function promptOf(p: PendingPermissionSnapshot): Record<string, unknown> {
  const call = (p.toolCall ?? {}) as { title?: unknown; kind?: unknown; rawInput?: unknown }
  const toolName = typeof call.title === 'string' ? call.title : typeof call.kind === 'string' ? call.kind : 'tool'
  const input = call.rawInput && typeof call.rawInput === 'object' && !Array.isArray(call.rawInput) ? { input: call.rawInput } : {}
  return { reqId: p.providerRequestId, toolName, receivedAt: p.receivedAt, request: { subtype: 'can_use_tool', tool_name: toolName, ...input, acpOptions: p.options } }
}

export function createEngineDirect(deps: EngineDirectDeps) {
  const STOP_WAIT_MS = 12_000
  const KEPT = 200
  /** A message on its way to its worker: the same one asked for again meanwhile waits for that. */
  const inFlight = new Map<string, OnItsWay>()
  /** Stops of a worker: a delivery that waited behind one does not start it again. */
  const stops = new Map<string, number>()
  /** How each prompt answered here was answered, for a second press whose first answer was lost. */
  const answers = new Map<string, boolean>()

  async function stateOf(runtimeId: string): Promise<WorkerStateSnapshot | null> {
    const r = await deps.runOp({ sid: runtimeId }, 'getState')
    return r.ok ? r.result as WorkerStateSnapshot : null
  }

  /** What `status` says of it, in the fields a Claude session's has. */
  async function status(row: EngineRow): Promise<Record<string, unknown>> {
    const alive = deps.turnOf(row.runtimeId) !== null
    const prompt = alive ? (await stateOf(row.runtimeId))?.pendingPermissions[0] : undefined
    return {
      exists: true, alive, pid: deps.heldBy(row.runtimeId)?.pid ?? null, state: alive ? 'running' : 'dead',
      // The journal has the message's own record: no marker is written beside it.
      sendMarkers: true, engineDirect: true,
      pendingCtrl: prompt ? promptOf(prompt) : null,
    }
  }

  /**
   * `start`: a stopped session is started again with it. `stopFence`: the last stop its sender knew of (null:
   * none), as for a Claude session (daemon-cron-runtime.ts deliveryAllowed): it does not run past a later one.
   * Absent: decided now, after every stop made here.
   */
  function deliver(row: EngineRow, text: string, messageId: string, o: { start: boolean; stopFence?: string | null }): Promise<EngineDelivery> {
    const key = `${row.runtimeId}\n${messageId}`
    const running = inFlight.get(key)
    if (running) return running.answer.then((r) => (r.ok ? { ...r, duplicate: true as const } : r))
    const way = { runtimeId: row.runtimeId, stop: stops.get(row.runtimeId) ?? 0, gone: false }
    const answer = deps.gate(row.runtimeId, () => deliverNow(row, text, messageId, o, way))
      .finally(() => { inFlight.delete(key) })
    inFlight.set(key, Object.assign(way, { answer }))
    return answer
  }

  /** A message on its way here may still start a turn: no stop came after it, or the worker has its prompt already. */
  const turnComes = (runtimeId: string): boolean =>
    [...inFlight.values()].some((w) => w.runtimeId === runtimeId && (w.gone || (stops.get(runtimeId) ?? 0) === w.stop))

  async function deliverNow(row: EngineRow, text: string, messageId: string, o: { start: boolean; stopFence?: string | null }, way: Omit<OnItsWay, 'answer'>): Promise<EngineDelivery> {
    const had = async () => (await deps.taken(row.runtimeId, [messageId])).found.includes(messageId)
    if (await had()) {
      deps.log('info', 'engine direct: the session has this message already; not given again', { sid: row.sid, messageId })
      return { ok: true, duplicate: true }
    }
    const last = o.stopFence === undefined ? undefined : deps.lastStop(row)
    const stopped = () => (stops.get(row.runtimeId) ?? 0) !== way.stop
    const stoppedAnswer: EngineDelivery = { ok: false, reason: 'session_stopped', error: 'the session was stopped after this message' }
    if (stopped() || (last && last !== o.stopFence)) return stoppedAnswer
    let started = false
    // Twice at most: a worker found gone at the prompt is started again once.
    for (let tries = 0; ; tries++) {
      if (!deps.turnOf(row.runtimeId)) {
        if (!o.start || tries > 1) return { ok: false, reason: 'session_dead', error: 'the session is not running on this machine' }
        const up = await deps.startAgain(row.runtimeId, row.sid)
        if (!up.ok) return { ok: false, reason: up.errorKind, error: up.error }
        started = true
      }
      const state = await stateOf(row.runtimeId)
      // Stopped while its worker started: it starts no turn.
      if (stopped()) return stoppedAnswer
      const say = { sid: row.runtimeId, budgetSid: row.sid, walnutMessageId: messageId, text }
      let r: OpAnswer
      let steered = false
      way.gone = true
      if (state?.turnActive) {
        // Into the running turn only when the engine never makes a turn of its own of it, as the server asks for it.
        if (!state.capabilities.steering || !state.capabilities.steeringInjectOnly) return turnRuns()
        steered = true
        r = await deps.runOp({ ...say, commandId: ACP_STEER_PREFIX + messageId }, 'steer')
      } else if (state?.controlActive) return turnRuns()
      else r = await deps.runOp({ ...say, commandId: ACP_PROMPT_PREFIX + messageId }, 'prompt')
      if (r.ok) {
        // Taken only after the stop ended what ran: its turn ends too.
        if (stopped() && !steered) await deps.runOp({ sid: row.runtimeId, commandId: `qx-${messageId}` }, 'cancel')
        deps.log('info', 'engine direct: message delivered', { sid: row.sid, runtimeId: row.runtimeId, messageId, steered, started })
        const pid = deps.heldBy(row.runtimeId)?.pid
        return { ok: true, ...(steered ? { steered } : {}), ...(started && pid ? { pid } : {}) }
      }
      // The stop ended the worker under it: not given to a new one. Its journal says whether the old one read it.
      if (stopped()) return await had() ? { ok: true } : stoppedAnswer
      if (r.errorKind === 'no_worker') { way.gone = false; continue }
      // The turn ended under a steer, or began under a prompt: nothing of it went in.
      if (r.errorKind === TURN_RUNS || r.errorKind === 'steer_race' || r.errorKind === 'no_turn' || (steered && r.errorKind === 'protocol')) return turnRuns()
      const refused = OP_NOT_GIVEN.find((kind) => kind === r.errorKind)
      if (refused) return { ok: false, reason: refused, error: r.error }
      // No answer, or the engine failed at it: its journal says whether the engine was given it.
      if (await had()) return { ok: true }
      return { ok: false, reason: r.errorKind ?? 'failed', error: r.error, written: 'line' }
    }
  }

  const turnRuns = (): EngineDelivery => ({ ok: false, reason: TURN_RUNS, error: 'a turn is running, and this engine takes no words into it' })

  /** The turn of a worker that runs, or null: `lastResultAt` changes when one ends. */
  function turnNow(row: EngineRow): TurnNow | null {
    const t = deps.turnOf(row.runtimeId)
    return t ? { active: t.active || t.control, lineWaits: false, leftRunning: t.leftRunning, lastResultAt: t.ended } : null
  }

  /**
   * What it does now, as a Claude session's registry entry says it (follower-entry-core.ts sessions). Undefined: not
   * known, as it never ran here or its worker is still being taken over after a restart of this process manager.
   */
  function live(row: EngineRow): FollowerLiveSession | undefined {
    const turn = turnNow(row), said = deps.turnOf(row.runtimeId), journal = deps.journalOf(row.runtimeId)
    if (!turn && !journal.known) return undefined
    return {
      worker: true, state: turn ? 'running' : 'dead', jsonlPath: journal.path,
      foldState: { turnActive: turn?.active === true, lastResult: said?.lastEnd ?? null },
      pendingCtrl: said?.asks ? { reqId: said.asks, request: { subtype: 'can_use_tool' } } : null,
    }
  }

  /**
   * What an interrupt goes by (session-act-core.ts): the turn that runs, or one on its way. A worker can take many
   * seconds to start, and until it is up no turn shows: an interrupt that read only the turn found nothing to end.
   */
  function turnToEnd(row: EngineRow): TurnNow | null {
    const now = turnNow(row)
    if (!turnComes(row.runtimeId)) return now
    return { active: false, leftRunning: false, lastResultAt: null, ...now, lineWaits: true }
  }

  /** End the running turn: the engine's own way when it has one, else its process group (acp-daemon.ts acpAbortTurn). */
  async function interrupt(row: EngineRow): Promise<{ wrote: 'ok' | 'dead'; response: Record<string, unknown> | null }> {
    // A message on its way to a worker that starts is stopped with it: no turn of it runs after this.
    supersede(row)
    const r = await deps.runOp({ sid: row.runtimeId, commandId: `qx-${deps.now().toString(36)}` }, 'cancel')
    if (!r.ok && r.errorKind === 'no_worker') return { wrote: 'dead', response: null }
    // Not answered, and nothing runs or is on its way: nothing is left for it to end.
    if (!r.ok && !turnNow(row)?.active && !turnComes(row.runtimeId)) return { wrote: 'dead', response: null }
    return { wrote: 'ok', response: r.ok ? { subtype: 'success', response: {} } : null }
  }

  /**
   * The session's own stop: answered once nothing of the worker runs. By its id (`stopRequestId`) it ends what
   * ran when it was asked, once, as a Claude session's does (daemon-session-stop.ts cmdStop): asked again by the
   * server that was away, a worker started since is left alone, and nothing about it changes.
   */
  function stop(row: EngineRow, stopRequestId: string): Promise<EngineAnswer> {
    const mark = deps.marks.stopOf(row.sid)
    if (mark?.id === stopRequestId) return deps.gate(row.runtimeId, async () => await sinceThatStop(row, mark) ?? await endWorker(row))
    supersede(row)
    return deps.gate(row.runtimeId, async () => {
      const held = deps.heldBy(row.runtimeId)
      // One still being taken over has no pid to know it by: not noted, so this stop asked again ends it.
      if (!held || held.pid !== null) {
        const bootId = deps.bootId()
        deps.marks.noteStop(row.sid, { id: stopRequestId, at: deps.now(), found: held?.pid ? { pid: held.pid, startTime: deps.startOf(row.runtimeId), ...(bootId ? { bootId } : {}) } : null })
      }
      return endWorker(row)
    })
  }

  /** A delivery that waited behind this stop, or is on its way, starts nothing. */
  function supersede(row: EngineRow): void {
    stops.set(row.runtimeId, (stops.get(row.runtimeId) ?? 0) + 1)
  }

  /** The answer of a stop carried out here before, or null when what runs was there then (its first try failed). */
  async function sinceThatStop(row: EngineRow, mark: StopMark): Promise<EngineAnswer | null> {
    const held = deps.heldBy(row.runtimeId)
    if (!held) return { ok: true, fields: { stopped: true, noop: true, reason: 'stop_already_done', running: false } }
    if (held.pid === null) return { ok: false, errorKind: 'not_confirmed', error: 'stop: the engine is still being taken over' }
    if (!startedAfterStop(mark, { pid: held.pid, startTime: deps.startOf(row.runtimeId), bootId: deps.bootId(), startedAt: null, exact: false })) {
      supersede(row)
      return null
    }
    deps.log('info', 'engine direct: this stop was carried out here before; what was started since is left alone', { sid: row.sid, runtimeId: row.runtimeId, stopRequestId: mark.id, pid: held.pid })
    return { ok: true, fields: { stopped: true, noop: true, reason: 'stop_already_done', running: true, ...startedAgo(cliStartMs(undefined, deps.startOf(row.runtimeId), await hostBootTimeSec())) } }
  }

  /** The gate held. */
  async function endWorker(row: EngineRow): Promise<EngineAnswer> {
    if (!deps.heldBy(row.runtimeId)) return { ok: true, fields: { stopped: true, noop: true, reason: 'not_running' } }
    try { await deps.stopWorker(row.runtimeId) } catch (err) {
      return { ok: false, errorKind: 'not_confirmed', error: `stop: ${(err as Error).message}` }
    }
    const until = deps.now() + STOP_WAIT_MS
    while (deps.heldBy(row.runtimeId)) {
      if (deps.now() >= until) return { ok: false, errorKind: 'not_confirmed', error: 'stop: the engine has not ended yet' }
      await deps.sleep(50)
    }
    deps.log('info', 'engine direct: session stopped', { sid: row.sid, runtimeId: row.runtimeId })
    return { ok: true, fields: { stopped: true } }
  }

  /** The answer to a permission request the engine waits on: the option named, else its own allow or reject. */
  async function answer(row: EngineRow, raw: { requestId?: unknown; allow?: unknown; optionId?: unknown }): Promise<{ ok: true; allow: boolean } | { ok: false; error: string; errorKind: string }> {
    if (typeof raw.requestId !== 'string' || !raw.requestId || typeof raw.allow !== 'boolean') {
      return { ok: false, errorKind: 'bad_request', error: 'requestId (string) and allow (boolean) are required' }
    }
    const key = `${row.runtimeId}\n${raw.requestId}`
    const pending = (await stateOf(row.runtimeId))?.pendingPermissions.find((p) => p.providerRequestId === raw.requestId)
    const before = answers.get(key)
    if (!pending) return before === undefined ? { ok: false, errorKind: 'not_found', error: 'Permission request not found or already resolved' } : { ok: true, allow: before }
    const options = (Array.isArray(pending.options) ? pending.options : []) as Array<{ optionId?: string; kind?: string }>
    const named = typeof raw.optionId === 'string' ? options.find((o) => o.optionId === raw.optionId) : undefined
    if (typeof raw.optionId === 'string' && !named) return { ok: false, errorKind: 'bad_request', error: `This request does not offer option ${raw.optionId}` }
    // With no option that rejects, a no is the request cancelled.
    const optionId = named?.optionId ?? permissionOptionFor(options, raw.allow)
    if (raw.allow && !optionId) return { ok: false, errorKind: 'bad_request', error: 'This request offers no option that allows it once' }
    const r = await deps.runOp({ sid: row.runtimeId, commandId: `qp-${raw.requestId}`, providerRequestId: raw.requestId, optionId }, 'permissionResponse')
    if (!r.ok) return { ok: false, errorKind: 'not_live', error: 'the session could not be reached' }
    if ((r.result as { answered?: unknown } | undefined)?.answered === false) return { ok: false, errorKind: 'not_found', error: 'Permission request not found or already resolved' }
    answers.set(key, raw.allow)
    while (answers.size > KEPT) answers.delete(answers.keys().next().value as string)
    deps.log('info', 'engine direct: permission answered', { sid: row.sid, requestId: raw.requestId, allow: raw.allow })
    return { ok: true, allow: raw.allow }
  }

  return {
    engineOf: deps.engineOf, pidOf: (row: EngineRow) => deps.heldBy(row.runtimeId)?.pid ?? null, status, live, deliver, turnNow, turnToEnd, interrupt, stop, answer,
    taken: (row: EngineRow, ids: string[]) => deps.taken(row.runtimeId, ids),
  }
}

export type EngineDirect = ReturnType<typeof createEngineDirect>
