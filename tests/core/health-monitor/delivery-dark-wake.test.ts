/**
 * A wait that ran through macOS dark wakes (a closed laptop woken for seconds between two
 * sleeps) is not the delivery path's: it is left out like the sleep around it.
 *
 * Without that, short awake spans add up and trip the send.delivery alarm: a row made in one dark
 * wake can wait through others before it is written, or be written only after the lid opens. Times
 * below are invented, in seconds from T0.
 */
import { describe, expect, it } from 'vitest'
import { DARK_WAKE_MAX_MS, darkWakesOf, deliveryLatency, outOfPathBetween, type Interval, type OutOfPathWaits } from '../../../src/providers/delivery-latency.js'

const T0 = Date.parse('2030-01-01T00:00:00.000Z')
const at = (s: number) => T0 + s * 1000
const iso = (s: number) => new Date(at(s)).toISOString()

/** Example sleeps (seconds from T0): asleep from the first to the second. */
const SLEEPS: Array<[number, number]> = [
  [-600, 10], // before a 2 s dark wake
  [12, 200], // before a 10 s dark wake
  [210, 800], // before a 7 s dark wake
  [807, 1700], // until the lid opens
]
/** What the ledger holds at `nowS`: only the sleeps that began before it (the server is awake then). */
const sleptAt = (nowS: number) => (from: number, to: number): Interval[] =>
  SLEEPS.filter(([s]) => s < nowS).map(([s, e]) => ({ start: Math.max(from, at(s)), end: Math.min(to, at(e)) })).filter((i) => i.end > i.start)
const waitsAt = (nowS: number): OutOfPathWaits => ({ slept: sleptAt(nowS), darkWake: darkWakesOf(sleptAt(nowS)) })

describe('dark wakes are left out of a delivery wait', () => {
  it('a row that waited through three dark wakes reads only the seconds after the last sleep', () => {
    const lat = deliveryLatency([{ id: 'qm-usage-verdict', enqueuedAt: iso(11) }], at(804), undefined, waitsAt(804))
    // 800 to 804: the span after the last sleep, which is not known to be a dark wake yet.
    expect(lat.deliveryMs).toBeCloseTo(4000, -1)
    expect(lat.darkWakeMs).toBeCloseTo(1000 + 10_000, -1)
    expect(lat.sleptMs).toBeGreaterThan(770_000)
  })

  it('a trigger row made in a dark wake reads only its wait after the lid opened', () => {
    const lat = deliveryLatency([{ id: 'qm-trigger', enqueuedAt: iso(803) }], at(1710), undefined, waitsAt(1710))
    expect(lat.darkWakeMs).toBeCloseTo(4000, -1)
    expect(lat.deliveryMs).toBeCloseTo(10_000, -1)
    expect(lat.deliveryMs!).toBeLessThan(15_000)
  })

  it('an awake span longer than a dark wake between two sleeps still counts', () => {
    const long: Array<[number, number]> = [[0, 100], [100 + DARK_WAKE_MAX_MS / 1000 + 30, 1000]]
    const s = (from: number, to: number): Interval[] =>
      long.map(([a, b]) => ({ start: Math.max(from, at(a)), end: Math.min(to, at(b)) })).filter((i) => i.end > i.start)
    const lat = deliveryLatency([{ id: 'q', enqueuedAt: iso(110) }], at(1000), undefined, { slept: s, darkWake: darkWakesOf(s) })
    expect(lat.darkWakeMs).toBeUndefined()
    expect(lat.deliveryMs).toBeCloseTo((DARK_WAKE_MAX_MS / 1000 + 20) * 1000, -1)
  })

  it('a wait with no sleep around it is untouched, and so is one measured with no dark-wake reader', () => {
    expect(deliveryLatency([{ id: 'q', enqueuedAt: iso(2000) }], at(2030), undefined, waitsAt(2030)).deliveryMs).toBe(30_000)
    const plain = deliveryLatency([{ id: 'q', enqueuedAt: iso(11) }], at(804), undefined, { slept: sleptAt(804) })
    expect(plain.darkWakeMs).toBeUndefined()
    expect(plain.deliveryMs).toBeCloseTo(1000 + 10_000 + 4000, -1)
  })

  it('outOfPathBetween (the resume machine share) leaves dark wakes out too', () => {
    const out = outOfPathBetween(waitsAt(804), at(11), at(804))
    expect(at(804) - at(11) - out).toBeCloseTo(4000, -1)
  })

  it('a sleep inside an earlier one opens no gap', () => {
    const s = (from: number, to: number): Interval[] => [[0, 100], [10, 20], [105, 200]]
      .map(([a, b]) => ({ start: Math.max(from, at(a)), end: Math.min(to, at(b)) })).filter((i) => i.end > i.start)
    expect(darkWakesOf(s)(at(0), at(200))).toEqual([{ start: at(100), end: at(105) }])
  })
})

describe('the same two waits on intervals shaped like the sleep ledger', () => {
  // ~/.open-walnut/cache/sleep-ledger.json: the ledger puts a sleep at the end of the span between
  // two looks, so its dark wakes read a few seconds wider than pmset's. Starts can be fractional.
  const LEDGER: Interval[] = [
    { start: at(-600) + 0.5, end: at(10) },
    { start: at(15) + 0.5, end: at(200) },
    { start: at(212) + 0.5, end: at(800) },
    { start: at(808) + 0.5, end: at(1700) },
  ]
  const ledgerAt = (now: number) => (from: number, to: number): Interval[] =>
    LEDGER.filter((i) => i.start < now).map((i) => ({ start: Math.max(from, i.start), end: Math.min(to, i.end) })).filter((i) => i.end > i.start)
  const real = (now: number): OutOfPathWaits => ({ slept: ledgerAt(now), darkWake: darkWakesOf(ledgerAt(now)) })

  it('a send with 20 s awake reads the 4 s after the last sleep', () => {
    const now = at(804)
    const row = { id: 'qm-usage-uw-00000000-001-verdict', enqueuedAt: iso(11) }
    expect(deliveryLatency([row], now, undefined, { slept: ledgerAt(now) }).deliveryMs).toBeCloseTo(20_000, -1)
    const lat = deliveryLatency([row], now, undefined, real(now))
    expect(lat.deliveryMs).toBeCloseTo(4000, -1)
  })

  it('a send with 15 s awake reads the 10 s after the lid opened', () => {
    const now = at(1710)
    const row = { id: 'qm-trigger-000000000000000000001', enqueuedAt: iso(803) }
    expect(deliveryLatency([row], now, undefined, { slept: ledgerAt(now) }).deliveryMs).toBeCloseTo(15_000, -1)
    expect(deliveryLatency([row], now, undefined, real(now)).deliveryMs).toBeCloseTo(10_000, -1)
  })

  it('the live server measures with the dark-wake reader built on its sleep ledger', async () => {
    const { REAL_WAITS } = await import('../../../src/providers/delivery-latency.js')
    const src = (await import('node:fs')).readFileSync(new URL('../../../src/providers/delivery-latency.ts', import.meta.url), 'utf8')
    expect(typeof REAL_WAITS.darkWake).toBe('function')
    expect(src).toMatch(/REAL_WAITS: OutOfPathWaits = \{[^}]*darkWake: darkWakesOf\(sleepIntervals\)/)
  })
})
