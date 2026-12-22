/**
 * When this host starved its daemon: a hold of the daemon's event loop of a second or more in which
 * the loop thread waited in the CPU run queue for most of the hold (runnable, not run), or the process
 * read its own pages back from disk. Kept as episodes in the same ledger, joined the same way, as the
 * server keeps its own machine's (core/machine-starved-ledger.ts). A trigger check that failed while
 * its host starved the daemon is the machine's (trigger-check-core.ts checkStrainOf, fault
 * host_starved): no strike, no notice.
 *
 * Why (2026-12-21): a host can be loaded with no sleep or wake to show for it, and a load number is no
 * evidence (clouddev reads about 30% CPU pressure on a normal day).
 *
 * The evidence is the kernel's own count of the time the thread was runnable and not running
 * (/proc/self/schedstat, its run delay): a thread blocked in its own call (a spawnSync, a slow sync
 * write, a wait) is not in the run queue, so the daemon's own blocking never reads as the machine's.
 * The server's verdict without a profile reads context switches instead, and reads such a block as
 * starved (review 2026-12-21: a 1.5 s spawnSync on an idle Mac, where Bun counts no voluntary switch),
 * so it is not used here. Where the kernel keeps no such count (macOS), the probe does not run and the
 * host records no starving. Inside the Walnut server (the Mac's daemon in its process) it does not run
 * either: the server's own monitor records that machine with its fuller verdict, in the same ledger.
 *
 * A tick across a sleep is skipped (the monotonic clock may run on in a sleep, event-loop-monitor.ts).
 * Two small reads a tick. Imports only the leaf ledger: the daemon carries this file.
 */
import fs from 'node:fs'
import { noteMachineStarvedHold, noteOwnHold, starvedEpisodes, type StarvedSpan } from '../core/machine-starved-ledger.js'

/** How often the probe looks. */
export const HOST_STARVED_TICK_MS = 500
/** A tick this late is a hold worth a verdict (the server's: holds of a second or more). */
export const HOST_STARVED_HOLD_MS = 1_000
/** Of a hold, the share spent runnable and not run that makes it the machine's. */
export const HOST_RUN_DELAY_SHARE = 0.5
/** 4 KB pages (Linux, where the probe runs): 256 hard faults is 1 MB read from disk while the loop waited (the server's paging rule). */
export const HOST_PAGING_FAULTS = 256
/** A wall-clock step this much past the monotonic one is a sleep, not a hold (sleep-ledger.ts SLEEP_GAP_MS). */
export const HOST_SLEEP_GAP_MS = 5_000

/** What a tick reads. */
export interface HoldCounters {
  /** The loop thread's CPU time, ns (schedstat field 1). */
  cpuNs: number
  /** Its time runnable and waiting for a CPU, ns (schedstat field 2). */
  runDelayNs: number
  majorFaults: number
}

export type HostHoldCause = 'starved' | 'paging' | 'own'

const SCHEDSTAT = '/proc/self/schedstat'
const NS_PER_MS = 1000 * 1000

/** This process's main thread's counters now, or undefined where the kernel keeps no run delay. */
export function readHoldCounters(read: (path: string) => string = (p) => fs.readFileSync(p, 'utf8'), faults: () => number = () => process.resourceUsage().majorPageFault): HoldCounters | undefined {
  try {
    const [cpu, delay] = read(SCHEDSTAT).trim().split(/\s+/).map(Number)
    const majorFaults = faults()
    if (!Number.isFinite(cpu) || !Number.isFinite(delay) || !Number.isFinite(majorFaults)) return undefined
    // A kernel that keeps no schedstats reads all zeros: no evidence, so no probe.
    if (cpu === 0 && delay === 0) return undefined
    return { cpuNs: cpu!, runDelayNs: delay!, majorFaults }
  } catch {
    return undefined
  }
}

/** Whose a hold of `windowMs` was, from the counters at its two ends. */
export function hostHoldCause(windowMs: number, before: HoldCounters, after: HoldCounters): HostHoldCause {
  if (!(windowMs > 0)) return 'own'
  const delayMs = Math.max(0, after.runDelayNs - before.runDelayNs) / NS_PER_MS
  const cpuMs = Math.max(0, after.cpuNs - before.cpuNs) / NS_PER_MS
  if (delayMs >= HOST_RUN_DELAY_SHARE * windowMs) return 'starved'
  if (after.majorFaults - before.majorFaults >= HOST_PAGING_FAULTS && cpuMs < 0.3 * windowMs) return 'paging'
  return 'own'
}

export interface HostStarvedProbeDeps {
  read?: () => HoldCounters | undefined
  /** Monotonic ms. */
  mono?: () => number
  now?: () => number
  setInterval?: (fn: () => void, ms: number) => unknown
  clearInterval?: (h: unknown) => void
  /** Each judged hold, for the daemon's log. */
  onHold?: (hold: { start: number; end: number; cause: HostHoldCause; windowMs: number }) => void
}

export interface HostStarvedProbe {
  stop: () => void
  /** Look now: a failed run reads the record only after its own end was looked at. A look that finds no
   *  hold keeps the interval's baseline, so the next tick's lateness is measured from its own due time. */
  tick: () => void
}

/** Start the probe (one unref'd interval), or null where the kernel keeps no run delay. */
export function startHostStarvedProbe(deps: HostStarvedProbeDeps = {}): HostStarvedProbe | null {
  const read = deps.read ?? (() => readHoldCounters())
  const mono = deps.mono ?? (() => performance.now())
  const now = deps.now ?? (() => Date.now())
  let last = read()
  if (!last) return null
  let lastMono = mono()
  let lastWall = now()
  const look = (forced: boolean): void => {
    const m = mono()
    const wall = now()
    const c = read()
    const windowMs = m - lastMono
    const lateByMs = windowMs - HOST_STARVED_TICK_MS
    const slept = (wall - lastWall) - windowMs > HOST_SLEEP_GAP_MS
    if (!slept && lateByMs >= HOST_STARVED_HOLD_MS && last && c) {
      const cause = hostHoldCause(windowMs, last, c)
      if (cause === 'own') noteOwnHold(wall, wall)
      else noteMachineStarvedHold(wall - lateByMs, wall, wall)
      deps.onHold?.({ start: wall - lateByMs, end: wall, cause, windowMs: Math.round(windowMs) })
    } else if (forced) {
      return
    }
    lastMono = m
    lastWall = wall
    if (c) last = c
  }
  const set = deps.setInterval ?? ((fn: () => void, ms: number) => setInterval(fn, ms))
  const handle = set(() => look(false), HOST_STARVED_TICK_MS) as { unref?: () => void }
  handle?.unref?.()
  const clear = deps.clearInterval ?? ((h: unknown) => clearInterval(h as ReturnType<typeof setInterval>))
  return { stop: () => clear(handle), tick: () => look(true) }
}

/**
 * Set by the test setup only (tests/setup/sleep-ledger-date-clock.ts), as for the server's own record
 * (core/cron/server-machine-record.ts): a test machine's starving says nothing of the check a test runs.
 */
const NO_STARVED_KEY = Symbol.for('open-walnut.test.noMachineStarvedForChecks')

/** This host's starved episodes that overlap [fromMs, toMs], whole (a notice names when each began and ended). */
export function hostStarvedWithin(fromMs: number, toMs: number, episodes: () => readonly StarvedSpan[] = starvedEpisodes): StarvedSpan[] {
  if ((globalThis as { [k: symbol]: unknown })[NO_STARVED_KEY] === true && episodes === starvedEpisodes) return []
  return episodes().filter((e) => e.end >= fromMs && e.start <= toMs)
}
