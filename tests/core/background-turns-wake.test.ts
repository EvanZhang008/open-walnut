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
 * The window's own timers are not fired at a fake wake (vi.setSystemTime moves them with the
 * clock); the clocks' ticks and asks are, and each of them looks for the new wake first.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPeriodic, type PeriodicHandle } from '../../src/core/periodic-task.js'
import {
  __resetBackgroundTurnsForTest, __setWakeTimingForTest, backgroundTurn, disableWakeTurns, enableWakeTurns, noteAppRequest, TURN_CAP_MS,
  TURN_GAP_MS, TURN_LAST, TURN_ORDER, WAKE_QUIET_MS, WAKE_TURNS_ENV, WAKE_WINDOW_MAX_MS, wakeWindowOpen, withBackgroundTurn,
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

/** One run; `held` when it started inside a wake window (after the window closed, jobs run as they always do). */
interface Run { name: string; start: number; end: number | null; held: boolean }

/** Until `count()` reaches `n`: waits on the work, fails after 20 s. */
async function untilCount(count: () => number, n: number): Promise<void> {
  const deadline = performance.now() + 20_000
  while (count() < n) {
    if (performance.now() > deadline) throw new Error(`${count()} of ${n} after 20 s`)
    await new Promise((r) => setTimeout(r, 10))
  }
}

describe('background jobs after a wake (fake clocks, the real timings)', () => {
  let slept = 0
  let handles: PeriodicHandle[] = []
  let runs: Run[] = []
  let wake = 0
  let info: ReturnType<typeof vi.spyOn>

  /** One job's run: `ms` of work (awaited), recorded on the wall clock. */
  const job = (name: string, ms: () => number) => async () => {
    const run: Run = { name, start: Date.now(), end: null, held: wakeWindowOpen() }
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
    vi.unstubAllEnvs()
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
    const meta = lines[0]![1] as { turns: string[]; closedBy: string; wokeAt: string; wakes: number }
    expect(meta.closedBy).toBe('every held job had its turn')
    expect(meta).toMatchObject({ wokeAt: new Date(wake).toISOString(), wakes: 1 })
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
    // Each request is answered at once (its end called): an open one would hold the grant as in flight.
    while (Date.now() < wake + 40_000) { noteAppRequest()(); await vi.advanceTimersByTimeAsync(300) }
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

  it('a turn held past its cap lets the next go; 3 minutes after the wake the rest start one gap apart, never together', async () => {
    // Every job holds its turn 40 s, past the 30 s cap: 12 jobs cannot all have a turn in 3 minutes.
    startClocks(() => 40_000)
    sleepAndWake(() => 40_000)
    // The last one started past the cap runs its 40 s before the window's line is written.
    await stepTo(WAKE_WINDOW_MAX_MS + 120_000)
    const sorted = [...runs].sort((a, b) => a.start - b.start)
    expect(at(sorted[0]!)).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
    expect(sorted[1]!.start - sorted[0]!.start).toBe(TURN_CAP_MS + TURN_GAP_MS)
    // The jobs that had no turn by the cap start right after it, one gap apart (none at once), first in line.
    const held = sorted.filter((r) => r.held)
    const names = [...PERIODIC.map(([n]) => n), ...ASKING]
    const notYet = names.filter((n) => Math.min(...runs.filter((r) => r.name === n).map(at)) >= WAKE_WINDOW_MAX_MS)
    expect(notYet.length).toBeGreaterThan(3)
    const pastCap = held.filter((r) => at(r) >= WAKE_WINDOW_MAX_MS).slice(0, notYet.length)
    expect(pastCap.map((r) => r.name).sort()).toEqual([...notYet].sort())
    expect(at(pastCap[0]!)).toBeLessThan(WAKE_WINDOW_MAX_MS + TURN_GAP_MS)
    for (let i = 1; i < pastCap.length; i++) expect(pastCap[i]!.start - pastCap[i - 1]!.start).toBe(TURN_GAP_MS)
    for (let i = 1; i < held.length; i++) expect(held[i]!.start - held[i - 1]!.start).toBeGreaterThanOrEqual(TURN_GAP_MS)
    for (const name of names) expect(runs.some((r) => r.name === name), name).toBe(true)
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    expect((line![1] as { closedBy: string }).closedBy).toBe('the window cap (the rest started one gap apart)')
    expect(wakeWindowOpen()).toBe(false)
  })

  /** The machine sleeps `ms`; at the wake its due timers fire (the clocks' ticks, then `ask`), and only then does the probe look. */
  const sleepFor = (ms: number, ask?: () => void) => {
    slept += ms
    vi.setSystemTime(Date.now() + ms)
    wake = Date.now()
    for (const h of handles) h.kick()
    ask?.()
    noteSleepSinceLastLook()
  }
  /** No two held runs at once from `from` on, and none starts within the gap of the one before. */
  const oneAtATime = (from: number) => {
    const sorted = runs.filter((r) => r.held && r.start >= from).sort((a, b) => a.start - b.start)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start, sorted[i]!.name).toBeGreaterThanOrEqual(sorted[i - 1]!.end! + TURN_GAP_MS)
    return sorted
  }

  it('a sleep after a dark wake keeps the queue: the quiet and the cap count from the latest wake, and its line says so', async () => {
    startClocks()
    sleepAndWake()
    // A dark wake of 10 s (nothing runs in it), then an hour asleep, then one job asks.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(runs).toEqual([])
    sleepFor(60 * 60_000, () => void withBackgroundTurn('history-ready:host-a', job('history-ready:host-a', () => 3_000)))
    const last = wake
    await stepTo(WAKE_QUIET_MS - 250)
    // On a window whose cap counted from the first wake, every held job started here at once.
    expect(runs).toEqual([])
    await stepTo(WAKE_WINDOW_MAX_MS - 5_000)
    expect(Math.min(...runs.map((r) => r.start - last))).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
    // Every job's first turn was held (the new ask's too), one at a time.
    expect(oneAtATime(last).length).toBeGreaterThan(PERIODIC.length + ASKING.length)
    await stepTo(WAKE_WINDOW_MAX_MS + 60_000)
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    const meta = line![1] as { wokeAt: string; wakes: number; turns: string[] }
    expect(meta).toMatchObject({ wokeAt: new Date(last).toISOString(), wakes: 2 })
    // Each job's wait counts from the latest wake, and its run time is the real one.
    for (const t of meta.turns) {
      const [, wait, run] = /wait=(\d+)ms run=(\d+)ms/.exec(t)!
      // A job asking again waited from its own ask.
      if (!t.includes('(again)')) expect(Number(wait), t).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
      expect(Number(wait), t).toBeLessThan(WAKE_WINDOW_MAX_MS)
      expect(Number(run), t).toBe(3_000)
    }
  })

  it('a chain of short dark wakes under 3 minutes apart, then a real wake: nothing starts until 20 s into the real one', async () => {
    startClocks()
    sleepAndWake()
    // Five dark wakes of 5 s, each after a minute asleep: over 5 minutes from the first wake.
    for (let i = 0; i < 5; i++) {
      await vi.advanceTimersByTimeAsync(5_000)
      sleepFor(60_000)
    }
    expect(runs).toEqual([])
    const last = wake
    await stepTo(WAKE_QUIET_MS - 250)
    expect(runs).toEqual([])
    await stepTo(WAKE_WINDOW_MAX_MS - 5_000)
    expect(Math.min(...runs.map((r) => r.start - last))).toBeGreaterThanOrEqual(WAKE_QUIET_MS)
    expect(oneAtATime(last).length).toBeGreaterThanOrEqual(PERIODIC.length + ASKING.length)
    await stepTo(WAKE_WINDOW_MAX_MS + 60_000)
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    expect(line![1]).toMatchObject({ wokeAt: new Date(last).toISOString(), wakes: 6 })
  })

  it('with the app asking every 500 ms for the whole window, every held job has its first turn before any second, and no two start within the gap', async () => {
    startClocks()
    sleepAndWake()
    while (Date.now() < wake + WAKE_WINDOW_MAX_MS + 60_000) { noteAppRequest()(); await vi.advanceTimersByTimeAsync(500) }
    const sorted = runs.filter((r) => r.held).sort((a, b) => a.start - b.start)
    const names = [...PERIODIC.map(([n]) => n), ...ASKING]
    const firstOf = (n: string) => Math.min(...runs.filter((r) => r.name === n).map((r) => r.start))
    const lastFirst = Math.max(...names.map(firstOf))
    for (const n of names) expect(runs.find((r) => r.name === n && r.start === firstOf(n))!.held, `${n}: its first turn was held`).toBe(true)
    const seconds = sorted.filter((r) => r.start !== firstOf(r.name))
    expect(seconds.length).toBeGreaterThan(0)
    for (const r of seconds) expect(r.start, `${r.name} again before every first turn`).toBeGreaterThan(lastFirst)
    // The cap came while jobs still waited (a turn waits 10 s for the app): past it too, one gap apart at least.
    expect(sorted.some((r) => at(r) >= WAKE_WINDOW_MAX_MS)).toBe(true)
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start - sorted[i - 1]!.start, sorted[i]!.name).toBeGreaterThanOrEqual(TURN_GAP_MS)
  })

  it('the same job asking again while it waits shares the ask: one turn, held until both callers released it', async () => {
    sleepAndWake()
    const a = backgroundTurn('pin-retirement')
    const b = backgroundTurn('pin-retirement')
    expect(a).toBeInstanceOf(Promise)
    expect(b).toBeInstanceOf(Promise)
    const granted: string[] = []
    void (a as Promise<() => void>).then((r) => { granted.push('a'); setTimeout(r, 1_000) })
    void (b as Promise<() => void>).then((r) => { granted.push('b'); setTimeout(r, 4_000) })
    await stepTo(WAKE_WINDOW_MAX_MS + 60_000)
    expect(granted).toEqual(['a', 'b'])
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    const rows = (line![1] as { turns: string[] }).turns.filter((t) => t.startsWith('pin-retirement'))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatch(/run=4000ms/)
  })

  it(`${WAKE_TURNS_ENV}=0 turns the windows off: every job starts at once, and each wake says so in one line`, async () => {
    __resetBackgroundTurnsForTest(false)
    vi.stubEnv(WAKE_TURNS_ENV, '0')
    enableWakeTurns()
    startClocks()
    for (let i = 0; i < 2; i++) {
      sleepFor(TWO_HOURS)
      expect(runs.length).toBe(PERIODIC.length * (i + 1))
      expect(typeof backgroundTurn('git-tick')).toBe('function')
      expect(typeof backgroundTurn('wait-until')).toBe('function')
      expect(wakeWindowOpen()).toBe(false)
      await vi.advanceTimersByTimeAsync(5_000)
    }
    const off = info.mock.calls.filter((c) => c[0] === 'after a wake: background turns are off, every due job starts at once')
    expect(off).toHaveLength(2)
    expect(off[1]![1]).toEqual({ wokeAt: new Date(wake).toISOString(), env: `${WAKE_TURNS_ENV}=0` })
    disableWakeTurns()
    vi.unstubAllEnvs()
  })

  it('a server that stops while jobs wait for their turns runs none of them: each ask is told it stopped', async () => {
    startClocks()
    sleepAndWake()
    const ran = vi.fn(async () => {})
    const skipped = withBackgroundTurn('pin-retirement', ran)
    const asked = backgroundTurn('title-reconciler')
    await vi.advanceTimersByTimeAsync(5_000)
    disableWakeTurns()
    expect(await skipped).toBeUndefined()
    expect(await asked).toBeNull()
    // The stop's tail (a second, before any clock's next tick): neither the held asks nor the clocks' held ticks ran.
    await vi.advanceTimersByTimeAsync(1_000)
    expect(ran).not.toHaveBeenCalled()
    expect(runs).toEqual([])
  })

  it('a turn that ends inside the quiet of a newer wake, with nothing else waiting, closes the window when that quiet ends', async () => {
    sleepFor(TWO_HOURS)
    const asked = backgroundTurn('pin-retirement') as Promise<(() => void) | null>
    await stepTo(WAKE_QUIET_MS + 1_000)
    const release = (await asked)!
    // A dark wake ends, the Mac sleeps a minute, and the turn ends 6 s into the new wake.
    sleepFor(60_000)
    await vi.advanceTimersByTimeAsync(6_000)
    release()
    expect(wakeWindowOpen()).toBe(true)
    await stepTo(WAKE_QUIET_MS + 500)
    expect(wakeWindowOpen()).toBe(false)
    expect(typeof backgroundTurn('change-watch')).toBe('function')
  })

  it('a window opened after dark wakes nobody asked in counts them', async () => {
    // Two sleeps, the probe looking after each, before any job asks.
    sleepFor(60_000)
    await vi.advanceTimersByTimeAsync(5_000)
    sleepFor(TWO_HOURS)
    void withBackgroundTurn('pin-retirement', job('pin-retirement', () => 1_000))
    await stepTo(WAKE_QUIET_MS + 10_000)
    const line = info.mock.calls.find((c) => c[0] === 'after a wake: background jobs took their turns')
    expect(line![1]).toMatchObject({ wokeAt: new Date(wake).toISOString(), wakes: 2 })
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
    let ran = 0
    // What the loop did, in order: a job's start, or a request answered. Judged by its order, not by
    // how many milliseconds a busy machine took (tests/helpers/wall-clock-bound.ts).
    let started = 0
    let answeredSinceStart = 0
    const answeredBeforeStart: number[] = []
    for (const [name] of PERIODIC) {
      handles.push(runPeriodic(name, 60 * 60_000, 60_000, async () => {
        if (open.length) overlap++
        open.push(name)
        answeredBeforeStart.push(answeredSinceStart)
        answeredSinceStart = 0
        started++
        try {
          hold(120)
          await new Promise((r) => setTimeout(r, 20))
          hold(120)
        } finally { open.splice(open.indexOf(name), 1); ran++ }
      }))
    }
    // A request every 20 ms: how late the loop ran it after it was due (a probe of the loop, as
    // GET /api/v1/health every 250 ms is in the real-size measurement).
    const latencies: Array<{ dueAfterWakeMs: number; ms: number; started: number }> = []
    let wakeAt = Infinity
    let sending = true
    const send = () => {
      if (!sending) return
      const due = performance.now() + 20
      setTimeout(() => {
        latencies.push({ dueAfterWakeMs: due - wakeAt, ms: Math.max(0, performance.now() - due), started })
        answeredSinceStart++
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
    // Until every job had its turn (the work itself, not a clock).
    await untilCount(() => ran, PERIODIC.length)
    sending = false

    const first = latencies.find((l) => l.dueAfterWakeMs >= 0)!
    // On the code before the turns: every job's first hold ran before this answer (about 7 x 120 ms).
    expect(first.started).toBe(0)
    // In the quiet period, no request waited on a job at all: none had started.
    const inQuiet = latencies.filter((l) => l.dueAfterWakeMs >= 0 && l.dueAfterWakeMs < 500)
    expect(inQuiet.length).toBeGreaterThan(5)
    expect(inQuiet.filter((l) => l.started > 0)).toEqual([])
    // After it, one job at a time: the loop answered a request between one job's start and the next
    // (before the turns every job started in one timer phase, no request between them).
    expect(answeredBeforeStart.length).toBe(PERIODIC.length)
    expect(answeredBeforeStart.slice(1).filter((n) => n === 0)).toEqual([])
    expect(overlap).toBe(0)
    // Every job had its turn.
    expect(latencies.filter((l) => l.ms >= 60).length).toBeGreaterThanOrEqual(PERIODIC.length)
  })
})
