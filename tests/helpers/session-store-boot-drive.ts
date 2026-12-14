/**
 * A server's start as the session store's boot guards drive it (tests/core/session-store-boot-budget.test.ts,
 * tests/core/session-store-boot-budget-host.test.ts), inside one drive of the loop budget's ledger:
 *  - the real startServer, then the store's first full load (the test asks too, in case no boot step
 *    did; a boot step that asked first is joined);
 *  - the start's later steps, awaited: its heal chain, the leader side of the session channels and
 *    the hand-overs' re-arm that side's start does not wait for (server.ts
 *    _startStepsSettledForTesting), and the host-judged runtimes' seed they arm (its read);
 *  - the health monitor's first tick, the real one (its periodic job's own function, captured from
 *    runPeriodic by the test: `ticks`), which a leader's start schedules 30 s out (`tick`; a host
 *    replica runs none, boot-policy.ts: then none may be scheduled);
 *  - the caller's own steps (`more`).
 * What lands after the drive returned, until the server is stopped, is kept too (`keep`), so a step
 * the start did not await is judged all the same.
 */
import type { TickContext } from '../../src/core/periodic-task.js'
import { longestLoopHold, type LoopDriver, type LoopHold } from './loop-sqlite-verdict.js'

export interface BootRun {
  rows: number
  /** From startServer's return until the first full list answered (ms, for the report: never judged). */
  listWaitMs: number
  /** The store's full loads, and how: read on a worker and applied, read there and found stale, read in place on the loop. */
  fullScans: number
  offThreadLoads: number
  offThreadStale: number
  inPlaceLoads: number
  /** The health monitor's tick that ran (its periodic job's name), or null where the start runs none. */
  tick: string | null
  /**
   * The loop's longest gap between two turns, of every kind (module evaluation, a parse, another
   * store's SQLite, a run of microtasks: what the ledger does not judge), with the step it ran in:
   * importing the server (`importHold`, before the drive) and during the drive (`driveHold`).
   * Reported, never judged here.
   */
  importHold: LoopHold | null
  driveHold: LoopHold | null
  /** The drive's gaps from 50 ms on, by the most CPU first (at most 5). */
  driveHolds: LoopHold[]
}

/** Each periodic job's tick function by name, as runPeriodic got it (the test's vi.mock of periodic-task.ts fills it). */
export type PeriodicTicks = Map<string, (ctx: TickContext) => Promise<void> | void>

export async function sessionStoreBootDrive(driver: Pick<LoopDriver, 'drive' | 'keep'>, family: string, ticks: PeriodicTicks, tick: string | null, more?: () => Promise<void>): Promise<BootRun> {
  // Imported before the drive, its hold measured apart: a module graph's first evaluation is the
  // test worker's, not the start's.
  const imported = await longestLoopHold(async () => ({
    server: await import('../../src/web/server.js'),
    tracker: await import('../../src/core/session-tracker.js'),
    judge: await import('../../src/core/sessions/judge-of.js'),
  }), () => 'import server.js')
  const { startServer, stopServer, _startStepsSettledForTesting } = imported.result.server
  const tracker = imported.result.tracker
  const { _hostJudgedSeedForTesting } = imported.result.judge
  let step = 'startServer'
  try {
    const timed = await longestLoopHold(() => driver.drive(family, async () => {
      await startServer({ port: 0, dev: true })
      step = 'the first full list'
      const listedAt = performance.now()
      const rows = (await tracker.listSessions()).length
      const listWaitMs = Math.round(performance.now() - listedAt)
      step = 'the start\'s later steps'
      await _startStepsSettledForTesting()
      step = 'the host-judged runtimes\' seed'
      // The seed's own read, not the commands' bounded wait for it (judge-of.ts HOST_JUDGED_SEED_WAIT_MS).
      await _hostJudgedSeedForTesting()
      const monitors = [...ticks.keys()].filter((name) => name.startsWith('health-monitor.'))
      if (tick === null) {
        if (monitors.length > 0) throw new Error(`a start that runs no health monitor scheduled ${monitors.join(', ')}`)
      } else {
        const run = ticks.get(tick)
        if (!run) throw new Error(`the start scheduled no ${tick} (periodic jobs: ${[...ticks.keys()].join(', ')})`)
        step = `the ${tick} tick`
        await run({ overBudget: () => false, elapsedMs: () => 0 })
      }
      step = 'the caller\'s steps'
      await more?.()
      const s = tracker._sessionStoreStatsForTesting()
      return { rows, listWaitMs, fullScans: s.fullScans, offThreadLoads: s.offThreadLoads, offThreadStale: s.offThreadStale, inPlaceLoads: s.inPlaceLoads, tick }
    }), () => step)
    return {
      ...timed.result, importHold: imported.longest, driveHold: timed.longest,
      driveHolds: [...timed.holds].sort((a, b) => b.cpuMs - a.cpuMs).slice(0, 5),
    }
  } finally {
    step = 'after the drive'
    const lost = driver.keep(`${family}, after the drive`)
    await stopServer()
    if (lost > 0) throw new Error(`${family}: the loop budget's tally was full and dropped ${lost} call(s) after the drive: the verdict would not see them`)
  }
}
