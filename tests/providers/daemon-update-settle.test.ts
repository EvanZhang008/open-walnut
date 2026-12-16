/**
 * The wait of an automatic host update after this machine's last wake or network change
 * (src/providers/daemon-update-settle.ts). 2026-12-09: a deploy restarted the server 23 s after a
 * wake, and the new build's background update pushed 36 MB, then 88 MB, over the weak network the
 * wake left; messages to sessions on that machine waited 7 to 9 minutes.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  _setSettleWakeReaderForTesting, networkSettleHoldMs, networkSettleLeftMs, SETTLE_HOLD_MAX_MS,
  UPDATE_SETTLE_AFTER_SIGNAL_MS, type SettleAsk,
} from '../../src/providers/daemon-update-settle.js'
import { noteHostSignal } from '../../src/providers/daemon-reconnect-cause.js'

const W = UPDATE_SETTLE_AFTER_SIGNAL_MS
const ask = (over: Partial<SettleAsk> = {}): SettleAsk => ({
  host: 'devbox', expected: 'walnut-daemon-new', running: 'walnut-daemon-old', asked: false, overdue: false, needs: false, modeDue: false, fileDue: false, ...over,
})

afterEach(() => { _setSettleWakeReaderForTesting(null) })

describe('network settle window', () => {
  it('is nothing on a machine that saw no wake or network change', async () => {
    expect(networkSettleLeftMs()).toBe(0)
    expect(await networkSettleHoldMs(ask())).toBe(0)
  })

  it('runs from the last signal', async () => {
    const now = Date.now()
    noteHostSignal(now - 4 * 60_000)
    expect(await networkSettleHoldMs(ask({ now }))).toBe(W - 4 * 60_000)
    expect(await networkSettleHoldMs(ask({ now: now + W }))).toBe(0)
  })

  it('a wake the server only knows from the kernel holds it too (a restart right after the wake)', async () => {
    const now = Date.now()
    _setSettleWakeReaderForTesting(async () => now - 30_000)
    expect(await networkSettleHoldMs(ask({ now }))).toBe(W - 30_000)
    // The later of the kernel's wake and a signal counts.
    noteHostSignal(now - 10_000)
    expect(await networkSettleHoldMs(ask({ now }))).toBe(W - 10_000)
  })

  it('a signal stamped after now (the clock was set back) reads as now: one read never waits longer than the window', () => {
    const now = Date.now()
    expect(networkSettleLeftMs(now, now + 60 * 60_000)).toBe(W)
  })

  it('what the update gap lets go at once goes: asked, overdue, a capability needed, a due mode switch', async () => {
    noteHostSignal(Date.now())
    expect(await networkSettleHoldMs(ask())).toBeGreaterThan(0)
    expect(await networkSettleHoldMs(ask({ asked: true }))).toBe(0)
    expect(await networkSettleHoldMs(ask({ overdue: true }))).toBe(0)
    expect(await networkSettleHoldMs(ask({ needs: true }))).toBe(0)
    expect(await networkSettleHoldMs(ask({ modeDue: true }))).toBe(0)
    // Read only when the window would hold, and a failed read holds.
    let reads = 0
    expect(await networkSettleHoldMs(ask({ modeDue: async () => { reads++; return true } }))).toBe(0)
    expect(await networkSettleHoldMs(ask({ modeDue: async () => { throw new Error('unreadable') } }))).toBeGreaterThan(0)
    expect(await networkSettleHoldMs(ask({ asked: true, modeDue: async () => { reads++; return true } }))).toBe(0)
    expect(reads).toBe(1)
  })

  it('a host already on this build has nothing to upload and is never held', async () => {
    noteHostSignal(Date.now())
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new' }))).toBe(0)
  })

  // 2026-12-16 18:23Z: 28 s after the Mac woke, a walnut file build of the dev host's current daemon
  // version went up (35 MB) and took its server down 18:25:01 to 18:25:12, a second outage within three
  // minutes of the wake: the same daemon version read as "already on this build".
  it('a walnut file due on the daemon version the host runs is an upload: held like another build', async () => {
    const now = Date.now()
    noteHostSignal(now - 30_000)
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new', fileDue: true, now }))).toBe(W - 30_000)
    // Read only on that daemon version (another one is held anyway), and a failed read holds.
    let reads = 0
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new', fileDue: async () => { reads++; return false }, now }))).toBe(0)
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new', fileDue: async () => { reads++; return true }, now }))).toBe(W - 30_000)
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new', fileDue: async () => { throw new Error('unreadable') }, now }))).toBe(W - 30_000)
    expect(await networkSettleHoldMs(ask({ fileDue: async () => { reads++; return true }, now }))).toBe(W - 30_000)
    expect(reads).toBe(2)
    // What the gap lets go at once still goes.
    expect(await networkSettleHoldMs(ask({ running: 'walnut-daemon-new', fileDue: true, asked: true, now }))).toBe(0)
  })

  it('network changes that keep coming hold one build at most SETTLE_HOLD_MAX_MS, then it goes', async () => {
    const t0 = Date.now()
    let t = t0
    // A VPN re-addressing its interface every few minutes: each change renews the window.
    while (t - t0 < SETTLE_HOLD_MAX_MS - 5 * 60_000) {
      noteHostSignal(t)
      expect(await networkSettleHoldMs(ask({ now: t }))).toBeGreaterThan(0)
      t += 4 * 60_000
    }
    noteHostSignal(t)
    // Never asked to wait past the cap, and at the cap it goes, the changes going on or not.
    expect(await networkSettleHoldMs(ask({ now: t }))).toBe(t0 + SETTLE_HOLD_MAX_MS - t)
    noteHostSignal(t0 + SETTLE_HOLD_MAX_MS)
    expect(await networkSettleHoldMs(ask({ now: t0 + SETTLE_HOLD_MAX_MS }))).toBe(0)
    // A newer build of the same host starts its own clock.
    expect(await networkSettleHoldMs(ask({ expected: 'walnut-daemon-newer', now: t0 + SETTLE_HOLD_MAX_MS }))).toBe(W)
  })
})
