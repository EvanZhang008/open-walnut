/**
 * The leader's handle on a session its host runs and judges (docs/plan/one-service-every-host.md,
 * phase 2; the inventory of what the leader uses is design/C3b-live-surface.md of the task that
 * built it). It stands where a ClaudeCodeSession or an AcpSession stands for a session this server
 * runs, so a caller keeps its one lookup (SessionRunner.findSessionByClaudeId and the rest):
 *
 *   state    synchronous getters answer from the newest `live` record the host sent
 *            (session-channel/host-api.ts LiveState), never from a guess here
 *   commands every other member is a call to the host (POST /host-api/sessions/call): async ones
 *            answer what the host answered; sync ones (detach, kill ...) send the call and return
 *   writes   the snapshot and reconcile writers are no-ops: the host judges its own process
 *
 * One object per session id, for as long as this server runs: `live === observedLive` is a fence in
 * session-snapshot-apply.ts and session-reconcile.ts.
 */
import { log } from '../logging/index.js'
import { bus, EventNames } from '../core/event-bus.js'
import { lightSubagentRows } from '../core/subagents/registry.js'
import type { HostCallTarget } from '../core/session-channel/host-calls.js'
import type { LiveState } from '../core/session-channel/host-api.js'
import type { HostTurnState } from '../core/sessions/turn-run-host.js'
import { judgingHostOf } from '../core/sessions/judge-of.js'
import { isNotPendingRefusal } from '../core/session-channel/host-permission.js'
import { HostRequestNotSent } from '../core/session-channel/leader-links.js'

export interface HostCallBody { sid: string; target: HostCallTarget; member: string; args: unknown[] }
/** `timeoutMs`: how long the link waits for the answer (leader-side.ts callHost; its own default otherwise). */
export type CallHost = (host: string, body: HostCallBody, timeoutMs?: number) => Promise<unknown>

let caller: CallHost | null = null

/**
 * Members that carry their own time budget: the index of its `timeoutMs` in `args` (a runner
 * member's session id rides the body, never `args`) and the method's default when it is left out.
 * The link waits for that budget and BUDGET_SLACK_MS more whenever that is longer than callHost's
 * 60 s default, never shorter: 2026-12-08, the status question gave a host-run session 3 minutes
 * and the leader gave up on its answer after 60 s ("the host server did not answer within 60s"),
 * its answer lost while the host still waited for it. Ratchet:
 * tests/providers/remote-call-own-budget.test.ts names every allowlisted member with a time budget.
 */
export const OWN_BUDGET_ARG: Readonly<Record<string, { at: number; byDefault?: number }>> = {
  askSideQuestion: { at: 1, byDefault: 60_000 },
  requestTurnCompleteSelfReport: { at: 1 },
  getSettingsSnapshot: { at: 0, byDefault: 5_000 },
  applyModel: { at: 1, byDefault: 15_000 },
  applyEffort: { at: 1, byDefault: 15_000 },
  getContextUsage: { at: 0, byDefault: 45_000 },
  getUsage: { at: 0, byDefault: 45_000 },
  getBinaryVersion: { at: 0, byDefault: 45_000 },
  generateSessionTitle: { at: 1, byDefault: 20_000 },
  stopBackgroundTask: { at: 1, byDefault: 10_000 },
  rewindFiles: { at: 2, byDefault: 30_000 },
}
/** The hop to the host and back, on top of a member's own budget. */
export const BUDGET_SLACK_MS = 15_000
/** callHost's own wait (leader-side.ts) when none is given. */
export const LINK_DEFAULT_WAIT_MS = 60_000

/** How long the link waits for `member`'s answer when its own budget needs longer than callHost's default; else undefined (that default). */
export function linkWaitFor(member: string, args: readonly unknown[]): number | undefined {
  const own = OWN_BUDGET_ARG[member]
  if (!own) return undefined
  const given = args[own.at]
  const budget = typeof given === 'number' && Number.isFinite(given) && given > 0 ? given : own.byDefault
  if (budget === undefined) return undefined
  return budget + BUDGET_SLACK_MS > LINK_DEFAULT_WAIT_MS ? budget + BUDGET_SLACK_MS : undefined
}

export function setRemoteJudgedCaller(fn: CallHost | null): void {
  caller = fn
}

export class RemoteJudgedSession {
  /** Marks the object for callers that must tell it from a session this server runs. */
  readonly hostJudged = true as const
  private state: LiveState = {}
  private localTeardown: string | undefined

  constructor(private sid: string, readonly host: string, readonly kind: 'native' | 'acp', private taskIdOf: () => string | undefined = () => undefined) {}

  // ── identity ──
  get sessionId(): string { return this.sid }
  get claudeSessionId(): string { return this.sid }
  get taskId(): string | undefined { return this.taskIdOf() }

  /** The newest `live` state the host sent. */
  noteLive(state: LiveState): void { this.state = state ?? {} }
  /** The host's link is gone past its bound (or nothing was heard yet): what runs there is not known here. */
  get liveUnknown(): boolean { return this.state.unknown === true }
  get liveState(): Readonly<LiveState> { return this.state }
  /** The host renamed the session (a resume, a fork): the same object answers to the new id. */
  renameTo(sid: string): void { this.sid = sid }

  // ── mirrored state ──
  get mode(): string { return this.state.mode ?? 'default' }
  get controlChannelState(): 'live' | 'starting' | 'dead' { return (this.state.controlChannelState as 'live' | 'starting' | 'dead' | undefined) ?? 'dead' }
  get turnGen(): number { return this.state.turnGen ?? 0 }
  get processStatus(): string { return this.state.processStatus ?? 'stopped' }
  get hasPendingPermission(): boolean { return this.state.pendingPermission === true }
  get turnStartedAt(): number | undefined { return this.state.turnStartedAt }
  get consumedOffset(): number { return this.state.consumedOffset ?? 0 }
  get teardownReason(): string | undefined { return this.localTeardown ?? this.state.teardownReason }
  get lastResultOrigin(): string | undefined { return this.state.lastResultOrigin }
  get cliSlashCommands(): unknown { return this.state.cliSlashCommands ?? null }
  get cachedAppliedSettings(): unknown { return this.state.appliedSettings }
  get inTurn(): boolean { return this.state.inTurn === true }
  get turnRunning(): boolean { return this.state.turnRunning === true }
  get teamActive(): boolean { return this.state.teamActive === true }
  get cronArmed(): boolean { return this.state.cronArmed === true }
  /** The host's own runner judges its sessions' crons and was not restarted with this leader: never unknown here. */
  get cronUnknown(): boolean { return false }
  get outlivingWork(): string[] { return (this.state.outliving ?? []).map(String) }
  /** The host's runner sees what outlives the turn (absent from an older host: taken as known, as before). */
  get outlivingWorkKnown(): boolean { return this.state.outlivingKnown !== false }
  /** The runner's rule (claude-code-session.ts): a /loop alone is no work that outlives the turn. */
  get workOutlivesTurn(): boolean { return this.outlivingWork.some((s) => s !== 'loop') }
  get promptCache(): unknown { return this.state.promptCache }
  get controlRequestsPending(): number { return this.state.controlRequestsPending ?? 0 }
  get lastClaudeOutputAt(): number { return this.state.timestamps?.lastClaudeOutputAt ?? 0 }
  get lastMessageDeliveryAt(): number { return this.state.timestamps?.lastMessageDeliveryAt ?? 0 }
  get deliveryWait(): { reason: string; retryAt?: string } | null { return this.state.deliveryWait ?? null }
  /** No Stop is counted here: a line held for a session its host runs ends by the Stop in the record (retryHeldSend, the queue's stop fence). */
  get stopEpoch(): number { return 0 }
  /** A session its host holds has no pipe or process here. */
  get hasPipe(): boolean { return false }
  /** Whether its CLI ended is the host's to say: its own runner writes that turn end (claude-code-session.ts). */
  get processEnded(): boolean { return false }
  get active(): boolean { return this.state.processStatus === 'running' || this.state.processStatus === 'idle' }
  getPendingPermissionRequests(): unknown[] { return [...(this.state.pendingPermissionRequests ?? [])] }
  /** The host does not mirror its context windows (yet): what a session with no model facts shows. */
  contextWindowsForUi(): { modelMax: number | null; autoCompactAt: number | null; estimate?: boolean; source?: string } {
    return { modelMax: null, autoCompactAt: null }
  }
  /**
   * The Background panel of the session: its host's ledger (its CLI's agents and commands, from the
   * newest `live` state) with the Walnut subagents this leader runs for it (subagents/registry.ts:
   * a session's subagent_run runs on the leader), as a session here answers it. Null: neither has any.
   */
  backgroundTasksSnapshot(sid: string = this.sid): Record<string, unknown> | null {
    const host = this.state.backgroundTasks as Record<string, unknown> | null | undefined
    const light = lightSubagentRows(sid)
    if (!host && light.length === 0) return null
    return withLeaderSubagentRows(host ?? { sessionId: sid, inFlight: 0, tasks: [], phases: [], agents: [] }, sid)
  }
  /** The panel's update, said here: the rows of this leader's subagents are only here (not on the host). */
  emitBackgroundTasks(): void {
    const payload = this.backgroundTasksSnapshot()
    if (payload) bus.emit(EventNames.SESSION_BACKGROUND_TASKS, payload as never, ['main-ai', 'web-ui'], { source: 'light-subagents' })
  }
  hasActiveBackgroundWork(): boolean { return (this.state.outliving ?? []).includes('background') }
  /**
   * Its host's ledger says the CLI's turn is over while background work runs on
   * (ClaudeCodeSession.onlyBackgroundRuns). Never from a ledger the link no longer vouches for.
   */
  onlyBackgroundRuns(): boolean {
    if (this.liveUnknown) return false
    const bg = this.state.backgroundTasks as { foregroundActive?: unknown; inFlight?: unknown } | null | undefined
    return bg?.foregroundActive === false && ((typeof bg.inFlight === 'number' && bg.inFlight > 0) || this.hasActiveBackgroundWork())
  }
  hasPendingBackgroundTasks(): boolean { return false }
  /** A callback cannot cross to the host: callers on the leader use bashCallMatchingOp. */
  bashCallMatching(): string | undefined { return undefined }

  // ACP state
  get activity(): string | undefined { return this.state.acp?.activity }
  get workerLive(): boolean { return this.state.acp?.workerLive === true }
  get engineId(): string | undefined { return this.state.acp?.engineId }
  // Never undefined: a caller reads them as an ACP session's own (arrays, a catalog), and a session its
  // host has not reported yet (just handed over) reads empty until it does (noteLiveState says when).
  get sessionControls(): unknown[] { return Array.isArray(this.state.acp?.sessionControls) ? this.state.acp!.sessionControls as unknown[] : [] }
  get modelCatalog(): { availableModels: unknown[]; currentModelId?: string } {
    const c = this.state.acp?.modelCatalog as { availableModels?: unknown } | undefined
    return c && Array.isArray(c.availableModels) ? c as { availableModels: unknown[]; currentModelId?: string } : { availableModels: [] }
  }
  /** Has its host reported this ACP session's controls yet (a read right after a hand-over waits for it)? */
  get controlsReported(): boolean { return Array.isArray(this.state.acp?.sessionControls) }

  // ── snapshot and reconcile writers: the host judges its own process ──
  setProcessStatusFromReconciler(): void {}
  setForegroundFromSnapshot(): void {}
  resetConsumedOffsetFromSnapshot(): void {}
  setCronArmedFromSnapshot(): void {}
  /** The palette's backfill (slash-commands.ts): the host's own runner keeps the CLI's list; this one reads it from `live`. */
  seedCliSlashCommands(): void {}
  /**
   * The reply-language check sent a reply back (sessions/reply-sent-back.ts): the turn window it
   * trims (ClaudeCodeSession._turnTexts) is kept by the host's own runner, so nothing here holds it.
   */
  dropSentBack(): void {}
  /**
   * The runner's turn-end write, handed to that turn's status commit (ClaudeCodeSession
   * noteTurnVerdictWrite): the host's own runner writes and commits the status of a session it
   * runs, so no status commit here waits for it.
   */
  noteTurnVerdictWrite(): void {}
  /** This session's status commits before a turn's end (ClaudeCodeSession statusCommitsBefore): none here, the host commits them. */
  statusCommitsBefore(): Promise<void> | undefined { return undefined }
  /** The stale-build sweep (core/sessions/stale-build-sweep.ts): the host's own runner sweeps the processes it runs. */
  async restartStaleWalnutServer(): Promise<boolean> { return false }
  /** A dead snapshot's hand-back wait (start-recovery.ts): the host judges its own process's unread first line. */
  hasUnreadFirstLine(): boolean { return false }
  /** The host's own session holds the start's first message, and its host's stop keeps it there. */
  keepUnreadStartLine(): Promise<void> { return Promise.resolve() }
  /** The host's own session holds its process, and its row says which. */
  runsAs(_pid: number): void {}
  /** Not known here: the host that runs the process answers for its launch prompt (sessions/running-prompt.ts). */
  launchPrompt(): string | undefined { return undefined }

  // ── forwarded, answered by the host ──
  private target(): HostCallTarget { return this.kind === 'acp' ? 'acp' : 'session' }

  /** One call to the host; the value it answered. */
  call(member: string, args: unknown[] = [], target: HostCallTarget = this.target(), timeoutMs: number | undefined = linkWaitFor(member, args)): Promise<unknown> {
    // No link at all: the call never left this server (HostRequestNotSent), as for a link that is down.
    if (!caller) return Promise.reject(new HostRequestNotSent(this.host, new Error(`session ${this.sid} runs on ${this.host}, and this server has no link to it`)))
    // Encoded for the wire where it is sent (leader-side.ts callHost: host-calls.ts callArgsOut).
    return timeoutMs === undefined ? caller(this.host, { sid: this.sid, target, member, args }) : caller(this.host, { sid: this.sid, target, member, args }, timeoutMs)
  }

  /** A call whose answer nobody waits for: a failure is logged, never thrown. */
  private send(member: string, args: unknown[] = [], target: HostCallTarget = this.target()): void {
    this.call(member, args, target).catch((err: unknown) => {
      log.session.warn('host-run session: a call to its host failed', { sessionId: this.sid, host: this.host, member, error: err instanceof Error ? err.message : String(err) })
    })
  }

  /** An ACP session has no such member on its host: its catalog is the mirrored one (R2-L3). */
  getModelCatalog(...a: unknown[]) { return this.kind === 'acp' ? Promise.resolve(this.state.acp?.modelCatalog ?? null) : this.call('getModelCatalog', a, 'session') }
  getSettingsSnapshot(...a: unknown[]) { return this.call('getSettingsSnapshot', a, 'session') }
  applyModel(...a: unknown[]) { return this.call('applyModel', a, 'session') }
  refreshAppliedSettings(...a: unknown[]) { return this.call('refreshAppliedSettings', a, 'session') }
  applyEffort(...a: unknown[]) { return this.call('applyEffort', a, 'session') }
  refreshEffectiveEffort(...a: unknown[]) { return this.call('refreshEffectiveEffort', a, 'session') }
  getContextUsage(...a: unknown[]) { return this.call('getContextUsage', a, 'session') }
  getUsage(...a: unknown[]) { return this.call('getUsage', a, 'session') }
  getBinaryVersion(...a: unknown[]) { return this.call('getBinaryVersion', a, 'session') }
  askSideQuestion(...a: unknown[]) { return this.call('askSideQuestion', a, 'session') }
  cancelSideQuestion(...a: unknown[]): void { this.send('cancelSideQuestion', a, 'session') }
  generateSessionTitle(...a: unknown[]) { return this.call('generateSessionTitle', a, 'session') }
  awaitSpawn(...a: unknown[]) { return this.call('awaitSpawn', a, 'session') }
  rewindFiles(...a: unknown[]) { return this.call('rewindFiles', a, 'session') }
  stopProcess(...a: unknown[]) { return this.call('stopProcess', a, 'session') }
  retryCancelledLines(...a: unknown[]) { return this.call('retryCancelledLines', a, 'session') }
  stopBackgroundTask(...a: unknown[]) { return this.call('stopBackgroundTask', a, 'session') }
  gracefulStop(...a: unknown[]) { return this.call('gracefulStop', a) }
  /**
   * The host answers a request this session no longer (or never) held with a refusal: callers get
   * what a session here answers for it, false (core/session-channel/host-permission.ts).
   */
  resolvePermissionRequest(...a: unknown[]): Promise<unknown> {
    return this.call('resolvePermissionRequest', a).catch((err: unknown) => {
      if (isNotPendingRefusal(err)) return false
      throw err
    })
  }
  /** The Bash call that ran `op` (and `@file`), asked of the host: bashCallMatching's crossing form. */
  bashCallMatchingOp(op: string, file: string | undefined, taken: string[] = []) { return this.call('bashCallMatchingOp', [{ op, file, taken }], 'session') as Promise<string | undefined> }
  // ACP
  reattachWatcher(...a: unknown[]) { return this.call('reattachWatcher', a, 'acp') }
  setModel(...a: unknown[]) { return this.call('setModel', a, 'acp') }
  applyWalnutMode(...a: unknown[]) { return this.call('applyWalnutMode', a, 'acp') }
  setConfigOption(...a: unknown[]) { return this.call('setConfigOption', a, 'acp') }
  requestTurnCompleteSelfReport(...a: unknown[]) { return this.call('requestTurnCompleteSelfReport', a, 'acp') }

  /**
   * The transport's one leader-side member. The files the words name are THIS machine's (a
   * picture in an answer to a prompt), so the copy to the host runs here (outbound-attachments.ts).
   * Asked of the host, as it was until 2026-12-11, its own transport is a local one and answers
   * the words unchanged: the agent got a path of this machine.
   */
  readonly transport = {
    prepareOutbound: async (message: string): Promise<string> => {
      const [{ shipForHostSession }, { getSessionByClaudeId }] = await Promise.all([import('./outbound-attachments.js'), import('../core/session-tracker.js')])
      // The row's name of the host: the one its command link goes by when the judging key is another.
      const row = await getSessionByClaudeId(this.sid).catch(() => null)
      return shipForHostSession(this.host, message, { sessionId: this.sid, taskId: this.taskId }, row?.host)
    },
  }

  // ── forwarded, fire and forget ──
  invalidateModelCatalog(): void { if (this.kind !== 'acp') this.send('invalidateModelCatalog', [], 'session') }
  // The session's own object on its host: a native one, or the ACP one (never a native attach of an ACP id).
  detach(): void { this.send('detach', []) }
  kill(): void { this.send('kill', []) }
  forceSettlePermissionRequests(...a: unknown[]): void { this.send('forceSettlePermissionRequests', a, 'session') }
  adoptAppliedSettings(...a: unknown[]): void { this.send('adoptAppliedSettings', a, 'session') }

  /**
   * The host's process is about to end on purpose. Returns the local undo: it puts this side's
   * reason back and asks the host to undo its own mark (`undoExpectedTeardown` with the undo id
   * the host answered the mark with), after that answer when the undo comes first.
   */
  markExpectedTeardown(reason: string): () => void {
    const previous = this.localTeardown
    this.localTeardown = reason
    // An ACP session keeps no such mark on its host: the mark is this side's only.
    const marked = this.kind === 'acp' ? Promise.resolve(null) : this.call('markExpectedTeardown', [reason], 'session').then(
      (v) => (v && typeof v === 'object' && typeof (v as { undoId?: unknown }).undoId === 'string' ? (v as { undoId: string }).undoId : null),
      (err: unknown) => {
        log.session.warn('host-run session: the teardown mark did not reach its host', { sessionId: this.sid, host: this.host, error: err instanceof Error ? err.message : String(err) })
        return null
      },
    )
    let undone = false
    return () => {
      if (undone) return
      undone = true
      if (this.localTeardown === reason) this.localTeardown = previous
      void marked.then((undoId) => { if (undoId) this.send('undoExpectedTeardown', [undoId], 'session') })
    }
  }
}

/**
 * A host session's Background panel payload (its ledger, as its host sent it) with the rows of the
 * Walnut subagents this leader runs for that session added: they are the leader's (their runs, their
 * sessions), so the host's ledger never has them. A row of the host's with the same id is replaced.
 */
export function withLeaderSubagentRows<P extends Record<string, unknown>>(payload: P, sid: string): P {
  const light = lightSubagentRows(sid)
  if (light.length === 0) return payload
  const ids = new Set(light.map((t) => t.taskId))
  const own = Array.isArray(payload.tasks) ? (payload.tasks as Array<{ taskId?: unknown }>).filter((t) => !ids.has(String(t?.taskId))) : []
  return { ...payload, tasks: [...own, ...light] }
}

/** One proxy per session id, kept for the life of this server (identity fences compare them). */
const proxies = new Map<string, RemoteJudgedSession>()
/** The newest `live` state per session, also for a session no caller looked up yet. */
const liveStates = new Map<string, LiveState>()

export function remoteJudgedSession(sid: string, host: string, kind: 'native' | 'acp', taskIdOf?: () => string | undefined): RemoteJudgedSession {
  const have = proxies.get(sid)
  if (have && have.host === host) return have
  const made = new RemoteJudgedSession(sid, host, kind, taskIdOf)
  const state = liveStates.get(sid)
  if (state) made.noteLive(state)
  proxies.set(sid, made)
  return made
}

/** The host each held live state came from (markHostLiveUnknown). */
const liveHosts = new Map<string, string>()

/**
 * A `live` record the channel applied (session-channel/leader-side.ts). `{gone: true}`: nothing
 * of it is live on its host now, so nothing is held here either (its getters read not running).
 */
export function noteLiveState(sid: string, state: LiveState, host?: string): void {
  if (state?.gone === true) {
    liveStates.delete(sid)
    liveHosts.delete(sid)
    proxies.get(sid)?.noteLive({})
    return
  }
  const before = liveStates.get(sid)
  liveStates.set(sid, state ?? {})
  if (host) liveHosts.set(sid, host)
  proxies.get(sid)?.noteLive(state ?? {})
  // An ACP session's controls or model catalog came (its host's first report after it attached, a
  // hand-over made by a read) or changed: what shows them reads them again, now that they are here.
  const was = before?.acp
  const now = state?.acp
  if (now && (now.sessionControls !== undefined || now.modelCatalog !== undefined)
    && (JSON.stringify(was?.sessionControls) !== JSON.stringify(now.sessionControls) || JSON.stringify(was?.modelCatalog) !== JSON.stringify(now.modelCatalog))) {
    bus.emit(EventNames.SESSION_CONTROLS_CHANGED, { sessionId: sid, taskId: proxies.get(sid)?.taskId }, ['web-ui'], { source: 'host-live' })
  }
}

/**
 * Wait, at most `ms`, for the host of an ACP session just handed over to report its controls (a read
 * right after its hand-over: the panel's first one). False: not reported in time (the read answers
 * empty, and the change event above makes the panel read again when they come).
 */
export async function controlsReportedWithin(sid: string, ms: number): Promise<boolean> {
  const until = Date.now() + ms
  for (;;) {
    if (Array.isArray(liveStates.get(sid)?.acp?.sessionControls)) return true
    if (Date.now() >= until) return false
    await new Promise((r) => setTimeout(r, 100))
  }
}

/**
 * The link to `host` has been down past its bound (session-channel/leader-side.ts onLinkLost): a
 * state from before may say a turn runs or a prompt waits, and nothing would ever clear it. Each
 * of its sessions reads unknown (not running, no prompt) until the host links again and sends its
 * live state anew (host-emitter.ts relive).
 */
export function markHostLiveUnknown(host: string): number {
  let n = 0
  for (const [sid, h] of [...liveHosts]) {
    if (h !== host) continue
    liveStates.set(sid, { unknown: true })
    n++
  }
  for (const p of proxies.values()) if (p.host === host) p.noteLive({ unknown: true })
  return n
}

/** A session deleted here: its proxy and its state go (a new row of the same id starts clean). */
export function forgetRemoteJudgedSession(sid: string): void {
  proxies.delete(sid)
  liveStates.delete(sid)
  liveHosts.delete(sid)
}

/**
 * What the host's own retriers say of a host-judged session's turn, from its newest `live` record
 * (sessions/turn-run-host.ts), or null: no such session, or a host that sends none yet.
 */
export function hostTurnStateOf(sid: string): HostTurnState | null {
  if (!judgingHostOf(sid)) return null
  const s = liveStates.get(sid)
  if (!s || !Array.isArray(s.turnWaits)) return null
  return { waits: s.turnWaits as HostTurnState['waits'], stops: (Array.isArray(s.turnStops) ? s.turnStops : []) as HostTurnState['stops'] }
}

export function peekRemoteJudgedSession(sid: string): RemoteJudgedSession | undefined {
  return proxies.get(sid)
}

/** A rename the host sent: the same object answers to the new id. */
export function renameRemoteJudgedSession(from: string, to: string): void {
  const p = proxies.get(from)
  const state = liveStates.get(from)
  liveStates.delete(from)
  if (state) liveStates.set(to, state)
  const h = liveHosts.get(from)
  liveHosts.delete(from)
  if (h) liveHosts.set(to, h)
  if (!p) return
  proxies.delete(from)
  p.renameTo(to)
  proxies.set(to, p)
}

export function isRemoteJudgedSession(v: unknown): v is RemoteJudgedSession {
  return v instanceof RemoteJudgedSession
}

export function _resetRemoteJudgedSessionsForTesting(): void {
  proxies.clear()
  liveStates.clear()
  liveHosts.clear()
  caller = null
}
