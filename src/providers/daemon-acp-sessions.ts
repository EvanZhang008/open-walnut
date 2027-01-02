/**
 * The session commands of the ACP engines (Codex, OpenCode and the rest; acp-daemon.ts runs their
 * workers): start, a prompt or another op, stop, subscribe, and the cancel of a start still
 * waiting (for a Claude session too: cancelPendingStart).
 * sid here is the Walnut runtimeId; journal = STREAMS_DIR/<sid>.acp.jsonl.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts), at the place this code
 * had in its body; its dispatcher answers acpStart / acp ops / acpStop / acpSubscribe /
 * cancelPendingStart through what it returns, and the Claude start checks cancelledStartPath.
 * The code is the runtime's as it was; deps carry the runtime's own names.
 * `runOp` and `startAgain` are the same two for this process manager itself, while the companion leads (engine-direct.ts).
 */
import fs from 'node:fs'
import path from 'node:path'
import { BUDGET_CHECKING_TEXT, type BudgetGate } from './daemon-core.js'
import type { AcpStartParams, createAcpDaemon } from './acp-daemon.js'
import type { WorkerStateSnapshot } from './acp-worker/protocol.js'
import type { EngineStartRefusal } from './engine-direct.js'
import { ensureTaskDir } from './task-dir-core.js'
import { SESSION_ADDED_ENV, SESSION_PATH_DIRS, blankSessionIdentity, sessionAddedEnv } from './session-env.js'
import type { createUsageBudgetRuntime, BudgetVerdict } from './usage-budget-runtime.js'
import type { createHostCallTokens } from './host-call-token-core.js'
import type { SessionData, SessionGate } from './daemon-session-types.js'
import type { DaemonEnv, DaemonLog, DaemonReplies } from './daemon-module-deps.js'

export interface DaemonAcpSessionsDeps<W extends object> extends DaemonReplies<W> {
  daemonEnv: DaemonEnv
  DAEMON_DIR: string
  /** Where the task directories are (task-dir-core.ts). */
  TASK_DIR_ROOT: string
  /** The agent gateway's socket (a worker's `walnut` reaches its Walnut through it). */
  GATEWAY_SOCK_PATH: string
  /** The secrets the user shared (daemon-host-services.ts, made further down, so asked on use). */
  SECRETS_ROOT: () => string
  secretsSessionEnv: () => Record<string, string>
  sessions: Map<string, SessionData<W>>
  acp: ReturnType<typeof createAcpDaemon<W>>
  usageBudget: ReturnType<typeof createUsageBudgetRuntime>
  budgetGate: (verdict: BudgetVerdict) => BudgetGate
  sessionStartGate: SessionGate
  /** Demo's stop fence: no new worker while it holds. */
  demoQuiesce: { readonly fenced: boolean }
  hostCallTokens: ReturnType<typeof createHostCallTokens>
  /** Record whose worker this is (daemon-spawn-journal.ts): its journal stays that Walnut's to read. */
  recordAcpRuntime: (runtimeId: unknown, home: unknown) => Promise<void>
  isJournalSid: (sid: unknown) => sid is string
  walnutThroughGateway: (env: Record<string, unknown> | undefined, home: unknown) => boolean
  sessionPathWithShim: (base: string, throughGateway: boolean) => string
  /** Walnut's own dirs on a session's PATH (session-env.ts SESSION_PATH_DIRS). */
  sessionPathDirs: () => string
  sessionWalnutApiUrl: (env: Record<string, unknown> | undefined) => string | undefined
  /** The page silencer (pw-silence-core.ts). */
  pwSilenceFile: () => Promise<string | null>
  pwSilenceAcpOptions: (env: Record<string, string | null | undefined> | undefined, file: string | null) => Record<string, string>
  /** What loads the kill guard (kill-guard-core.ts killGuardEnv). */
  killGuardOf: (base: Record<string, string | null | undefined>, use?: { claude?: boolean; zdotdir?: boolean }) => Record<string, string>
  sendFrame: (ws: W, frame: Record<string, unknown>) => void
  logMsg: DaemonLog
}

/**
 * What a worker says it runs with (`getState`): each of its controls and the value now, the model first (an
 * engine's efforts can depend on it). An engine that names its model or its mode outside its controls is read
 * there. Null: it did not say.
 */
export function settingsOf(state: unknown): Map<string, string> | null {
  const s = state as Partial<WorkerStateSnapshot> | null | undefined
  if (!s || !Array.isArray(s.configOptions)) return null
  const isModel = (o: { id: string; category?: string }) => o.id === 'model' || o.category === 'model'
  const of = new Map([...s.configOptions.filter(isModel), ...s.configOptions.filter((o) => !isModel(o))].map((o) => [o.id, o.currentValue] as [string, string]))
  if (!s.configOptions.some(isModel) && s.models?.currentModelId) of.set('model', s.models.currentModelId)
  const mode = (s.sessionResponse as { modes?: { currentModeId?: unknown } } | null | undefined)?.modes?.currentModeId
  if (typeof mode === 'string' && !s.configOptions.some((o) => o.id === 'mode' || o.category === 'mode')) of.set('mode', mode)
  return of
}

export function createDaemonAcpSessions<W extends object>(deps: DaemonAcpSessionsDeps<W>) {
  const { daemonEnv, DAEMON_DIR, TASK_DIR_ROOT, GATEWAY_SOCK_PATH, SECRETS_ROOT, sessions, acp, usageBudget, budgetGate, sessionStartGate, demoQuiesce, hostCallTokens, recordAcpRuntime, isJournalSid, walnutThroughGateway, sessionPathWithShim, sessionPathDirs, sessionWalnutApiUrl, secretsSessionEnv, pwSilenceFile, pwSilenceAcpOptions, killGuardOf, logMsg, sendOk, sendError, sendFrame } = deps

  /**
   * What each worker was last started with, and the settings it runs with (`settings`, read off the worker itself
   * when it is taken back alive, at its first prompt, and after each change): what this process manager starts it
   * with again while the server is away (startAgain). Null: not known, so nothing is started from it. Until its
   * first prompt (`settled`) its server is still putting it in the mode the person chose, and one it refused is
   * no mode to start it in. In memory only: the env of an engine can hold its keys, so none of it goes to disk,
   * and after a restart here a stopped session waits for its server.
   */
  interface KeptStart {
    cmd: Record<string, unknown>; settings: Map<string, string> | null; settled: boolean; startingAgain?: true
    /** The session's own mode its server had put these settings in place for (`walnutMode`, said with each message, and once it took a live worker back). */
    mode?: string
    failed?: { at: number; error: string; errorKind: EngineStartRefusal }
  }
  type StartEnd = { ok: true } | { ok: false; error: string; errorKind: EngineStartRefusal }
  const starts = new Map<string, KeptStart>()
  const STARTS_KEPT = 300
  /** A start here that failed is not tried again for this long: a message that waits is offered every minute. */
  const FAILED_START_REST_MS = 10 * 60_000
  /** Each engine session's own mode as the companion that leads knows it, by its record id: a server that could not reach this machine told it there. */
  const modesNow = new Map<string, string>()
  /** The companion's word: of all of them with its lead (`whole`, so one it no longer names is not held to an old word), of one with a message for it. */
  function modesSaid(modes: Readonly<Record<string, string>>, whole = false): void {
    if (whole) modesNow.clear()
    for (const [sid, mode] of Object.entries(modes)) modesNow.set(sid, mode)
  }
  function keepStart(cmd: Record<string, unknown>, taken: Record<string, unknown> | undefined): void {
    const sid = cmd.sid as string
    starts.delete(sid)
    const settled = taken?.alive === true
    starts.set(sid, { cmd, settled, settings: settled ? settingsOf(taken?.state) : null })
    while (starts.size > STARTS_KEPT) starts.delete(starts.keys().next().value as string)
  }

  /** Its settings changed (by its server, or by the engine itself): what was known is no more, until the worker says what it runs with now. */
  async function settingsChanged(sid: string): Promise<void> {
    const kept = starts.get(sid)
    if (!kept?.settled || kept.startingAgain) return
    kept.settings = null
    const now = await acp.acpOp(sid, 'getState')
    if (starts.get(sid) === kept && !kept.startingAgain && now.ok) kept.settings = settingsOf(now.result)
  }

  async function cmdAcpStart(ws: W, id: number, cmd: Record<string, unknown>) {
    const params = cmd as unknown as AcpStartParams
    if (!params.sid || !params.cwd) return sendError(ws, id, 'acpStart: missing sid/cwd')
    const resp = await startWorker(ws, cmd)
    if (resp.ok) {
      sendOk(ws, id, resp.result ?? {})
      // True: its worker runs (daemon-standalone.ts asOneStart).
      return true
    }
    sendFrame(ws, { ...resp.refusal, id, ok: false, error: resp.error, errorKind: resp.errorKind, ...(resp.errorKind === 'budget_checking' ? { code: 'BUDGET_CHECKING' } : {}) })
  }

  /** `ws` null: started by this process manager itself, the session's gate held by its caller. */
  async function startWorker(ws: W | null, cmd: Record<string, unknown>): Promise<Awaited<ReturnType<typeof acp.acpStart>>> {
    // Set below on `params.env`: the start is kept as it was asked for.
    const asked = { ...cmd }
    const params = cmd as unknown as AcpStartParams
    // A resumed session's budget learns its new worker before the worker can take a turn.
    if (isJournalSid(params.providerSessionId)) {
      try { await usageBudget.bindRuntime(params.providerSessionId, params.sid) }
      catch { return { ok: false, error: 'acpStart: the session budget could not record this worker; not started yet', errorKind: 'budget_checking' } }
    }
    // Agent gateway for ACP sessions: same wiring the native `claude` spawn gets.
    // WALNUT_SESSION_ID arrives hub-side (the runtimeId; acp.hasWorker() vouches
    // for it in handleGatewayLine); the daemon owns the socket path and the `walnut`
    // shim dir, so those are injected here, not hub-side. PATH is overridden (not
    // appended in-shell like the native spawn) because ACP workers don't run
    // through the RC-sourcing shell wrapper.
    const taskDir = await ensureTaskDir(TASK_DIR_ROOT, (cmd as { taskId?: unknown }).taskId, (cmd as { home?: unknown }).home)
    // The home this start is for, as it names it (the rule and the call entry each find its Walnut from it).
    const startHome = (cmd as { home?: unknown }).home
    const throughGateway = walnutThroughGateway(params.env, startHome)
    params.env = {
      // '' unsets a session's identity this daemon inherited (started from inside a session),
      // as the native spawn drops it (session-env.ts).
      ...blankSessionIdentity(daemonEnv),
      ...secretsSessionEnv(),
      ...params.env,
      WALNUT_AGENT_SOCKET: GATEWAY_SOCK_PATH,
      PATH: sessionPathWithShim(daemonEnv.PATH || '', throughGateway),
      // The task's durable working directory, as for the native spawn (task-dir-core.ts);
      // '' unsets one this daemon inherited (mergeAcpSpawnEnv drops empty values).
      WALNUT_TASK_DIR: taskDir ?? '',
      WALNUT_SECRETS_DIR: SECRETS_ROOT(),
      // The page silencer, as for the native spawn (pw-silence-core.ts).
      // An engine's env that names NODE_OPTIONS or BUN_OPTIONS (null or '' = cleared) wins over the daemon's own.
      ...pwSilenceAcpOptions(params.env, await pwSilenceFile()),
      // Its shells' kill, bash and zsh, and its Python's (kill-guard-core.ts).
      ...killGuardOf({ ...daemonEnv, ...params.env }, { zdotdir: true }),
      // The address its Walnut named, or none ('' unsets this daemon's own): sessionWalnutApiUrl.
      OPEN_WALNUT_API_URL: sessionWalnutApiUrl(params.env) ?? '',
      // host-call-entry-v1, as for the native spawn ('' unsets): the worker's own WALNUT_SESSION_ID is the caller.
      WALNUT_CALL_SOCKET: '',
      WALNUT_CALL_TOKEN: '',
      ...hostCallTokens.envFor(startHome, typeof params.env?.WALNUT_SESSION_ID === 'string' && params.env.WALNUT_SESSION_ID ? params.env.WALNUT_SESSION_ID : params.sid),
    }
    // What an app the worker's session starts drops (session-env.ts appLaunchEnv, the launch shims).
    params.env[SESSION_ADDED_ENV] = sessionAddedEnv(daemonEnv, params.env)
    params.env[SESSION_PATH_DIRS] = sessionPathDirs()
    const start = async () => {
      if (!params.providerSessionId && fs.existsSync(cancelledStartPath(params.sid))) throw new Error('Initial start was cancelled; retry task_start on the same task')
      if (demoQuiesce.fenced) throw new Error('acpStart: Demo is stopping; no new worker starts')
      const resp = await acp.acpStart(ws, params)
      if (resp.ok) {
        // Whose worker this is, kept on disk: its journal stays that Walnut's to read here.
        // `ownerHome` names it for every start; a server older than that names `home`, with a task only.
        const o = cmd as { ownerHome?: unknown; home?: unknown }
        void recordAcpRuntime(params.sid, o.ownerHome ?? o.home)
        if (ws) keepStart(asked, resp.result)
      }
      return resp
    }
    return ws ? sessionStartGate.run(params.sid, start) : start()
  }

  /**
   * The worker of a stopped session, started again as its server last started it, on the conversation
   * `providerSessionId`, with the settings it last ran with, its permission mode among them: a worker that does
   * not end up with each of them is stopped again before it is given a word, never left running looser than it was.
   * Nor is one started whose mode changed since, on a server that could not say so here: what the new one means
   * to this engine only that server knows.
   */
  async function startAgain(sid: string, providerSessionId: string): Promise<StartEnd> {
    const kept = starts.get(sid)
    if (!kept?.settings) return { ok: false, errorKind: 'no_start_kept', error: 'this machine does not know what this session\'s engine was started with (its Walnut server restarted since, or could not read it)' }
    const modeNow = modesNow.get(providerSessionId)
    if (modeNow !== undefined && modeNow !== kept.mode) return { ok: false, errorKind: 'mode_changed', error: 'its mode was changed since it last ran, and only its server can start it in the new one' }
    if (kept.failed && Date.now() - kept.failed.at < FAILED_START_REST_MS) return { ok: false, errorKind: kept.failed.errorKind, error: kept.failed.error }
    const cwd = kept.cmd.cwd as string
    if (!await fs.promises.stat(cwd).then((s) => s.isDirectory(), () => false)) return { ok: false, errorKind: 'folder_gone', error: 'its folder is gone from this machine' }
    // A light run's own bounds are that run's; what is followed starts at the journal's end.
    const { fromOffset: _from, deadlineAt: _deadline, orphanGraceMs: _grace, id: _id, ...cmd } = kept.cmd
    kept.startingAgain = true
    try {
      const up = await startWorker(null, { ...cmd, sid, providerSessionId })
        .catch((err: Error): Awaited<ReturnType<typeof startWorker>> => ({ ok: false, error: err.message, errorKind: 'start_failed' }))
      // Started or taken back by someone else meanwhile: theirs, so neither set nor stopped here.
      if (up.ok && up.result?.alive === true) return { ok: false, errorKind: 'worker_adopting', error: 'its engine was started by another caller just now; try again shortly' }
      const r = up.ok ? await putBack(sid, up.result?.state, kept.settings).catch((err: Error): StartEnd => ({ ok: false, error: err.message, errorKind: 'start_failed' }))
        : { ok: false as const, error: up.error ?? 'the engine did not start', errorKind: up.errorKind ?? 'start_failed' as const }
      if (r.ok) delete kept.failed
      else {
        // Only the worker this call started: one that refused the start may be a live one still being recovered. (A start
        // that failed ended its own: acp-daemon.ts acpStart.)
        if (up.ok) await acp.acpStop(sid).catch(() => {})
        logMsg('warn', 'acp: a stopped session could not be started again here', { sid, errorKind: r.errorKind, error: r.error })
        // Not the engine's own failure, and over in a moment: asked again at once.
        if (!['budget_checking', 'worker_adopting', 'worker_stopping'].includes(r.errorKind)) kept.failed = { at: Date.now(), error: r.error, errorKind: r.errorKind }
      }
      return r
    } finally { delete kept.startingAgain }
  }

  /** Give a worker started just now (it says `state`) the settings the session had, and check it has each of them. */
  async function putBack(sid: string, state: unknown, settings: ReadonlyMap<string, string>): Promise<StartEnd> {
    let now = settingsOf(state)
    for (const [configId, value] of settings) {
      if (now?.get(configId) === value) continue
      const set = await acp.acpOp(sid, 'setConfigOption', { commandId: `ed-config-${Date.now().toString(36)}-${configId}`, configId, value })
      if (!set.ok) return { ok: false, error: `the engine did not take the session's setting ${configId} back: ${set.error?.message ?? 'no answer'}`, errorKind: 'setting_refused' }
      // One setting can move another (an engine's efforts are its model's).
      const said = await acp.acpOp(sid, 'getState')
      now = said.ok ? settingsOf(said.result) : null
    }
    const off = [...settings].find(([configId, value]) => now?.get(configId) !== value)
    if (off) return { ok: false, error: `the engine runs with another ${off[0]} than the session had`, errorKind: 'setting_refused' }
    logMsg('info', 'acp: a stopped session was started again here', { sid, settings: settings.size })
    return { ok: true }
  }

  async function cmdAcpOp(ws: W, id: number, cmd: Record<string, unknown>, op: string) {
    if (!cmd.sid) return sendError(ws, id, op + ': missing sid')
    const resp = await runOp(cmd, op)
    if (resp.ok) sendOk(ws, id, { result: resp.result })
    else sendFrame(ws, { id, ok: false, error: resp.error, errorKind: resp.errorKind, ...(resp.code ? { code: resp.code } : {}) })
  }

  /** One op of a live worker, behind the session's budget. */
  async function runOp(cmd: Record<string, unknown>, op: string): Promise<{ ok: true; result: unknown } | { ok: false; error: string; errorKind?: string; code?: string }> {
    const { sid, budgetSid, walnutMode, cmd: _cmd, id: _id, traceId: _trace, ...params } = cmd as { sid: string } & Record<string, unknown>
    // A session over its budget takes no new turn (mirrors the Claude FIFO gate). The server
    // names the session a turn belongs to, so a worker started again is gated from its first turn.
    if (op === 'prompt' || op === 'steer') {
      let verdict: BudgetGate = 'budget_checking'
      try {
        if (isJournalSid(budgetSid)) await usageBudget.bindRuntime(budgetSid, sid)
        verdict = budgetGate(await usageBudget.allowRuntime(sid))
      } catch (error) { logMsg('warn', 'budget gate failed; turn held', { sid, error: String(error) }) }
      if (verdict === 'budget_paused') {
        return { ok: false, error: 'Not sent: the session budget is paused. Raise or remove the limit to continue.', errorKind: 'budget_paused', code: 'BUDGET_PAUSED' }
      }
      if (verdict === 'budget_checking') return { ok: false, error: BUDGET_CHECKING_TEXT, errorKind: 'budget_checking', code: 'BUDGET_CHECKING' }
    }
    const resp = await acp.acpOp(sid, op, params)
    const kept = starts.get(sid)
    if (!resp.ok) {
      if (op === 'setConfigOption' && kept) kept.settings = null
      return { ok: false, error: resp.error?.message ?? 'acp op failed', errorKind: resp.error?.kind }
    }
    // The server gave a worker a new conversation: what failed to load here is behind it, and it runs with that one's settings.
    if (op === 'newSession' && kept) delete kept.failed
    if (op === 'setConfigOption' || op === 'newSession') await settingsChanged(sid)
    if (kept && typeof walnutMode === 'string') kept.mode = walnutMode
    if (op === 'prompt' && kept && !kept.settled) { kept.settled = true; void settingsChanged(sid) }
    return { ok: true, result: resp.result }
  }

  function cmdAcpStop(ws: W, id: number, cmd: Record<string, unknown>) {
    const { sid } = cmd as { sid?: string }
    if (!sid) return sendError(ws, id, 'acpStop: missing sid')
    return acp.acpStop(sid).then(() => sendOk(ws, id, { stopped: true }))
  }

  function cmdAcpSubscribe(ws: W, id: number, cmd: Record<string, unknown>) {
    const { sid, fromOffset } = cmd as { sid?: string; fromOffset?: number }
    if (!sid) return sendError(ws, id, 'acpSubscribe: missing sid')
    const ok = acp.subscribe(ws, sid, typeof fromOffset === 'number' ? fromOffset : 0)
    if (ok) sendOk(ws, id, { subscribed: true })
    else sendFrame(ws, { id, ok: false, error: 'no live ACP worker for ' + sid, errorKind: 'no_worker' })
  }

  function cancelledStartPath(sid: string): string {
    return path.join(DAEMON_DIR, 'cancelled-starts', Buffer.from(sid).toString('hex'))
  }

  async function cmdCancelPendingStart(ws: W, id: number, cmd: Record<string, unknown>) {
    const sid = cmd.sid
    if (typeof sid !== 'string' || !/^[A-Za-z0-9-]{1,80}$/.test(sid)) return sendError(ws, id, 'cancelPendingStart: invalid sid')
    return sessionStartGate.run(sid, async () => {
      if (acp.hasWorker(sid)) return sendOk(ws, id, { cancelled: false, alive: true })
      const session = sessions.get(sid)
      if (session?.state === 'running' && session.pid) {
        try {
          process.kill(session.pid, 0)
          return sendOk(ws, id, { cancelled: false, alive: true, pid: session.pid })
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
        }
      }
      const file = cancelledStartPath(sid)
      await fs.promises.mkdir(path.dirname(file), { recursive: true })
      await fs.promises.writeFile(file, '', { flag: 'a', mode: 0o600 })
      return sendOk(ws, id, { cancelled: true, alive: false })
    })
  }

  return { runOp, startAgain, modesSaid, settingsChanged, cmdAcpStart, cmdAcpOp, cmdAcpStop, cmdAcpSubscribe, cancelledStartPath, cmdCancelPendingStart }
}
