/**
 * A full wake that the process ran into without a 30 s freeze is a wake (host-wake-signal.ts).
 *
 * 2026-12-17 23:52:40Z: the Mac dark-woke every minute on battery; its last dark wake (23:52:32) slept
 * again for 3 s and the lid opened (`DarkWake to FullWake`). The wake tick saw an 8 s gap, under its
 * 30 s, so the full wake gave no signal: the dial begun in the dark wake was not cut, walnut-net was not
 * looked at, and host calls joined that dial until a network change 22 s later. These pin each way a
 * wake comes with no 30 s gap: a dark wake that turns full (after a short sleep or none), and a sleep
 * the clocks saw that was shorter than 30 s. Also what a full wake gives a wait in flight (the grace),
 * and that walnut-net is looked at even seconds after the dark wake's look.
 *
 * MACHINE SAFETY: clocks, the wake state and walnut-net are stand-ins; no timer, socket or process.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const net = vi.hoisted(() => ({ sent: [] as string[] }))
vi.mock('../../../src/core/hosts/link.js', () => ({
  link: async () => ({
    hasCapability: () => true,
    send: async (cmd: string) => { net.sent.push(cmd); return { sent: false } },
  }),
}))

import { startHostWakeSignal, type FullWakeReading, type HostSignalDetail } from '../../../src/core/hosts/host-wake-signal.js'
import { lastHostWakeAt, resetHostSignalForTest } from '../../../src/providers/daemon-reconnect-cause.js'
import { __resetSleepLedgerForTest, noteWakeWithoutSleep, wakesWithoutSleep } from '../../../src/lib/sleep-ledger.js'
import { AFTER_WAKE_GRACE_MS, armAwake, awakeBudgetLeftMs } from '../../../src/lib/awake-deadline.js'
import { _resetNetSignalLooksForTest, netWakeLook } from '../../../src/core/hosts/net-link.js'

function harness(o: { readings: FullWakeReading[]; slept?: (from: number, to: number) => number }) {
  let t = 1_797_551_000_000
  const reads: FullWakeReading[] = [...o.readings]
  let asked = 0
  const rechecks: Array<[string, HostSignalDetail]> = []
  const redials: string[] = []
  const sig = startHostWakeSignal({
    now: () => t, addresses: () => ['en0|IPv4|10.0.0.5'], hostsToRedial: () => ['netbox'],
    redial: (h) => redials.push(h), recheck: (k, d) => rechecks.push([k, d]),
    slept: o.slept ?? (() => 0),
    fullWake: async () => { asked++; return reads.length > 1 ? reads.shift() : reads[0] },
    setInterval: () => ({ unref: () => {} }), clearInterval: () => {},
  })
  return {
    sig, rechecks, redials, asked: () => asked, now: () => t,
    tick: async (ms: number) => { t += ms; sig.tick(); await (sig as { settled?: () => Promise<void> }).settled?.() },
  }
}

afterEach(() => { resetHostSignalForTest(); __resetSleepLedgerForTest(); _resetNetSignalLooksForTest(); net.sent = [] })

describe('a full wake with no 30 s freeze is a wake', () => {
  it('a dark wake that turns full after a 3 s sleep: one more wake, past the per-host minute, marked full', async () => {
    const dark = { full: false }, full = { full: true }
    const h = harness({ readings: [dark, dark, full] })
    // The dark wake: a minute asleep, a gap the tick sees.
    await h.tick(60_000)
    expect(h.rechecks).toEqual([['wake', {}]])
    expect(h.redials).toEqual(['netbox'])
    // 5 s on, still dark; then a 3 s sleep and the lid opens: an 8 s gap, no sleep the ledger keeps.
    await h.tick(5_000)
    await h.tick(8_000)
    expect(h.rechecks).toEqual([['wake', {}], ['wake', { fullWake: true }]])
    // Redialled again although the dark wake redialled it 13 s ago.
    expect(h.redials).toEqual(['netbox', 'netbox'])
    expect(lastHostWakeAt()).toBe(h.now())
    // The ledger has the full wake, for the grace of waits begun in the dark wake.
    expect(wakesWithoutSleep(h.now() - 1, h.now())).toEqual([h.now()])
    // The next ticks are no wake, and the state is no longer read.
    const asked = h.asked()
    await h.tick(5_000)
    expect(h.rechecks).toHaveLength(2)
    expect(h.asked()).toBe(asked)
  })

  it('a dark wake the lid turns full with no sleep at all is a wake too', async () => {
    const h = harness({ readings: [{ full: false }, { full: false }, { full: true }] })
    await h.tick(45_000)
    await h.tick(5_000)
    await h.tick(5_000)
    expect(h.rechecks.map(([k, d]) => `${k}${d.fullWake ? ' full' : ''}`)).toEqual(['wake', 'wake full'])
  })

  it('a wake that is full at its first look (a lid opened from a long sleep) is one signal, not two', async () => {
    const h = harness({ readings: [{ full: true }] })
    await h.tick(600_000)
    await h.tick(5_000)
    expect(h.rechecks).toEqual([['wake', {}]])
  })

  it('an unread state is asked again; a machine that can never say (not macOS) is asked once', async () => {
    const h = harness({ readings: [{ full: false }, { full: false, unread: true }, { full: true }] })
    await h.tick(60_000)
    await h.tick(5_000)
    expect(h.rechecks).toHaveLength(1)
    await h.tick(5_000)
    expect(h.rechecks.at(-1)).toEqual(['wake', { fullWake: true }])
    const linux = harness({ readings: [undefined] })
    await linux.tick(60_000)
    await linux.tick(5_000)
    await linux.tick(5_000)
    expect(linux.asked()).toBe(1)
  })

  it('a sleep the clocks saw, shorter than the 30 s gap, is a wake (a 10 s maintenance sleep)', async () => {
    let sleptMs = 0
    const h = harness({ readings: [{ full: true }], slept: () => sleptMs })
    sleptMs = 10_000
    await h.tick(15_000)
    expect(h.rechecks).toEqual([['wake', { slept: true }]])
    sleptMs = 0
    await h.tick(5_000)
    expect(h.rechecks).toHaveLength(1)
  })
})

describe('what a full wake gives', () => {
  it('a dial begun in the dark wake has the grace after the full wake, as after a sleep', () => {
    let wall = 1_797_551_000_000
    __resetSleepLedgerForTest({ now: () => wall, monoNow: () => wall })
    const mark = armAwake()
    // 5 s into its 15 s, the display comes on with no sleep: Wi-Fi is brought up again from here.
    wall += 5_000
    expect(awakeBudgetLeftMs(mark, 15_000)).toBe(10_000)
    noteWakeWithoutSleep(wall)
    expect(awakeBudgetLeftMs(mark, 15_000)).toBe(AFTER_WAKE_GRACE_MS)
    wall += 14_000
    expect(awakeBudgetLeftMs(mark, 15_000)).toBe(AFTER_WAKE_GRACE_MS - 14_000)
  })

  it('walnut-net is looked at for a confirmed wake seconds after a dark wake\'s look; a bare gap still waits its pace', async () => {
    await netWakeLook()
    await netWakeLook()
    expect(net.sent).toEqual(['net.recheck'])
    await netWakeLook({ confirmed: true })
    expect(net.sent).toEqual(['net.recheck', 'net.recheck'])
  })
})
