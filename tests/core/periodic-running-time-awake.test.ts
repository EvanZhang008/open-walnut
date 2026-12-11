/**
 * How long periodic work has run counts the time this machine was awake, never the time it slept.
 *
 * 2026-12-11, the health.errors{category=api} alarm: "periodic usage-collect: tick skipped —
 * previous still running" at error level with stuckForMs 1,997,373. The tick began at 01:32:20Z
 * and the Mac then slept between dark wakes (sleeps of 795 s and 925 s among others, about
 * 1,924 s in all), so the tick had run about 73 s awake. The wall clock read it as stuck.
 *
 * The class: a running-time verdict of periodic work (runPeriodic's skipped-tick "still running"
 * and its budget, the health monitor's overrun phase "still running" and "given up on", the
 * background-task reconcile it asks again). Each reads awakeSinceMs (lib/awake-deadline.ts).
 * The ratchet at the end scans every file that runs periodic work and fails when such a measure
 * is taken from Date.now() again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { runPeriodic, STUCK_WALL_CEILING_MS } from '../../src/core/periodic-task.js'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import { log } from '../../src/logging/index.js'

const ROOT = path.resolve(__dirname, '../..')

/** Fake clocks: the wall follows the fake timers' Date.now(); the monotonic clock leaves out `slept`. */
let slept = 0
const sleep = (ms: number): void => {
  slept += ms
  vi.setSystemTime(Date.now() + ms)
}

describe('runPeriodic counts awake time', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    slept = 0
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() - slept })
  })
  afterEach(() => {
    __resetSleepLedgerForTest(null)
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const skipped = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.filter(([msg]) => String(msg).includes('tick skipped')) as Array<[string, { stuckForMs: number; wallMs: number }]>

  it('a tick the machine slept through is not stuck: a warn with its awake time, never an error', async () => {
    const error = vi.spyOn(log.web, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    let release!: () => void
    const handle = runPeriodic('awake-probe', 60_000, 40 * 60_000, () => new Promise<void>((r) => { release = r }))
    await vi.advanceTimersByTimeAsync(66_001) // the first tick starts (interval plus the most jitter)
    sleep(30 * 60_000)
    handle.kick() // an out-of-band tick (Update now, the boot kick) finds it running
    await vi.advanceTimersByTimeAsync(0)
    expect(skipped(error)).toEqual([])
    const w = skipped(warn)
    expect(w.length).toBeGreaterThan(0)
    expect(w[0][1].stuckForMs).toBeLessThan(3 * 60_000) // wall-clock-ok: fake timers drive both clocks, nothing real is timed
    expect(w[0][1].wallMs).toBeGreaterThan(30 * 60_000)
    release()
    handle.stop()
  })

  it('a tick awake past five minutes still logs the error', async () => {
    const error = vi.spyOn(log.web, 'error').mockImplementation(() => {})
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    let release!: () => void
    const handle = runPeriodic('awake-probe', 60_000, 40 * 60_000, () => new Promise<void>((r) => { release = r }))
    await vi.advanceTimersByTimeAsync(66_001)
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    handle.kick()
    await vi.advanceTimersByTimeAsync(0)
    expect(skipped(error).length).toBeGreaterThan(0)
    release()
    handle.stop()
  })

  it('a tick past the wall ceiling logs the error, however little of it was awake', async () => {
    const error = vi.spyOn(log.web, 'error').mockImplementation(() => {})
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    let release!: () => void
    const handle = runPeriodic('awake-probe', 60_000, 40 * 60_000, () => new Promise<void>((r) => { release = r }))
    await vi.advanceTimersByTimeAsync(66_001)
    sleep(STUCK_WALL_CEILING_MS + 60_000)
    handle.kick()
    await vi.advanceTimersByTimeAsync(0)
    expect(skipped(error).length).toBeGreaterThan(0)
    release()
    handle.stop()
  })

  it('where the monotonic clock counts sleep too (Node on Apple Silicon), it reads as before: an error', async () => {
    __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() })
    const error = vi.spyOn(log.web, 'error').mockImplementation(() => {})
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    let release!: () => void
    const handle = runPeriodic('awake-probe', 60_000, 40 * 60_000, () => new Promise<void>((r) => { release = r }))
    await vi.advanceTimersByTimeAsync(66_001)
    vi.setSystemTime(Date.now() + 30 * 60_000)
    handle.kick()
    await vi.advanceTimersByTimeAsync(0)
    expect(skipped(error).length).toBeGreaterThan(0)
    release()
    handle.stop()
  })

  it('the tick budget counts awake time: sleep never spends it', async () => {
    vi.spyOn(log.web, 'warn').mockImplementation(() => {})
    const seen: Array<{ elapsed: number; over: boolean }> = []
    const handle = runPeriodic('awake-budget', 60_000, 5 * 60_000, async (ctx) => {
      sleep(20 * 60_000)
      seen.push({ elapsed: ctx.elapsedMs(), over: ctx.overBudget() })
    })
    await vi.advanceTimersByTimeAsync(66_001)
    handle.stop()
    expect(seen.length).toBe(1)
    expect(seen[0].over).toBe(false)
    expect(seen[0].elapsed).toBeLessThan(1_000) // wall-clock-ok: fake timers drive both clocks, nothing real is timed
  })
})

describe('ratchet: running-time verdicts of periodic work are never wall time', () => {
  function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) walk(p, out)
      else if (/\.tsx?$/.test(e.name)) out.push(p)
    }
    return out
  }
  // The running-time verdicts live in these two: runPeriodic's own and the health monitor's in-flight phases.
  const periodicFiles = walk(path.join(ROOT, 'src'))
    .filter((f) => /src\/core\/(periodic-task|session-health-monitor)\.ts$/.test(f))

  /** A measure named for how long work has been running, assigned or passed as a field. */
  const MEASURE = /\b(stuckFor\w*|runningFor\w*|elapsedMs)\s*(?::|=(?!=))\s*([^,\n}]+)/g
  /** "Since it started" read off the wall clock, against an in-flight map or a start stamp. */
  const WALL_SINCE = /Date\.now\(\)\s*-\s*(since|runningSince)\b/g

  it('finds the periodic work (the scan is not vacuous)', () => {
    expect(periodicFiles.some((f) => f.endsWith('session-health-monitor.ts'))).toBe(true)
    expect(periodicFiles.some((f) => f.endsWith('periodic-task.ts'))).toBe(true)
  })

  it('no running-time measure of periodic work reads Date.now()', () => {
    const offenders: string[] = []
    for (const f of periodicFiles) {
      const code = fs.readFileSync(f, 'utf8').split('\n').map((l) => l.replace(/(^|\s)\/\/.*$/, ''))
      code.forEach((line, i) => {
        for (const m of line.matchAll(MEASURE)) {
          if (/Date\.now\(\)/.test(m[2])) offenders.push(`${path.relative(ROOT, f)}:${i + 1}: ${m[0].trim()}`)
        }
        for (const m of line.matchAll(WALL_SINCE)) offenders.push(`${path.relative(ROOT, f)}:${i + 1}: ${m[0]}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('the detector catches the line that raised the alarm', () => {
    const line = 'const stuckForMs = Date.now() - runningSince'
    expect([...line.matchAll(MEASURE)].some((m) => /Date\.now\(\)/.test(m[2]))).toBe(true)
    expect([...line.matchAll(WALL_SINCE)].length).toBe(1)
  })
})
