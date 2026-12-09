/**
 * A wait that ran through macOS dark wakes (a closed laptop woken for seconds between two
 * sleeps) is not the delivery path's: it is left out like the sleep around it.
 *
 * 2026-12-09 the send.delivery alarm fired on 19.8 s and 15.7 s. pmset's log: a row made at
 * 21:37:14 in a 2 s dark wake waited through a 9 s one (21:40:40 to :49) and was written 4 s into
 * a 7 s one (21:50:25); the other was made at 21:50:28 in that 7 s dark wake and written 9 s
 * after the lid opened at 22:05:23. Times below are those, in seconds from 21:37:00.
 */
import { describe, expect, it } from 'vitest'
import { DARK_WAKE_MAX_MS, darkWakesOf, deliveryLatency, outOfPathBetween, type Interval, type OutOfPathWaits } from '../../../src/providers/delivery-latency.js'

const T0 = Date.parse('2026-12-09T21:37:00.000Z')
const at = (s: number) => T0 + s * 1000
const iso = (s: number) => new Date(at(s)).toISOString()

/** The sleeps pmset recorded (seconds from T0): asleep from the first to the second. */
const SLEEPS: Array<[number, number]> = [
  [-600, 13], // before the 2 s dark wake at 21:37:13
  [15.5, 220.5], // 21:37:15 to 21:40:40
  [229.5, 805.5], // to 21:50:25
  [812.5, 1703.6], // 21:50:32 to the lid at 22:05:23.6
]
/** What the ledger holds at `nowS`: only the sleeps that began before it (the server is awake then). */
const sleptAt = (nowS: number) => (from: number, to: number): Interval[] =>
  SLEEPS.filter(([s]) => s < nowS).map(([s, e]) => ({ start: Math.max(from, at(s)), end: Math.min(to, at(e)) })).filter((i) => i.end > i.start)
const waitsAt = (nowS: number): OutOfPathWaits => ({ slept: sleptAt(nowS), darkWake: darkWakesOf(sleptAt(nowS)) })

describe('dark wakes are left out of a delivery wait', () => {
  it('the VP row that waited through three dark wakes reads only the seconds after the last sleep', () => {
    const lat = deliveryLatency([{ id: 'qm-usage-verdict', enqueuedAt: iso(14.5) }], at(809.5), undefined, waitsAt(809.5))
    // 21:50:25.5 to 21:50:29.5: the span after the last sleep, which is not known to be a dark wake yet.
    expect(lat.deliveryMs).toBeCloseTo(4000, -1)
    expect(lat.darkWakeMs).toBeCloseTo(1000 + 9000, -1)
    expect(lat.sleptMs).toBeGreaterThan(780_000)
  })

  it('the trigger row made in a dark wake reads only its wait after the lid opened', () => {
    const lat = deliveryLatency([{ id: 'qm-trigger', enqueuedAt: iso(808) }], at(1712.97), undefined, waitsAt(1712.97))
    expect(lat.darkWakeMs).toBeCloseTo(4500, -1)
    expect(lat.deliveryMs).toBeCloseTo(9370, -1)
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
    const plain = deliveryLatency([{ id: 'q', enqueuedAt: iso(14.5) }], at(809.5), undefined, { slept: sleptAt(809.5) })
    expect(plain.darkWakeMs).toBeUndefined()
    expect(plain.deliveryMs).toBeCloseTo(1000 + 9000 + 4000, -1)
  })

  it('outOfPathBetween (the resume machine share) leaves dark wakes out too', () => {
    const out = outOfPathBetween(waitsAt(809.5), at(14.5), at(809.5))
    expect(at(809.5) - at(14.5) - out).toBeCloseTo(4000, -1)
  })

  it('a sleep inside an earlier one opens no gap', () => {
    const s = (from: number, to: number): Interval[] => [[0, 100], [10, 20], [105, 200]]
      .map(([a, b]) => ({ start: Math.max(from, at(a)), end: Math.min(to, at(b)) })).filter((i) => i.end > i.start)
    expect(darkWakesOf(s)(at(0), at(200))).toEqual([{ start: at(100), end: at(105) }])
  })
})

describe('the same two waits on the sleep ledger this Mac wrote that night', () => {
  // ~/.open-walnut/cache/sleep-ledger.json, 2026-12-09: the ledger puts a sleep at the end of the
  // span between two looks, so its dark wakes read a few seconds wider than pmset's.
  const LEDGER: Interval[] = [
    { start: 1796850916470.3354, end: 1796852232973 },
    { start: 1796852238232.7817, end: 1796852440294 },
    { start: 1796852452698.7207, end: 1796853025840 },
    { start: 1796853034355.818, end: 1796853923615 },
  ]
  const ledgerAt = (now: number) => (from: number, to: number): Interval[] =>
    LEDGER.filter((i) => i.start < now).map((i) => ({ start: Math.max(from, i.start), end: Math.min(to, i.end) })).filter((i) => i.end > i.start)
  const real = (now: number): OutOfPathWaits => ({ slept: ledgerAt(now), darkWake: darkWakesOf(ledgerAt(now)) })

  it('the 19.8 s live send reads the 3.6 s after the last sleep', () => {
    const now = Date.parse('2026-12-09T21:50:29.477Z')
    const row = { id: 'qm-usage-uw-77c1be7f-0d5-verdict', enqueuedAt: new Date(now - 794_988).toISOString() }
    expect(deliveryLatency([row], now, undefined, { slept: ledgerAt(now) }).deliveryMs).toBeCloseTo(19_785.5, -1)
    const lat = deliveryLatency([row], now, undefined, real(now))
    expect(lat.deliveryMs).toBeCloseTo(3637, -1)
  })

  it('the 15.7 s live send reads the 9.4 s after the lid opened', () => {
    const now = Date.parse('2026-12-09T22:05:32.969Z')
    const row = { id: 'qm-trigger-f3e2d94dbf27db0c79899', enqueuedAt: new Date(now - 904_944).toISOString() }
    expect(deliveryLatency([row], now, undefined, { slept: ledgerAt(now) }).deliveryMs).toBeCloseTo(15_684.8, -1)
    expect(deliveryLatency([row], now, undefined, real(now)).deliveryMs).toBeCloseTo(9354, -1)
  })

  it('the live server measures with the dark-wake reader built on its sleep ledger', async () => {
    const { REAL_WAITS } = await import('../../../src/providers/delivery-latency.js')
    const src = (await import('node:fs')).readFileSync(new URL('../../../src/providers/delivery-latency.ts', import.meta.url), 'utf8')
    expect(typeof REAL_WAITS.darkWake).toBe('function')
    expect(src).toMatch(/REAL_WAITS: OutOfPathWaits = \{[^}]*darkWake: darkWakesOf\(sleepIntervals\)/)
  })
})
