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
  setTimer?: (fn: () => void, ms: number) => unknown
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
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => {
    const t = setTimeout(fn, ms)
    t.unref?.()
    return t
  })
  const clearTimer = deps.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let running: Promise<number> | null = null
  let again: string | null = null
  let soonTimer: unknown = null
  let soonAt = 0
  let everyTimer: unknown = null
  let stopped = false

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
    if (running) {
      // A sweep asked while one runs: one more after it, for a process the running one already passed.
      again = why
      return running
    }
    running = runOnce(why).finally(() => {
      running = null
      const next = again
      again = null
      if (next && !stopped) void sweep(next)
    })
    return running
  }

  function soon(ms: number, why: string): void {
    if (stopped) return
    const at = Date.now() + ms
    if (soonTimer && soonAt <= at) return
    if (soonTimer) clearTimer(soonTimer)
    soonAt = at
    soonTimer = setTimer(() => { soonTimer = null; void sweep(why) }, ms)
  }

  function arm(): void {
    everyTimer = setTimer(() => {
      everyTimer = null
      if (stopped) return
      void sweep('periodic').finally(() => { if (!stopped) arm() })
    }, STALE_BUILD_SWEEP_EVERY_MS)
  }

  return {
    sweep,
    soon,
    start() { stopped = false; if (!everyTimer) arm() },
    stop() {
      stopped = true
      if (soonTimer) clearTimer(soonTimer)
      if (everyTimer) clearTimer(everyTimer)
      soonTimer = null
      everyTimer = null
    },
  }
}
