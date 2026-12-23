/**
 * runPeriodic — the mandatory shape for periodic background work (I2).
 *
 * Every recurring maintenance task in the server process gets, by construction:
 *   1. Reentrancy lock — a tick never starts while the previous one is still
 *      running (the health-monitor starvation incident had 6+ concurrent ticks
 *      stacked by a bare setInterval; one slow tick then snowballs forever).
 *   2. Per-tick budget — the fn receives a budget checker; cooperative tasks
 *      abandon remaining phases once exceeded. Exceeding it also logs a warn
 *      so the event-loop monitor's attribution has a paper trail.
 *   3. markCriticalSection — stalls detected while the tick runs are
 *      attributed to the task by name instead of guessed.
 *   4. ±10% jitter — ticks from multiple periodic tasks don't phase-lock.
 *   5. Awake time — how long a tick has run (its budget, a skipped tick's
 *      "still running") counts the time this machine was awake, never the time it
 *      slept (lib/awake-deadline.ts). 2026-12-11, the health.errors{category=api}
 *      alarm: a usage-collect tick read as stuck for 1,997 s, of which about
 *      1,924 s were the Mac asleep between dark wakes. Pinned by
 *      tests/core/periodic-running-time-awake.test.ts.
 *   6. A wake's turn: after a wake every due tick of every task fires at once;
 *      each tick asks backgroundTurn(name) first (background-turns.ts), which
 *      answers at once, synchronously, outside a wake window and hands out one
 *      turn at a time inside one. A tick waiting for its turn holds the
 *      reentrancy lock; a timer that fires meanwhile is re-armed silently.
 *
 * Interval can be adjusted at runtime via the returned handle (adaptive
 * slow-down when there is nothing to do).
 */

import { log } from '../logging/index.js'
import { markCriticalSection } from './event-loop-monitor.js'
import { armAwake, awakeSinceMs, type AwakeMark } from '../lib/awake-deadline.js'
import { sleepLedgerNow } from '../lib/sleep-ledger.js'
import { meteredWork } from './observability/work-memory.js'
import { backgroundTurn, type ReleaseTurn } from './background-turns.js'

/** Past this much awake time a tick still running is an error. */
const STUCK_AWAKE_MS = 5 * 60_000
/**
 * Past this much wall time it is one as well, however little of it was awake: a laptop that
 * mostly sleeps must still hear of a tick that never ends.
 */
export const STUCK_WALL_CEILING_MS = 6 * 60 * 60_000

export interface PeriodicHandle {
  stop(): void
  /** Change the base interval for subsequent scheduling (takes effect next tick). */
  setIntervalMs(ms: number): void
  /** Run one tick immediately (respects the reentrancy lock). */
  kick(): void
}

export interface TickContext {
  /** True once the tick has consumed its budget — abandon remaining phases. */
  overBudget(): boolean
  /** ms this machine was awake since the tick started (sleep is not counted). */
  elapsedMs(): number
}

/**
 * The wall time past which a tick of this budget is worth a warning: a quarter of
 * the budget. A tick's wall time is mostly AWAITED I/O (daemon RPCs over a tunnel),
 * which leaves the event loop free, so a fixed small number (the health monitor
 * used 500 ms) warned on every tick of a normal day: about 2,000 warn lines a day
 * with the tick's own CPU near a tenth of its wall time (2026-11-13). Real loop
 * blocking is caught by the event-loop monitor (CPU per open section) and a tick
 * that runs out of time by the budget warn below. Every slow-tick warning of
 * periodic work uses this threshold (tests/core/periodic-slow-tick-ratchet.test.ts).
 */
export function slowTickWarnMs(budgetMs: number): number {
  return Math.round(budgetMs / 4)
}

/**
 * Whether a slow tick warns: its OWN time (wall time minus the time it waited on another
 * machine's Walnut server, remote-wait.ts) against slowTickWarnMs. A tick slow only
 * because a loaded remote host answers slowly is that host's condition, which its own
 * probe-timeout and stall lines report; warning for it again counted one host's load
 * as 31 slow ticks an hour (2026-12-10). Every slow-tick warning of periodic work is
 * gated by this verdict (tests/core/periodic-slow-tick-ratchet.test.ts).
 */
export function slowTickVerdict(opts: {
  totalMs: number
  budgetMs: number
  /** Time the tick waited on other machines and on nothing of its own (RemoteWaitMeter.waitMs); 0 when not metered. */
  remoteWaitMs?: number
  /** The loop thread's CPU over the tick: a busy loop is the tick's own time, whatever it waited on. */
  loopCpuMs?: number
  /** A lowest warn line, for a short interval. */
  floorMs?: number
}): { warn: boolean; ownMs: number } {
  const ownMs = Math.max(opts.loopCpuMs ?? 0, opts.totalMs - Math.min(opts.totalMs, Math.max(0, opts.remoteWaitMs ?? 0)))
  return { warn: ownMs >= Math.max(opts.floorMs ?? 0, slowTickWarnMs(opts.budgetMs)), ownMs }
}

export function runPeriodic(
  name: string,
  intervalMs: number,
  budgetMs: number,
  fn: (ctx: TickContext) => Promise<void>,
): PeriodicHandle {
  let baseInterval = intervalMs
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let running = false
  let runningMark: AwakeMark | null = null
  let waitingTurn = false

  const tick = async (): Promise<void> => {
    if (stopped) return
    // Waiting for its turn after a wake: not stuck, and not to be run twice.
    if (waitingTurn) { schedule(); return }
    if (running) {
      // Awake time only: a tick the machine slept through is not stuck (see 5. above).
      const stuckForMs = runningMark ? awakeSinceMs(runningMark) : 0
      const wallMs = runningMark ? sleepLedgerNow() - runningMark.wall : 0
      const logFn = stuckForMs > STUCK_AWAKE_MS || wallMs > STUCK_WALL_CEILING_MS ? log.web.error : log.web.warn
      logFn(`periodic ${name}: tick skipped — previous still running`, { stuckForMs, wallMs })
      schedule()
      return
    }
    running = true
    const turn = backgroundTurn(name)
    let release: ReleaseTurn
    if (typeof turn === 'function') {
      release = turn
    } else {
      waitingTurn = true
      let granted: ReleaseTurn | null
      try { granted = await turn } finally { waitingTurn = false }
      // null: the server stopped while it waited, and the tick does not run.
      if (stopped || !granted) { granted?.(); running = false; return }
      release = granted
    }
    const mark = armAwake()
    runningMark = mark
    let warned = false
    const ctx: TickContext = {
      elapsedMs: () => awakeSinceMs(mark),
      overBudget: () => {
        const elapsedMs = awakeSinceMs(mark)
        const over = elapsedMs > budgetMs
        if (over && !warned) {
          warned = true
          log.web.warn(`periodic ${name}: tick budget exceeded — abandoning remaining phases`, {
            budgetMs, elapsedMs,
          })
        }
        return over
      },
    }
    const endSection = markCriticalSection(name)
    try {
      await meteredWork(`pass ${name}`, async () => { await fn(ctx) })
    } catch (err) {
      log.web.warn(`periodic ${name}: tick failed`, {
        error: err instanceof Error ? err.message : String(err),
      })
    } finally {
      endSection()
      release()
      running = false
      runningMark = null
      schedule()
    }
  }

  const schedule = (): void => {
    // Cancel whatever is already armed BEFORE arming again. schedule() has three
    // callers (construction, every tick's finally, the skipped-tick branch) and
    // kick() runs a tick out of band, so an out-of-band tick used to re-arm on
    // top of the still-pending construction timer: two live timers, i.e. the task
    // firing twice per interval forever, plus one more for every extra kick().
    // Clearing here also keeps stop() correct — `timer` is always the only handle
    // in flight, so cancelling it cancels everything.
    if (timer) { clearTimeout(timer); timer = null }
    if (stopped) return
    const jitter = baseInterval * 0.1 * (Math.random() * 2 - 1)
    timer = setTimeout(() => { void tick() }, Math.max(250, baseInterval + jitter))
    if (timer && typeof timer === 'object' && 'unref' in timer) timer.unref()
  }

  schedule()

  return {
    stop() {
      stopped = true
      if (timer) { clearTimeout(timer); timer = null }
    },
    setIntervalMs(ms: number) { baseInterval = ms },
    kick() { void tick() },
  }
}
