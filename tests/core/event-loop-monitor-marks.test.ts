/**
 * Marks on the stall lines (src/core/event-loop-monitor.ts) that tell a reader what kind of hold a
 * line is about, its milliseconds kept as they were:
 *  - `sleep`: the machine slept in the window or the two minutes before it, or woke in them
 *    (lib/sleep-ledger.ts), or the window's wall clock ran past its monotonic one by less than the
 *    monitor's sleep cut-off (`skewMs`). A dark wake's catch-up and a sleep the cut-off missed read
 *    as stalls of the loop: a histogram stall can come right after a dark wake with little loop CPU
 *    in its window, and many stalls of a laptop's day come within a minute of a wake.
 *  - `cap` on a hold of the line: what the hourly slice cap made of it (the recorder says, by hold:
 *    tests/core/stall-recorder-slices.test.ts), which is not the same as a hold the profile took no
 *    sample in.
 *
 * The libuv histogram and the loop thread's CPU clock are stand-ins, the monitor and the sleep
 * ledger run on the same fake clocks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const fake = vi.hoisted(() => ({ maxNs: 0, loopCpuUs: 0 }))

vi.mock('node:perf_hooks', async (orig) => {
  const real = await orig<typeof import('node:perf_hooks')>()
  return {
    ...real,
    monitorEventLoopDelay: () => ({
      enable() {}, disable() {}, reset() { fake.maxNs = 0 },
      get max() { return fake.maxNs }, get mean() { return fake.maxNs / 10 },
      percentile() { return fake.maxNs },
    }),
  }
})
vi.mock('../../src/core/stall-recorder-hold.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/stall-recorder-hold.js')>()),
  readLoopCpuUs: () => fake.loopCpuUs,
}))

import { setProbeObserver, startEventLoopMonitor, stopEventLoopMonitor, type MonitorClocks } from '../../src/core/event-loop-monitor.js'
import { __resetSleepLedgerForTest, noteWakeWithoutSleep } from '../../src/lib/sleep-ledger.js'
import { log } from '../../src/logging/index.js'

let wall = 1_000_000
let mono = 500_000
const clocks: MonitorClocks = { now: () => wall, monoNow: () => mono }
let warnSpy: ReturnType<typeof vi.spyOn>

/** Let `ms` pass on time, one probe second at a time. */
function pass(ms: number): void {
  for (let t = 0; t < ms; t += 1_000) { wall += 1_000; mono += 1_000; vi.advanceTimersByTime(1_000) }
}
/** The machine sleeps `ms`: the wall clock runs on, the monotonic one stands. */
function sleep(ms: number): void { wall += ms }
const lines = (message: string) => warnSpy.mock.calls.filter((c) => c[0] === message).map((c) => c[1] as Record<string, unknown>)
const histogramLines = () => lines('event-loop stall detected (histogram)')
const probeLines = () => lines('event-loop blocked (probe late)')

beforeEach(() => {
  vi.useFakeTimers()
  wall = 1_000_000
  mono = 500_000
  fake.maxNs = 0
  fake.loopCpuUs = 0
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  vi.spyOn(log.web, 'info').mockImplementation(() => {})
  warnSpy = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
  startEventLoopMonitor(clocks)
  pass(150_000)
  warnSpy.mockClear()
})

afterEach(() => {
  setProbeObserver(null)
  stopEventLoopMonitor()
  __resetSleepLedgerForTest(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('sleep marks', () => {
  it('a histogram stall after a sleep says how long the machine slept and how long ago it woke', () => {
    sleep(30_000)
    pass(10_000)
    fake.maxNs = 400e6
    pass(5_000)
    const [line] = histogramLines()
    expect(line.maxMs).toBe(400)
    expect(line.sleep).toEqual({ sleptMs: 30_000, wokeAgoS: 14 })
  })

  it('a probe-late line after a sleep is marked the same way, its lateness kept', () => {
    sleep(60_000)
    pass(20_000)
    mono += 1_400
    wall += 1_400
    vi.advanceTimersByTime(1_000)
    const [line] = probeLines()
    expect(line.lateByMs).toBe(400)
    expect(line.sleep).toEqual({ sleptMs: 60_000, wokeAgoS: 20 })
  })

  it('a sleep longer than the lookback is given whole, not the part of it inside the lookback', () => {
    sleep(8 * 3_600_000)
    pass(30_000)
    fake.maxNs = 400e6
    pass(5_000)
    expect(histogramLines()[0].sleep).toEqual({ sleptMs: 8 * 3_600_000, wokeAgoS: 34 })
  })

  it('a full wake with no sleep before it marks the lines of the two minutes after it', () => {
    noteWakeWithoutSleep(wall)
    pass(30_000)
    fake.maxNs = 400e6
    pass(5_000)
    expect(histogramLines()[0].sleep).toEqual({ wokeAgoS: 35 })
  })

  it('a window whose wall clock ran past its monotonic one by less than the sleep cut-off says by how much', () => {
    pass(1_000)
    wall += 3_000 // under the 5 s the monitor reads as sleep: the window is not dropped
    fake.maxNs = 4_000e6
    pass(4_000)
    const [line] = histogramLines()
    expect(line.maxMs).toBe(4_000)
    expect(line.sleep).toEqual({ skewMs: 3_000 })
  })

  it('a stall with no sleep, wake or skew near it has no sleep mark', () => {
    sleep(30_000)
    pass(130_000) // past the two minutes a wake marks
    warnSpy.mockClear()
    fake.maxNs = 400e6
    pass(5_000)
    mono += 1_400
    wall += 1_400
    vi.advanceTimersByTime(1_000)
    expect(histogramLines()[0]).not.toHaveProperty('sleep')
    expect(probeLines()[0]).not.toHaveProperty('sleep')
  })
})

describe('slice cap mark', () => {
  it('each hold on a line carries what the cap made of it, as the recorder gives it', () => {
    setProbeObserver({
      tick() {}, hold: () => undefined, reported() {},
      shortHolds: () => [{ id: '4242-6', gapMs: 300 }, { id: '4242-7', gapMs: 412, cap: 'past' }, { id: '4242-8', gapMs: 350, cap: 'full' }],
    })
    fake.maxNs = 400e6
    pass(5_000)
    expect(histogramLines()[0].holds).toEqual([{ id: '4242-6', gapMs: 300 }, { id: '4242-7', gapMs: 412, cap: 'past' }, { id: '4242-8', gapMs: 350, cap: 'full' }])
    expect(histogramLines()[0]).not.toHaveProperty('holdsCapped')
  })
})
