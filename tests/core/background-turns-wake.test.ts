/**
 * After a wake, the background jobs that were due while the machine slept take turns, and the
 * user's first requests are answered first (src/core/background-turns.ts).
 *
 * 2026-12-12, the Mac woke after two hours asleep: every timer whose deadline passed during the
 * sleep fired at the wake, so six periodic jobs opened their sections in the first 4 s (two of them
 * on 15 and 30 minute cadences), and the loop was held about 34 s in the next three minutes while the
 * app the user had just opened waited 34 s on its first answers.
 *
 * The wake is simulated as the Mac has it: the wall clock jumps two hours while the monotonic clock
 * does not, and every due timer fires FIRST (each clock's tick runs, as a timer callback); the
 * event-loop probe that notices the sleep looks only after them. On the code before the turns,
 * every job starts at the wake, all together, and the first request waits behind all of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPeriodic, type PeriodicHandle } from '../../src/core/periodic-task.js'
import {
  __resetBackgroundTurnsForTest, __setWakeTimingForTest, backgroundTurn, noteAppRequest, TURN_CAP_MS, TURN_GAP_MS, TURN_LAST, TURN_ORDER,
  WAKE_QUIET_MS, WAKE_WINDOW_MAX_MS, wakeWindowOpen, withBackgroundTurn,
} from '../../src/core/background-turns.js'
import { __resetSleepLedgerForTest, noteSleepSinceLastLook } from '../../src/lib/sleep-ledger.js'
import { log } from '../../src/logging/index.js'

const TWO_HOURS = 2 * 60 * 60_000
/** The clocks the server runs through runPeriodic, with their real cadences. */
const PERIODIC: Array<[string, number]> = [
  ['health-monitor.check', 30_000], ['change-watch', 30_000], ['pr-watch', 30_000], ['budget-letters', 30_000],
  ['pin-retirement', 24 * 60 * 60_000], ['usage-collect', 30 * 60_000], ['workspace-merge-recheck', 15 * 60_000],
]
/** The jobs that ask for a turn themselves (a re-arming timer, a debounce, a reconnect pass). */
const ASKING = ['git-tick', 'wait-until', 'history-ready', 'title-reconciler', 'host-learning']

interface Run { name: string; start: number; end: number | null }

describe('background jobs after a wake (fake clocks, the real timings)', () => {
  let slept = 0
  let handles: PeriodicHandle[] = []
  let runs: Run[] = []
  let wake = 0
  let info: ReturnType<typeof vi.spyOn>

  /** One job's run: `ms` of work (awaited), recorded on the wall clock. */
  const job = (name: string, ms: () => number) => async () => {
    const run: Run = { name, start: Date.now(), end: null }
    runs.push(run)
    await new Promise((r) => setTimeout(r, ms()))
    run.end = Date.now()
  }

  beforeEach(() => {
    vi.useFakeTimers()
    slept = 0
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() - slept })
    __resetBackgroundTurnsForTest(true)
    handles = []
    runs = []
    info = vi.spyOn(log.web, 'info')
  })
  afterEach(() => {
    for (const h of handles) h.stop()
    __resetBackgroundTurnsForTest()
    __resetSleepLedgerForTest(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const startClocks = (workMs: (name: string) => number = () => 3_000) => {
    for (const [name, every] of PERIODIC) handles.push(runPeriodic(name, every, 60_000, job(name, () => workMs(name))))
  }

  /** The machine sleeps two hours; at the wake every due timer fires, and only then does the probe look. */
  const sleepAndWake = (workMs: (name: string) => number = () => 3_000) => {
    slept += TWO_HOURS
    vi.setSystemTime(Date.now() + TWO_HOURS)
    wake = Date.now()
    for (const h of handles) h.kick()
    for (const name of ASKING) void withBackgroundTurn(name, job(name, () => workMs(name)))
    noteSleepSinceLastLook()
  }

  const at = (r: Run) => r.start - wake
  const stepTo = async (msAfterWake: number) => {
    while (Date.now() < wake + msAfterWake) await vi.advanceTimersByTimeAsync(250)
  }

  it('outside a wake a job starts at once: a release synchronously, the tick in the same call', () => {
    const turn = backgroundTurn('health-monitor.check')
    expect(typeof turn).toBe('function')
    const fn = vi.fn(async () => {})
    handles.push(runPeriodic('health-monitor.check', 30_000, 60_000, fn))
    handles[0]!.kick()
    expect(fn).toHaveBeenCalledTimes(1)
    expect(wakeWindowOpen()).toBe(false)
  })

  it('nothing starts in the quiet period, then one job at a time in the fixed order, and the window closes with one line', async () => {
    startClocks()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(runs).toEqual([])
    sleepAndWake()
    // The due timers fired before the probe looked, and still nothing ran.
    expect(runs).toEqual([])
    expect(wakeWindowOpen()).toBe(true)
    await stepTo(WAKE_WINDOW_MAX_MS + 10_000)

    expect(runs.length).toBeGreaterThanOrEqual(PERIODIC.length + ASKING.length)
    expect(Math.min(...runs.map(at))).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
    // No two background jobs run at once in the first minute (none at all in its first 20 s).
    const early = runs.filter((r) => at(r) < 60_000).sort((a, b) => a.start - b.start)
    expect(early.length).toBeGreaterThan(5)
    for (let i = 1; i < early.length; i++) expect(early[i]!.start).toBeGreaterThanOrEqual(early[i - 1]!.end! + TURN_GAP_MS)
    // Each job's first turn, in the order: health first, the git tick, wait_until, ..., usage and recheck last.
    const firsts: string[] = []
    for (const r of [...runs].sort((a, b) => a.start - b.start)) if (!firsts.includes(r.name)) firsts.push(r.name)
    const order = [...TURN_ORDER, ...TURN_LAST] as string[]
    expect(firsts).toEqual(order.filter((n) => firsts.includes(n)))
    expect(firsts.slice(0, 3)).toEqual(['health-monitor.check', 'git-tick', 'wait-until'])
    expect(firsts.slice(-2)).toEqual(['usage-collect', 'workspace-merge-recheck'])
    // One line for the wake, naming every job with its wait and run time.
    const lines = info.mock.calls.filter((c) => c[0] === 'after a wake: background jobs took their turns')
    expect(lines).toHaveLength(1)
    const meta = lines[0]![1] as { turns: string[]; closedBy: string; openedAfterMs: number }
    expect(meta.closedBy).toBe('every held job had its turn')
    expect(meta.openedAfterMs).toBe(0)
    for (const name of [...PERIODIC.map(([n]) => n), ...ASKING]) expect(meta.turns.some((t) => t.startsWith(`${name} wait=`) && /run=\d+ms/.test(t))).toBe(true)
    // Closed: the normal path again.
    expect(wakeWindowOpen()).toBe(false)
    expect(typeof backgroundTurn('change-watch')).toBe('function')
  })

  it('a turn waits for the app to go quiet, but never more than 10 s', async () => {
    startClocks()
    sleepAndWake()
    // The app opens 15 s after the wake and sends a request every 300 ms for 25 s.
    await stepTo(15_000)
    while (Date.now() < wake + 40_000) { noteAppRequest(); await vi.advanceTimersByTimeAsync(300) }
    await stepTo(60_000)
    const first = [...runs].sort((a, b) => a.start - b.start)
    // Ready at 20 s, the app busy: the first grant gives up waiting at 30 s, the next at 2 s + 10 s after it ended.
    expect(at(first[0]!)).toBeGreaterThanOrEqual(30_000)
    expect(at(first[0]!)).toBeLessThan(30_500)
    expect(at(first[1]!)).toBeGreaterThanOrEqual(first[0]!.end! - wake + TURN_GAP_MS)
    // Once the app went quiet (40 s), a turn waits only the idle second.
    const afterQuiet = first.filter((r) => at(r) > 41_500)
    expect(afterQuiet.length).toBeGreaterThan(0)
    for (let i = 1; i < first.length; i++) expect(first[i]!.start).toBeGreaterThanOrEqual(first[i - 1]!.end!)
  })

  it('a turn held past its cap lets the next go; the window closes 3 minutes after the wake at the latest', async () => {
    // Every job holds its turn 40 s, past the 30 s cap: 12 jobs cannot all have a turn in 3 minutes.
    startClocks(() => 40_000)
    sleepAndWake(() => 40_000)
    await stepTo(WAKE_WINDOW_MAX_MS + 1_000)
    const sorted = [...runs].sort((a, b) => a.start - b.start)
    expect(at(sorted[0]!)).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
    expect(sorted[1]!.start - sorted[0]!.start).toBe(TURN_CAP_MS + TURN_GAP_MS)
    // At the cap, every job still waiting starts at once: each job's first run began by then.
    const atCap = sorted.filter((r) => at(r) === WAKE_WINDOW_MAX_MS)
    expect(atCap.length).toBeGreaterThan(0)
    for (const name of [...PERIODIC.map(([n]) => n), ...ASKING]) {
      expect(Math.min(...runs.filter((r) => r.name === name).map(at)), name).toBeLessThanOrEqual(WAKE_WINDOW_MAX_MS)
    }
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    expect((line![1] as { closedBy: string }).closedBy).toBe('the window cap')
    expect(wakeWindowOpen()).toBe(false)
  })

  it('a wake this process did not see (read back from the ledger at boot) opens no window, and neither does a start or a process with no server', () => {
    // A fresh process: whatever the ledger says about earlier sleeps, nothing waits.
    __resetBackgroundTurnsForTest(true)
    expect(typeof backgroundTurn('usage-collect')).toBe('function')
    expect(wakeWindowOpen()).toBe(false)
    // A process whose server did not turn windows on (a vitest server, a CLI): a wake holds nothing.
    __resetBackgroundTurnsForTest(false)
    slept += TWO_HOURS
    vi.setSystemTime(Date.now() + TWO_HOURS)
    expect(typeof backgroundTurn('usage-collect')).toBe('function')
    expect(wakeWindowOpen()).toBe(false)
  })
})

describe('the first requests after a wake are answered first (real loop time, the same rules on a shorter clock)', () => {
  let jump = 0
  const handles: PeriodicHandle[] = []

  beforeEach(() => {
    jump = 0
    __resetSleepLedgerForTest({ now: () => Date.now() + jump, monoNow: () => performance.now() })
    __resetBackgroundTurnsForTest(true)
    __setWakeTimingForTest({ quietMs: 600, gapMs: 30, capMs: 2_000, windowMaxMs: 20_000, appIdleMs: 50, appWaitMaxMs: 300 })
  })
  afterEach(() => {
    for (const h of handles.splice(0)) h.stop()
    __resetBackgroundTurnsForTest()
    __resetSleepLedgerForTest(null)
  })

  /** Hold the loop thread for `ms` (a synchronous read of a big store). */
  const hold = (ms: number) => { const until = performance.now() + ms; while (performance.now() < until) { /* busy */ } }

  it('a request issued at the wake waits for no background job, and no job holds it while the jobs take turns', async () => {
    const open: string[] = []
    let overlap = 0
    for (const [name] of PERIODIC) {
      handles.push(runPeriodic(name, 60 * 60_000, 60_000, async () => {
        if (open.length) overlap++
        open.push(name)
        try {
          hold(120)
          await new Promise((r) => setTimeout(r, 20))
          hold(120)
        } finally { open.splice(open.indexOf(name), 1) }
      }))
    }
    // A request every 20 ms: how late the loop ran it after it was due (a probe of the loop, as
    // GET /api/v1/health every 250 ms is in the real-size measurement).
    const latencies: Array<{ dueAfterWakeMs: number; ms: number }> = []
    let wakeAt = Infinity
    let sending = true
    const send = () => {
      if (!sending) return
      const due = performance.now() + 20
      setTimeout(() => {
        latencies.push({ dueAfterWakeMs: due - wakeAt, ms: Math.max(0, performance.now() - due) })
        send()
      }, 20)
    }
    send()
    await new Promise((r) => setTimeout(r, 100))
    // The wake: two hours on the wall clock, none on the monotonic one; the due timers fire (each its
    // own callback, as a timer phase runs them), the probe looks after them.
    jump += TWO_HOURS
    wakeAt = performance.now()
    for (const h of handles) setTimeout(() => h.kick(), 0)
    setTimeout(() => noteSleepSinceLastLook(), 0)
    await new Promise((r) => setTimeout(r, 2_500))
    sending = false

    const first = latencies.find((l) => l.dueAfterWakeMs >= 0)!
    // On the code before the turns: every job's first hold ran before this answer (about 7 x 120 ms).
    expect(first.ms).toBeLessThan(80)
    // In the quiet period, no request waited on a job at all.
    const inQuiet = latencies.filter((l) => l.dueAfterWakeMs >= 0 && l.dueAfterWakeMs < 500)
    expect(inQuiet.length).toBeGreaterThan(5)
    expect(Math.max(...inQuiet.map((l) => l.ms))).toBeLessThan(80)
    // After it, one job's hold at a time: never two holds back to back.
    expect(Math.max(...latencies.map((l) => l.ms))).toBeLessThan(200)
    expect(overlap).toBe(0)
    // Every job had its turn.
    expect(latencies.filter((l) => l.ms >= 60).length).toBeGreaterThanOrEqual(PERIODIC.length)
  })
})
