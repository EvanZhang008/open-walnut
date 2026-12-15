/**
 * The stale-build sweep: every live Claude Code process whose Walnut MCP server runs an older build than
 * its host runs now gets that server restarted while it sits idle (ClaudeCodeSession.restartStaleWalnutServer).
 *
 * Why: each deploy replaces the program file a host's `walnut mcp-server` runs (the daemon's stable copy,
 * `<daemon dir>/bin/walnut-core`, renamed over). A server started before keeps the old file open, so its
 * blocks stay on disk until the server exits, and a process that sits idle between turns never reaches the
 * turn end that restarts an old server (2026-12-14: on the Mac 6 servers held 5 deleted builds of 0.15 GB
 * each, the oldest from 30 h before; on clouddev 25 held 7). The restart is Claude Code's own
 * `mcp_reconnect`: the session keeps running, only its server starts again, now from the new file.
 *
 * When: shortly after a host's Walnut server connects (a deploy or an update reconnects it, and its new
 * file is in place by then), and every STALE_BUILD_SWEEP_EVERY_MS as the backstop for a process that was
 * busy then. A process already judged against its host's build is not asked again, so a sweep between
 * deploys sends nothing. One sweep at a time, one process after another.
 *
 * The other long-lived processes that run Walnut's program file, and how each moves to a new build, are
 * listed in core/long-lived-program-children.ts.
 */

import { armKept, keepRunning, keptWork } from '../../lib/kept-work.js'

/**
 * A sweep still to come and one running are kept work (src/lib/kept-work.ts): a test's end cancels
 * the one and waits out the other. 2026-12-15: a runner no test destroyed fired its sweep 60 s after
 * a host connected, in a later test's teardown, and opened sessions.sqlite as the folder went.
 */
const sweepWork = keptWork('staleBuildSweep')

/** The backstop period. */
export const STALE_BUILD_SWEEP_EVERY_MS = 10 * 60_000

/** How long after a host's Walnut server connects the sweep runs: its stable copy is written by then. */
export const STALE_BUILD_AFTER_CONNECT_MS = 60_000

export interface StaleBuildTarget {
  /** Restart this process's server when it is behind and the process is idle; true when it was restarted. */
  restartStaleWalnutServer(): Promise<boolean>
}

export interface StaleBuildSweepDeps {
  targets: () => StaleBuildTarget[] | Promise<StaleBuildTarget[]>
  log: (msg: string, data: Record<string, unknown>) => void
  /** `onCancel`: the timer was cancelled by someone else (a test's end): it is gone. */
  setTimer?: (fn: () => void, ms: number, onCancel: () => void) => unknown
  clearTimer?: (t: unknown) => void
}

export interface StaleBuildSweep {
  /** One sweep now (or once the running one ends); resolves with how many servers it restarted. */
  sweep(why: string): Promise<number>
  /** A sweep in `ms`; a sooner one already armed stands. */
  soon(ms: number, why: string): void
  /** The periodic backstop. */
  start(): void
  stop(): void
}

export function createStaleBuildSweep(deps: StaleBuildSweepDeps): StaleBuildSweep {
  // armKept's timer is unref'd, as before: a sweep still to come keeps no process alive.
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number, onCancel: () => void) => armKept(sweepWork, ms, async () => { fn() }, onCancel))
  const clearTimer = deps.clearTimer ?? ((cancel: unknown) => (cancel as () => void)())
  let running: Promise<number> | null = null
  let again: string | null = null
  let soonTimer: unknown = null
  let soonAt = 0
  let everyTimer: unknown = null
  /** The backstop's timer was cancelled from outside (a test's end): armed again on the next ask. */
  let everyLost = false
  let stopped = false

  function rearmLost(): void {
    if (!everyLost || stopped || everyTimer) return
    everyLost = false
    arm()
  }

  async function runOnce(why: string): Promise<number> {
    let restarted = 0
    const targets = await Promise.resolve().then(deps.targets).catch(() => [] as StaleBuildTarget[])
    for (const t of targets) {
      if (stopped) break
      if (await t.restartStaleWalnutServer().catch(() => false)) restarted++
    }
    if (restarted > 0) deps.log('stale-build sweep: servers restarted onto the host build', { why, restarted })
    return restarted
  }

  function sweep(why: string): Promise<number> {
    rearmLost()
    if (running) {
      // A sweep asked while one runs: one more after it, for a process the running one already passed.
      again = why
      return running
    }
    running = keepRunning(sweepWork, runOnce(why).finally(() => {
      running = null
      const next = again
      again = null
      if (next && !stopped) void sweep(next)
    }))
    return running
  }

  function soon(ms: number, why: string): void {
    if (stopped) return
    rearmLost()
    const at = Date.now() + ms
    if (soonTimer && soonAt <= at) return
    if (soonTimer) clearTimer(soonTimer)
    soonAt = at
    const t = setTimer(() => { soonTimer = null; void sweep(why) }, ms, () => { if (soonTimer === t) soonTimer = null })
    soonTimer = t
  }

  function arm(): void {
    const t = setTimer(() => {
      everyTimer = null
      if (stopped) return
      void sweep('periodic').finally(() => { if (!stopped && !everyTimer) arm() })
    }, STALE_BUILD_SWEEP_EVERY_MS, () => { if (everyTimer === t) { everyTimer = null; everyLost = true } })
    everyTimer = t
  }

  return {
    sweep,
    soon,
    start() { stopped = false; everyLost = false; if (!everyTimer) arm() },
    stop() {
      stopped = true
      if (soonTimer) clearTimer(soonTimer)
      if (everyTimer) clearTimer(everyTimer)
      soonTimer = null
      everyTimer = null
      everyLost = false
    },
  }
}
