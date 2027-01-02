/**
 * Stopping a session this host runs: the stop command (owner-home-v1's proof of who may stop it,
 * the orphan stop's first-hand proofs, the idle stop's supervision re-check) and the process stop
 * itself (stopSessionProcess): the process identity proved before every signal, the intent
 * stamped before the first one, SIGINT then SIGTERM, the registry written before the answer.
 *
 * Created once per runtime by createDaemonRuntime (daemon-standalone.ts), at the place this code
 * had in its body; its dispatcher answers `stop` through cmdStop, and the budget pause, the
 * follower code and the cleanup stop through what it returns. The code is the runtime's as it
 * was; deps carry the runtime's own names.
 */
import fs from 'node:fs'
import { argvNamesSession, clearTurnRetryStreak } from './daemon-core.js'
import type { StopMark, createHostResume } from './host-resume-core.js'
import { LEFTOVER_STOP_BUDGET_MS, cliStartMs, hostBootTimeSec, leftoverOf, parsePgid, type createDaemonLeftoverGroup } from './daemon-leftover-group.js'
import type { createEngineDirect } from './engine-direct.js'
import type { createCliArgvFiles } from './cli-argv-files-core.js'
import type { SessionData, SessionGate, DaemonCronRuntime } from './daemon-session-types.js'
import type { DaemonLog, DaemonReplies } from './daemon-module-deps.js'
import { awakeBetween } from '../lib/sleep-ledger.js'

export interface DaemonSessionStopDeps<W extends object> extends DaemonReplies<W> {
  SERVICE_MODE: boolean
  /** The idle scanner's limits (defined further down, so asked on use). */
  SESSION_IDLE_WARNING_MS: () => number
  SESSION_IDLE_KILL_MS: () => number
  sessions: Map<string, SessionData<W>>
  /** The one way a session's recorded args meet a live process: as the CLI runs them (spawnedForms). */
  cliArgvFiles: Pick<ReturnType<typeof createCliArgvFiles>, 'spawnedForms'>
  /** The runtime's cron runtime, once Main made it. */
  cronRuntime: () => DaemonCronRuntime | null
  /** The last stop of each session here, kept in its resume record (host-resume-core.ts). */
  hostResume: Pick<ReturnType<typeof createHostResume>, 'noteStop' | 'stopOf'>
  /** This boot's id, once known. */
  daemonBootId: () => string | undefined
  sessionStartGate: SessionGate
  sessionStopVersions: Map<string, number>
  journaledHome: (sid: string) => string | undefined
  journaledIds: () => Set<string>
  walnutOfHome: (home: string) => string
  /** The Walnut that started the ACP worker `runtimeId` here (daemon-spawn-journal.ts acpRuntimeOwner), if recorded. */
  acpRuntimeOwner: (runtimeId: string) => string | undefined
  /** The runtime's ACP workers (acp-daemon.ts): what it holds for `sid`, and its strict stop. */
  acp: { heldBy: (sid: string) => { pid: number | null } | null; acpStop: (sid: string, opts: { strict: true }) => Promise<void> }
  /** Sessions of another engine by their record id, and their stop (engine-direct.ts). */
  engines: Pick<ReturnType<typeof createEngineDirect>, 'engineOf' | 'stop'>
  servedStopRefusal: (sid: string, home: string, judged?: boolean) => { reason: string; detail?: string } | null
  isProcessGroupAlive: (pgid: number) => boolean
  killProcessGroup: (pid: number, signal: NodeJS.Signals) => unknown
  /** A leaderless group's proof and end (daemon-leftover-group.ts). */
  leftoverGroup: Pick<ReturnType<typeof createDaemonLeftoverGroup>, 'endLeftoverGroup'>
  /** The process's start time (daemon-core createAsyncStartTimeReader): ASYNC, a `ps` on macOS must never hold the loop. */
  readStartTimeAsync: (pid: number) => Promise<string | null>
  /** A live process's command line, or null when it cannot be read. ASYNC for the same reason. */
  commandLineOf: (pid: number) => Promise<string | null>
  reapSession: (sid: string, code: number, reason: string, leaveGroup?: boolean) => void
  persistRegistry: () => void
  persistRegistryDurable: () => Promise<void>
  /** The keep-alive verdict and the scheduler's own log (defined further down, so asked on use). */
  deriveSessionProtection: (session: SessionData<W>, sid: string, now: number) => { source: string | null }
  hasRecentSchedulerFiring: (sid: string, withinMs: number) => boolean
  /** The turn-error auto-retry (defined further down, so asked on use). */
  cancelTurnRetry: (sid: string, reason: string) => void
  wsId: (ws: W) => number
  /** The runtime's timers. */
  setTimeout: typeof globalThis.setTimeout
  logMsg: DaemonLog
}

/** Where the answer of a stop the daemon asked itself goes (stopInHandedOverHome). */
interface StopAnswerTo {
  ok: (data: Record<string, unknown>) => void
  error: (error: string, data?: Record<string, unknown>) => void
}

/** How far a start time read from the OS may be off (whole seconds, and the boot time's own rounding). */
const OS_START_SLACK_MS = 2_000

/** A stop this host carried out before: when, on its own clock, and what it found (StopMark). */
export interface StopDone { at: number | undefined; found?: StopMark['found'] }

/** A session's process now. `startedAt`: when this daemon spawned it (`exact`), else what the OS says; null when neither tells. */
export interface ProcessNow { pid: number; startTime: string | null; bootId?: string; startedAt: number | null; exact: boolean }

/**
 * Whether the process that runs now was started after `stop`, so that stop, asked again, is not about it.
 * By identity where the stop kept what it found: the same pid of the same boot is the process it was asked
 * for unless something proves otherwise, a start read both times that differs or a spawn of this server's own
 * after the stop. A start that could not be read proves nothing, so that process is still the stop's to end.
 * Else by time, and only a process that cannot be newer is the stop's: one whose start cannot be told is left
 * running, since ending it may lose work asked for since.
 */
export function startedAfterStop(stop: StopDone, now: ProcessNow): boolean {
  const { found } = stop
  if (found === null) return true
  if (found) {
    if (found.pid !== now.pid || (found.bootId && now.bootId && found.bootId !== now.bootId)) return true
    if (found.startTime && now.startTime) return found.startTime !== now.startTime
    return now.exact && stop.at !== undefined && now.startedAt !== null && now.startedAt > stop.at
  }
  if (stop.at === undefined || now.startedAt === null) return true
  return now.exact ? now.startedAt > stop.at : now.startedAt + OS_START_SLACK_MS >= stop.at
}

/** How long ago a process was started, for a server that was asked for its stop again since: no clock of this host to compare. Empty: not told. */
export function startedAgo(startedAt: number | null, now = Date.now()): { startedMsAgo?: number } {
  return startedAt === null ? {} : { startedMsAgo: Math.max(0, now - startedAt) }
}

export function createDaemonSessionStop<W extends object>(deps: DaemonSessionStopDeps<W>) {
  const { SERVICE_MODE, SESSION_IDLE_WARNING_MS, SESSION_IDLE_KILL_MS, sessions, cliArgvFiles, cronRuntime, hostResume, daemonBootId, sessionStartGate, sessionStopVersions, journaledHome, journaledIds, walnutOfHome, acpRuntimeOwner, acp, engines, servedStopRefusal, isProcessGroupAlive, killProcessGroup, leftoverGroup, readStartTimeAsync, commandLineOf, reapSession, persistRegistry, persistRegistryDurable, deriveSessionProtection, hasRecentSchedulerFiring, cancelTurnRetry, wsId, setTimeout, logMsg, sendOk: sendOkFrame, sendError: sendErrorFrame } = deps

  // The answers of a stop the daemon asked itself (stopInHandedOverHome), by its stand-in socket; every other goes out.
  const ownAnswers = new WeakMap<object, StopAnswerTo>()
  const sendOk = (ws: W, id: number | null, data: Record<string, unknown>) => {
    const own = ownAnswers.get(ws)
    if (own) own.ok(data)
    else sendOkFrame(ws, id, data)
  }
  const sendError = (ws: W, id: number | null, error: string, data?: Record<string, unknown>, level?: 'error' | 'warn' | 'info') => {
    const own = ownAnswers.get(ws)
    if (own) own.error(error, data)
    else sendErrorFrame(ws, id, error, data, level)
  }

  // ── Stop session ──
  // A refused stop request must not cancel a start that is already queued.
  async function cmdStop(ws: W, id: number, cmd: Record<string, unknown>) {
    // The asker waits 10 s for the answer from about now (remote-session-manager.ts stop).
    const arrivedAt = Date.now()
    const { sid } = cmd as { sid: string }
    if (!sid) return sendError(ws, id, 'stop: missing sid')
    if (cmd.stopRequestId !== undefined && (typeof cmd.stopRequestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cmd.stopRequestId))) {
      return sendError(ws, id, 'stop: invalid stopRequestId')
    }
    if (cmd.reason !== undefined && !['user', 'maintenance', 'idle', 'orphan', 'leader_switch'].includes(cmd.reason as string)) {
      return sendError(ws, id, 'stop: invalid reason')
    }
    if (cmd.reason === 'leader_switch') return stopForLeaderSwitch(ws, id, sid, cmd)
    // owner-home-v1: a stop the server decided on names the asking Walnut, and a
    // session the spawn journal records for another Walnut is refused
    // (stopOwnerRefusal). Checked before anything changes, so a refused stop
    // disables no supervision and fences no start. 'orphan' has its own, stricter
    // proof below.
    if (cmd.reason !== 'orphan') {
      const ownerRefusal = stopOwnerRefusal(sid, cmd)
      // The replica's stop of a session another server of its Walnut spawned last here (the Mac's)
      // guards that server's live process. When none runs (it died, or a restart adopted a stale
      // record and reaped it), there is nothing of that server's to stop: the replica's stop before
      // its respawn is answered as done, with no side effect, or its delivery was refused for good
      // (2026-12-06: a host-run session's wake failed every few minutes with not_this_server).
      // Judged inside the start gate, so a start of that server's queued there lands first and its
      // process counts. Cron supervision on keeps the refusal: only that server's stop turns it off.
      if (ownerRefusal?.detail === 'not_this_server' && stopOwnerRefusal(sid, cmd, { served: false }) === null) {
        return sessionStartGate.run(sid, async () => {
          if (!holdsLiveProcess(sid) && !cronRuntime()?.get(sid)?.enabled) {
            logMsg('info', 'cmdStop: nothing runs for a session another server of this Walnut started; answered as stopped', { sid, reason: cmd.reason, initiator: cmd.initiator })
            return sendOk(ws, id, { stopped: true, noop: true, reason: 'not_running' })
          }
          logMsg('info', 'cmdStop: stop refused for a session another Walnut started', { sid, initiator: cmd.initiator, ...ownerRefusal })
          return sendOk(ws, id, { stopped: false, ...ownerRefusal })
        })
      }
      if (ownerRefusal) {
        logMsg('info', 'cmdStop: stop refused for a session another Walnut started', { sid, reason: cmd.reason, initiator: cmd.initiator, ...ownerRefusal as { reason?: string; detail?: string } })
        return sendOk(ws, id, { stopped: false, ...ownerRefusal })
      }
    }
    // 'orphan' (orphan-stop-v1): a server found a record saying this session was
    // deliberately ended while its pid still answers. A server never signals a
    // pid it read from its database: the pid proves nothing about which daemon
    // spawned the process (2026-09-26, an ephemeral test server holding a copy of
    // the production database SIGTERM'd the user's live CLIs). It asks the owner,
    // and the owner decides with first-hand evidence (orphanStopRefusal).
    // Supervision is never touched: a supervised session is refused.
    if (cmd.reason === 'orphan') {
      return sessionStartGate.run(sid, async () => {
        const refusal = orphanStopRefusal(sid, cmd.expectPid, cmd.home)
        if (refusal) {
          logMsg('info', 'cmdStop: orphan stop refused', { sid, expectPid: cmd.expectPid, ...refusal })
          return sendOk(ws, id, { stopped: false, ...refusal })
        }
        logMsg('warn', 'cmdStop: ending an orphaned session this daemon owns', { sid, pid: cmd.expectPid })
        sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
        return stopSessionProcess(ws, id, sid, {}, arrivedAt)
      })
    }
    // Supervision may be re-enabled while queued, so an idle reap must re-check inside the gate.
    if (cmd.reason === 'idle') {
      return sessionStartGate.run(sid, async () => {
        const supervised = cronRuntime()?.get(sid)
        if (supervised?.enabled && supervised.state !== 'inactive') {
          return sendOk(ws, id, { stopped: false, reason: 'cron_supervised' })
        }
        sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
        return stopSessionProcess(ws, id, sid, {}, arrivedAt)
      })
    }
    const stopId = cmd.reason === 'maintenance' ? undefined : cmd.stopRequestId as string | undefined
    // One of another engine is no process of this registry: its worker is ended, by the same rule, and only
    // for the Walnut that started it.
    const engine = stopId ? engines.engineOf(sid) : null
    if (stopId && engine) {
      if (typeof cmd.home === 'string' && walnutOfHome(cmd.home) !== (acpRuntimeOwner(engine.runtimeId) ?? walnutOfHome(engine.home))) {
        logMsg('info', 'cmdStop: stop refused for an engine session another Walnut started', { sid, initiator: cmd.initiator })
        return sendOk(ws, id, { stopped: false, reason: 'not_owned', detail: 'other_walnut' })
      }
      const r = await engines.stop(engine, stopId)
      if (r.ok) return sendOk(ws, id, r.fields)
      const { error, errorKind } = r
      return sendError(ws, id, error, { errorKind })
    }
    // A stop this host recorded before, asked again (the server that was away sends the one its companion
    // made here): it ends what ran when it was asked, once. Judged inside the gate, so a start queued
    // before it lands first and counts. What was started since is not this stop's: nothing changes then,
    // neither the stop version (a start waiting behind would be superseded) nor supervision nor the fence.
    const done = stopId ? stopDoneHere(sid, stopId) : null
    if (stopId && done) {
      return sessionStartGate.run(sid, async () => {
        const since = await sinceThatStop(sid, done)
        if (since) {
          logMsg('info', 'cmdStop: this stop was carried out here before; what was started since is left alone', { sid, stopRequestId: stopId, ...since })
          return sendOk(ws, id, { stopped: true, noop: true, reason: 'stop_already_done', ...since })
        }
        sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
        await cronRuntime()?.disable(sid, stopId)
        noteStopFound(sid, stopId)
        return stopSessionProcess(ws, id, sid, {}, arrivedAt)
      })
    }
    // Invalidate any in-flight recovery first, then wait on persistence and the process gate; do not wait for the recovery to finish before recording the stop.
    sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
    if (cronRuntime() && cmd.reason !== 'maintenance') await cronRuntime()!.disable(sid, stopId)
    return sessionStartGate.run(sid, async () => {
      if (stopId) noteStopFound(sid, stopId)
      return stopSessionProcess(ws, id, sid, {}, arrivedAt)
    })
  }

  /**
   * The stop `stopId` as this host kept it when it carried it out: in the session's resume record, else
   * (an older build did) by the fence of its supervision, which only a service keeps. Null: never here.
   */
  function stopDoneHere(sid: string, stopId: string): StopDone | null {
    const mark = hostResume.stopOf(sid)
    if (mark?.id === stopId) return mark
    const fence = cronRuntime()?.get(sid)
    return fence?.stopRequestId === stopId ? { at: fence.stopRecordedAt } : null
  }

  /** The stop about to be carried out and the process it found, by which it knows its own when asked again. */
  function noteStopFound(sid: string, stopId: string): void {
    const session = sessions.get(sid)
    const found = session?.pid ? { pid: session.pid, startTime: session.startTime, ...(session.bootId ? { bootId: session.bootId } : {}) } : null
    // Something runs that the registry does not hold: what it is cannot be told, so it goes by time.
    hostResume.noteStop(sid, { id: stopId, at: Date.now(), ...(found || !holdsLiveProcess(sid) ? { found } : {}) })
  }

  /**
   * What became of `sid` since `stop` was carried out here, or null when that stop may
   * still have to end something (its first try failed, or what runs is not in the registry).
   * `running`: a process started since is at work now, `startedMsAgo` ago when that can be told.
   * `ranSince`: nothing runs, and a process started since ended by itself: it ended the session, not the stop.
   */
  async function sinceThatStop(sid: string, stop: StopDone): Promise<{ running: boolean; pid?: number; startedMsAgo?: number; ranSince?: true } | null> {
    const session = sessions.get(sid)
    const gone = session?.state !== 'running' && !holdsLiveProcess(sid)
    if (!session?.pid) return gone ? { running: false } : null
    const exact = typeof session.spawnTs === 'number'
    const startedAt = cliStartMs(session.spawnTs, session.startTime, exact ? null : await hostBootTimeSec())
    const after = startedAfterStop(stop, { pid: session.pid, startTime: session.startTime, bootId: session.bootId, startedAt, exact })
    // A stop that found nothing tells no process by its identity: one that had ended before it is known by its time alone.
    if (gone) return { running: false, ...(after && (stop.found || (exact && stop.at !== undefined && session.spawnTs! > stop.at)) ? { ranSince: true } : {}) }
    if (!after) return null
    const running = session.state === 'running' && holdsLiveProcess(sid)
    return running ? { running, pid: session.pid, ...startedAgo(startedAt) } : { running }
  }

  /**
   * Whether anything may still run for `sid` here: a registry process or its group that answers a
   * signal 0 (EPERM and other errors count as running: unknown is never "gone"), a cron-saved process
   * of this boot that does, or an ACP worker this daemon holds. False only when every one is gone.
   */
  function holdsLiveProcess(sid: string): boolean {
    const answers = (pid: number): boolean => {
      if (!Number.isSafeInteger(pid) || pid <= 1) return false
      try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH' }
    }
    if (acp.heldBy(sid)) return true
    const saved = cronRuntime()?.get(sid)?.process
    if (saved && saved.bootId === daemonBootId() && answers(saved.pid)) return true
    const pid = sessions.get(sid)?.pid
    if (!pid) return false
    return answers(pid) || isProcessGroupAlive(pid)
  }

  /**
   * owner-home-v1: why this daemon will NOT carry out a stop the server decided
   * on (reason user, maintenance, idle or leader_switch), or null when it may.
   *
   * A pid or a sid in a server's database proves nothing about which Walnut
   * started the session: an ephemeral test server over a copy of the production
   * data holds the user's session ids, and a remote host's daemon is shared by
   * every Walnut that reaches it. So a stop names the asking Walnut (`home`, its
   * data dir) and the spawn journal's first line for the sid decides:
   *  - it names a Walnut: only that one may stop the session, for any reason;
   *  - it names none (first spawned before the journal recorded homes, or not
   *    journaled at all): `strict` (an ephemeral server, which never started such
   *    a session) is refused; otherwise a session with a journal line keeps
   *    today's behaviour, and an unjournaled one may only be stopped by a person
   *    (`initiator: 'human'`), never by a reaper or sweep.
   * A session one Walnut started stays that Walnut's even after another one
   * resumes it: the second is refused here (fail closed), and this daemon's own
   * idle reaper still ends the process.
   * A request with no `home` comes from a server older than owner-home-v1 and
   * keeps today's behaviour. stopSessionProcess still checks the registry and the
   * process start time before any signal.
   */
  function stopOwnerRefusal(sid: string, cmd: Record<string, unknown>, opts: { served?: boolean } = {}): { reason: string; detail?: string } | null {
    const home = cmd.home
    if (home === undefined) return null
    if (typeof home !== 'string' || !home) return { reason: 'bad_request', detail: 'home must name the asking Walnut' }
    const served = opts.served === false ? null : servedStopRefusal(sid, home, cmd.judged === true)
    if (served) return served
    const owner = journaledHome(sid)
    if (owner) return owner === walnutOfHome(home) ? null : { reason: 'not_owned', detail: 'other_walnut' }
    const journaled = journaledIds().has(sid)
    const detail = journaled ? 'no_journaled_walnut' : 'not_journaled'
    if (cmd.strict === true) return { reason: 'not_owned', detail }
    if (journaled) return null
    const human = cmd.initiator === 'human' || (cmd.initiator === undefined && cmd.reason === 'user')
    return human ? null : { reason: 'not_owned', detail }
  }

  /**
   * 'leader_switch' (leader-switch-home-stop-v1): the switch stop of the machine handing the leader over ends every
   * session working in its data home before the final batch. It names the stop (`stopRequestId`, the same on a
   * retry) and the asking Walnut (`home`, the owner-home-v1 rule); the answer comes only once the process group is
   * gone, and a CLI that outlives SIGTERM is an error, never a force kill. Cron supervision goes off WITHOUT a fence
   * (`supervision: 'off'`; 'none' when it was not on): the handed-over marker and the spawn guard refuse every start in
   * the home, the stop version supersedes a start racing the stop, and a rollback turns it on again with
   * `cron.supervision {sid, enabled: true}` while a fence an earlier user stop left stays as it was. An ACP worker
   * this daemon holds (or started and already ended: a retried stop) is ended through its strict stop (it would
   * outlive the daemon). A refusal says whether this daemon holds something for the sid (leaderSwitchRefusal).
   */
  async function stopForLeaderSwitch(ws: W, id: number, sid: string, cmd: Record<string, unknown>) {
    const arrivedAt = Date.now()
    if (cmd.stopRequestId === undefined) return sendError(ws, id, 'stop: leader_switch needs a stopRequestId')
    const home = cmd.home
    if (typeof home !== 'string' || !home) return sendError(ws, id, 'stop: leader_switch needs the asking Walnut (home)')
    if (acp.heldBy(sid) || (!sessions.has(sid) && acpRuntimeOwner(sid) !== undefined)) {
      const owner = acpRuntimeOwner(sid)
      const refusal = !owner ? { reason: 'not_owned', detail: 'not_journaled' }
        : owner !== walnutOfHome(home) ? { reason: 'not_owned', detail: 'other_walnut' } : null
      if (refusal) return leaderSwitchRefusal(ws, id, sid, refusal, 'acp')
      logMsg('info', 'cmdStop: ending an ACP worker for a leader switch', { sid })
      return sessionStartGate.run(sid, () => acp.acpStop(sid, { strict: true })).then(
        () => sendOk(ws, id, { stopped: true, kind: 'acp', supervision: 'none' }),
        (error) => sendError(ws, id, `stop: ${(error as Error).message}`, { kind: 'acp' }),
      )
    }
    const refusal = stopOwnerRefusal(sid, cmd)
    if (refusal) return leaderSwitchRefusal(ws, id, sid, refusal, 'claude')
    sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
    const runtime = cronRuntime()
    const supervised = !!runtime?.get(sid)?.enabled
    if (supervised) await runtime!.disable(sid)
    return sessionStartGate.run(sid, () => stopSessionProcess(ws, id, sid, { kind: 'claude', supervision: supervised ? 'off' : 'none' }, arrivedAt))
  }

  /**
   * A refused leader switch stop, answered under the session's gate (a start in flight lands first) with whether
   * this daemon holds something for the sid: a registry entry whose process lives, an enabled cron record, an ACP
   * worker or its group. "not_journaled" means it holds nothing; held with no owner record is
   * `{ held: true, reason: 'not_owned', detail: 'no_owner_record', kind, pid? }`, which the switch counts as a failure.
   */
  function leaderSwitchRefusal(ws: W, id: number, sid: string, refusal: { reason: string; detail?: string }, kind: 'claude' | 'acp') {
    return sessionStartGate.run(sid, async () => {
      const held = claudeHeldBy(sid) ?? acp.heldBy(sid)
      const noRecord = refusal.detail === 'not_journaled' || refusal.detail === 'no_journaled_walnut'
      const answer = held && noRecord ? { reason: 'not_owned', detail: 'no_owner_record' } : refusal
      logMsg('info', 'cmdStop: leader switch stop refused', { sid, kind, held: !!held, ...answer })
      return sendOk(ws, id, { stopped: false, held: !!held, ...answer, kind, ...(held?.pid ? { pid: held.pid } : {}) })
    })
  }

  /** What the session registry and the cron supervision hold for `sid`: a live process, or supervision on. */
  function claudeHeldBy(sid: string): { pid: number | null } | null {
    const session = sessions.get(sid)
    const pid = session?.pid
    if (pid && Number.isSafeInteger(pid) && pid > 1 && (session.state === 'running' || isProcessGroupAlive(pid))) return { pid }
    const record = cronRuntime()?.get(sid)
    if (record?.enabled) return { pid: record.process?.pid ?? null }
    return null
  }

  /**
   * Why this daemon will NOT end `sid` as an orphan, or null when it may.
   *
   * Ownership first, all first-hand: the sid is in THIS daemon's registry with
   * exactly the pid the server named, the .pgid file in this daemon's own streams
   * dir names the same group (written at spawn by this daemon, or by the earlier
   * daemon on the same dir it adopted the session from), and the host's spawn
   * journal records the sid as started for the asking Walnut (`home`, its data
   * dir). A remote host's daemon is shared by every Walnut that reaches it, so
   * "this daemon spawned it" alone would let a server end another server's
   * session. A process that fails any of these belongs to someone else:
   * 'not_owned'. Then liveness, with the same keep-alive rules the idle scanner
   * uses: recent output, a turn in flight, a cron, a team, a running background
   * task or a pending turn retry all refuse. stopSessionProcess then re-checks
   * the process identity (start time) before its first signal.
   *
   * Race window: cmdStop runs this and stopSessionProcess under the same per-sid
   * gate a start takes, and from here to the first SIGINT everything is
   * synchronous, so no other daemon command (a send included) can land between
   * the check and the signal. Only the CLI itself could start work in between
   * (a cron firing inside it), a window of microseconds.
   */
  function orphanStopRefusal(sid: string, expectPid: unknown, home: unknown): { reason: string; detail?: string } | null {
    if (typeof expectPid !== 'number' || !Number.isSafeInteger(expectPid) || expectPid <= 1) {
      return { reason: 'bad_request', detail: 'expectPid must be an integer above 1' }
    }
    if (typeof home !== 'string' || !home) return { reason: 'bad_request', detail: 'home must name the asking Walnut' }
    const session = sessions.get(sid)
    if (!session) return { reason: 'not_owned', detail: 'not_in_registry' }
    const served = servedStopRefusal(sid, home)
    if (served) return served
    if (session.pid !== expectPid) return { reason: 'not_owned', detail: 'pid_mismatch' }
    if (SERVICE_MODE && session.bootId && session.bootId !== daemonBootId()) return { reason: 'not_owned', detail: 'previous_boot' }
    if (session.state !== 'running' || session.exitCode !== null) return { reason: 'not_running' }
    let pgid = NaN
    try { pgid = parsePgid(fs.readFileSync(session.pgidPath, 'utf-8')) ?? NaN } catch { /* no pgid file: not provable */ }
    if (pgid !== expectPid) return { reason: 'not_owned', detail: 'pgid_mismatch' }
    if (!journaledIds().has(sid)) return { reason: 'not_owned', detail: 'not_journaled' }
    const owner = journaledHome(sid)
    if (owner !== walnutOfHome(home)) return { reason: 'not_owned', detail: owner ? 'other_walnut' : 'no_journaled_walnut' }
    const now = Date.now()
    let mtimeMs: number
    try { mtimeMs = fs.statSync(session.jsonlPath).mtimeMs } catch { return { reason: 'protected', detail: 'no-stream-file' } }
    // Awake time, as the idle scan and the server's idle timeout count it.
    if (awakeBetween(mtimeMs, now) < SESSION_IDLE_WARNING_MS()) return { reason: 'recent_output' }
    if (session.foldState && session.foldState.turnActive) return { reason: 'protected', detail: 'turn-active' }
    const prot = deriveSessionProtection(session, sid, now)
    if (prot.source) return { reason: 'protected', detail: prot.source }
    if (hasRecentSchedulerFiring(sid, SESSION_IDLE_KILL_MS())) return { reason: 'protected', detail: 'cron-debug-log' }
    return null
  }

  /**
   * A session whose spawn could not read its process's start time (a `ps` that
   * timed out under load) gets one now, when the live process's own command line
   * names this session with the args the daemon spawned it with, as the CLI runs them
   * (argvNamesSession over spawnedForms: its content values ride argv files, never the
   * inline form the registry keeps). Without it the record stayed empty for
   * good, adopted that way again by every restart, and every stop of the process
   * was refused: 2026-10-28, one CLI, a refusal every 30 s for over a day. The
   * stop's own check then compares a second reading against this one.
   * 'unproven': both were read and do not prove it (the answer while this process lives);
   * 'unread': a read failed (a `ps` timed out under load), so asking again later may prove it.
   */
  async function recordMissingStartTime(sid: string, session: SessionData<W>): Promise<'recorded' | 'unproven' | 'unread' | 'skipped'> {
    const pid = session.pid
    if (session.startTime || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return 'skipped'
    if (SERVICE_MODE && session.bootId !== daemonBootId()) return 'skipped'
    const startTime = await readStartTimeAsync(pid)
    const argv = startTime ? await commandLineOf(pid) : null
    // Both reads waited: the record may have ended or been replaced meanwhile.
    if (sessions.get(sid) !== session || session.startTime) return 'skipped'
    const spawned = Array.isArray(session.args) ? cliArgvFiles.spawnedForms(session.args.map(String)) : undefined
    if (!startTime || !argv || !argvNamesSession(argv, sid, spawned)) {
      logMsg('warn', 'process identity: no start time recorded, and the process does not prove it runs this session', {
        sid, pid, startTimeRead: !!startTime, commandLineRead: argv !== null && argv !== '',
      })
      return startTime && argv ? 'unproven' : 'unread'
    }
    session.startTime = startTime
    persistRegistry()
    logMsg('info', 'process identity: recorded the missing start time (its command line names the session)', { sid, pid, startTime })
    return 'recorded'
  }

  /**
   * True only when it is proven that the recorded process is not the one living under its pid:
   * the daemon already saw it die, a start time was recorded, the pid now has another readable start
   * time, and its command line (readable, not empty) names neither the session nor its argv files.
   * Anything unread is not proof.
   */
  async function pidNowRunsAnotherProgram(sid: string, session: SessionData<W>, recordedStartTime: string | null | undefined): Promise<boolean> {
    const pid = session.pid
    // Only a record whose death this daemon already saw: a live-looking record is never declared gone.
    if (session.state !== 'dead') return false
    if (!recordedStartTime || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) return false
    if (sessions.get(sid) !== session || (SERVICE_MODE && session.bootId !== daemonBootId())) return false
    const now = await readStartTimeAsync(pid)
    if (!now || now === recordedStartTime) return false
    const argv = await commandLineOf(pid)
    if (argv === null || argv === '') return false
    // The reads waited: the verdict holds only while this record is still the daemon's own and dead.
    if (sessions.get(sid) !== session || session.state !== 'dead') return false
    // Loose on purpose: a live CLI runs its argv as files (cli-argv-files-core.ts), so any mention
    // of the session or of one of its argv files means it may still be ours.
    if (argv.includes(sid)) return false
    const files = Array.isArray(session.args) ? cliArgvFiles.spawnedForms(session.args.map(String)).files : []
    return !files.some((name: string) => argv.includes(name))
  }

  /** The pid's own process is gone (ESRCH) while its process group still has members. */
  function leaderGoneWithGroup(pid: number): boolean {
    try { process.kill(pid, 0); return false } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ESRCH' && isProcessGroupAlive(pid)
    }
  }

  /**
   * `extra`: fields every answer of this stop carries (a leader switch stop's kind and supervision).
   * `arrivedAt`: when the stop command came, which a leftover group's end keeps inside the asker's wait.
   */
  async function stopSessionProcess(ws: W, id: number, sid: string, extra: Record<string, unknown> = {}, arrivedAt = Date.now()) {
    const session = sessions.get(sid)
    if (!session || !session.pid) {
      const saved = cronRuntime()?.get(sid)?.process
      if (saved && saved.bootId === daemonBootId()) {
        try {
          process.kill(saved.pid, 0)
          return sendError(ws, id, 'stop: saved process is still alive but not adopted; stop confirmation is pending', extra)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return sendError(ws, id, 'stop: saved process liveness is unknown', extra)
        }
      }
      logMsg('info', 'cmdStop: session not in registry (nothing to kill)', {
        sid, hasSession: !!session, hasPid: !!session?.pid,
      })
      return sendOk(ws, id, { ...extra, stopped: true, noop: true, reason: 'not_in_registry' })
    }

    const pid = session.pid
    if (!Number.isSafeInteger(pid) || pid <= 1) return sendError(ws, id, 'stop: invalid process identity', extra)
    if (SERVICE_MODE && session.bootId && session.bootId !== daemonBootId()) {
      return sendOk(ws, id, { ...extra, stopped: true, noop: true, reason: 'previous_boot' })
    }
    // The registry written, then the stop answered as done: { stopped: true, ...fields }.
    const answerStopped = (fields: Record<string, unknown>): Promise<void> => persistRegistryDurable().then(
      () => sendOk(ws, id, { ...extra, stopped: true, ...fields }),
      (failure) => sendError(ws, id, `stop: registry persistence failed: ${String(failure)}`, extra),
    )
    const endLeftover = async (): Promise<void> => {
      const answer = await leftoverGroup.endLeftoverGroup(leftoverOf(sid, session, () => sessions.get(sid) === session), arrivedAt + LEFTOVER_STOP_BUDGET_MS)
      // Reaped with no group signal either way; only an ended group reads as a confirmed stop. A group
      // left running is no exit this daemon watched, so a later stop proves nothing against this one.
      // Each reason literal, so the reap-reason ratchet (daemon-settled-exit.test.ts) classifies both.
      if (sessions.get(sid) === session) {
        if (answer.reason === 'leftover_group_ended' || answer.reason === 'already_exited') reapSession(sid, 0, 'stop-confirmed', true)
        else reapSession(sid, 0, 'stop-left-group', true)
      }
      return answerStopped(answer)
    }
    // The process is gone (ESRCH): answered as already exited, once; null: it is there (or its liveness cannot be told, refused).
    const goneAnswer = (): Promise<void> | void | null => {
      try { process.kill(pid, 0) } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return sendError(ws, id, 'stop: process liveness is unknown; refusing to signal', extra)
        // The CLI is gone and its group lives on (an MCP server, a background shell): ended when it is
        // proven the session's own, else left unsignalled with the stop answered, so a restart goes ahead
        // (2026-12-14: refused for good here, and every restart of the session with it).
        if (isProcessGroupAlive(pid)) return endLeftover()
        reapSession(sid, 0, 'stop-confirmed', true)
        return answerStopped({ noop: true, reason: 'already_exited' })
      }
      return null
    }
    const gone = goneAnswer()
    if (gone !== null) return gone
    const backfill = session.startTime ? 'skipped' : await recordMissingStartTime(sid, session)
    const originalStartTime = session.startTime
    // The last start time sameProcess read (null: it could not read one).
    let startTimeNow: string | null = null
    // The start time is read async (a `ps` on macOS takes seconds under load and ran on the server's
    // loop here, 2026-12-01): the record is checked again after the read, so one replaced or
    // reaped while it ran never counts as the same process.
    const sameProcess = async (): Promise<boolean> => {
      if (sessions.get(sid) !== session || pid <= 1 || (SERVICE_MODE && session.bootId !== daemonBootId()) || !originalStartTime) return false
      const now = await readStartTimeAsync(pid)
      startTimeNow = now
      return now === originalStartTime && sessions.get(sid) === session
    }
    // One read decides both questions below (it was two `ps` calls when the check ran on the loop).
    const identified = await sameProcess()
    // The CLI may have exited while the start time was being read (the read then answers nothing): that is
    // an exit, not an identity nobody can prove.
    if (!identified && sessions.get(sid) === session) {
      const goneNow = goneAnswer()
      if (goneNow !== null) return goneNow
    }
    if (!identified && await pidNowRunsAnotherProgram(sid, session, originalStartTime)) {
      // The recorded CLI is gone and its pid belongs to another program now (2026-11-05: a CLI
      // stopped at 06:03 kept its record, the pid was reused, and a send to the session failed with
      // "process identity is unknown" until the new program ended). Nothing is signalled.
      logMsg('info', 'cmdStop: the recorded process is gone; its pid runs another program now (not signalled)', {
        sid, pid, recordedStartTime: originalStartTime ?? null, state: session.state,
      })
      return answerStopped({ noop: true, reason: 'pid_reused' })
    }
    if (!identified) {
      logMsg('warn', 'cmdStop: process identity is unknown; refusing to signal', {
        sid, pid, wsId: wsId(ws), recordedStartTime: originalStartTime ?? null,
      })
      // The code tells the asker this refusal stands while this process lives (the server's idle
      // reap asks such a process again only hours later: core/sessions/idle-stop-declined.ts), and only
      // when what was read disproves it: a read that failed (a `ps` timed out under load) may prove it
      // on the next ask, so that refusal carries no code.
      const lasting = backfill === 'unproven' || (!!originalStartTime && startTimeNow !== null && startTimeNow !== originalStartTime)
      return sendError(ws, id, 'stop: process identity is unknown; refusing to signal', lasting ? { ...extra, code: 'IDENTITY_UNKNOWN' } : extra)
    }
    logMsg('info', 'cmdStop: stopping session (process group kill)', { sid, pid })

    // Nobody sends `stop` by accident, so record the intent BEFORE the first
    // signal: the death lands asynchronously (orphan poll → ESRCH → code -1) and
    // by then nothing remembers this was asked for. Without the stamp reapSession
    // falls back to the JSONL tail, which says "not a clean turn end" for any
    // session whose last line isn't a type:result, and the projection paints a red
    // Error. This path is how the SERVER's idle reaper kills (mgr.kill() → stop
    // RPC), not the daemon's own scan, so it needs its own stamp: a LOCAL session
    // auto-stopped after 2h idle surfaced as "Session ended unexpectedly and no
    // cause was recorded" (2026-09-03).
    session.intentionalStopAt = Date.now()

    // An explicit stop is a human decision — it must never be undone by a pending
    // auto-retry respawning the CLI a few minutes later. Cancel the timer AND
    // clear the streak so an in-flight `result` line can't re-arm one either.
    cancelTurnRetry(sid, 'session-stopped')
    if (session.turnRetry) clearTurnRetryStreak(session.turnRetry)

    try { await killProcessGroup(pid, 'SIGINT') } catch (error) {
      return sendError(ws, id, `stop: ${(error as Error).message}`, extra)
    }
    return new Promise<void>((resolve) => {
      const reply = (error?: string) => {
        if (error) sendError(ws, id, error, extra)
        else sendOk(ws, id, { ...extra, stopped: true })
        resolve()
      }
      let checks = 0
      // The check awaits a start time: a throw there still answers the stop, never hangs it.
      const failCheck = (error: unknown): void => reply(`stop: ${String(error)}`)
      const checkExit = async (): Promise<void> => {
        // The CLI itself may have exited on the SIGINT (and been reaped) while its children are still
        // leaving its group (2026-11-12: a Demo reset's stop answered "identity changed" 200 ms after the
        // CLI ended). With the leader gone and the group alive, no process can hold this pid (a group's
        // id is not reused while it has members), so the members are the CLI's own: keep waiting, with
        // the SIGTERM below. Only a live process whose identity changed is refused.
        // Identity is read BEFORE the group: on macOS readStartTime is a `ps` call, and the last member
        // leaving during it made a group read before it say alive and the one inside leaderGoneWithGroup
        // say empty, so a finished stop answered "identity changed" (2026-11-13, a flaky twins e2e).
        const ours = await sameProcess() || leaderGoneWithGroup(pid)
        if (!isProcessGroupAlive(pid)) {
          if (sessions.get(sid) === session) {
            reapSession(sid, 0, 'stop-confirmed', true)
            persistRegistryDurable().then(() => reply(), (error) => reply(`stop: registry persistence failed: ${String(error)}`))
            return
          }
          return reply()
        }
        if (!ours) return reply('stop: process identity changed; no further signals sent')
        checks++
        if (checks === 25) {
          try { await killProcessGroup(pid, 'SIGTERM') } catch (error) { return reply(`stop: ${String(error)}`) }
        }
        if (checks >= 35) return reply('stop: process did not exit after SIGTERM; automatic recovery remains disabled')
        setTimeout(() => { checkExit().catch(failCheck) }, 200)
      }
      setTimeout(() => { checkExit().catch(failCheck) }, 200)
    })
  }

  /**
   * The daemon's own stop of a session working in a data home a leader switch handed over (daemon-handed-over-sweep.ts):
   * as the switch stop's (stopForLeaderSwitch), with no asking Walnut: no process may work in that home, whoever started
   * it. Only the process the sweep saw (`pid`) while the home is still marked (`stillMarked`, read again right before):
   * a session started since (the marker gone: the home leads again) is left alone. Then the stop version raised (a
   * start racing it is superseded), cron supervision off with no fence, SIGINT then SIGTERM under the session's gate;
   * an ACP worker by its strict stop. Never a force kill. `left`: not stopped, nothing wrong (another process, or the
   * home no longer marked).
   */
  async function stopInHandedOverHome(sid: string, kind: 'claude' | 'acp', pid: number | null, stillMarked: () => Promise<boolean>): Promise<{ ok: boolean; left?: boolean; detail: string }> {
    const seen = () => (kind === 'acp' ? acp.heldBy(sid)?.pid ?? null : sessions.get(sid)?.pid ?? null) === pid
    if (!seen()) return { ok: false, left: true, detail: 'another process runs the session now' }
    // Both checks again under the session's gate, before anything changes: a start (the home leading again after a
    // switch back) runs under the same gate, so none can come between them and the stop.
    const recheck = async (): Promise<{ ok: false; left: true; detail: string } | null> => {
      if (!seen()) return { ok: false, left: true, detail: 'another process runs the session now' }
      if (!(await stillMarked())) return { ok: false, left: true, detail: 'the home is no longer marked handed over' }
      return null
    }
    if (kind === 'acp') {
      return sessionStartGate.run(sid, async () => {
        const left = await recheck()
        if (left) return left
        await acp.acpStop(sid, { strict: true })
        return { ok: true, detail: 'acp worker stopped' }
      }).catch((error: unknown) => ({ ok: false, detail: error instanceof Error ? error.message : String(error) }))
    }
    let answer: { ok: boolean; left?: boolean; detail: string } = { ok: false, detail: 'no answer' }
    await sessionStartGate.run(sid, async () => {
      const left = await recheck()
      if (left) { answer = left; return }
      sessionStopVersions.set(sid, (sessionStopVersions.get(sid) ?? 0) + 1)
      // The cron runtime's disable takes no session gate (its enable does), so it runs here.
      const runtime = cronRuntime()
      const supervised = !!runtime?.get(sid)?.enabled
      if (supervised) await runtime!.disable(sid)
      // The process stop answers a socket: a stand-in one whose answers come back here (sendOk / sendError at the top).
      const own = {} as W
      ownAnswers.set(own, {
        // A noop (gone already, a previous boot's entry, its pid another program's now): nothing was ended here.
        ok: (data) => { answer = data.noop === true ? { ok: false, left: true, detail: `nothing to end (${String(data.reason ?? 'noop')})` } : { ok: true, detail: 'stopped' } },
        error: (error) => { answer = { ok: false, detail: error } },
      })
      await stopSessionProcess(own, 0, sid, { kind: 'claude', supervision: supervised ? 'off' : 'none' })
    })
    return answer
  }

  /** `stop` asked by this process manager for somebody it answers itself (session-control-core.ts): the answer a socket would hear. */
  function askStop(cmd: Record<string, unknown>): Promise<{ ok: true; result: Record<string, unknown> } | { ok: false; error: string; extra?: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const own = {} as W
      ownAnswers.set(own, { ok: (result) => resolve({ ok: true, result }), error: (error, extra) => resolve({ ok: false, error, ...(extra ? { extra } : {}) }) })
      cmdStop(own, 0, cmd).catch(reject)
    })
  }

  return { cmdStop, askStop, stopOwnerRefusal, holdsLiveProcess, stopSessionProcess, stopInHandedOverHome, leaderGoneWithGroup }
}
