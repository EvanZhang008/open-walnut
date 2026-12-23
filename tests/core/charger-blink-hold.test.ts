/**
 * A Mac set to never sleep on power stays awake through a charger blink (core/charger-blink-hold.ts).
 * 2026-12-23: the charger gone for under a second, battery sleep setting 1 minute, idle sleep 45 s
 * later, then 90 minutes of dark wakes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { _setConfigReaderForTest, _setExecForTest, _setSessionCounterForTest, resetKeepAwakeForTest, startKeepAwakeMonitor } from '../../src/core/keep-awake.js'
import { CHARGER_GONE_GRACE_MS, ChargerBlinkHold, HOLD_FOR_S, caffeinateArgs, sleepMinutesOnPower, type ChargerBlinkDeps } from '../../src/core/charger-blink-hold.js'

const custom = (onBattery: number, onPower: number) => `Battery Power:\n Sleep On Power Button 1\n displaysleep         60\n sleep                ${onBattery}\n disksleep            10\nAC Power:\n Sleep On Power Button 1\n displaysleep         60\n sleep                ${onPower}\n disksleep            10\n`

function world() {
  const w = { onAc: true, battery: true, custom: custom(1, 0), enabled: true, ok: true, battOk: true, min: 9, now: 1_000_000, started: 0, live: 0, died: false }
  const deps: ChargerBlinkDeps = {
    enabled: async () => w.enabled,
    now: () => w.now,
    exec: async (_cmd, args) => {
      if (args[1] === 'custom') return { ok: w.ok, stdout: w.custom }
      if (!w.battOk) return { ok: false, stdout: '' }
      if (!w.battery) return { ok: true, stdout: "Now drawing from 'AC Power'\n" }
      return { ok: true, stdout: `Now drawing from '${w.onAc ? 'AC' : 'Battery'} Power'\n -InternalBattery-0 (id=1)\t43%; ${w.onAc ? 'charging' : 'discharging'}; 1:00 remaining present: true\n` }
    },
    hold: () => {
      w.started++; w.live++; w.died = false
      let ended = false
      const end = () => { if (!ended) { ended = true; w.live--; w.min = Math.min(w.min, w.live) } }
      return { end, ended: () => { if (w.died) end(); return ended } }
    },
  }
  return { w, deps, hold: new ChargerBlinkHold(deps) }
}

describe('sleepMinutesOnPower', () => {
  it('reads the power section alone, in either order, and says null when it is not there', () => {
    expect(sleepMinutesOnPower(custom(1, 0))).toBe(0)
    expect(sleepMinutesOnPower(custom(0, 10))).toBe(10)
    expect(sleepMinutesOnPower('AC Power:\n sleep                0 (sleep prevented by powerd)\nBattery Power:\n sleep                1\n')).toBe(0)
    expect(sleepMinutesOnPower('Battery Power:\n sleep                0\n')).toBeNull()
    expect(sleepMinutesOnPower('')).toBeNull()
  })
})

describe('ChargerBlinkHold', () => {
  it('holds once while on power, through a blink, and lets go when the charger is really gone', async () => {
    const { w, hold } = world()
    await hold.poll(); await hold.poll()
    expect([w.started, w.live]).toEqual([1, 1])
    w.onAc = false; w.now += 60_000
    await hold.poll()
    expect(w.live).toBe(1)                       // the blink: still held
    w.onAc = true; w.now += 60_000
    await hold.poll()
    w.onAc = false; w.now += CHARGER_GONE_GRACE_MS
    await hold.poll()
    expect([w.started, w.live, hold.holding]).toEqual([1, 0, false])
    w.onAc = true
    await hold.poll()
    expect([w.started, w.live]).toEqual([2, 1])  // plugged in again
  })

  it.each([
    ['the experiment is off', { enabled: false }],
    ['the Mac sleeps on power by its own setting', { custom: custom(1, 10) }],
    ['the settings were never readable', { ok: false }],
    ['there is no battery', { battery: false }],
    ['it was never seen on power', { onAc: false }],
  ])('never holds when %s', async (_why, set) => {
    const { w, hold } = world()
    Object.assign(w, set)
    await hold.poll()
    expect(w.started).toBe(0)
  })

  it('lets go when switched off or stopped, and starts again after the holder died', async () => {
    const { w, hold } = world()
    await hold.poll()
    w.died = true
    await hold.poll()
    expect([w.started, w.live]).toEqual([2, 1])
    w.enabled = false
    await hold.poll()
    expect(w.live).toBe(0)
    w.enabled = true
    await hold.poll()
    hold.release()
    expect(w.live).toBe(0)
  })

  it('keeps what it knew when a read fails, for the grace at most', async () => {
    const { w, hold } = world()
    await hold.poll()
    w.ok = false; w.battOk = false; w.now += 60_000
    await hold.poll()
    expect([w.started, w.live]).toEqual([1, 1])
    w.now += CHARGER_GONE_GRACE_MS
    await hold.poll()
    expect(w.live).toBe(0)
  })

  it('replaces each holder before its time is up, the new one first', async () => {
    const { w, hold } = world()
    await hold.poll()
    for (let i = 0; i < 12; i++) { w.now += 60_000; await hold.poll() }
    expect([w.started, w.live, w.min]).toEqual([3, 1, 1])
    expect(caffeinateArgs(42)).toEqual(['-i', '-t', String(HOLD_FOR_S), '-w', '42'])
  })
})

describe('the keep-awake monitor', () => {
  afterEach(() => { vi.useRealTimers(); _setExecForTest(null); _setConfigReaderForTest(null); _setSessionCounterForTest(null); resetKeepAwakeForTest() })

  it('drives the hold on its own clock, with Keep-Awake itself off, and lets go when it stops', async () => {
    vi.useFakeTimers()
    _setExecForTest(async () => ({ ok: false, stdout: '', stderr: '' }))
    _setConfigReaderForTest(async () => ({ enabled: false }))
    _setSessionCounterForTest(async () => 0)
    const { w, deps } = world()
    const monitor = startKeepAwakeMonitor({ intervalMs: 60_000, blink: deps })
    await vi.advanceTimersByTimeAsync(6_000)
    expect(w.live).toBe(1)
    w.enabled = false
    await vi.advanceTimersByTimeAsync(61_000)
    expect(w.live).toBe(0)
    w.enabled = true
    await vi.advanceTimersByTimeAsync(61_000)
    expect(w.live).toBe(1)
    monitor.stop()
    expect(w.live).toBe(0)
  })
})
