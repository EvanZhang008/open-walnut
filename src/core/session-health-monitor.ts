/**
 * Session Health Monitor — periodic liveness checks for non-terminal sessions.
 *
 * Runs every 30 seconds inside the server process. For each non-terminal session:
 *   1. Check isProcessAlive (routes through session manager or daemon connection)
 *   2. If process dead: set process_status='error' (with errorMessage) or 'stopped'
 *   3. Clear task session slot on error (agent_complete keeps slot for resume)
 *   4. Emit session:status-changed
 *   5. Check idle timeout: kill sessions whose outputFile mtime exceeds the threshold.
 *      Uses file mtime — persistent on disk, survives server restarts, no state machine dependency.
 *      Sessions within WILL_REAP_WARN_WINDOW_MS of that kill emit `session:will-reap`
 *      once per idle episode — the only pre-death signal Walnut can honestly make
 *      (see docs/decision/no-session-end-gist.md: `session:ended` is per-turn).
 */

import { judgedHereRecords } from './sessions/judge-of.js'
import fsp from 'node:fs/promises'
import { log } from '../logging/index.js'
import { isSessionProcessAlive, isLocalJsonlFresh } from '../utils/session-liveness.js'
import { bus, EventNames } from './event-bus.js'
import { runPeriodic, slowTickVerdict, slowTickWarnMs, STUCK_WALL_CEILING_MS, type PeriodicHandle, type TickContext } from './periodic-task.js'
import { armAwake, awakeSinceMs, type AwakeMark } from '../lib/awake-deadline.js'
import { awakeBetween, sleepLedgerNow } from '../lib/sleep-ledger.js'
import { currentRemoteWaitMeter, openRemoteWaitLane, withRemoteWaitMeter, type RemoteWaitHost } from './remote-wait.js'
import type { ProcessStatus, SessionRecord, Task, TaskPhase } from './types.js'
import type { SessionWillReapEvent } from './event-types.js'
import { emitSessionStatusChanged, settleStoppedPrompt, settleUnrescuableStoppedPrompts } from './session-tracker.js'
import { LIVENESS_PROBE_CONCURRENCY } from './sessions/liveness-concurrency.js'
import {
  classifySessionError,
  isRescuableStoppedRecord,
  RESCUABLE_STOPPED_WINDOW_MS,
} from './session-error-kind.js'
import { engineCaps } from './agents/engine-registry.js'
import { isMainAgentTask } from './org/main-stays-active.js'
import { phaseMadeAt } from './task-field-times.js'
import { memoryPressureShedding } from './memory-pressure.js'
import { ENDED_SESSION_IDLE_TIMEOUT_MS, isEndedSessionCli } from './sessions/ended-session-clis.js'
import { transcriptLastActivityMs } from './transcript-last-activity.js'
import { reportGauge } from './health-monitor/gauges.js'
import { mapLimit } from '../utils/map-limit.js'
import { readLoopCpuUs } from './stall-recorder-hold.js'
import os from 'node:os'
import {
  localIdleExitMs, localLiveLimit, hostLiveLimit, isLocalLiveProcess, isHostLiveProcess, mustStay, exitsLast, userHereIn, userHereBy, userHereWindowMs, evictionOrder,
  EVICT_MIN_QUIET_MS,
  type EvictionCandidate, type LiveRunnerView,
} from './sessions/live-sessions.js'
import { cliHostOf, execHostOf } from './sessions/session-row-owner.js'
import { IdleStopDeclined, idleStopRefusalLasts } from './sessions/idle-stop-declined.js'
import { IdleExitHeldLog, outlivingSourcesOf, type IdleHeldWhy } from './sessions/idle-exit-held.js'
import { isHostProbeStalled, noteProbeAnswered, noteProbeTimeout } from './sessions/host-probe-stalls.js'

/** Best effort: an unreadable task is not the main agent's. */
async function isMainAgentTaskId(taskId: string): Promise<boolean> {
  try {
    const { getTask } = await import('./task-manager.js')
    return isMainAgentTask(await getTask(taskId))
  } catch {
    return false
  }
}
const HEALTH_CHECK_INTERVAL_MS = 30_000
/** Adaptive slow-down: with an empty active set there is nothing to watch. */
const HEALTH_CHECK_IDLE_INTERVAL_MS = 5 * 60_000
/** Per-tick budget — must stay below the interval so ticks can never overlap-stack. */
const HEALTH_CHECK_BUDGET_MS = 20_000
/**
 * Every awaited phase of a tick has a deadline: what is left of the budget (at least
 * PHASE_MIN_MS) plus PHASE_GRACE_MS, room for one daemon command's own 30s timeout.
 * The budget alone is cooperative, checked BETWEEN phases, so a phase that waited on a
 * slow host held the whole tick: ticks of 14, 29 and 52 minutes on 2026-11-12, while
 * the snapshot pull that would have settled a dead remote CLI never ran.
 */
const PHASE_MIN_MS = 5_000
const PHASE_GRACE_MS = 15_000
/** An overrun phase still running warns again this often while later ticks skip it. */
const PHASE_STUCK_WARN_MS = 5 * 60_000
/** Past this, an overrun phase is given up on: a promise that never settles must not
 *  switch the monitor off until the next restart. */
const PHASE_ABANDON_MS = 15 * 60_000
/** A promise in flight this long on the wall clock is given up on too, however little of it was awake. */
function overWallCeiling(mark: AwakeMark): boolean {
  return sleepLedgerNow() - mark.wall > STUCK_WALL_CEILING_MS
}
/** Phases that read each other's results (the ids each one already handled). While
 *  one of them overruns, none of them runs: an empty skip set from an abandoned
 *  idle reap would let the liveness loop overwrite the 'stopped' it is writing. */
const DEPENDENT_PHASES = new Set(['reconcileStuck', 'hungSessions', 'idleTimeout', 'liveLimit', 'taskPhases'])
/** Orphan sweep runs on its own slow cadence — a leaked process doesn't need 30s precision. */
const ORPHAN_SWEEP_EVERY_TICKS = 120
/** Idle stops in flight at once per tick (each waits on its daemon, up to ~15s). */
const IDLE_REAP_CONCURRENCY = 4
/** Liveness probes in flight at once before the liveness loop; the loop's writes stay one at a time and in order. */
export { LIVENESS_PROBE_CONCURRENCY }
/**
 * Daemon round trips in flight at once in the snapshot pull and the stuck-session
 * reconcile. Both used to run one after another: up to 15 `getState` calls and 5
 * stream-tail reads a tick, 0.3 to 0.5 s each, so with ~85 live sessions every tick
 * hit both caps and spent 4 to 5 s waiting in line, and machine load pushed the tick
 * past its 5 s warn line about 40 times an hour (2026-11-23). The caps per tick stay
 * the same, so a slow host gets no more calls than before; it only stops costing
 * one full timeout per session.
 */
export const DAEMON_RPC_CONCURRENCY = 4
/** A tick slower than this logs at warn with its phase breakdown; faster ones at debug. */
export const SLOW_TICK_WARN_MS = slowTickWarnMs(HEALTH_CHECK_BUDGET_MS)

/**
 * A stretch of a tick that started at `t0`, with `waitAtT0` of remote wait already counted:
 * its wall time and how much of it waited on another machine's Walnut server (remote-wait.ts).
 */
function tickStretch(t0: number, waitAtT0 = 0): { totalMs: number; remoteWaitMs: number } {
  const totalMs = Date.now() - t0
  const remoteWaitMs = Math.min(totalMs, Math.max(0, (currentRemoteWaitMeter()?.waitMs() ?? 0) - waitAtT0))
  return { totalMs, remoteWaitMs }
}

/** The hosts the whole tick waited on, for its slow line (only when it waited on any). */
function tickRemoteHosts(remoteWaitMs: number): Record<string, RemoteWaitHost> | undefined {
  return remoteWaitMs > 0 ? currentRemoteWaitMeter()?.facts().remoteHosts : undefined
}
/**
 * After the owner refuses an idle stop, the same process is not asked again for
 * IDLE_REAP_RETRY_BACKOFF_MS, or IDLE_REAP_LASTING_BACKOFF_MS when the refusal stands while it lives
 * (an unreachable host or a lost answer is asked again next tick), across server restarts:
 * sessions/idle-stop-declined.ts.
 */
export { IDLE_REAP_RETRY_BACKOFF_MS, IDLE_REAP_LASTING_BACKOFF_MS } from './sessions/idle-stop-declined.js'
/** How long the live limit's announcement (`session:will-reap`) comes before its stop: one tick. */
export const LIVE_LIMIT_WARN_MS = 25_000

/**
 * What a slow tick's line carries besides its phases, so it says whether the tick
 * waited or was starved: the loop thread's CPU over the tick (all of the server's
 * work on that thread, the tick's included) and the machine's 1-minute load per
 * core (past 1, runnable threads queue for a core and every await resumes late;
 * 2026-11-23 the slow ticks came at loads of 20 to 42 on 14 cores).
 */
export function tickLoadFacts(loopCpuT0Us: number): { loopCpuMs: number; load1PerCore: number } {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  return {
    loopCpuMs: Math.round((readLoopCpuUs() - loopCpuT0Us) / 1000),
    load1PerCore: Math.round((os.loadavg()[0] / Math.max(1, cores)) * 100) / 100,
  }
}

/**
 * Warm the cycle's liveness memo for `sessions`, LIVENESS_PROBE_CONCURRENCY at a time.
 * Stops starting probes once the tick is over budget (the loop then breaks on its own
 * budget check). A probe that throws is left in the memo for the loop to meet, as
 * before; here it is only caught so it is never an unhandled rejection.
 */
export async function prefetchLiveness(
  sessions: SessionRecord[],
  isAlive: (s: SessionRecord) => Promise<boolean>,
  ctx?: TickContext,
): Promise<void> {
  await mapLimit(sessions, LIVENESS_PROBE_CONCURRENCY, async (s) => {
    if (ctx?.overBudget()) return
    try { await isAlive(s) } catch { /* the loop sees it */ }
  })
}

/** What an idle reap calls. Loaded once per tick, before the reap workers start. */
interface IdleReapTools {
  stopThroughOwner: typeof import('./sessions/owner-stop.js').stopThroughOwner
  markExpectedTeardown?: (sessionId: string, reason: string) => (() => void) | undefined
}

async function loadIdleReapTools(): Promise<IdleReapTools> {
  const { stopThroughOwner } = await import('./sessions/owner-stop.js')
  let markExpectedTeardown: IdleReapTools['markExpectedTeardown']
  try {
    const { sessionRunner } = await import('../providers/claude-code-session.js')
    markExpectedTeardown = (sid, reason) => sessionRunner.markExpectedTeardown(sid, reason)
  } catch { /* runner unavailable: the stop is still correct */ }
  return { stopThroughOwner, markExpectedTeardown }
}
/** Rollback switch: WALNUT_HEALTH_V2=0 restores the legacy whole-table scan. */
const HEALTH_V2 = process.env.WALNUT_HEALTH_V2 !== '0'
/**
 * Default idle timeouts — local vs remote.
 *
 * Remote sessions run on a dev host and cost the user nothing local; premature
 * reaping forces a slow `--resume` spawn (~10s) and leaves a misleading
 * `[Request interrupted by user]` marker in the transcript (CLI SIGINT handler
 * writes it — there's no "silent shutdown" path in print mode). Users leaving
 * handed-back (NEED_ACTION) sessions overnight for review hit this constantly.
 *
 * Local sessions share the laptop's RAM/CPU, so we're stricter — but 30 min
 * was too aggressive for turns with long think time.
 */
const DEFAULT_LOCAL_IDLE_TIMEOUT_MS = 60 * 60 * 1000
const DEFAULT_REMOTE_IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000
/** Cron-armed (/loop) sessions: matches the CLI's 7-day recurring-cron auto-expiry. */
const CRON_ARMED_IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60 * 1000
/** Local idle timeout while the machine is under memory pressure (memory-pressure.ts). */
export const PRESSURE_IDLE_TIMEOUT_MS = 15 * 60 * 1000
/**
 * Quiet time a session with work that runs on after its turn (a detached background command, an
 * armed wakeup) may have before the idle reap ends it anyway: extended, not disabled, so a command
 * that never ends (a dev server) or a terminal event no one recorded cannot keep a CLI forever.
 */
export const OUTLIVING_WORK_IDLE_TIMEOUT_MS = 24 * 60 * 60 * 1000
const TRANSCRIPT_ACTIVITY_TTL_MS = 5 * 60 * 1000
/** A transcript that could not be found is looked for again after this long. */
const TRANSCRIPT_MISS_TTL_MS = 30 * 60 * 1000
/** After an attach, how long a silent session waits before its clock is read from
 *  the transcript: a long tool still beats its 30 s progress heartbeat into the
 *  stream (never the transcript), so four missed beats mean nothing is running. */
export const TRANSCRIPT_SEED_GRACE_MS = 2 * 60 * 1000
/** A host whose size this server does not know is asked at most this often (enforceLiveLimit). */
const HOST_SIZE_ASK_MS = 10 * 60 * 1000
const nowMs = () => Date.now()

/**
 * A host session is stopped only when its host's own server says the CLI is between turns with
 * nothing on its way (RemoteSessionManager.quietForRespawn). An older server, no link, a slow
 * answer or no manager: not quiet, never stopped on this server's guess.
 */
async function hostSaysQuiet(mgr: unknown): Promise<boolean> {
  const ask = (mgr as { quietForRespawn?: () => Promise<boolean> } | null | undefined)?.quietForRespawn
  if (typeof ask !== 'function') return false
  try {
    return await Promise.race([ask.call(mgr), new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), 6_000).unref?.() })])
  } catch {
    return false
  }
}
/**
 * How far ahead of an idle reap `session:will-reap` fires.
 *
 * 5 min is ~10 ticks of warning — enough for a consumer (plugin, notifier) to
 * act before the CLI dies, short enough that the session is genuinely on its
 * way out rather than merely quiet. The warning NEVER changes the reap decision
 * (thresholds and exemptions below are untouched); it only reports it.
 */
const WILL_REAP_WARN_WINDOW_MS = 5 * 60 * 1000

/**
 * How long a live session has been quiet since `from`, as its idle stop counts it: this machine's
 * awake time for a session it runs (the hours the machine slept are no idle time), the
 * wall clock for a host's, whose host was awake and held it all along (an always-on host; one that
 * sleeps counts its own sleep in its own idle scan, daemon-idle-scan.ts).
 */
export function quietMsOf(session: Pick<SessionRecord, 'judge' | 'host'>, from: number, now: number): number {
  return execHostOf(session) ? Math.max(0, now - from) : awakeBetween(from, now)
}
/**
 * Ceiling on ONE session's daemon probe inside a per-session loop.
 *
 * The tick budget (HEALTH_CHECK_BUDGET_MS) is only consulted *between* phases, so
 * it cannot cut off a single slow session: `await runner.isBackgroundWorkActive()`
 * reaches a daemon RPC whose own timeout is COMMAND_TIMEOUT_MS = 30_000, and a
 * host stuck in the "connected but no pong yet" window pays that in full — per
 * session, serially. Two such sessions already blow the 20 s budget before the
 * budget is ever checked again, which is how a tick reached 11 s (and worse).
 *
 * 5 s is generous for a healthy daemon (observed p99 well under 1 s) and turns a
 * dead host into a bounded cost instead of an unbounded one.
 */
const DEFAULT_SESSION_PROBE_TIMEOUT_MS = 5_000
/** Override for genuinely high-latency deployments (and for tests). */
function sessionProbeTimeoutMs(): number {
  const raw = process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS
  if (raw) {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return DEFAULT_SESSION_PROBE_TIMEOUT_MS
}
/** Unique sentinel so a probe legitimately resolving to undefined/null/false isn't mistaken for a timeout. */
const TIMED_OUT = Symbol('probe-timeout')

/**
 * Race a per-session probe against SESSION_PROBE_TIMEOUT_MS.
 *
 * `fallback` is what we assume on timeout, and it must always be the SAFE answer,
 * not the likely one: for isBackgroundWorkActive that is `true` ("assume busy"),
 * because the false branch leads to killing the session. An unknown-state session
 * must never be reaped on a probe that merely timed out.
 */
export async function probeWithTimeout<T>(
  /** The probe, or a function that starts it: a started one's daemon commands are counted in the
   *  tick's remote wait (remote-wait.ts) until the probe answers or is given up here. */
  probe: Promise<T> | T | (() => Promise<T> | T),
  fallback: T,
  label: string,
  sessionId: string,
  /** The host the probe reaches (null: this machine). A timeout is that host's
   *  link stalling, so it is logged once per host stall (sessions/host-probe-stalls.ts).
   *  Only a caller that knows it got a real round trip closes the stall
   *  (noteProbeAnswered): a probe can answer fast without reaching the host. */
  host: string | null | undefined,
): Promise<T> {
  const lane = typeof probe === 'function' ? openRemoteWaitLane() : null
  if (typeof probe === 'function') {
    try {
      const start = probe as () => Promise<T> | T
      probe = lane ? lane.run(start) : start()
    } catch (err) {
      log.session.debug('health monitor: per-session probe failed', {
        sessionId, probe: label, error: err instanceof Error ? err.message : String(err),
      })
      return fallback
    }
  }
  if (!(probe instanceof Promise)) return probe
  const timeoutMs = sessionProbeTimeoutMs()
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), timeoutMs)
      if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref()
    })
    const winner = await Promise.race([probe, timeout])
    if (winner === TIMED_OUT) {
      // The tick stops waiting: from here the call is no longer part of its remote wait.
      lane?.giveUp()
      noteProbeTimeout(host, { sessionId, probe: label, timeoutMs, assumed: String(fallback) })
      // Abandon the loser rather than awaiting it — that is the whole point of the
      // ceiling. Safe: Promise.race has already subscribed to it, so a rejection
      // arriving later is handled and cannot become an unhandledRejection.
      return fallback
    }
    return winner as T
  } catch (err) {
    log.session.debug('health monitor: per-session probe failed', {
      sessionId, probe: label, error: err instanceof Error ? err.message : String(err),
    })
    return fallback
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Which of the monitor's phases run. 'all': every one (the leader's monitor, web/server.ts).
 * 'reaps': the idle exit and the live limit alone (REAP_PHASES), over the sessions this server
 * judges, with the same rules, exemptions and stop: a host's own Walnut server runs that for its own
 * rows (session-channel/host-resend.ts 'idle-exit'), since the monitor runs on no replica
 * (boot-policy.ts) and the leader leaves a host-judged session's reaps to its host. None of the
 * other phases (repairs, the hung kill, the orphan sweep) runs in 'reaps'; the snapshot pull of its
 * live class does (HOST_MONITOR_PHASES), as no other server pulls a host-judged row's status.
 */
export type HealthMonitorPhases = 'all' | 'reaps'
/** The phases a 'reaps' monitor runs: every phase whose work ends in an idle stop (reapIdleSession). */
export const REAP_PHASES = ['idleTimeout', 'liveLimit'] as const
/**
 * Every phase a 'reaps' monitor runs: REAP_PHASES, then the snapshot pull of the live class over the
 * same own rows. Nobody else pulls a host-judged session's status: the leader excludes it.
 */
export const HOST_MONITOR_PHASES = [...REAP_PHASES, 'snapshotPull'] as const

/** Per-cycle liveness memo, keyed beyond the session id (see checkInner). */
function livenessMemo(): (s: SessionRecord) => Promise<boolean> {
  const cache = new Map<string, Promise<boolean>>()
  return (s) => {
    const key = `${s.claudeSessionId}|${s.archived ? 'a' : 'l'}|${s.pid ?? 'n'}|${s.host ?? 'local'}`
    let p = cache.get(key)
    if (!p) {
      p = isSessionProcessAlive(s)
      cache.set(key, p)
    }
    return p
  }
}

/** The tasks the scan set names (a failure leaves the map empty: an unread task counts as an org node). */
async function loadTaskMap(sessions: readonly SessionRecord[]): Promise<Map<string, Task>> {
  const taskMap = new Map<string, Task>()
  try {
    const taskIds = [...new Set(sessions.map(s => s.taskId).filter((id): id is string => !!id))]
    const { listTasksByIds, listTasks } = await import('./task-manager.js')
    const tasks = HEALTH_V2 ? await listTasksByIds(taskIds) : await listTasks()
    for (const t of tasks) taskMap.set(t.id, t)
  } catch (err) {
    log.session.warn('health monitor: failed to load tasks for phase lookup', {
      error: err instanceof Error ? err.message : String(err),
    })
  }
  return taskMap
}

/**
 * A 'reaps' monitor's gate on a host (session-channel/host-boot.ts): `ready` is false until the
 * boot's attach of its own sessions had the leader's word on them and its passes ran (before that a
 * row with no manager yet would be judged by its transcript's age while the attach still takes it),
 * and `excluded` names the rows the leader took back, which are no longer this host's to stop.
 */
export interface ReapsGate {
  ready(): boolean
  excluded(): ReadonlySet<string>
}

/** 2-min grace on last_status_change protects a record mid-spawn whose PID hasn't been persisted yet (mirrors killOrphanedProcesses' grace). */
const ORPHAN_GRACE_MS = 2 * 60 * 1000
/**
 * Rows the orphan drain writes per transaction (a turn of the loop between two). A row costs about
 * 1 ms of loop CPU (its decode, its history fields, its write and its indexes): batches of 25 took 17
 * to 32 ms each, over the 25 ms loop budget, and batches of 10 at most 11 ms (the leader's start
 * guard, tests/core/session-store-boot-budget.test.ts, 2026-12-14).
 */
export const ORPHAN_DRAIN_BATCH = 10

/** A local session with no pid that still claims to run: it can never be alive (the orphan dead-pool). */
export function isOrphanNoPid(s: SessionRecord, nowMs: number): boolean {
  return s.host == null && s.pid == null &&
    // ACP-backed sessions (engine='codex') NEVER carry a PID — the worker is
    // a daemon child keyed by acpRuntimeId, and even a reaped worker stays
    // resumable via session/load. pid==null is their normal state, not orphanhood.
    engineCaps(s.engine).sidLivenessProbe &&
    s.process_status !== 'stopped' && s.process_status !== 'error' &&
    (nowMs - new Date(s.last_status_change ?? s.startedAt ?? 0).getTime()) > ORPHAN_GRACE_MS
}

export class SessionHealthMonitor {
  private readonly phases: HealthMonitorPhases
  private readonly reapsGate: ReapsGate | null
  constructor(opts: { phases?: HealthMonitorPhases; gate?: ReapsGate } = {}) {
    this.phases = opts.phases ?? 'all'
    this.reapsGate = opts.gate ?? null
  }

  private handle: PeriodicHandle | null = null
  private tickCount = 0
  /** Phases that overran their deadline and still run (name → where it started): a later
   *  tick skips them, so an abandoned phase never runs twice at once. How long one has run
   *  is awake time (awakeSinceMs): a phase the Mac slept through is not stuck. */
  private phasesInFlight = new Map<string, AwakeMark>()
  /** Sessions whose background-task reconcile outlived its probe ceiling and still runs (id → where it started). */
  private readonly pendingBgInFlight = new Map<string, AwakeMark>()
  /** When each in-flight phase last warned that it is still running (awake ms since it started). */
  private phaseStuckWarnedAt = new Map<string, number>()
  private emptyTicks = 0
  /**
   * sessionId → the last-activity timestamp the pending reap was computed from
   * ("episode base"), for sessions already warned via `session:will-reap`.
   *
   * Dedupe is per idle EPISODE, not per session: the warn window spans ~10
   * ticks, and a consumer that receives ten identical warnings acts ten times.
   * Keying on the base timestamp means real activity (which moves the base
   * forward) re-arms the warning, while a session sitting still stays silent.
   */
  private willReapWarnedBase = new Map<string, number>()
  /** Why a session past its idle exit was kept, one row per episode (sessions/idle-exit-held.ts). */
  private idleHeld = new IdleExitHeldLog()
  /** One warning per confirmed delivery, not one warning per 30-second tick. */
  private hungWarnedDelivery = new Map<string, number>()
  /** Idle stops the owner refused, kept across restarts (sessions/idle-stop-declined.ts). */
  private idleStopDeclined = new IdleStopDeclined()
  /** Sessions the live limit announced it will stop: sid → the quiet clock it was announced on, and when. */
  private liveLimitWarned = new Map<string, { base: number; at: number }>()
  /** When the live limit last asked a host for its size (enforceLiveLimit). */
  private hostSizeAskedAt = new Map<string, number>()
  /** Transcript activity of local sessions the server has heard nothing from
   *  since it started: { at: read time, ms: newest entry or null }. */
  private transcriptActivity = new Map<string, { at: number; ms: number | null }>()
  /** Where each of those transcripts lives (null: not found, at: when looked for). */
  private transcriptFiles = new Map<string, { at: number; file: string | null }>()

  start(): void {
    if (this.handle) return
    const reaps = this.phases === 'reaps'
    this.handle = runPeriodic(
      reaps ? 'health-monitor.reaps' : 'health-monitor.check',
      HEALTH_CHECK_INTERVAL_MS,
      HEALTH_CHECK_BUDGET_MS,
      (ctx) => this.runTick(ctx),
    )
    // Only the full tick slows down on an empty set, so only it needs the snap back.
    if (reaps) {
      log.session.info('session health monitor started (idle exit, live limit and the status pull of its own rows)', { intervalMs: HEALTH_CHECK_INTERVAL_MS, budgetMs: HEALTH_CHECK_BUDGET_MS })
      return
    }
    // Adaptive interval: any session activity snaps the cadence back to 30s.
    // (Slow-down to 5min happens in checkInner when the active set stays empty.)
    // Global subscriber gated by an interest prefix — the interest set keeps
    // high-frequency streaming events from waking this handler (event-bus hot path).
    bus.subscribe('health-monitor-adaptive', () => {
      this.emptyTicks = 0
      this.handle?.setIntervalMs(HEALTH_CHECK_INTERVAL_MS)
    }, { global: true, interest: ['session:started', 'session:status-changed', 'session:start'] })
    log.session.info('session health monitor started', {
      intervalMs: HEALTH_CHECK_INTERVAL_MS, budgetMs: HEALTH_CHECK_BUDGET_MS, v2: HEALTH_V2,
    })
  }

  stop(): void {
    if (this.handle) {
      this.handle.stop()
      this.handle = null
      if (this.phases !== 'reaps') bus.unsubscribe('health-monitor-adaptive')
      log.session.info('session health monitor stopped')
    }
  }

  /**
   * Run one phase of a tick under its deadline. A phase that overruns keeps running
   * (nothing can cancel it) but the tick stops waiting for it; until it settles, later
   * ticks skip it and stop after the snapshot pull (checkInner), so its work never
   * overlaps a second copy of itself or the phases that read its result.
   */
  private async phase<T>(name: string, ctx: TickContext, skipped: T, run: () => Promise<T>): Promise<T> {
    const since = this.phasesInFlight.get(name)
    if (since !== undefined) {
      const runningForMs = awakeSinceMs(since)
      if (runningForMs > PHASE_ABANDON_MS || overWallCeiling(since)) {
        log.session.error('health monitor: overrun phase given up on, it runs again', { phase: name, runningForMs })
        this.phasesInFlight.delete(name)
        this.phaseStuckWarnedAt.delete(name)
      } else {
        const warnedAt = this.phaseStuckWarnedAt.get(name) ?? 0
        if (runningForMs - warnedAt >= PHASE_STUCK_WARN_MS) {
          this.phaseStuckWarnedAt.set(name, runningForMs)
          log.session.warn('health monitor: overrun phase still running, skipped again', { phase: name, runningForMs })
        } else {
          log.session.debug('health monitor: phase skipped, its last run still going', { phase: name, runningForMs })
        }
        return skipped
      }
    }
    const deadlineMs = Math.max(PHASE_MIN_MS, HEALTH_CHECK_BUDGET_MS - ctx.elapsedMs()) + PHASE_GRACE_MS
    const startedAt = armAwake()
    // A phase the tick stops waiting for stops counting as the tick's remote wait (remote-wait.ts).
    const lane = openRemoteWaitLane()
    const work = lane ? lane.run(run) : run()
    let timer: ReturnType<typeof setTimeout> | undefined
    const overran = Symbol('overran')
    const outcome = await Promise.race([
      work,
      new Promise<typeof overran>((resolve) => {
        timer = setTimeout(() => resolve(overran), deadlineMs)
        // Never what keeps the process alive at shutdown (probeWithTimeout does the same).
        if (typeof timer === 'object' && 'unref' in timer) timer.unref()
      }),
    ]).finally(() => { if (timer) clearTimeout(timer) })
    if (outcome !== overran) return outcome as T
    lane?.giveUp()
    this.phasesInFlight.set(name, startedAt)
    log.session.warn('health monitor: phase overran its deadline, the tick moves on', { phase: name, deadlineMs })
    work.then(
      () => log.session.info('health monitor: overrun phase finished', { phase: name, tookMs: awakeSinceMs(startedAt) }),
      (err) => log.session.warn('health monitor: overrun phase failed', {
        phase: name, tookMs: awakeSinceMs(startedAt), error: err instanceof Error ? err.message : String(err),
      }),
    ).finally(() => {
      // Only the run that set the entry clears it (a given-up run may settle after a new one began).
      if (this.phasesInFlight.get(name) === startedAt) {
        this.phasesInFlight.delete(name)
        this.phaseStuckWarnedAt.delete(name)
      }
    })
    return skipped
  }

  /** A phase that reads another's result has an overrun copy still running. */
  private dependentPhaseInFlight(): boolean {
    for (const name of this.phasesInFlight.keys()) if (DEPENDENT_PHASES.has(name)) return true
    return false
  }

  /**
   * Manual/test entry point — one tick without the periodic scheduler.
   * `ctx` defaults to an unlimited budget; pass one to exercise budget abandonment.
   */
  async check(ctx?: TickContext): Promise<void> {
    const noBudget: TickContext = { overBudget: () => false, elapsedMs: () => 0 }
    await this.runTick(ctx ?? noBudget)
  }

  /** One tick, metered for the time it waits on other machines (remote-wait.ts). */
  private runTick(ctx: TickContext): Promise<void> {
    return withRemoteWaitMeter(() => (this.phases === 'reaps' ? this.reapsInner(ctx) : this.checkInner(ctx)))
  }

  /**
   * A 'reaps' tick: REAP_PHASES over the sessions this server judges (judgedHereRecords: on a host,
   * its own rows; nothing while it stands down for an older leader), as checkInner runs them, under
   * the same deadlines. The scan set is checkInner's working set: non-terminal and not archived.
   */
  private async reapsInner(ctx: TickContext): Promise<void> {
    this.tickCount++
    if (this.reapsGate && !this.reapsGate.ready()) return
    const { listSessionsWhere, listSessionsForHealthScan, isTerminalSession, updateSessionRecord } = await import('./session-tracker.js')
    let sessions: SessionRecord[]
    try {
      const excluded = this.reapsGate?.excluded() ?? new Set<string>()
      const keep = (s: Readonly<SessionRecord>): boolean => !isTerminalSession(s) && !s.archived && !excluded.has(s.claudeSessionId)
      // Only the rows it keeps are copied (tests/core/session-store-copy-callers.test.ts).
      sessions = judgedHereRecords(HEALTH_V2 ? (await listSessionsForHealthScan()).filter(keep) : await listSessionsWhere(keep))
    } catch (err) {
      log.session.warn('health monitor: failed to list sessions', { error: err instanceof Error ? err.message : String(err) })
      return
    }
    if (sessions.length === 0) return
    const taskMap = await loadTaskMap(sessions)
    const cachedIsAlive = livenessMemo()
    const halt = (): boolean => ctx.overBudget() || this.dependentPhaseInFlight()
    if (halt()) return
    const stopped = await this.phase('idleTimeout', ctx, new Set<string>(), () => this.checkIdleTimeout(sessions, updateSessionRecord, taskMap, cachedIsAlive, ctx))
    if (halt()) return
    await this.phase('liveLimit', ctx, new Set<string>(), () => this.enforceLiveLimit(sessions, updateSessionRecord, taskMap, cachedIsAlive, stopped, ctx))
    // The own rows' status pull: the leader leaves a host-judged row out of its own
    // (session-snapshot-apply.ts 'host-judged'), so without this a push the host missed left the row
    // as it stood until the CLI's next state change (2026-12-15: running 3 h 45 min after its turn).
    if (halt()) return
    await this.phase('snapshotPull', ctx, undefined, () => this.checkSnapshotPull(sessions, ctx, sessions, true))
  }

  private async checkInner(ctx: TickContext): Promise<void> {
    const checkT0 = Date.now()
    const loopCpuT0 = readLoopCpuUs()
    this.tickCount++
    const { listSessions, listSessionsForHealthScan, isTerminalSession, updateSessionRecord, updateSessionRecordConditionally } = await import('./session-tracker.js')

    // Process fd tripwire — a leaked fd table (~16k) once made every ssh spawn
    // fail EBADF, wedging all remote reconnects/reads (inc-1783406628291).
    // Self-throttled inside; failure must never affect the session checks.
    try {
      const { checkProcessFdHealth } = await import('./observability/process-health.js')
      // Its read of the fd table is off the loop, and the session checks never wait for it.
      void checkProcessFdHealth().catch(() => { /* best-effort */ })
    } catch { /* observability is best-effort */ }
    try {
      // Memory ledger: one sample line per 10 min, a warn for a cache over its budget.
      const { sampleMemory, nudgeGcUnderPressure, watchMemoryBurst } = await import('./observability/memory-ledger.js')
      sampleMemory()
      await watchMemoryBurst()
      nudgeGcUnderPressure()
    } catch { /* observability is best-effort */ }

    // ── Active-set snapshot per cycle (I1) ───────────────────────────────────
    // The tick's working set is the handful of sessions that can still change
    // state: running/idle (always) + stopped/error within the 24h recency window
    // (for connection-lost recovery and orphan sweeps). The whole-table scan that
    // used to live here (1385 "non-terminal" rows because 'stopped' never counted
    // as terminal) was the confirmed cause of the multi-hour event-loop stalls.
    let allSessions: SessionRecord[]
    try {
      // A session its host runs and judges is its host's to repair (sessions/judge-of.ts): this
      // tick's process repairs, status writes and phase syncs never touch it.
      allSessions = judgedHereRecords(HEALTH_V2 ? await listSessionsForHealthScan() : await listSessions())
    } catch (err) {
      log.session.warn('health monitor: failed to list sessions', {
        error: err instanceof Error ? err.message : String(err),
      })
      return
    }

    // Adaptive cadence: nothing active for 3 consecutive ticks → slow to 5 min.
    // Any session:* bus event (see start()) snaps it back to 30s instantly.
    const hasActive = allSessions.some(s => s.process_status === 'running' || s.process_status === 'idle')
    if (!hasActive) {
      if (++this.emptyTicks >= 3) this.handle?.setIntervalMs(HEALTH_CHECK_IDLE_INTERVAL_MS)
    } else {
      this.emptyTicks = 0
      this.handle?.setIntervalMs(HEALTH_CHECK_INTERVAL_MS)
    }

    // Per-cycle liveness memo — isSessionProcessAlive is called up to 3× per session
    // (checkIdleTimeout, main loop, reconcileTaskPhases). Cache for the cycle.
    //
    // Promise-valued, not bool-valued: this coalesces racing callers within the same
    // tick who all call isSessionProcessAlive on the same session before the first
    // resolves — they share one in-flight probe instead of starting N of them.
    //
    // Key includes discriminators beyond claudeSessionId because killOrphanedProcesses
    // iterates ALL sessions (including archived). Per commit 1a93276, an archived
    // record can share its claudeSessionId with a new live record — but they have
    // different pid/host/process_status and must not share a cached liveness result.
    const cachedIsAlive = livenessMemo()

    // Ask the owning daemons to end orphaned CLIs (leaked processes). Slow
    // cadence: a leaked process doesn't need 30s precision, and the sweep's
    // input is its own SQL predicate (recent terminal rows with a pid), not the
    // active set. First tick also runs it so a restart cleans up promptly.
    if (this.tickCount === 1 || this.tickCount % ORPHAN_SWEEP_EVERY_TICKS === 0) {
      let orphanScan = allSessions
      if (HEALTH_V2) {
        try {
          const { listOrphanCandidates } = await import('./session-tracker.js')
          // Only the rows this server judges: listOrphanCandidates filters them (judge-of.ts judgedHereRecords).
          orphanScan = [...allSessions, ...await listOrphanCandidates()]
        } catch { /* fall back to active set only */ }
      }
      this.killOrphanedProcesses(orphanScan)
    }
    const tOrphan = Date.now()

    // Auto-recover remote sessions stuck in 'error' due to connection loss
    if (!ctx.overBudget()) {
      await this.phase('recoverInfra', ctx, undefined, () => this.recoverInfraFailedSessions(allSessions, updateSessionRecord))
    }
    const tRecover = Date.now()

    let sessions = allSessions.filter(s => !isTerminalSession(s) && !s.archived)

    // ── Drain the orphan dead-pool in batch writes (event-loop fix) ──────────
    // A local session (host==null) with pid==null can never be alive:
    // isSessionProcessAlive() returns false for it (no PID to probe, no daemon).
    // Yet such records accumulate (server restarts, daemon resets) and each tick
    // the per-session loop below would do a SEPARATE synchronous updateSessionRecord
    // for every one of them — ~293 serial transactions/tick, the confirmed source
    // of the 15s HTTP stalls. Collapse them into batch transitions, then
    // exclude them from the serial loop. Once 'stopped' they drop out of the
    // non-terminal filter above on the next tick, so the pool drains for good.
    const nowMs = Date.now()
    const orphanIds: string[] = []
    sessions = sessions.filter((s) => {
      if (isOrphanNoPid(s, nowMs)) { orphanIds.push(s.claudeSessionId); return false }
      return true
    })
    if (orphanIds.length > 0) {
      // In batches of ORPHAN_DRAIN_BATCH rows, a turn of the loop between two, each row judged again
      // in its batch: a host's first tick after a restart finds every session of its last run here
      // (its pids dead), and one transaction of 335 rows held the loop 307 ms of CPU (2026-12-14).
      const { batchUpdateSessionRecords } = await import('./session-tracker.js')
      let written = 0
      for (let i = 0; i < orphanIds.length; i += ORPHAN_DRAIN_BATCH) {
        if (i > 0) await new Promise<void>((resolve) => { setImmediate(resolve) })
        written += (await batchUpdateSessionRecords(orphanIds.slice(i, i + ORPHAN_DRAIN_BATCH), {
          process_status: 'stopped',
          activity: undefined,
          last_status_change: new Date().toISOString(),
          status_reason: 'orphan_no_pid',
          status_changed_by: 'health-monitor',
        }, { shouldUpdate: (current) => !current.archived && isOrphanNoPid(current, Date.now()) })).length
      }
      log.session.info('health monitor: drained orphan dead-pool', { orphanCount: orphanIds.length, written })
    }

    if (sessions.length === 0) {
      // The pull channel still has work even with an empty working set: its
      // re-examination class lives in the WIDER scan set (every 'error' row is
      // dropped above by isTerminalSession), and a wedged record must not need
      // some OTHER session to be live before anyone looks at it.
      if (!ctx.overBudget()) await this.phase('snapshotPull', ctx, undefined, () => this.checkSnapshotPull(sessions, ctx, allSessions))
      const v = tickStretch(checkT0)
      const load = tickLoadFacts(loopCpuT0)
      const verdict = slowTickVerdict({ totalMs: v.totalMs, budgetMs: HEALTH_CHECK_BUDGET_MS, remoteWaitMs: v.remoteWaitMs, loopCpuMs: load.loopCpuMs })
      // A tick slow only from waiting on another machine is that host's state: info, with the wait named.
      const slowLog = verdict.warn ? log.session.warn : v.totalMs >= SLOW_TICK_WARN_MS ? log.session.info : log.session.debug
      if (v.totalMs > 500) slowLog('health monitor: check() slow (no active sessions)', { totalMs: v.totalMs, ownMs: verdict.ownMs, remoteWaitMs: v.remoteWaitMs, remoteHosts: tickRemoteHosts(v.remoteWaitMs), orphanMs: tOrphan - checkT0, recoverMs: tRecover - tOrphan, ...load })
      return
    }

    // Batch-load only the tasks referenced by the scan set (avoids the previous
    // full listTasks() materialization — 3493 rows/tick for a handful of lookups).
    // Includes primary-session back-links: reconcileTaskPhases needs task.session_id(s)
    // which we can only know from the tasks themselves, so this is scan-set tasks only —
    // that is exactly its contract (it derives phase from THESE sessions' facts).
    // ── Per-phase timing ─────────────────────────────────────────────────────
    // Only orphanMs (t0→tOrphan) and recoverMs (tOrphan→tRecover) used to be
    // measured, and the slow-tick log emitted nothing else. So a tick reported as
    // `totalMs: 11224, orphanMs: 130, recoverMs: 0` said only "11 seconds went
    // somewhere in the seven phases below" — which is why a chronically slow phase
    // sat unnoticed. Time each one; the slow-tick log now names the culprit.
    const phaseMs: Record<string, number> = {}
    let phaseMark = Date.now()
    const endPhase = (name: string): void => {
      const now = Date.now()
      // Only record phases worth looking at, so the log line stays readable.
      if (now - phaseMark >= 1) phaseMs[name] = now - phaseMark
      phaseMark = now
    }

    const taskMap = await loadTaskMap(sessions)
    endPhase('loadTasks')

    // Detect stale handed-back sessions (stuck sub-agents)
    if (ctx.overBudget()) return
    // (checkStaleAwaitingSessions was deleted with the WAIT phase, 2026-08-18.
    // It stamped `activity: "Possibly stuck — no output for N min"` on WAIT
    // sessions; with handed-back work now living on NEED_ACTION — the
    // normal state of every finished session — the warning would fire on
    // everything. Genuine wedges are covered by reconcileStuckRunningSessions.)
    endPhase('staleAwaiting')

    // Self-heal background-task panels for sessions that are NOT turn-over gating
    // candidates (idle / WAIT) — checkHungSessions only runs for
    // process_status==='running', and checkIdleTimeout's own reconcile call is
    // skipped entirely for WAIT and is a no-op once a `isBackgrounded`
    // task has already zeroed the turn-over count. Without this, a backgrounded
    // task's terminal event lost in a transport gap (SSH flap / daemon restart) has
    // NO tick that will ever PULL the daemon's authoritative state for it — the UI
    // panel shows the pre-restart snapshot forever (inc-1784012867247).
    if (ctx.overBudget()) return
    await this.phase('pendingBgTasks', ctx, undefined, () => this.reconcilePendingBackgroundTasks(sessions))
    endPhase('pendingBgTasks')

    // C2 snapshot pull channel — 30s PULL of the daemon-authoritative
    // SessionSnapshot for active sessions (contract §5). Complements the push
    // path: a dropped push degrades to "self-heals within one pull cycle".
    //
    // `allSessions` (not `sessions`) feeds the re-examination class: the working
    // set above drops every 'error' row (isTerminalSession counts 'error' as
    // terminal), and those are exactly the records that get wedged.
    if (ctx.overBudget()) return
    await this.phase('snapshotPull', ctx, undefined, () => this.checkSnapshotPull(sessions, ctx, allSessions))
    endPhase('snapshotPull')

    // A phase below overran its deadline and still runs (this tick or an earlier one):
    // they read each other's results, so none runs beside it (DEPENDENT_PHASES).
    // The recovery reads above and the snapshot pull keep going meanwhile.
    // Checked before each of them, not only on the budget: check() without a ctx never
    // runs over budget.
    const halt = (): boolean => {
      if (ctx.overBudget()) return true
      if (!this.dependentPhaseInFlight()) return false
      log.session.debug('health monitor: later phases wait for an overrun phase', {
        phases: [...this.phasesInFlight.keys()],
      })
      return true
    }
    if (halt()) return

    // Authoritative reconcile for stuck sessions — the periodic safety net behind
    // the event-driven paths. Any lost/swallowed result event (tailer freeze,
    // restart window, WS drop, replay-guard swallow) previously wedged
    // process_status at 'running' — or the task at IN_PROGRESS — forever because
    // NOTHING re-checked them against the daemon stream file. This does.
    if (halt()) return
    const reconciledIds = await this.phase('reconcileStuck', ctx, new Set<string>(), () => this.reconcileStuckRunningSessions(sessions, taskMap, ctx))
    endPhase('reconcileStuck')

    // Detect hung Claude Code processes: message delivered but no Claude output for 5 minutes.
    // Root cause: Claude Code can hang internally (e.g. between autocompact and API call)
    // while the process stays alive. Idle timeout misses this because Walnut's own user
    // message writes refresh the file mtime.
    if (halt()) return
    const hungSkipped = new Set<string>()
    const hungKilledIds = await this.phase('hungSessions', ctx, hungSkipped, () => this.checkHungSessions(sessions, updateSessionRecord, ctx))
    // The health monitor's gauge: sessions that look hung right now (core/health-monitor/alarms.ts).
    // Not from a skipped or overrun run: its empty set would clear a real alarm.
    if (hungKilledIds !== hungSkipped) reportGauge('session.hung', hungKilledIds.size)
    endPhase('hungSessions')

    // Idle timeout — kill sessions with stale outputFile mtime past the configured threshold.
    // Returns IDs of sessions it killed — the main loop must skip those to avoid
    // a race where the stale in-memory process_status ('idle') causes the main loop
    // to overwrite the correct 'stopped' with 'error' + "Process exited without result".
    if (halt()) return
    const idleTimedOutIds = await this.phase('idleTimeout', ctx, new Set<string>(), () => this.checkIdleTimeout(sessions, updateSessionRecord, taskMap, cachedIsAlive, ctx))
    endPhase('idleTimeout')

    // The live limit of this machine (sessions/live-sessions.ts): past it, the longest-quiet
    // sessions whose turn is over exit. Its stops are skipped by the loop below like the idle ones.
    if (halt()) return
    for (const id of await this.phase('liveLimit', ctx, new Set<string>(), () => this.enforceLiveLimit(sessions, updateSessionRecord, taskMap, cachedIsAlive, idleTimedOutIds, ctx))) idleTimedOutIds.add(id)
    endPhase('liveLimit')

    if (halt()) return
    // Probe first, a few at once; the loop below then reads the answers from the
    // cycle's memo in order, so its writes stay one at a time.
    await prefetchLiveness(
      sessions.filter(s => !reconciledIds.has(s.claudeSessionId) && !idleTimedOutIds.has(s.claudeSessionId) && !hungKilledIds.has(s.claudeSessionId)),
      cachedIsAlive, ctx,
    )
    let livenessChecked = 0
    for (const session of sessions) {
      // In-loop budget: each iteration can await a liveness probe AND up to three
      // sequential writes, so the between-phase check alone let this loop run
      // arbitrarily past the budget. Abandoning is safe — every state transition
      // here is idempotent and re-derived from scratch next tick.
      if (ctx.overBudget()) {
        log.session.warn('health monitor: liveness loop abandoned mid-loop (over budget)', {
          checked: livenessChecked, sessionCount: sessions.length,
        })
        break
      }
      livenessChecked++
      // Skip sessions already handled by reconcile, idle timeout, or hung detection (prevents stale-state race)
      if (reconciledIds.has(session.claudeSessionId)) continue
      if (idleTimedOutIds.has(session.claudeSessionId)) continue
      if (hungKilledIds.has(session.claudeSessionId)) continue

      const alive = await cachedIsAlive(session)

      // alive=true: could be 'running' or 'idle' (don't override idle→running)
      // alive=false: process is dead or unreachable past grace period
      if (!alive && session.process_status !== 'stopped' && session.process_status !== 'error') {
        const now = new Date().toISOString()
        // The row was read as this tick began, and the turn can have ended since (its process exits
        // right after the result): a death is written only over the row it was judged on. One that
        // moved is left to the next tick.
        const writeDeath = (updates: Record<string, unknown>) => updateSessionRecordConditionally(session.claudeSessionId, updates,
          (row) => row.process_status === session.process_status && row.last_status_change === session.last_status_change && row.pid === session.pid,
          { judgeStub: true })
        const taskPhase = session.taskId ? taskMap.get(session.taskId)?.phase : undefined
        const isWorkInProgress = taskPhase === 'IN_PROGRESS'

        // Remote session: daemon disconnection ≠ process death.
        // The remote process may still be alive — we just can't verify it right now.
        // Always use the recoverable-'error' path regardless of process_status or
        // task phase, so recoverInfraFailedSessions() can probe and restore the
        // session after the daemon reconnects.
        //
        // `errorKind: 'infra'` is the load-bearing part: recoverability must be a
        // FIELD, not a prose match on this message. In enforce mode this whole
        // write is a category-① pair the snapshot gate drops, and the gate stashes
        // this diagnosis for the projection to adopt (session-snapshot-gate.ts).
        if (session.host) {
          const updated = await writeDeath({
            process_status: 'error',
            errorMessage: 'Connection lost — unable to reach remote host',
            errorKind: 'infra',
            activity: undefined,
            last_status_change: now,
            status_reason: 'remote_unreachable',
            status_changed_by: 'health-monitor',
          })
          if (!updated) continue
          log.session.warn('health monitor: remote session unreachable', {
            sessionId: session.claudeSessionId,
            taskId: session.taskId,
            previousProcessStatus: session.process_status,
            taskPhase,
          })
          emitSessionStatusChanged(
            updated,
            {},
            ['*'],
            { source: 'health-monitor', urgency: 'urgent' },
          )
          continue
        }

        // --- Local sessions only from here ---

        if (session.process_status === 'running' && isWorkInProgress) {
          // Process died while work was in progress — determine outcome.

          // Local sessions: read the last 8KB of the JSONL file to check for a result event.
          const hasResult = session.outputFile ? await this.outputFileHasResult(session.outputFile) : false

          let updated: SessionRecord | null
          if (hasResult) {
            // Normal completion — process_status 'stopped'
            updated = await writeDeath({
              process_status: 'stopped',
              activity: undefined,
              last_status_change: now,
              status_reason: 'normal_completion',
              status_changed_by: 'health-monitor',
            })
          } else {
            // Error — process_status 'error' with detail
            updated = await writeDeath({
              process_status: 'error',
              errorMessage: 'Process exited without result',
              activity: undefined,
              last_status_change: now,
              status_reason: 'process_exited_no_result',
              status_changed_by: 'health-monitor',
            })
          }

          if (!updated) continue

          // Clear session slot for both normal completion and error —
          // frees the task's 1-session slot so a new session can start.
          if (session.taskId) {
            try {
              const { clearSessionSlot } = await import('./task-manager.js')
              const { task } = await clearSessionSlot(session.taskId, session.claudeSessionId)
              bus.emit(EventNames.TASK_UPDATED, { task }, ['web-ui'], { source: hasResult ? 'session-complete' : 'session-error' })
            } catch (err) {
              log.session.warn('health monitor: failed to clear session slot', {
                sessionId: session.claudeSessionId,
                taskId: session.taskId,
                error: err instanceof Error ? err.message : String(err),
              })
            }
            // Phase sync: process death → NEED_ACTION either way (session:result
            // with a result, session:error without — both land there since the
            // WAIT phase removal 2026-08-18; the error detail lives on the record)
            try {
              const { applySessionPhase } = await import('./phase.js')
              await applySessionPhase(
                session.taskId,
                hasResult ? 'session:result' : 'session:error',
                'health-monitor:process-death',
                { sessionId: session.claudeSessionId, processAlive: false },
              )
            } catch (err) {
              log.session.warn('health monitor: phase sync failed on process death', {
                sessionId: session.claudeSessionId, taskId: session.taskId,
                error: err instanceof Error ? err.message : String(err),
              })
            }
          }

          const newProcessStatus = hasResult ? 'stopped' : 'error'
          log.session.info('health monitor: session process died', {
            sessionId: session.claudeSessionId,
            taskId: session.taskId,
            newProcessStatus,
          })

          emitSessionStatusChanged(
            updated,
            {},
            ['*'],
            { source: 'health-monitor', urgency: 'urgent' },
          )
        } else {
          // Process died while idle or in non-in_progress state (local only).
          const updates: Record<string, unknown> = {
            last_status_change: now,
          }

          if (isWorkInProgress) {
            const hasResult = session.outputFile
              ? await this.outputFileHasResult(session.outputFile) : false
            if (hasResult) {
              updates.process_status = 'stopped'
              updates.status_reason = 'normal_completion'
            } else {
              updates.process_status = 'error'
              updates.errorMessage = 'Process exited without result'
              updates.status_reason = 'process_exited_no_result'
            }
            updates.activity = undefined
            updates.status_changed_by = 'health-monitor'
          } else {
            updates.process_status = 'stopped'
            updates.status_reason = 'liveness_check_failed'
            updates.status_changed_by = 'health-monitor'
          }

          const updated = await writeDeath(updates)
          if (!updated) continue
          // This pid was seen dead right here: the stop is final, so a prompt it
          // kept for the rescue goes now (settleStoppedPrompt).
          const askedBeforeStop = session.pendingPermission?.requestId
          if (updates.process_status === 'stopped' && askedBeforeStop) await settleStoppedPrompt(session.claudeSessionId, askedBeforeStop).catch(() => false)

          log.session.info('health monitor: process status updated', {
            sessionId: session.claudeSessionId,
            taskId: session.taskId,
            pid: session.pid,
            previousProcessStatus: session.process_status,
            taskPhase,
            ...(isWorkInProgress ? { newProcessStatus: updates.process_status } : {}),
          })

          if (isWorkInProgress) {
            emitSessionStatusChanged(
              updated,
              {},
              ['*'],
              { source: 'health-monitor', urgency: 'urgent' },
            )
            // Phase sync for idle process death with work in progress
            if (session.taskId) {
              const hasResult = updates.status_reason === 'normal_completion'
              try {
                const { applySessionPhase } = await import('./phase.js')
                await applySessionPhase(
                  session.taskId,
                  hasResult ? 'session:result' : 'session:error',
                  'health-monitor:process-death-idle',
                  { sessionId: session.claudeSessionId, processAlive: false },
                )
              } catch (err) {
                log.session.warn('health monitor: phase sync failed on idle process death', {
                  sessionId: session.claudeSessionId, taskId: session.taskId,
                  error: err instanceof Error ? err.message : String(err),
                })
              }
            }
          }
        }
      }
    }

    endPhase('livenessLoop')

    // Layer 2: Reconcile task phases from session facts (30s cycle)
    if (halt()) return
    await this.phase('taskPhases', ctx, undefined, () => this.reconcileTaskPhases(sessions, taskMap, cachedIsAlive))
    endPhase('taskPhases')

    // Log total check duration. Most of it is awaited daemon I/O (the loop is free
    // meanwhile), so only a tick whose OWN time (its wall time less the wait on other
    // machines) passes SLOW_TICK_WARN_MS warns. One slow only from a loaded remote host
    // logs at info with that wait named (its probe-timeout and stall lines report the host).
    const v = tickStretch(checkT0)
    const checkTotal = v.totalMs
    if (checkTotal > 500) {
      // `phases` names the actual cost centre. `slowestPhase` is what to read first.
      const slowest = Object.entries(phaseMs).sort((a, b) => b[1] - a[1])[0]
      const load = tickLoadFacts(loopCpuT0)
      const verdict = slowTickVerdict({ totalMs: checkTotal, budgetMs: HEALTH_CHECK_BUDGET_MS, remoteWaitMs: v.remoteWaitMs, loopCpuMs: load.loopCpuMs })
      const slowLog = verdict.warn ? log.session.warn : checkTotal >= SLOW_TICK_WARN_MS ? log.session.info : log.session.debug
      slowLog('health monitor: check() slow', {
        totalMs: checkTotal, ownMs: verdict.ownMs, remoteWaitMs: v.remoteWaitMs, remoteHosts: tickRemoteHosts(v.remoteWaitMs),
        orphanMs: tOrphan - checkT0, recoverMs: tRecover - tOrphan,
        sessionCount: sessions.length, taskCount: taskMap.size,
        phases: phaseMs,
        slowestPhase: slowest ? `${slowest[0]}=${slowest[1]}ms` : 'none',
        ...load,
      })
    }
  }

  /**
   * PULL daemon-authoritative background-task state for every non-terminal session
   * still holding a non-terminal `_bgTasks` entry, REGARDLESS of process_status or
   * task phase. This is the ONLY tick that reaches idle sessions
   * — checkHungSessions gates on process_status==='running', and checkIdleTimeout's
   * isBackgroundWorkActive call would be a
   * no-op anyway once a `isBackgrounded` task alone has zeroed the turn-over count
   * (see ClaudeCodeSession.hasPendingBackgroundTasks doc). Cheap: the session-side
   * check short-circuits before the daemon RPC when the task set has nothing
   * non-terminal left, so idle sessions with no pending work cost nothing here.
   */
  private async reconcilePendingBackgroundTasks(sessions: SessionRecord[]): Promise<void> {
    let runner: { reconcilePendingBackgroundTasks(id: string): Promise<void> } | undefined
    try {
      const { sessionRunner } = await import('../providers/claude-code-session.js')
      runner = sessionRunner
    } catch { return }

    // PARALLEL, not sequential: each call can wait out a full 30s daemon-command
    // timeout when a host's tunnel is in the "connected but no pong yet" stale
    // window (DaemonConnection.PING_INTERVAL_MS * 3 grace before it's declared
    // dead). A `for...of` + await here would serialize those 30s waits across
    // every session on that host — exactly the 30s/60s/90s-multiple check() stalls
    // this tick must not reproduce.
    //
    // And each one under the per-session ceiling, as every other daemon round trip of a tick: the
    // phase alone waited 16.9 s on 2026-12-09 01:53Z for a host whose link was up but answered
    // nothing, while the liveness and snapshot probes beside it gave up after 5 s. A call that
    // outlives its ceiling goes on by itself; the next tick does not ask that session again until it ends.
    // probeWithTimeout never throws (a failure is logged there and reads as done).
    await Promise.all(sessions.map(async (session) => {
      const sid = session.claudeSessionId
      const since = this.pendingBgInFlight.get(sid)
      if (since !== undefined) {
        if (awakeSinceMs(since) < PHASE_ABANDON_MS && !overWallCeiling(since)) return
        // A promise that never settles must not keep its session out for good (as phase() does).
        log.session.warn('health monitor: a background-task reconcile never ended; it is asked again', { sessionId: sid, runningForMs: awakeSinceMs(since) })
      }
      const startedAt = armAwake()
      this.pendingBgInFlight.set(sid, startedAt)
      await probeWithTimeout(() => {
        const work = Promise.resolve().then(() => runner!.reconcilePendingBackgroundTasks(sid))
        void work.finally(() => { if (this.pendingBgInFlight.get(sid) === startedAt) this.pendingBgInFlight.delete(sid) }).catch(() => {})
        return work
      }, undefined, 'reconcilePendingBackgroundTasks', sid, cliHostOf(session))
    }))
  }

  /**
   * Detect sessions where a message was delivered but Claude produced no output.
   * Does NOT kill — just logs a warning and updates the activity field so the UI
   * shows a yellow banner. The user or idle timeout handles the actual recovery.
   *
   * Logs at 5 min (warn, once) so next time we have server-side evidence without
   * needing to dig through Claude Code's internal debug log.
   */
  private async checkHungSessions(
    sessions: SessionRecord[],
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
    ctx?: TickContext,
  ): Promise<Set<string>> {
    const WARN_THRESHOLD_MS = 5 * 60 * 1000  // log warning after 5 min with no Claude output
    const flaggedIds = new Set<string>()
    const activeIds = new Set(sessions.filter(s => s.process_status === 'running').map(s => s.claudeSessionId))
    for (const sid of this.hungWarnedDelivery.keys()) {
      if (!activeIds.has(sid)) this.hungWarnedDelivery.delete(sid)
    }
    const { isDaemonConnected } = await import('../providers/daemon-connection.js')

    let runner: { getSessionTimestamps(id: string): { lastClaudeOutputAt: number; lastMessageDeliveryAt: number } | undefined; isTeamActive(id: string): boolean; isBackgroundWorkActive(id: string): boolean | Promise<boolean> } | undefined
    try {
      const { sessionRunner } = await import('../providers/claude-code-session.js')
      runner = sessionRunner
    } catch { return flaggedIds }

    for (const session of sessions) {
      // Budget is enforced INSIDE the loop, not only between phases: this loop
      // makes one bounded daemon probe per session, so a large scan set can still
      // exceed the tick budget while the old between-phase check sat unreached.
      // Remaining sessions get the next tick — this phase is a detector, not a
      // correctness-critical write path.
      if (ctx?.overBudget()) {
        log.session.warn('health monitor: checkHungSessions abandoned mid-loop (over budget)', {
          checked: flaggedIds.size, sessionCount: sessions.length,
        })
        break
      }
      if (session.process_status !== 'running') continue

      // Skip team-active sessions — poll loop produces no Claude output, but is not hung
      if (runner.isTeamActive(session.claudeSessionId)) continue

      // ── Free in-memory gates FIRST, daemon RPC only for a real suspect ────
      // Every check below reads the runner's own timestamps, so it costs
      // nothing; the isBackgroundWorkActive probe underneath reaches the daemon
      // (~90ms, 30s worst case). Asking the daemon about every running session
      // before finding out whether the session even looks hung is what made
      // this phase 1.3-2.2s of a 30s-interval check() that runs ON the web
      // event loop (2026-09-01 typing lag). The probe can only ever SUPPRESS a
      // flag, so deferring it changes no outcome.
      const ts = runner.getSessionTimestamps(session.claudeSessionId)
      if (!ts) continue
      if (ts.lastMessageDeliveryAt === 0 || ts.lastClaudeOutputAt >= ts.lastMessageDeliveryAt) {
        this.hungWarnedDelivery.delete(session.claudeSessionId)
        continue
      }
      // An unreachable host gives no evidence that its CLI is silent. Its link
      // alarm and the queued message's delivery state already explain the wait.
      if (!isDaemonConnected(cliHostOf(session))) continue

      const waitingMs = Date.now() - ts.lastMessageDeliveryAt
      if (waitingMs < WARN_THRESHOLD_MS) continue

      // Skip sessions running a dynamic workflow / background subagents — the main turn
      // produces no output for minutes, but the session is busy, not hung. L2: this PULLs the
      // daemon-authoritative task state and reconciles any lost-terminal event before deciding,
      // so a wedged session self-heals on this tick (see claude-code-session reconcileFromDaemon).
      // Bounded: this reaches a daemon RPC whose own timeout is 30s. On timeout we
      // assume busy (true) — the flagged path only writes a UI banner, so a false
      // "busy" costs one tick of visibility, while an unbounded wait costs the tick.
      if (await probeWithTimeout(
        () => runner.isBackgroundWorkActive(session.claudeSessionId), true,
        'isBackgroundWorkActive', session.claudeSessionId, cliHostOf(session),
      )) continue

      const latest = runner.getSessionTimestamps(session.claudeSessionId)
      if (!isDaemonConnected(cliHostOf(session)) || !latest
        || latest.lastMessageDeliveryAt !== ts.lastMessageDeliveryAt
        || latest.lastClaudeOutputAt >= ts.lastMessageDeliveryAt) continue
      const waitingMin = Math.round(waitingMs / 60_000)

      if (this.hungWarnedDelivery.get(session.claudeSessionId) !== ts.lastMessageDeliveryAt) {
        this.hungWarnedDelivery.set(session.claudeSessionId, ts.lastMessageDeliveryAt)
        log.session.warn('health monitor: possible hung session — no Claude output after message delivery', {
          sessionId: session.claudeSessionId,
          taskId: session.taskId,
          pid: session.pid,
          waitingMinutes: waitingMin,
          lastMessageDeliveryAt: new Date(ts.lastMessageDeliveryAt).toISOString(),
          lastClaudeOutputAt: ts.lastClaudeOutputAt ? new Date(ts.lastClaudeOutputAt).toISOString() : 'never',
        })
      }

      // Update activity so UI shows a yellow warning banner
      const updated = await updateSessionRecord(session.claudeSessionId, {
        activity: `Waiting for response (${waitingMin} min)...`,
      })

      emitSessionStatusChanged(updated, {}, ['*'], { source: 'health-monitor' })

      flaggedIds.add(session.claudeSessionId)
    }

    return flaggedIds
  }

  /**
   * Idle timeout based on SessionManager.lastEventAt (preferred) or file mtime (fallback).
   *
   * Checks ALL non-terminal sessions with a live process. Defaults: 1h for
   * local, 2h for remote (remote sessions are cheap for the laptop and
   * premature reap produces a bogus "[Request interrupted by user]" marker in
   * the transcript — see CLI print.ts SIGINT handler). Override via
   * config.session.idle_timeout_minutes (applies to both unless 0 = disabled).
   *
   * (The old skip for WAIT-phase tasks went away with the WAIT phase, 2026-08-18.)
   */
  /** Newest transcript entry of a local session, re-read at most every
   *  TRANSCRIPT_ACTIVITY_TTL_MS (an idle session's transcript does not move). */
  private async transcriptActivityMs(session: SessionRecord, now: number): Promise<number | null> {
    const sid = session.claudeSessionId
    const hit = this.transcriptActivity.get(sid)
    if (hit && now - hit.at < TRANSCRIPT_ACTIVITY_TTL_MS) return hit.ms
    // Finding it can mean a stat in every project folder, so the answer is kept.
    let found = this.transcriptFiles.get(sid)
    if (!found || (found.file == null && now - found.at >= TRANSCRIPT_MISS_TTL_MS)) {
      const { findLocalJsonlPath } = await import('./session-file-reader.js')
      found = { at: now, file: await findLocalJsonlPath(sid, session.cwd) }
      this.transcriptFiles.set(sid, found)
    }
    const ms = found.file ? await transcriptLastActivityMs(found.file) : null
    this.transcriptActivity.set(sid, { at: now, ms })
    if (this.transcriptActivity.size > 500) {
      for (const [k, v] of this.transcriptActivity) if (now - v.at >= TRANSCRIPT_ACTIVITY_TTL_MS) this.transcriptActivity.delete(k)
    }
    if (this.transcriptFiles.size > 500) {
      for (const [k, v] of this.transcriptFiles) if (now - v.at >= TRANSCRIPT_MISS_TTL_MS) this.transcriptFiles.delete(k)
    }
    return ms
  }

  private async checkIdleTimeout(
    sessions: SessionRecord[],
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
    taskMap: Map<string, Task>,
    cachedIsAlive: (s: SessionRecord) => Promise<boolean>,
    ctx?: TickContext,
  ): Promise<Set<string>> {
    const killedIds = new Set<string>()
    // Config override applies uniformly to local + remote when set. 0 = disabled.
    let configOverrideMs: number | null = null
    let idleExitMs: number | null = localIdleExitMs(undefined)
    try {
      const { getConfig } = await import('./config-manager.js')
      const config = await getConfig()
      const mins = config.session?.idle_timeout_minutes
      if (mins != null) {
        configOverrideMs = mins === 0 ? 0 : mins * 60 * 1000
      }
      idleExitMs = localIdleExitMs(config.session)
    } catch (err) {
      log.session.debug('health monitor: config not available, using default idle timeout', {
        error: err instanceof Error ? err.message : String(err),
      })
    }

    // Explicit 0 override = disabled
    if (configOverrideMs === 0) return killedIds

    const now = Date.now()
    await this.idleStopDeclined.load(now)

    const { getRegisteredSessionManager } = await import('../providers/session-manager.js')

    // Import sessionRunner for team-active + cron-armed + background-work + permission checks (lazy, cached by Node module system)
    let runner: { isTeamActive(id: string): boolean; isCronArmed?(id: string): boolean; isCronUnknown?(id: string): boolean; isBackgroundWorkActive?(id: string): boolean | Promise<boolean>; hasWorkOutlivingTurn?(id: string): boolean; outlivingWorkOf?(id: string): readonly string[]; hasPendingPermission?(id: string): boolean } | undefined
    try {
      const { sessionRunner } = await import('../providers/claude-code-session.js')
      runner = sessionRunner
    } catch { /* fallback: no team check */ }

    const reaps: Array<(tools: IdleReapTools) => Promise<string | null>> = []
    for (const session of sessions) {
      // Budget enforced inside the loop (see checkHungSessions). Safe to abandon:
      // an idle session that misses this tick is reaped on the next one, and the
      // thresholds are 1–2 HOURS, so 30 s of extra life is immaterial.
      if (ctx?.overBudget()) {
        log.session.warn('health monitor: checkIdleTimeout abandoned mid-loop (over budget)', {
          killed: killedIds.size, queuedReaps: reaps.length, sessionCount: sessions.length,
        })
        break
      }
      // Per-session threshold: config override wins; otherwise remote gets 2h, local gets 1h.
      const isRemote = !!execHostOf(session)
      let idleTimeoutMs = configOverrideMs
        ?? (isRemote ? DEFAULT_REMOTE_IDLE_TIMEOUT_MS : DEFAULT_LOCAL_IDLE_TIMEOUT_MS)
      // The idle exit (sessions/live-sessions.ts), sooner under this machine's memory pressure, and the
      // exit it gets when no rule below keeps it: from that quiet on, every keep is logged once per
      // episode with its reason (sessions/idle-exit-held.ts; 2026-12-13, a session kept 85 minutes
      // past it with no row saying why).
      let shortMs = idleExitMs ?? Number.POSITIVE_INFINITY
      if (!isRemote && memoryPressureShedding()) shortMs = Math.min(shortMs, PRESSURE_IDLE_TIMEOUT_MS)
      let dueMs = Math.min(shortMs, idleTimeoutMs)
      /** The rule that gave it a timeout above its exit, if any. */
      let raised: IdleHeldWhy | null = null
      const held = (why: IdleHeldWhy | null, quietMs: number | null, baseMs: number) =>
        this.idleHeld.note(session, { why, raised, quietMs, episodeBaseMs: baseMs, dueMs, timeoutMs: idleTimeoutMs })
      // Cron-armed sessions (/loop): the CLI's scheduler only looks idle
      // between fires, and killing the process kills a non-durable loop
      // (incident 2026-08-07: a 5-min /loop died at the 2h idle kill with no
      // error anywhere). A durable job would instead survive and be adopted by
      // a stranger sharing the cwd — which is why Walnut denies durable creates
      // (daemon-core.ts INVARIANT), leaving kill-loses-the-loop as the only
      // case to protect against here. Extended, not
      // disabled: the CLI auto-expires recurring crons after 7 days, so a
      // session idle beyond that has a dead scheduler and is safe to reclaim.
      // The arm counts only while a job can still fire (daemon-fold.ts CRON_JOB_LIFETIME_MS from its
      // create). Right after an attach, before the daemon's first snapshot says, a cron is not known
      // either way: no short exit then (bounded, ClaudeCodeSession.CRON_UNKNOWN_AFTER_ATTACH_MS), so a
      // deploy never reaps a live loop the attach fold missed (2026-12-14).
      const cronArmed = runner?.isCronArmed?.(session.claudeSessionId) ?? false
      const cronUnknown = !cronArmed && (runner?.isCronUnknown?.(session.claudeSessionId) ?? false)
      if (cronArmed) {
        idleTimeoutMs = Math.max(idleTimeoutMs, CRON_ARMED_IDLE_TIMEOUT_MS)
        raised = { reason: 'cron' }
      }
      // Work the session started that runs on after its turn: a detached background
      // command (a Bash run_in_background, a backgrounded agent) or an armed wakeup.
      // The background probe below leaves detached tasks out on purpose (turn-over
      // gating does not wait for them), but the process is busy running them and a
      // reap kills them with it. 2026-10-27: a session whose queued test runs were
      // detached commands was reaped after 20 quiet minutes under memory pressure,
      // killing both runs and leaving its task on the user. Extended like a cron, and
      // never shortened by pressure. In memory: the task set was refreshed from the
      // daemon's fold earlier in this tick (reconcilePendingBackgroundTasks), so a
      // command that ended while Walnut was not listening no longer counts.
      // A reconcile that outlived its probe ceiling still runs: the set was not refreshed this tick,
      // and what it was about to adopt (an attach's commands) is not known yet. Unknown is never none.
      const reconcileInFlight = this.pendingBgInFlight.has(session.claudeSessionId)
      const outlivingWork = reconcileInFlight || (runner?.hasWorkOutlivingTurn?.(session.claudeSessionId) ?? false)
      if (outlivingWork) {
        idleTimeoutMs = Math.max(idleTimeoutMs, OUTLIVING_WORK_IDLE_TIMEOUT_MS)
        // Its sources are read only when its row is written.
        raised ??= { reason: 'outliving-work', sources: () => outlivingSourcesOf(session.claudeSessionId, runner, reconcileInFlight) }
      }
      const mgr = getRegisteredSessionManager(session.claudeSessionId)
      // Under memory pressure a local CLI whose turn is over gives its memory
      // back sooner; the next message resumes it. 2026-10-25: 35 live CLIs held
      // 9.9 GB while swap stood at 19 of 20 GB, most of them waiting for a message.
      // "Over" is the CLI's own word (session_state_changed idle); before it has
      // said anything since an attach, the record's projected status stands in.
      const turnOver = mgr?.cliState != null
        ? mgr.cliState === 'idle'
        : session.process_status !== 'running'
      // The idle exit (sessions/live-sessions.ts): on this machine a session whose turn is over
      // exits after its quiet minutes, sooner under memory pressure. Main, the VPs and a chat the
      // user is in now keep the plain timeout (2026-11-11, the Operations VP; the pressure rule had
      // reaped both VPs at 15 minutes).
      // On every host (live-sessions.ts); memory pressure shortens it only here, whose pressure it is.
      if (!cronArmed && !outlivingWork && shortMs < idleTimeoutMs) {
        if (cronUnknown) {
          raised = { reason: 'cron-unknown' }
        } else if (!turnOver) {
          raised = { reason: 'turn-running' }
        } else {
          // A task this tick could not read counts as an org node: never stopped early on a guess.
          const orgNode = session.taskId ? (taskMap.has(session.taskId) ? exitsLast(taskMap.get(session.taskId)) : true) : false
          const here = orgNode ? [] : await userHereBy(session, shortMs, now)
          if (orgNode) raised = { reason: 'org-node' }
          else if (here.length > 0) raised = { reason: 'user-here', here }
          else idleTimeoutMs = shortMs
        }
      }
      // Still in a login session macOS ended (its daemon was replaced): stopped soon
      // after its turn, so the next message resumes it in the current session.
      if (!isRemote && !cronArmed && !cronUnknown && !outlivingWork && turnOver && isEndedSessionCli(session)) {
        idleTimeoutMs = Math.min(idleTimeoutMs, ENDED_SESSION_IDLE_TIMEOUT_MS)
        dueMs = Math.min(dueMs, ENDED_SESSION_IDLE_TIMEOUT_MS)
      }

      // (The old WAIT-task exemption was deleted with the WAIT phase,
      // 2026-08-18. It must NOT be re-pointed at NEED_ACTION: that is now
      // the normal post-turn state of every finished session, so exempting it
      // would make nearly every idle CLI immortal. A reaped session resumes
      // via --resume on the next send; nothing is lost.)

      // ── Cheap, in-memory exemptions ─────────────────────────────────────
      // Skip team-active sessions — lead session is polling for in-process teammate
      // results (Claude Code team mode). No JSONL output during poll loop sleep, but
      // the session is NOT idle — teammates are working on the remote/local host.
      // Before its quiet is read: timed from what this server heard, else (nothing heard since a
      // restart) from its attach, the clock 'no-quiet-clock' uses below.
      const heardAt = mgr ? (mgr.lastEventAt > 0 ? mgr.lastEventAt : (mgr.attachedAt ?? 0)) : 0
      const heardQuietMs = () => (heardAt > 0 ? quietMsOf(session, heardAt, now) : null)
      if (runner?.isTeamActive(session.claudeSessionId)) {
        log.session.debug('health monitor: skipping idle check — team active', {
          sessionId: session.claudeSessionId, taskId: session.taskId,
        })
        await held({ reason: 'team-active' }, heardQuietMs(), heardAt); continue
      }

      // Skip sessions waiting for permission — they re-emit every 60s for visibility.
      // No auto-resolve: session waits indefinitely for human decision.
      // Don't kill the process: Claude Code is alive but blocked on control_response.
      if (runner?.hasPendingPermission?.(session.claudeSessionId)) {
        log.session.debug('health monitor: skipping idle check — pending permission', {
          sessionId: session.claudeSessionId, taskId: session.taskId,
        })
        await held({ reason: 'permission' }, heardQuietMs(), heardAt); continue
      }

      // Determine last activity time:
      // 1. Prefer SessionManager.lastEventAt (works for both local and remote)
      // 2. Fallback to file mtime for local sessions without an active manager
      let lastActiveMs: number
      if (mgr) {
        lastActiveMs = mgr.lastEventAt
        if (lastActiveMs === 0) {
          // Nothing said since this server attached (it restarted): the CLI's own transcript says
          // when the session last did anything; a host session's lives on its host, so its quiet
          // counts from the attach. Until 2026-12-11 a host session was skipped here, and as the Mac's
          // server restarts every 30 to 60 minutes, none ever reached its timeout (0 of 86 idle
          // stops on 12-10 were on clouddev, where 62 sessions had been quiet over 2 hours).
          const seeded = await this.quietSince(session, mgr, now)
          // No clock at all (no transcript found, a host session never attached): timed from the attach.
          if (seeded == null) { await held({ reason: 'no-quiet-clock' }, mgr.attachedAt ? quietMsOf(session, mgr.attachedAt, now) : null, mgr.attachedAt ?? 0); continue }
          lastActiveMs = seeded
        }
      } else if (session.outputFile && !session.outputFile.startsWith('remote://')) {
        try {
          const stat = await fsp.stat(session.outputFile)
          lastActiveMs = stat.mtimeMs
        } catch {
          continue  // Can't stat file — skip
        }
      } else {
        continue  // No manager and no output file (or remote sentinel) — skip
      }

      // This machine's awake time only (quietMsOf): a machine asleep is no session left idle.
      // Counting wall clock would stop sessions as idle right after a wake, though they were quiet for
      // only a few awake minutes, and the next message to each would wait for its process to start
      // again. Guard: tests/core/sessions/idle-clock-awake-ratchet.test.ts.
      const idleDurationMs = quietMsOf(session, lastActiveMs, now)

      // ── session:will-reap (pre-death warning) ────────────────────────────
      // Emitted from the ONE place that actually decides an idle reap, and only
      // AFTER every exemption above (team-active / background work / pending
      // permission / liveness) — a session that any of those spare is not a
      // candidate and must never be announced as one.
      //
      // The deadline is set by the FRESHER of the two clocks the reap consults:
      // it needs BOTH `idleDurationMs` and the `last_status_change` age past the
      // threshold (see the freshness guard right below), so a session whose
      // stream file is stale but whose record just moved is NOT about to die.
      // Reading only the file mtime here would announce a reap that the guard
      // then declines to perform — a confident wrong answer.
      //
      // Emitting BEFORE the reap below is the point: consumers get the warning
      // while the CLI is still alive. Nothing here alters the reap decision.
      const warnStatusChangeMs = session.last_status_change && session.process_status === 'running'
        ? Date.parse(session.last_status_change) : Number.NaN
      const episodeBaseMs = Number.isNaN(warnStatusChangeMs)
        ? lastActiveMs : Math.max(lastActiveMs, warnStatusChangeMs)
      const remainingMs = Math.max(0, idleTimeoutMs - quietMsOf(session, episodeBaseMs, now))
      const episodeQuietMs = quietMsOf(session, episodeBaseMs, now)

      // ── Cheap discriminator BEFORE any daemon round trip ────────────────
      // Out of the warn window the tick can neither warn nor reap, so nothing
      // below can change an outcome for this session: leave now, before the
      // expensive probes. Forget the episode too, so the NEXT one warns again
      // (either activity recovered or this session was never close).
      //
      // Ordering, not throttling, is what keeps this cheap. The idle thresholds
      // are 1-2 HOURS, while `isBackgroundWorkActive` is a daemon RPC
      // (reconcileFromDaemon). Running it for EVERY session before looking at
      // how idle the session is would be serial, so its cost grows with the
      // number of live sessions and can reach seconds per check(). check() runs
      // on the web event loop every 30s, so that cost stalls the event loop and
      // makes typing in the UI lag. The daemon pull is NOT
      // lost: reconcilePendingBackgroundTasks() already runs it for every
      // session, in PARALLEL, earlier in the same tick (one still running past its
      // probe ceiling counts as outliving work above, so it is never reaped on it).
      if (remainingMs > WILL_REAP_WARN_WINDOW_MS) {
        this.willReapWarnedBase.delete(session.claudeSessionId)
        // Past its exit but far from its timeout: only a rule that raised the timeout keeps it.
        await held(null, episodeQuietMs, episodeBaseMs); continue
      }

      // ── Candidates only (inside the 5-min warn window): expensive probes ──
      // Check if process is actually alive before spending time on idle check.
      if (!await cachedIsAlive(session)) continue  // Its process is gone: nothing keeps it, so no held row

      // Skip sessions running a dynamic workflow / background subagents — they can run
      // for many minutes (up to the CLI's 10-min bg-wait ceiling) with no main-turn
      // output, but the session is busy, not idle. Killing it would abort the workflow.
      // L2: PULLs the daemon-authoritative task state and reconciles any lost-terminal event
      // first, so a wedged session self-heals on this tick (see reconcileFromDaemon).
      // Bounded (see probeWithTimeout): on timeout assume ACTIVE. The false branch
      // of this check leads to killing the session, so an unknown answer must never
      // be read as "idle" — that would reap a live workflow because a host was slow.
      // 'unknown' (it timed out or failed) is read as active, as before; the row says which it was.
      const bgActive = await probeWithTimeout<boolean | 'unknown'>(
        () => runner?.isBackgroundWorkActive?.(session.claudeSessionId) ?? false, 'unknown',
        'isBackgroundWorkActive', session.claudeSessionId, cliHostOf(session),
      )
      if (bgActive !== false) {
        log.session.debug('health monitor: skipping idle check — background work active', {
          sessionId: session.claudeSessionId, taskId: session.taskId, answer: bgActive,
        })
        await held({ reason: bgActive === true ? 'background-active' : 'probe-unknown' }, episodeQuietMs, episodeBaseMs); continue
      }

      // Warning is emitted only AFTER every exemption above, so a session any
      // of them spares is never announced as a reap candidate.
      this.emitWillReap(session, { remainingMs, idleDurationMs, idleTimeoutMs, episodeBaseMs })

      if (idleDurationMs < idleTimeoutMs) { await held(null, episodeQuietMs, episodeBaseMs); continue }

      // Second-line defense: if the session record shows a recent status
      // transition (e.g. NEED_ACTION → IN_PROGRESS triggered by a
      // fresh user message), treat that as activity even if lastEventAt is
      // stale. Otherwise a remote session that just received a new message
      // — but whose first JSONL response hasn't arrived yet — would be
      // killed mid-turn. The primary fix bumps lastEventAt on writeMessage
      // (remote-session-manager.ts); this guard catches any other code path
      // that moves the session record forward without touching the manager.
      // Only a change INTO running is a turn starting. A change to idle is the
      // opposite, and a server start re-projects every session's status, which
      // stamped a fresh change on all of them at each deploy.
      if (session.last_status_change && session.process_status === 'running') {
        const statusChangeMs = Date.parse(session.last_status_change)
        if (!Number.isNaN(statusChangeMs) && quietMsOf(session, statusChangeMs, now) < idleTimeoutMs) {
          log.session.debug('health monitor: skipping idle check — recent status change', {
            sessionId: session.claudeSessionId,
            lastStatusChange: session.last_status_change,
            ageMs: quietMsOf(session, statusChangeMs, now),
          })
          await held({ reason: 'recent-turn-start' }, episodeQuietMs, episodeBaseMs); continue
        }
      }

      // The owner declined this process's idle stop a moment ago: its answer stands
      // until the backoff ends or the session runs another process.
      if (this.idleStopDeclined.holds(session.claudeSessionId, session.pid, now)) { await held({ reason: 'stop-declined' }, episodeQuietMs, episodeBaseMs); continue }

      // A host session: its own host says whether a turn is open. This server's view of it can be
      // a record read after an attach (a turn the host started itself, a long silent step).
      if (isRemote && !await hostSaysQuiet(mgr)) { await held({ reason: 'host-busy' }, episodeQuietMs, episodeBaseMs); continue }

      const idleMinutes = Math.round(idleDurationMs / 60_000)
      log.session.info('health monitor: idle timeout — killing session', {
        sessionId: session.claudeSessionId,
        taskId: session.taskId,
        pid: session.pid,
        host: session.host,
        idleMinutes,
        thresholdMinutes: Math.round(idleTimeoutMs / 60_000),
        source: mgr ? 'lastEventAt' : 'file-mtime',
      })

      // The stop itself waits for the daemon (up to ~15s per session: SIGINT,
      // 5s, SIGTERM, 2s), so it runs after the scan, a few at a time, instead of
      // one after another inside this loop.
      this.transcriptActivity.delete(session.claudeSessionId)
      this.idleHeld.forget(session.claudeSessionId)
      reaps.push((tools) => this.reapIdleSession(session, mgr, idleMinutes, updateSessionRecord, tools))
    }

    // Reap concurrently with a small cap: each stop is one RPC to its owning
    // daemon, and a burst of idle sessions must neither serialize (N x 15s in
    // one tick) nor flood one daemon socket. The modules a reap needs are loaded
    // ONCE, before the workers start (see pooledConnection in owner-stop.ts for
    // why concurrent dynamic imports of one module are avoided).
    const tools = reaps.length === 0 ? null : await loadIdleReapTools().catch((err: unknown) => {
      log.session.warn('health monitor: idle reaps skipped this tick', { error: err instanceof Error ? err.message : String(err) })
      return null
    })
    let nextReap = 0
    await Promise.all(Array.from({ length: Math.min(IDLE_REAP_CONCURRENCY, reaps.length) }, async () => {
      while (tools && nextReap < reaps.length) {
        const reap = reaps[nextReap++]
        const killed = await reap(tools).catch((err: unknown) => {
          log.session.warn('health monitor: idle reap failed', { error: err instanceof Error ? err.message : String(err) })
          return null
        })
        if (killed) killedIds.add(killed)
      }
    }))

    // Bounded memory: drop warn state for sessions that left the scan set
    // (same discipline as snapshotPullAt / reconcileAttemptAt).
    if (this.willReapWarnedBase.size > 200 || this.idleHeld.size > 200) {
      const liveIds = new Set(sessions.map((s) => s.claudeSessionId))
      for (const sid of this.willReapWarnedBase.keys()) {
        if (!liveIds.has(sid)) this.willReapWarnedBase.delete(sid)
      }
      this.idleHeld.prune(liveIds)
    }
    await this.idleStopDeclined.tidy(now)

    return killedIds
  }

  /**
   * The live limit of this machine (sessions/live-sessions.ts). Past it, the longest-quiet local
   * sessions whose turn is over, quiet at least EVICT_MIN_QUIET_MS, exit through the idle reap's
   * stop, Main and the VPs last; never a session in a turn, one whose own work runs on, one at a
   * prompt, a /loop or a team, or one the user is in now.
   *
   * Two ticks per stop: the first announces it (`session:will-reap`, so an armed idle compaction
   * goes out while the CLI lives, and a plugin hears it), the next stops it if it is still quiet on
   * the same clock and still a candidate. At most IDLE_REAP_CONCURRENCY stops and twice that many
   * daemon probes a tick, inside the tick's budget; the next tick goes on. Resolves the stopped ids.
   */
  private async enforceLiveLimit(
    sessions: SessionRecord[],
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
    taskMap: Map<string, Task>,
    cachedIsAlive: (s: SessionRecord) => Promise<boolean>,
    alreadyStopped: ReadonlySet<string>,
    ctx?: TickContext,
  ): Promise<Set<string>> {
    const stopped = new Set<string>()
    let cfg: import('./sessions/live-sessions.js').LiveSessionConfig | undefined
    try {
      const { getConfig } = await import('./config-manager.js')
      cfg = (await getConfig()).session
    } catch { /* defaults */ }
    const hereMs = userHereWindowMs(cfg)
    // This machine's live processes, then each host's (live-sessions.ts): one limit each.
    const groups = new Map<string, SessionRecord[]>([['', []]])
    for (const s of sessions) {
      if (alreadyStopped.has(s.claudeSessionId)) continue
      const host = isLocalLiveProcess(s) ? '' : isHostLiveProcess(s) ? execHostOf(s) : undefined
      if (host === undefined) continue
      const list = groups.get(host)
      if (list) list.push(s); else groups.set(host, [s])
    }
    // Announcements of sessions no longer live anywhere (stopped, archived) are void.
    const liveIds = new Set([...groups.values()].flat().map((s) => s.claudeSessionId))
    for (const sid of [...this.liveLimitWarned.keys()]) if (!liveIds.has(sid)) this.liveLimitWarned.delete(sid)
    let loads: typeof import('./hosts/host-loads.js') | null = null
    for (const [host, live] of groups) {
      if (ctx?.overBudget()) break
      if (host && !loads) loads = await import('./hosts/host-loads.js')
      const memTotal = host ? loads!.cachedHostLoad(host)?.memTotalBytes : undefined
      // A host whose numbers this server never got (after a restart, before any placement asked):
      // asked in the background, so the next tick knows its size; no limit this tick.
      if (host && memTotal === undefined && nowMs() - (this.hostSizeAskedAt.get(host) ?? 0) >= HOST_SIZE_ASK_MS) {
        this.hostSizeAskedAt.set(host, nowMs())
        void loads!.hostLoads({ hosts: [host] }).catch(() => undefined)
      }
      const limit = host ? hostLiveLimit(cfg, memTotal) : localLiveLimit(cfg)
      const over = limit > 0 && live.length > limit
      if (!over) {
        // Under its limit: its sessions' announcements are void.
        for (const s of live) this.liveLimitWarned.delete(s.claudeSessionId)
        continue
      }
      for (const id of await this.enforceLiveLimitOn(host, live, limit, hereMs, updateSessionRecord, taskMap, cachedIsAlive, ctx)) stopped.add(id)
    }
    return stopped
  }

  /** The live limit on one machine ('' this one, else a host's alias): `live` is over `limit`. */
  private async enforceLiveLimitOn(
    host: string,
    live: SessionRecord[],
    limit: number,
    hereMs: number,
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
    taskMap: Map<string, Task>,
    cachedIsAlive: (s: SessionRecord) => Promise<boolean>,
    ctx?: TickContext,
  ): Promise<Set<string>> {
    const stopped = new Set<string>()
    const where = host ? `on ${host}` : 'on this machine'
    const { getRegisteredSessionManager } = await import('../providers/session-manager.js')
    let runner: (LiveRunnerView & { isBackgroundWorkActive?(id: string): boolean | Promise<boolean> }) | undefined
    try {
      runner = (await import('../providers/claude-code-session.js')).sessionRunner
    } catch { /* no runner: nothing can be judged idle, nothing is stopped */ }
    if (!runner) return stopped
    const now = Date.now()
    await this.idleStopDeclined.load(now)
    type Mgr = NonNullable<ReturnType<typeof getRegisteredSessionManager>>
    const byId = new Map<string, { session: SessionRecord; mgr: Mgr; base: number }>()
    const candidates: EvictionCandidate[] = []
    for (const session of live) {
      if (ctx?.overBudget()) break
      const sid = session.claudeSessionId
      const mgr = getRegisteredSessionManager(sid)
      if (!mgr) continue
      if (mgr.cliState != null && mgr.cliState !== 'idle') continue
      if (mustStay(session, runner, false)) continue
      // Its background-task reconcile still runs past its probe ceiling: what it adopts (an attach's
      // detached commands) is not known yet, and unknown is never none (as the idle timeout reads it).
      if (this.pendingBgInFlight.has(sid)) continue
      if (this.idleStopDeclined.holds(sid, session.pid, now)) continue
      const base = await this.quietSince(session, mgr, now)
      if (base == null) continue
      if (await userHereIn(session, hereMs, now)) continue
      // A task this tick could not read counts as an org node: never stopped early on a guess.
      const last = session.taskId ? (taskMap.has(session.taskId) ? exitsLast(taskMap.get(session.taskId)) : true) : false
      byId.set(sid, { session, mgr, base })
      // Awake time, as the idle timeout counts it: after a wake every session would read as the quietest.
      candidates.push({ claudeSessionId: sid, quietMs: quietMsOf(session, base, now), last })
    }
    let over = live.length - limit
    const take = Math.min(over, IDLE_REAP_CONCURRENCY)
    const victims: Array<{ session: SessionRecord; mgr: Mgr; quietMs: number; base: number }> = []
    let probes = 0
    for (const c of evictionOrder(candidates)) {
      if (victims.length >= Math.min(over, take) || probes >= 2 * IDLE_REAP_CONCURRENCY || ctx?.overBudget()) break
      const hit = byId.get(c.claudeSessionId)!
      // A record whose process is already gone holds no memory: one fewer to stop (the loop below
      // writes its record).
      if (!await cachedIsAlive(hit.session)) { over--; continue }
      // A background workflow keeps its turn open with no output (see checkIdleTimeout).
      probes++
      if (await probeWithTimeout(() => runner.isBackgroundWorkActive?.(c.claudeSessionId) ?? false, true, 'isBackgroundWorkActive', c.claudeSessionId, cliHostOf(hit.session))) continue
      if (host && !await hostSaysQuiet(hit.mgr)) continue
      victims.push({ ...hit, quietMs: c.quietMs })
    }
    // Announce first, stop on a later tick: only a session announced at least one tick ago on the
    // same quiet clock is stopped now; the rest are announced and wait.
    const chosen = new Set(victims.map((v) => v.session.claudeSessionId))
    for (const s of live) if (!chosen.has(s.claudeSessionId)) this.liveLimitWarned.delete(s.claudeSessionId)
    const due: typeof victims = []
    for (const v of victims) {
      const sid = v.session.claudeSessionId
      const warned = this.liveLimitWarned.get(sid)
      if (warned && warned.base === v.base && now - warned.at >= LIVE_LIMIT_WARN_MS) { due.push(v); continue }
      if (!warned || warned.base !== v.base) {
        this.liveLimitWarned.set(sid, { base: v.base, at: now })
        this.emitWillReap(v.session, { remainingMs: LIVE_LIMIT_WARN_MS, idleDurationMs: v.quietMs, idleTimeoutMs: v.quietMs + LIVE_LIMIT_WARN_MS, episodeBaseMs: v.base })
      }
    }
    if (victims.length > 0) {
      log.session.info('health monitor: live session limit', {
        host: host || undefined, live: live.length, limit, over, candidates: candidates.length, announced: victims.length - due.length, stopping: due.length,
      })
    }
    if (due.length === 0) return stopped
    const tools = await loadIdleReapTools().catch(() => null)
    if (!tools) return stopped
    await Promise.all(due.map(async (v) => {
      const sid = v.session.claudeSessionId
      // Checked again right before the stop: a message that came in since the choice wins.
      const again = Date.now()
      const stillQuiet = (v.mgr.cliState == null || v.mgr.cliState === 'idle') && runner!.isInTurn?.(sid) !== true
        && !(v.mgr.lastEventAt > v.base) && quietMsOf(v.session, v.base, again) >= EVICT_MIN_QUIET_MS
      if (!stillQuiet) { this.liveLimitWarned.delete(sid); return }
      this.liveLimitWarned.delete(sid)
      const quietMinutes = Math.round(v.quietMs / 60_000)
      log.session.info('health monitor: live session limit — stopping a quiet session', {
        sessionId: sid, taskId: v.session.taskId, pid: v.session.pid, host: host || undefined, quietMinutes, live: live.length, limit,
      })
      this.transcriptActivity.delete(sid)
      const killed = await this.reapIdleSession(v.session, v.mgr, quietMinutes, updateSessionRecord, tools,
        `Stopped after ${quietMinutes} quiet min to free memory: ${live.length} sessions were live ${where} (limit ${limit}). The next message resumes it.`,
      ).catch((err: unknown) => {
        log.session.warn('health monitor: live-limit stop failed', { error: err instanceof Error ? err.message : String(err) })
        return null
      })
      if (killed) stopped.add(killed)
    }))
    return stopped
  }

  /** When a live session last did anything: its manager's clock, else (some minutes after this
   *  server attached it) its transcript's newest entry, or for a host session (its transcript is on
   *  the host) the attach itself; null when unknown. */
  private async quietSince(session: SessionRecord, mgr: { lastEventAt: number; attachedAt?: number }, now: number): Promise<number | null> {
    if (mgr.lastEventAt > 0) return mgr.lastEventAt
    if (now - (mgr.attachedAt ?? 0) < TRANSCRIPT_SEED_GRACE_MS) return null
    // A host session with no attach time has no clock at all: never judged quiet.
    if (execHostOf(session)) return mgr.attachedAt && mgr.attachedAt > 0 ? mgr.attachedAt : null
    return this.transcriptActivityMs(session, now)
  }

  /**
   * Stop one idle session through its owner and record the idle timeout.
   * Resolves the session id when it was stopped, null when the owner declined
   * or could not be reached (the record is left as it was).
   */
  private async reapIdleSession(
    session: SessionRecord,
    mgr: { stopForIdle?(onRefusal?: (reply: Record<string, unknown>) => void): Promise<import('./sessions/owner-stop.js').OwnerStopOutcome>; kill(reason?: 'user' | 'maintenance' | 'idle'): void } | undefined,
    idleMinutes: number,
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
    tools: IdleReapTools,
    message = `No output for ${idleMinutes} min`,
  ): Promise<string | null> {
    // Mark BEFORE any signal: an unmarked kill reaches the session's liveness
    // monitor as an unexplained death and used to be reported as "session init
    // failed" (red toast quoting stale spawn-time stderr, 2026-08-10).
    let undoTeardown: (() => void) | undefined
    try {
      undoTeardown = tools.markExpectedTeardown?.(session.claudeSessionId, 'idle_timeout')
    } catch { /* runner unavailable: the stop is still correct */ }

    // Graceful stop via the session manager when this server holds one, else
    // straight to the daemon that owns the session. Both end at the daemon's
    // `stop`, which only signals a process in its own registry and refuses a
    // session another Walnut started (owner-home-v1). There is NO local-pid
    // fallback any more: the one that lived here sent SIGINT, SIGTERM and finally
    // SIGKILL to whatever pid the record named, and a record's pid proves nothing
    // about who owns that process (core/sessions/owner-stop.ts).
    let outcome: import('./sessions/owner-stop.js').OwnerStopOutcome = 'unknown'
    let refusal: Record<string, unknown> | undefined
    const onRefusal = (reply: Record<string, unknown>) => { refusal = reply }
    try {
      if (mgr?.stopForIdle) outcome = await mgr.stopForIdle(onRefusal)
      else if (mgr) { mgr.kill('idle'); outcome = 'stopped' }
      else outcome = await tools.stopThroughOwner(session, 'idle', 'idle_timeout', { onRefusal })
    } finally { if (outcome !== 'stopped') undoTeardown?.() }
    if (outcome !== 'stopped') {
      // Only the owner's answer stands: an unreachable host or a lost reply is
      // asked again next tick, and a record without a pid has no process to key on.
      if (outcome === 'refused' && typeof session.pid === 'number') {
        const lasting = idleStopRefusalLasts(refusal)
        const noted = await this.idleStopDeclined.note(session.claudeSessionId, session.pid, lasting)
        const fields = {
          sessionId: session.claudeSessionId, taskId: session.taskId, pid: session.pid, host: session.host,
          retryInMinutes: Math.round(noted.retryInMs / 60_000),
        }
        if (!lasting) log.session.info('health monitor: owner refused the idle stop, asking again later', fields)
        // Said once per process: the same answer comes back while it lives.
        else if (noted.say) log.session.warn('health monitor: owner cannot prove this process is the session\'s, so it will not stop it; asking again much later', fields)
        else log.session.debug('health monitor: owner still cannot prove the process is the session\'s', fields)
      }
      return null
    }
    await this.idleStopDeclined.clear(session.claudeSessionId)

    const updateNow = new Date().toISOString()
    const updated = await updateSessionRecord(session.claudeSessionId, {
      process_status: 'stopped',
      errorMessage: message,
      activity: undefined,
      last_status_change: updateNow,
      status_reason: 'idle_timeout',
      status_changed_by: 'health-monitor',
    } as any)

    emitSessionStatusChanged(updated, {}, ['*'], { source: 'health-monitor' })

    // Phase sync: idle timeout hands the task back (we killed the session, not a normal
    // completion), except a standing routine, which waits on its next fire (phase.ts
    // standingRoutineWaits). Not for the main agent: an idle Main reaped is not a failure
    // (org/main-stays-active.ts).
    if (session.taskId && !await isMainAgentTaskId(session.taskId)) {
      try {
        const { applySessionPhase, ownWorkWakes, sessionErrorPhase, standingRoutineWaits } = await import('./phase.js')
        const parks = await standingRoutineWaits(session.taskId)
        // Its own work runs outside and its watch wakes it (watches:"own"): still at work, nothing to hand back.
        // The record as it was before this stop: when its last turn ended (sessionWorkEndedAtMs).
        const { sessionWorkEndedAtMs } = await import('./task-wait-wake.js')
        if (!parks && await ownWorkWakes(session.taskId, sessionWorkEndedAtMs(session))) return session.claudeSessionId
        if (parks) {
          // What the session:error edge would have cleared: a fire turn or an interrupted wait
          // left from the reaped turn must not reshape the next hand-back.
          const { dropFireTurn, dropInterruptedWait } = await import('./task-wait-resume.js')
          dropFireTurn(session.taskId)
          dropInterruptedWait(session.taskId, 'session-error')
        }
        await applySessionPhase(
          session.taskId, parks ? 'reconciler' : 'session:error', 'health-monitor:idle-timeout',
          {
            sessionId: session.claudeSessionId, processAlive: false,
            // Parks only work in flight: a task already on the user, parked or done stays so.
            ...(parks ? { newPhase: 'WAITING' as const, shouldApply: (current: { phase: TaskPhase }) => sessionErrorPhase(current.phase) !== null } : {}),
          },
        )
      } catch (err) {
        log.session.warn('health monitor: phase sync failed on idle timeout', {
          sessionId: session.claudeSessionId, taskId: session.taskId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    }
    return session.claudeSessionId
  }

  /**
   * Announce a pending idle reap — at most once per session per idle episode.
   *
   * Deliberately narrow: this is the pre-death signal `session:ended` never
   * was (that one fires after every turn — docs/decision/no-session-end-gist.md),
   * so it carries the reap's own numbers and nothing else.
   */
  private emitWillReap(
    session: SessionRecord,
    info: { remainingMs: number; idleDurationMs: number; idleTimeoutMs: number; episodeBaseMs: number },
  ): void {
    const alreadyWarnedBase = this.willReapWarnedBase.get(session.claudeSessionId)
    // `>=` not `===`: only a base that moved FORWARD (real activity, or a record
    // write that reset the clock) counts as a new episode. Backward jitter must
    // not re-announce the same one.
    if (alreadyWarnedBase !== undefined && alreadyWarnedBase >= info.episodeBaseMs) return
    this.willReapWarnedBase.set(session.claudeSessionId, info.episodeBaseMs)

    const payload: SessionWillReapEvent = {
      sessionId: session.claudeSessionId,
      ...(session.taskId ? { taskId: session.taskId } : {}),
      ...(session.host ? { host: session.host } : {}),
      remainingMs: info.remainingMs,
      idleDurationMs: info.idleDurationMs,
      idleTimeoutMs: info.idleTimeoutMs,
      reason: 'idle_timeout',
      warnedAt: new Date().toISOString(),
    }

    log.session.info('health monitor: session will be idle-reaped', {
      sessionId: session.claudeSessionId,
      taskId: session.taskId,
      host: session.host,
      remainingMinutes: Math.round(info.remainingMs / 60_000),
      idleMinutes: Math.round(info.idleDurationMs / 60_000),
      thresholdMinutes: Math.round(info.idleTimeoutMs / 60_000),
    })

    bus.emit(EventNames.SESSION_WILL_REAP, payload, ['*'], { source: 'health-monitor' })
  }



  /**
   * C2 snapshot pull channel (contract §5): every 30s tick, PULL getState from
   * the host's POOLED CONNECTED DaemonConnection advertising 'snapshot-v1' and
   * feed the answer to applySnapshot. NEVER dials a new connection, always
   * sequential. TWO candidate classes with SEPARATE budgets and cadences:
   *
   *  - LIVE — {running, idle}: 10 sids/tick, 25s per-sid spacing. The steady
   *    state channel.
   *  - RE-EXAMINATION — {error, stopped} whose cause is NOT positively terminal
   *    (classifySessionError) and whose last_status_change is inside
   *    RESCUABLE_STOPPED_WINDOW_MS: 5 sids/tick, 5 min per-sid spacing. Same
   *    engine/provider/awaiting_spawn/archived exclusions as the live class.
   *
   * WHY RE-EXAMINATION EXISTS — do not "optimize" the error class back out. A
   * wrongly-'error' record was a two-sided deadlock: this lane is the ONE writer
   * the enforce-mode gate sanctions for a snapshot-covered session, and while it
   * looked at live records only it never re-derived status for an 'error' one.
   * recoverInfraFailedSessions DOES look, but the fix it writes
   * (('health-monitor','auto_recovered_dead')) is itself category-①, so the gate
   * drops the whole patch — the lane allowed to write refused to look, and the
   * lane that looked was not allowed to write. Records froze in 'error' with
   * "Connection lost — unable to reach remote host" for hours after their host
   * came back (2026-09-03, a remote dev host whose tunnel flapped: prose still on
   * the record 2h after the reconnect), burning a 30s log-churn loop the whole
   * time. Terminality is decided STRUCTURALLY, never by matching errorMessage
   * prose — see the header of session-error-kind.ts for why that ban exists.
   *
   * Re-examination candidates come from a WIDER pool than the live ones: the
   * tick's own working set drops every 'error' row (isTerminalSession), so the
   * caller passes the unfiltered health-scan set for this class only.
   *
   * THREE fairness/budget properties both classes must keep (C8/C9/C12/C29):
   *
   *  - The TickContext budget is honored INSIDE the loop (same discipline as
   *    checkHungSessions). Each iteration is a real daemon RPC with a
   *    probe-timeout ceiling, so 10 slow hosts could burn 10 × the probe
   *    timeout sequentially BEFORE the authoritative reconcile phases that run
   *    after it. Abandoning mid-loop is safe: this is a self-healing safety
   *    net, every pull is idempotent, and the remaining sids come first on the
   *    next tick (see the rotation below).
   *
   *  - Candidates are ordered by lastPullAt ASCENDING (never-pulled first),
   *    which turns each cap into a round-robin. In list order the SAME first ten
   *    sids were pulled every tick and — because the 25s spacing is shorter than
   *    the 30s cadence — sids 11+ were never pulled at all: the pull channel
   *    silently did not exist for them. Each class rotates on its OWN timestamps.
   *
   *  - The classes cannot spend each other's budget. Re-examination is
   *    speculative ("is this record still true?") and a settled-death cohort
   *    dwarfs the live set (the live DB measured 100 stopped candidates against
   *    4 error rows), so it must cost a handful of cheap RPCs per tick and
   *    nothing more — the same reasoning as MAX_STOPPED_PROBES_PER_TICK below.
   */
  private snapshotPullAt = new Map<string, number>()

  /** Separate from snapshotPullAt on purpose: the two classes rotate
   *  independently, so a live pull can never reset the slow re-examination
   *  cadence (or vice versa) when a record moves between them. */
  private snapshotReexamPullAt = new Map<string, number>()

  private async checkSnapshotPull(
    sessions: SessionRecord[],
    ctx?: TickContext,
    /** Pool for the re-examination class. Defaults to `sessions` so a direct
     *  caller keeps the single-list contract. */
    reexamPool: SessionRecord[] = sessions,
    /** A host's own pull (reapsInner): the live class alone. Its scan set holds no stopped or
     *  error row (reapsInner keeps none), and the task hand-back is the leader's (phase.ts
     *  taskSideOnLeader), so neither query runs there. */
    liveOnly = false,
  ): Promise<void> {
    const PULL_MIN_GAP_MS = 25_000
    const MAX_PULLS_PER_TICK = 10
    const REEXAM_MIN_GAP_MS = 5 * 60_000
    const MAX_REEXAM_PULLS_PER_TICK = 5
    try {
      const { getSnapshotStatusMode } = await import('./session-snapshot-gate.js')
      if (getSnapshotStatusMode() === 'off') return
      const { getPooledSnapshotConnection } = await import('../providers/daemon-connection.js')
      const { applySnapshot, captureSnapshotReadGuard } = await import('./session-snapshot-apply.js')

      const now = Date.now()
      /** Exclusions shared by both classes (contract §5 step 4 shapes). */
      const pullable = (s: SessionRecord): boolean => {
        if (s.archived) return false
        if (!engineCaps(s.engine).snapshotPull) return false
        if (s.provider === 'embedded' || s.provider === 'sdk') return false
        return s.status_reason !== 'awaiting_spawn'
      }
      const byPullAge = (at: Map<string, number>) => (a: SessionRecord, b: SessionRecord): number =>
        (at.get(a.claudeSessionId) ?? 0) - (at.get(b.claudeSessionId) ?? 0)

      // Eligibility first, then oldest-pull-first ordering. Stable within equal
      // timestamps (Array.sort is stable), so a never-pulled batch keeps list
      // order and the rotation is deterministic. Ahead of all: a session whose cron
      // state is not known since its attach (no snapshot applied yet). Its idle exit
      // waits for this pull, so it never waits behind sessions already answered.
      let isCronUnknown: (sid: string) => boolean = () => false
      try {
        const { sessionRunner } = await import('../providers/claude-code-session.js')
        isCronUnknown = (sid) => sessionRunner?.isCronUnknown?.(sid) ?? false
      } catch { /* no runner: oldest-pull-first alone */ }
      const pullAge = byPullAge(this.snapshotPullAt)
      const eligible = sessions.filter((s) => {
        if (s.process_status !== 'running' && s.process_status !== 'idle') return false
        if (!pullable(s)) return false
        return now - (this.snapshotPullAt.get(s.claudeSessionId) ?? 0) >= PULL_MIN_GAP_MS
      })
      const unknownCron = new Set(eligible.filter((s) => isCronUnknown(s.claudeSessionId)).map((s) => s.claudeSessionId))
      const live = eligible.sort((a, b) =>
        Number(unknownCron.has(b.claudeSessionId)) - Number(unknownCron.has(a.claudeSessionId)) || pullAge(a, b))

      let abandoned = false
      // A host whose probes are timing out (an open stall, sessions/host-probe-stalls.ts)
      // gets ONE pull a tick across both classes, never one per session: its other
      // sessions would only time out the same way, a warning and 5 s each. They are left
      // out when the tick's pulls are picked, so they take no slot of the cap from another
      // host, and keep their place (no pull timestamp) for when it answers. probedHosts
      // also stops a host that stalls during this tick from getting its later pulls.
      const pickedStalledHosts = new Set<string>()
      const probedHosts = new Set<string>()
      const runClass = async (
        candidates: SessionRecord[],
        cap: number,
        at: Map<string, number>,
        candidateClass: 'live' | 'reexam',
      ): Promise<void> => {
        // Pick this tick's pulls first (no I/O), then run them DAEMON_RPC_CONCURRENCY
        // at a time: the cap bounds how many calls a host gets, the width only how
        // many wait at once. Each pull is its own session, so their order is free.
        const picked: { s: SessionRecord; conn: NonNullable<ReturnType<typeof getPooledSnapshotConnection>>; memoryOnly: boolean; pullHost: string }[] = []
        for (const s of candidates) {
          const conn = getPooledSnapshotConnection(execHostOf(s))
          if (!conn) continue // no pooled snapshot-capable connection — skip (never dial)
          const host = cliHostOf(s)
          if (isHostProbeStalled(host)) {
            if (pickedStalledHosts.has(host)) continue
            pickedStalledHosts.add(host)
          }
          const memoryOnly = candidateClass === 'reexam'
            && now - Date.parse(s.last_status_change ?? '') > RESCUABLE_STOPPED_WINDOW_MS
          if (memoryOnly && !conn.hasCapability('snapshot-memory-v1')) continue
          if (picked.length >= cap) {
            log.session.info('health monitor: snapshot pull capped this tick', {
              cap, sessionCount: sessions.length,
              candidateCount: candidates.length, candidateClass,
            })
            break
          }
          picked.push({ s, conn, memoryOnly, pullHost: host })
        }
        let pulled = 0
        await mapLimit(picked, DAEMON_RPC_CONCURRENCY, async ({ s, conn, memoryOnly, pullHost }) => {
          if (abandoned) return
          if (ctx?.overBudget()) {
            abandoned = true
            log.session.warn('health monitor: checkSnapshotPull abandoned mid-loop (over budget)', {
              pulled, candidateCount: candidates.length, candidateClass,
            })
            return
          }
          if (isHostProbeStalled(pullHost) && probedHosts.has(pullHost)) {
            log.session.debug('health monitor: snapshot pull skipped — its host is not answering', {
              sessionId: s.claudeSessionId, host: pullHost, candidateClass,
            })
            return
          }
          probedHosts.add(pullHost)
          pulled++
          at.set(s.claudeSessionId, now)
          try {
            const canRecoverConnection = await captureSnapshotReadGuard(s.claudeSessionId)
            const resp = await probeWithTimeout(
              () => conn.send('getState', { sid: s.claudeSessionId, ...(memoryOnly ? { memoryOnly: true } : {}) }),
              null as Record<string, unknown> | null,
              'snapshot-pull-getState', s.claudeSessionId, pullHost,
            )
            if (resp?.ok) noteProbeAnswered(pullHost)
            const snapshot = resp?.ok ? (resp as { snapshot?: import('../providers/daemon-fold.js').SessionSnapshot }).snapshot : undefined
            if (snapshot) await applySnapshot(s.claudeSessionId, snapshot, 'pull-30s', canRecoverConnection)
          } catch (err) {
            log.session.debug('health monitor: snapshot pull failed', {
              sessionId: s.claudeSessionId, host: s.host ?? '__local__',
              error: err instanceof Error ? err.message : String(err),
            })
          }
        })
      }

      await runClass(live, MAX_PULLS_PER_TICK, this.snapshotPullAt, 'live')
      let pendingSessions: SessionRecord[] = []
      if (!liveOnly && !abandoned && !ctx?.overBudget()) {
        try {
          const { queryTasksSlim } = await import('./task-manager.js')
          const { listSessionsForTaskHandback } = await import('./session-tracker.js')
          const { settledPhaseCutoff, stopWaits } = await import('./session-snapshot-apply.js')
          const tasks = await queryTasksSlim({ phases: ['IN_PROGRESS'] }, { minimal: true })
          const taskById = new Map(tasks.map(task => [task.id, task]))
          const candidates = await listSessionsForTaskHandback([...taskById.keys()])
          pendingSessions = candidates.filter(session => {
            if (session.status_reason !== 'snapshot_projection' || stopWaits(session)) return false
            const task = taskById.get(session.taskId)
            // Main stays In Progress between turns: only an error is handed back (org/main-stays-active.ts).
            if (isMainAgentTask(task) && session.process_status !== 'error') return false
            const phaseAt = task ? phaseMadeAt(task) : NaN
            return Number.isFinite(phaseAt) && phaseAt <= Date.parse(settledPhaseCutoff(session))
          })
        } catch (error) {
          log.session.warn('health monitor: task handback candidate query failed', { error: String(error) })
        }
      }
      const pendingSessionIds = new Set(pendingSessions.map(session => session.claudeSessionId))
      const reexamCandidates = [...new Map([...reexamPool, ...pendingSessions]
        .map(session => [session.claudeSessionId, session])).values()]
      const reexam = reexamCandidates.filter(session => {
        if (session.process_status !== 'error' && session.process_status !== 'stopped') return false
        if (!pullable(session) || classifySessionError(session) === 'terminal') return false
        const changedAt = Date.parse(session.last_status_change ?? '')
        if (!Number.isFinite(changedAt)) return false
        if (now - changedAt > RESCUABLE_STOPPED_WINDOW_MS && !pendingSessionIds.has(session.claudeSessionId)) return false
        return now - (this.snapshotReexamPullAt.get(session.claudeSessionId) ?? 0) >= REEXAM_MIN_GAP_MS
      }).sort(byPullAge(this.snapshotReexamPullAt))
      // A budget already spent belongs to the next tick, not to a second class —
      // and re-running the loop would only log the same abandonment twice.
      if (!abandoned && !liveOnly) {
        await runClass(reexam, MAX_REEXAM_PULLS_PER_TICK, this.snapshotReexamPullAt, 'reexam')
      }

      // Bounded memory: drop timestamps for sids no longer in the scan set.
      if (this.snapshotPullAt.size > 200) {
        const liveIds = new Set(sessions.map((s) => s.claudeSessionId))
        for (const sid of this.snapshotPullAt.keys()) {
          if (!liveIds.has(sid)) this.snapshotPullAt.delete(sid)
        }
      }
      if (this.snapshotReexamPullAt.size > 200) {
        const poolIds = new Set(reexamCandidates.map((s) => s.claudeSessionId))
        for (const sid of this.snapshotReexamPullAt.keys()) {
          if (!poolIds.has(sid)) this.snapshotReexamPullAt.delete(sid)
        }
      }
    } catch (err) {
      log.session.warn('health monitor: checkSnapshotPull failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Periodic authoritative reconcile for sessions with status debt.
   *
   * The event-driven status paths can all be defeated by ONE lost result event
   * (remote: daemon tailer freeze; local: server restart landing in the result
   * window) or a swallowed one (replay guard fed by a wrong resultEmitted seed —
   * incident ab0007cd). This check re-derives the truth from the daemon STREAM
   * file tail via reconcileProcessStatus() and converges the record AND the
   * task phase when the turn provably ended. It is deliberately conservative:
   *   - only debt shapes: process_status==='running', OR a settled record whose
   *     task is still IN_PROGRESS (the incident-C wedge)
   *   - skipped while events are visibly flowing (genuinely-streaming turns never
   *     pay the tail read)
   *   - per-session retry backoff bounds the I/O for a session that stays
   *     wedged-but-active (frozen tailer, turn still running) — one tail read
   *     per RECONCILE_RETRY_MS, not per 30s tick
   */
  private reconcileAttemptAt = new Map<string, number>()

  /** Negative cache for rescuable-'stopped' probes: a probe that confirmed the
   *  process dead writes nothing (by design), so without this the same dead
   *  row is re-probed every 30s for its whole 24h window — and with stable
   *  rowid iteration a death cohort of 10+ starves the 'error' rescues this
   *  loop exists for (live DB measured 100 stopped candidates vs 4 error rows,
   *  all past the budget). Keyed on last_status_change so any real state
   *  change re-arms the probe immediately. */
  private stoppedProbeAt = new Map<string, { at: number; stamp: string | undefined }>()

  private async reconcileStuckRunningSessions(sessions: SessionRecord[], taskMap?: Map<string, Task>, ctx?: TickContext): Promise<Set<string>> {
    const ACTIVITY_FRESH_MS = 3 * 60 * 1000   // events this recent = genuinely streaming
    const RECONCILE_RETRY_MS = 5 * 60 * 1000  // min gap between tail reads per session
    const MAX_PER_TICK = 5                    // bound worst-case I/O per 30s tick
    const convergedIds = new Set<string>()

    const { getRegisteredSessionManager } = await import('../providers/session-manager.js')
    const now = Date.now()
    // Pick this tick's attempts first (no I/O), then read their stream tails
    // DAEMON_RPC_CONCURRENCY at a time: one after another, 5 tail reads cost 2 to 3 s
    // of every tick. Each attempt is its own session; reconcileProcessStatus already
    // runs beside the attach path's own calls, so its writes are conditional per row.
    const picked: SessionRecord[] = []
    for (const session of sessions) {
      if (picked.length >= MAX_PER_TICK) break
      const recordDebt = session.process_status === 'running'
      // Phase debt (incident ab0007cd): record settled but the linked task never
      // saw the (swallowed) result — stuck IN_PROGRESS with nothing to advance it.
      const settled = session.process_status === 'idle' || session.process_status === 'stopped'
        || session.process_status === 'error'
      // Not for the main agent unless its session failed: it stays In Progress
      // between turns by design (org/main-stays-active.ts), so that shape is no lost result.
      const phaseDebt = !recordDebt && settled && !!session.taskId
        && taskMap?.get(session.taskId)?.phase === 'IN_PROGRESS'
        && !(isMainAgentTask(taskMap?.get(session.taskId)) && session.process_status !== 'error')
      if (!recordDebt && !phaseDebt) continue
      // Embedded/SDK sessions have no CLI JSONL lifecycle — nothing to reconcile.
      if (session.provider === 'embedded' || session.provider === 'sdk') continue

      // Activity gate: events flowing (or local stream file fresh) = the turn is
      // genuinely live; don't burn a JSONL read on it.
      const mgr = getRegisteredSessionManager(session.claudeSessionId)
      if (mgr && mgr.lastEventAt > 0 && now - mgr.lastEventAt < ACTIVITY_FRESH_MS) continue
      if (isLocalJsonlFresh(session, ACTIVITY_FRESH_MS) === true) continue

      // Per-session backoff — a wedged-but-still-running session (frozen tailer
      // with a live CLI) would otherwise trigger a full JSONL read every tick.
      const lastAttempt = this.reconcileAttemptAt.get(session.claudeSessionId) ?? 0
      if (now - lastAttempt < RECONCILE_RETRY_MS) continue
      picked.push(session)
    }

    // Loaded once, before the workers start: a module still loading when several
    // workers ask for it is not one they may each await.
    const { reconcileProcessStatus } = await import('./session-reconcile.js')
    let runner: { findSessionByClaudeId(id: string): { setProcessStatusFromReconciler(to: ProcessStatus): void } | undefined } | undefined
    if (picked.length > 0) {
      try {
        runner = (await import('../providers/claude-code-session.js')).sessionRunner
      } catch { /* runner not loaded — sessions are attach-only */ }
    }
    await mapLimit(picked, DAEMON_RPC_CONCURRENCY, async (session) => {
      // Each attempt reads a stream tail from its host: stop at the budget like the other loops.
      if (ctx?.overBudget()) return
      try {
        this.reconcileAttemptAt.set(session.claudeSessionId, now)
        const outcome = await reconcileProcessStatus(session, { minAgeMs: ACTIVITY_FRESH_MS })
        if (outcome.converged) {
          this.reconcileAttemptAt.delete(session.claudeSessionId)
          convergedIds.add(session.claudeSessionId)
          log.session.info('health monitor: reconciled stuck session', {
            sessionId: session.claudeSessionId,
            taskId: session.taskId,
            to: outcome.to,
            phaseSynced: outcome.phaseSynced ?? false,
            debt: session.process_status === 'running' ? 'record' : 'phase',
          })
          // Sync live CCS instance so in-memory state and DB agree.
          const liveSession = runner?.findSessionByClaudeId(session.claudeSessionId)
          if (liveSession) liveSession.setProcessStatusFromReconciler(outcome.to)
        }
      } catch (err) {
        log.session.warn('health monitor: reconcile attempt failed', {
          sessionId: session.claudeSessionId,
          error: err instanceof Error ? err.message : String(err),
        })
      }
    })

    // Drop map entries for sessions no longer in the running set (bounded memory).
    if (this.reconcileAttemptAt.size > 200) {
      const runningIds = new Set(sessions.filter(s => s.process_status === 'running').map(s => s.claudeSessionId))
      for (const sid of this.reconcileAttemptAt.keys()) {
        if (!runningIds.has(sid)) this.reconcileAttemptAt.delete(sid)
      }
    }
    return convergedIds
  }

  /**
   * Ask the owning daemons to end orphaned CLI processes: records that say the
   * session was deliberately ended while a pid is still set.
   *
   * This monitor never signals that pid. It used to SIGTERM the process group of
   * any 'stopped'/'error' row whose pid was alive (2-min grace, activePids
   * collision check, JSONL-freshness veto), which is exactly the pattern that
   * killed the user's live sessions from an ephemeral test server on 2026-09-26:
   * a pid in a database row proves nothing about which daemon spawned the
   * process. The daemon that owns the session decides now, with first-hand
   * evidence, and that also retires the PID-reuse question (it only ever
   * signals the process it holds for the sid, after checking its start time).
   * See core/sessions/owner-stop.ts.
   *
   * Not awaited: an accepted stop waits for the process group to exit (up to
   * ~7s), and the sweep's outcome feeds nothing else in this tick.
   */
  private killOrphanedProcesses(sessions: SessionRecord[]): void {
    void import('./sessions/owner-stop.js')
      .then(({ sweepOrphansThroughOwner }) => sweepOrphansThroughOwner(sessions, 'health-monitor'))
      .catch((err) => {
        log.session.debug('health monitor: orphan sweep failed, will retry', {
          error: err instanceof Error ? err.message : String(err),
        })
      })
  }

  /**
   * Can a scheduled auto-recovery actually FIRE for this record?
   *
   * fire() (session-auto-recover) hard-requires the linked task to still be
   * IN_PROGRESS — NEED_ACTION means the work was already handed back and
   * resuming would talk over the human. Arming a recovery that cannot pass that
   * check is not free: the 30s tick re-armed it forever and each arming logged
   * an abort 20s later (measured running for 2+ hours on one session), while
   * `if (armed) continue` also skipped the phase sync that IS appropriate there.
   *
   * A lookup that cannot answer (no task id, deleted task, DB error) returns
   * true: only a KNOWN non-IN_PROGRESS phase blocks arming, so a transient read
   * failure can never disable recovery. schedule()'s own guards still apply.
   */
  private async autoRecoverCanFire(s: SessionRecord): Promise<boolean> {
    if (!s.taskId) return true
    try {
      const { getTask } = await import('./task-manager.js')
      const task = await getTask(s.taskId)
      if (!task) return true
      // WAITING too: a wait that rode on the dead process (its own background
      // command, a wakeup) is gone with it; restart recovery decides which.
      return (task.phase === 'IN_PROGRESS' || task.phase === 'WAITING') && !isMainAgentTask(task)
    } catch {
      return true
    }
  }

  /**
   * Auto-recover remote sessions stuck in 'error' with "Connection lost" message.
   *
   * This is the persistent recovery loop that runs every 30s. It complements
   * DaemonConnection.recoverDisconnectedSessions() (which is one-shot on reconnect)
   * by continuously retrying recovery for sessions that were missed due to
   * timing races (e.g. daemon reconnected before health monitor marked error).
   *
   * For each matching session:
   *   - Daemon connected + process alive → restore to 'running'
   *   - Daemon connected + process dead → set 'stopped' (resumable)
   *   - Daemon not connected → update activity to "Reconnecting..." (UI shows yellow banner)
   */
  private async recoverInfraFailedSessions(
    sessions: SessionRecord[],
    updateSessionRecord: (id: string, update: Record<string, unknown>) => Promise<SessionRecord>,
  ): Promise<void> {
    try {
      const { isDaemonConnected, probeDaemonSession } = await import('../providers/daemon-connection.js')

      // A prompt a stop kept for this rescue, on a record the rescue can no longer undo (aged out
      // of its window, or its host never reconnects), has no probe left to settle it: drop it here.
      // The scan list above no longer holds such a record, so this reads the store itself.
      try { await settleUnrescuableStoppedPrompts() } catch { /* best effort: the next tick tries again */ }

      // Per-tick cap: each probe can serially wait out a 30s daemon-command
      // timeout on a bad host; unbounded, one flaky host eats the whole tick
      // budget. Remaining candidates get the next tick.
      const MAX_RECOVER_PER_TICK = 10
      // Stopped rescues get their OWN budget (mirroring MAX_STOPPED_PROBES in
      // daemon-connection.ts): they are speculative "is the record lying?"
      // checks, and sharing the error budget let a cohort of confirmed-dead
      // stopped rows starve the genuinely wedged 'error' sessions for 24h.
      const MAX_STOPPED_PROBES_PER_TICK = 5
      const STOPPED_REPROBE_COOLDOWN_MS = 10 * 60 * 1000
      let probed = 0
      let stoppedProbed = 0
      if (this.stoppedProbeAt.size > 1000) this.stoppedProbeAt.clear()

      for (const s of sessions) {
        if (probed >= MAX_RECOVER_PER_TICK && stoppedProbed >= MAX_STOPPED_PROBES_PER_TICK) break
        // Remote sessions in 'error' that are worth rescuing. Two shapes qualify,
        // and the second one is the incident:
        //   infra   — the substrate died; probe and restore or resume.
        //   unknown AND unexplained — an 'error' with no message at all. This is
        //             what the C2 snapshot projection writes, and the old gate
        //             (`!s.errorMessage?.includes('Connection lost')`) read it as
        //             "a real user-visible error, leave it alone", so 51 sessions
        //             sat here forever (inc-1787439819342).
        //
        // An unknown cause that DOES explain itself is left exactly as it is: the
        // record is already honest ("Error getting AWS credentials…"), relabelling
        // it to 'stopped' would wipe that text, and probing 100+ historical rows
        // every tick would spend the whole per-tick budget on sessions nobody can
        // rescue anyway.
        //
        // Local sessions (host null) go through the LOCAL daemon since the
        // daemon-uniform migration — normalize to '__local__' instead of the old
        // `if (!s.host) continue`, which silently excluded every local session
        // from this recovery (inc-1787511363340: a local session's wedged record
        // had no 30s-tick path back to the truth).
        //
        // A recent 'stopped' with a non-intentional cause is probed too: it is a
        // claim about process death the daemon can cheaply refute, and 'stopped'
        // otherwise has NO recovery path at all (same incident: the live CLI ran
        // 1.6h behind a bare 'stopped' record every loop skipped). Probe-dead →
        // leave it exactly as it is.
        if (s.archived) continue
        const hostKey = cliHostOf(s)
        let wasStopped = false
        if (s.process_status === 'error') {
          // ACP records, on this machine or another host: their liveness is
          // acpState-keyed, not `status`/sid; a sid probe always answers dead and
          // would relabel a resumable one.
          if (!engineCaps(s.engine).sidLivenessProbe) continue
          const errorClass = classifySessionError(s)
          if (errorClass === 'terminal') continue
          if (errorClass === 'unknown' && s.errorMessage) continue
          if (probed >= MAX_RECOVER_PER_TICK) continue
        } else if (engineCaps(s.engine).sidLivenessProbe && isRescuableStoppedRecord(s)) {
          if (stoppedProbed >= MAX_STOPPED_PROBES_PER_TICK) continue
          // Probe-confirmed dead rows write nothing, so gate re-probes on a
          // cooldown keyed to last_status_change (a real change re-arms).
          const seen = this.stoppedProbeAt.get(s.claudeSessionId)
          if (seen && seen.stamp === s.last_status_change
              && Date.now() - seen.at < STOPPED_REPROBE_COOLDOWN_MS) continue
          wasStopped = true
        } else {
          continue
        }
        if (wasStopped) {
          stoppedProbed++
          this.stoppedProbeAt.set(s.claudeSessionId, {
            at: Date.now(), stamp: s.last_status_change,
          })
        } else {
          probed++
        }

        try {
          if (isDaemonConnected(hostKey)) {
            // Daemon is connected — probe the process (local or remote: the
            // daemon on that host owns per-session truth either way)
            const probe = await probeDaemonSession(hostKey, s.claudeSessionId)

            if (probe === null) {
              // Probe failed (daemon disconnected mid-probe) — retry next cycle
              continue
            }

            const now = new Date().toISOString()
            if (probe.alive) {
              // Process still running — restore session. errorKind must clear
              // too (it wins over everything in classifySessionError, so a
              // surviving 'infra' stamp makes a healthy record rescuable for
              // 24h and can later arm an auto-resume of finished work).
              // A rescued-'stopped' record relabels to 'idle', not 'running':
              // the probe only proves process liveness, not a turn in flight,
              // and a false green Running badge also shields the record from
              // idle-capacity eviction. The reconciler/snapshot lane promotes
              // a genuinely streaming session to 'running' within seconds.
              const { isSnapshotCovered, getSnapshotStatusMode } = await import('./session-snapshot-gate.js')
              if (getSnapshotStatusMode() === 'enforce' && isSnapshotCovered(s.claudeSessionId)) {
                if (typeof probe.pid === 'number' && s.pid !== probe.pid) {
                  await updateSessionRecord(s.claudeSessionId, { pid: probe.pid } as any).catch(() => {})
                }
                continue
              }
              const recoveredStatus = wasStopped ? 'idle' : 'running'
              const updated = await updateSessionRecord(s.claudeSessionId, {
                process_status: recoveredStatus,
                errorMessage: undefined,
                errorKind: undefined,
                activity: undefined,
                last_status_change: now,
                status_reason: 'auto_recovered',
                status_changed_by: 'health-monitor',
              } as any)
              // Separate transport-fact patch (no status fields → bypasses the
              // C2 gate, which drops the WHOLE stamped patch above for covered
              // sessions): a recovered record left with pid null is re-orphaned
              // by the dead-pool drain within 2min.
              if (typeof probe.pid === 'number' && s.pid !== probe.pid) {
                await updateSessionRecord(s.claudeSessionId, { pid: probe.pid } as any)
                  .catch(() => {})
              }
              if (updated.process_status !== recoveredStatus || updated.status_reason !== 'auto_recovered') continue
              emitSessionStatusChanged(
                updated,
                {},
                ['*'],
                { source: 'health-monitor', urgency: 'urgent' },
              )
              log.session.info('health monitor: auto-recovered connection-lost session', {
                sessionId: s.claudeSessionId, host: hostKey, alive: true,
                rescuedFromStopped: wasStopped || undefined,
              })
            } else if (wasStopped) {
              // The record already said 'stopped' and the daemon agrees the
              // process is gone — the record was right. No status write, no
              // auto-resume, no phase sync: probing must cost nothing here.
              // The one thing it settles is the prompt the stop kept while a
              // rescue was possible: the stop is final now.
              // The prompt the probe saw (this tick's copy of the record), not a newer one.
              if (s.pendingPermission) await settleStoppedPrompt(s.claudeSessionId, s.pendingPermission.requestId).catch(() => false)
              continue
            } else {
              // Process dead — mark stopped (resumable).
              //
              // NOTE for snapshot-covered sessions: this pair is itself category-①,
              // so the gate drops it and the record STAYS 'error'. That is fine and
              // is exactly why auto-recover below cannot depend on this write
              // landing — a fresh spawn is the only thing that relabels a covered
              // record, and the spawn is what we actually want.
              // Keep errorKind:'infra' — this branch is only reached for an
              // infra/unexplained error whose death the daemon just confirmed
              // while the host is reachable (the host-reboot shape), which IS
              // an infra death. fire() re-reads the record and requires
              // isInfraSessionError(); clearing the kind here (and stamping a
              // reason in neither classifier set) made every armed recovery
              // abort with "cause is no longer infra" while `if (armed)
              // continue` had already skipped the phase advance.
              // Don't pay for a write the gate is guaranteed to drop. For a
              // snapshot-covered session this whole patch dies at the choke
              // point, so issuing it every 30s bought a DB transaction, an
              // urgent broadcast and a log line saying "auto-recovered" about a
              // record that did not change — 2h of that churn is what the
              // 2026-09-03 wedge looked like in the log. The relabel now belongs
              // to the pull channel's re-examination class, which is the writer
              // the gate actually sanctions. Everything below this point (arming
              // the resume, the phase sync) still runs: those never depended on
              // the write landing.
              const { isSnapshotCovered } = await import('./session-snapshot-gate.js')
              if (!isSnapshotCovered(s.claudeSessionId)) {
                const updated = await updateSessionRecord(s.claudeSessionId, {
                  process_status: 'stopped',
                  errorMessage: undefined,
                  errorKind: 'infra',
                  activity: undefined,
                  last_status_change: now,
                  status_reason: 'auto_recovered_dead',
                  status_changed_by: 'health-monitor',
                } as any)
                emitSessionStatusChanged(
                  updated,
                  {},
                  ['*'],
                  { source: 'health-monitor', urgency: 'urgent' },
                )
                log.session.info('health monitor: auto-recovered connection-lost session (process dead)', {
                  sessionId: s.claudeSessionId, host: s.host, alive: false,
                })
              }

              // AUTO-RECOVER: the host is reachable again but the process is gone —
              // the classic host-reboot shape. If the work is still in flight,
              // resume it instead of handing a dead session back to the human
              // (inc-1787439819342: 3.5h of nothing on fully resumable work).
              //
              // Ordering is load-bearing: arming a recovery and ALSO advancing the
              // phase to NEED_ACTION would contradict each other, and fire()
              // requires the phase to still be IN_PROGRESS. So only advance the
              // phase when no recovery was armed.
              const { scheduleSessionAutoRecover, getSessionAutoRecover } = await import('./session-auto-recover.js')
              const armed = await this.autoRecoverCanFire(s)
                && (getSessionAutoRecover()?.hasPending(s.claudeSessionId)
                  || scheduleSessionAutoRecover(s, s.status_reason ?? 'daemon_reported_exit'))
              if (armed) continue

              // Phase sync: remote process died during connection loss — result may
              // have been lost. Advance task phase so it doesn't stay stuck at IN_PROGRESS.
              if (s.taskId) {
                try {
                  const { applySessionPhase } = await import('./phase.js')
                  await applySessionPhase(
                    s.taskId, 'session:result', 'health-monitor:remote-dead-recovery',
                    // No clean turn end: its result may be lost, so even a program's run is the user's to read.
                    { sessionId: s.claudeSessionId, processAlive: false, resultLost: true },
                  )
                } catch (err) {
                  log.session.warn('health monitor: phase sync failed on remote dead recovery', {
                    sessionId: s.claudeSessionId, taskId: s.taskId,
                    error: err instanceof Error ? err.message : String(err),
                  })
                }
              }
            }
          } else {
            // Daemon not connected — update activity so UI shows "Reconnecting..." banner
            // Only update if not already showing reconnecting message (avoid churn).
            // Never scribble on a 'stopped' record — it may simply be done.
            if (wasStopped) continue
            if (s.activity !== 'Reconnecting to remote host...') {
              const updated = await updateSessionRecord(s.claudeSessionId, {
                activity: 'Reconnecting to remote host...',
              })
              emitSessionStatusChanged(updated, {}, ['*'], { source: 'health-monitor' })
            }
          }
        } catch (err) {
          log.session.debug('health monitor: connection-lost recovery failed for session', {
            sessionId: s.claudeSessionId, host: s.host,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    } catch (err) {
      log.session.warn('health monitor: recoverInfraFailedSessions failed', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  /**
   * Layer 2 Reconciler: derive expected task phase from session facts.
   * Called every 30s. Only fixes drift — if phase is already correct, does nothing.
   *
   * IMPORTANT: Only considers the task's PRIMARY sessions (listed in task.session_ids
   * or task.session_id). Subagents (triage, etc.) also carry taskId but are NOT
   * primary sessions — their liveness must not affect task phase.
   */
  private async reconcileTaskPhases(
    sessions: SessionRecord[],
    taskMap: Map<string, Task>,
    cachedIsAlive: (s: SessionRecord) => Promise<boolean>,
  ): Promise<void> {
    const { TERMINAL_PHASES } = await import('./phase.js')

    // Build set of primary session IDs per task (from task records, not session records)
    const primarySessionIds = new Set<string>()
    for (const task of taskMap.values()) {
      if (task.session_id) primarySessionIds.add(task.session_id)
      if (task.session_ids) for (const sid of task.session_ids) primarySessionIds.add(sid)
    }

    // Deduplicate: process each task at most once.
    // Collect primary sessions per task, then decide phase per task.
    const taskSessions = new Map<string, { alive: SessionRecord[]; dead: SessionRecord[] }>()

    // Freshness grace: the reconciler exists for tasks STUCK at IN_PROGRESS,
    // not tasks that just started a turn. A send flips the phase IN_PROGRESS and
    // then cold-resumes the CLI, which for a whale session takes minutes before
    // any liveness signal (manager registration / snapshot) is visible — the
    // 30s tick landing inside that window flipped a 19-second-old IN_PROGRESS
    // back to NEED_ACTION while the CLI was booting (incident ab0006cd,
    // 2026-08-18: "Running but Agent Complete"). Anything written within the
    // grace window is in flight, not stuck; a genuinely stuck task ages past
    // this in one tick cycle.
    const RECONCILE_GRACE_MS = 10 * 60 * 1000
    const graceNow = Date.now()

    const candidates: SessionRecord[] = []
    for (const session of sessions) {
      if (session.archived || !session.taskId) continue
      // Only consider primary sessions — skip subagents/triage
      if (!primarySessionIds.has(session.claudeSessionId)) continue
      const task = taskMap.get(session.taskId)
      if (!task || TERMINAL_PHASES.has(task.phase)) continue
      // The newest of the task's own write, its phase move and its last session
      // activity: a session's phase write (updateTaskRaw) and a send's touch never
      // bump updated_at, so that alone let the tick flip a task sent to 16 s earlier
      // back to NEED_ACTION while its CLI resumed (2026-10-28, twice in one day).
      const updatedMs = Math.max(
        ...[task.updated_at, task.phase_changed_at, task.last_session_update]
          .map((at) => Date.parse(at ?? '')).filter(Number.isFinite),
        Number.NEGATIVE_INFINITY,
      )
      if (Number.isFinite(updatedMs) && graceNow - updatedMs < RECONCILE_GRACE_MS) continue
      candidates.push(session)
    }

    // Each candidate's liveness can wait on its daemon or host (a status round trip of up to 5 s),
    // so they are asked a few at once: one after another, a handful of slow hosts held this
    // phase 9 to 21 s of a tick (2026-11-30, 10 ticks over 5 s). Read-only, so the order of the
    // answers changes nothing; the buckets below are filled in the sessions' own order.
    const probeStarted = Date.now()
    const waitAtProbeStart = currentRemoteWaitMeter()?.waitMs() ?? 0
    const loopCpuAtProbeStart = readLoopCpuUs()
    const slowest = { sessionId: '', step: '', ms: 0 }
    const timed = async <T>(sessionId: string, step: string, run: () => Promise<T>): Promise<T> => {
      const t0 = Date.now()
      try { return await run() } finally {
        const ms = Date.now() - t0
        if (ms > slowest.ms) Object.assign(slowest, { sessionId, step, ms })
      }
    }
    const verdicts = await mapLimit(candidates, LIVENESS_PROBE_CONCURRENCY, async (session) => {
      const sid = session.claudeSessionId
      let processAlive = await timed(sid, 'isAlive', () => cachedIsAlive(session))
      // See-through for a STALE stopped/error flag: isSessionProcessAlive
      // short-circuits on the record's process_status BEFORE consulting the
      // manager registry (that order is load-bearing for the orphan-kill
      // sweep — do not change it there). But during a cold --resume the record
      // still says 'stopped' (enforce mode suppresses the legacy running write
      // until the daemon snapshot lands) while a live manager is already
      // registered and its CLI is booting/streaming. For the reconciler that
      // stale flag must not count as a death (incident ab0006cd, 2026-08-18).
      if (!processAlive) {
        try {
          const { getRegisteredSessionManager } = await import('../providers/session-manager.js')
          const mgr = getRegisteredSessionManager(sid)
          if (mgr && await timed(sid, 'manager', () => mgr.isAlive())) processAlive = true
        } catch { /* registry unavailable — keep the probe's verdict */ }
      }
      // A session Walnut continues by itself (sessions/turn-run.ts: killed by a restart with its resume
      // queued or still being decided, waiting on its endpoint or a usage reset) is work in flight, not
      // a dead end.
      if (!processAlive) {
        const { turnWaitOf, TURN_RETRY_TRAITS } = await import('./sessions/turn-run.js')
        const wait = await timed(sid, 'turnWait', () => turnWaitOf(session, { failed: true }))
        if (wait && TURN_RETRY_TRAITS[wait.reason].keepsPhase) processAlive = true
      }
      return processAlive
    })
    const probeMs = Date.now() - probeStarted
    candidates.forEach((session, i) => {
      let bucket = taskSessions.get(session.taskId!)
      if (!bucket) taskSessions.set(session.taskId!, bucket = { alive: [], dead: [] })
      ;(verdicts[i] ? bucket.alive : bucket.dead).push(session)
    })

    for (const [taskId, { alive, dead }] of taskSessions) {
      const task = taskMap.get(taskId)!

      // Only Rule A: all primary sessions dead + task stuck at IN_PROGRESS → needs attention.
      // isProcessAlive() is a hard OS fact for local sessions — safe to act on.
      //
      // GUARD: if ALL dead sessions are remote and the daemon is currently disconnected
      // (status_reason === 'remote_unreachable'), liveness is UNKNOWN — a tunnel flap
      // causes isAlive→false but the CLI is likely still running on the remote host.
      // Do NOT force WAIT from connectivity loss alone (inc-ab0301cd).
      //
      // NO Rule B (alive → force IN_PROGRESS): if process_status is accurate, Layer 1
      // already set IN_PROGRESS on session:input. If process_status is wrong (e.g. stuck
      // at 'running' when should be 'idle'), propagating it to task phase makes two things
      // wrong. Fix session status accuracy instead.
      let expectedPhase: TaskPhase | null = null
      // The main agent sits In Progress with no live session between turns; only a failed one is drift.
      if (alive.length === 0 && task.phase === 'IN_PROGRESS'
        && !(isMainAgentTask(task) && !dead.some((s) => s.process_status === 'error'))) {
        // All dead sessions are remote + unreachable? → connectivity unknown, skip.
        //
        // TWO signals, either one means "the isAlive probe is connectivity noise,
        // not a death" (inc-1786691991988, 2026-08-14): the status_reason
        // breadcrumb is stamped by the unreachable write path — but under the
        // snapshot gate's enforce mode that whole legacy write is SUPPRESSED
        // when the daemon-authoritative record still says 'running', so the
        // breadcrumb never lands. In that shape the record's process_status IS
        // the daemon's truth: a remote record still marked running while the
        // probe says dead = an SSH flap, and flipping the task to
        // WAIT paints a live session red (seen as a running session whose task showed
        // Await Human Action, WAIT's name at the time).
        const allRemoteUnreachable = dead.length > 0 && dead.every(
          s => s.host && (s.status_reason === 'remote_unreachable' || s.process_status === 'running'),
        )
        // Its own work runs outside and its watch wakes it (watches:"own"): no session needs to live
        // for that, so a quiet In Progress is no drift (2026-11-19: two tasks moved off Waiting onto
        // their own test-results watch were handed back 10 minutes later).
        const { allEndedAtMs, sessionWorkEndedAtMs } = await import('./task-wait-wake.js')
        // Read from the routines as last kept: the store's own read takes its lock and reloads it from
        // disk, and one such read per task held this phase 13 to 23 s while routines ran (2026-12-01).
        const { ownWorkWakes } = await import('./phase.js')
        const ownRuns = !dead.some((s) => s.process_status === 'error')
          && await timed(taskId, 'ownWork', () => ownWorkWakes(taskId, allEndedAtMs(dead.map((s) => sessionWorkEndedAtMs(s))), { kept: true }))
        if (!allRemoteUnreachable && !ownRuns) {
          // All primary sessions dead + stuck at IN_PROGRESS → the work was
          // handed back whether or not a result event survived. NEED_ACTION
          // (was WAIT until that phase's removal 2026-08-18): red+unread, the
          // human decides whether it actually finished.
          expectedPhase = 'NEED_ACTION'
        }
      }

      if (expectedPhase) {
        const representativeSession = alive[0] ?? dead[0]
        log.session.warn('reconciler: fixing phase drift', {
          taskId, actual: task.phase, expected: expectedPhase,
          sessionId: representativeSession?.claudeSessionId,
          aliveSessions: alive.length, deadSessions: dead.length,
        })
        try {
          const { applySessionPhase } = await import('./phase.js')
          await timed(taskId, 'applyPhase', () => applySessionPhase(
            taskId, 'reconciler', 'health-monitor:reconciler',
            { sessionId: representativeSession?.claudeSessionId, newPhase: expectedPhase },
          ))
        } catch (err) {
          log.session.warn('reconciler: phase fix failed', {
            taskId, expected: expectedPhase,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }
    }
    const stretch = tickStretch(probeStarted, waitAtProbeStart)
    const totalMs = stretch.totalMs
    // Slow only from waiting on another machine: the same line at info (that host's own lines report it).
    if (totalMs >= SLOW_TICK_WARN_MS) {
      const { loopCpuMs } = tickLoadFacts(loopCpuAtProbeStart)
      const phasesVerdict = slowTickVerdict({ totalMs, budgetMs: HEALTH_CHECK_BUDGET_MS, remoteWaitMs: stretch.remoteWaitMs, loopCpuMs })
      const slowLog = phasesVerdict.warn ? log.session.warn : log.session.info
      slowLog('health monitor: task phases slow', {
        totalMs, ownMs: phasesVerdict.ownMs, remoteWaitMs: stretch.remoteWaitMs, loopCpuMs, probeMs, decideMs: totalMs - probeMs, probed: candidates.length, tasks: taskSessions.size,
        slowestId: slowest.sessionId, slowestStep: slowest.step, slowestMs: slowest.ms,
      })
    }
  }

  private async outputFileHasResult(filePath: string): Promise<boolean> {
    // Only read last ~8KB — result event is always the final JSONL line.
    // Avoids reading 100MB+ files for long sessions.
    let fh: fsp.FileHandle | undefined
    try {
      fh = await fsp.open(filePath, 'r')
      const stat = await fh.stat()
      const TAIL_BYTES = 8192
      const start = Math.max(0, stat.size - TAIL_BYTES)
      const buf = Buffer.alloc(Math.min(TAIL_BYTES, stat.size))
      await fh.read(buf, 0, buf.length, start)
      const tail = buf.toString('utf-8')
      for (const line of tail.split('\n')) {
        if (!line.trim()) continue
        try {
          const event = JSON.parse(line)
          // A result with is_error:true (e.g. --resume "No conversation found")
          // is NOT a successful completion — treat it as no result.
          if (event.type === 'result') return !event.is_error
        } catch { continue }  // expected: partial JSON lines in tail buffer
      }
    } catch (err) {
      log.session.debug('health monitor: cannot read output file for result check', {
        filePath,
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      try { await fh?.close() } catch { /* ignore close errors */ }
    }
    return false
  }
}
