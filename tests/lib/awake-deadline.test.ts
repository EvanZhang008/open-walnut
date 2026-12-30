/**
 * A deadline counts awake time (src/lib/awake-deadline.ts). 2026-11-28: a Mac asleep on battery
 * dark-woke every 10 to 20 minutes, and at each wake the timeouts armed before the sleep fired at
 * once (a 14 s host.preflight, a 15 s leader.claim, the session's 70 s socket wait, the daemon's
 * relay to its server), although the other side slept too and never had a chance to answer.
 *
 * Here a sleep moves the wall clock and not the monotonic one (process.hrtime under Bun on macOS),
 * and at the wake every timer due on the wall clock fires at once, as Bun's timers do. Injected
 * clocks and timers only: nothing here waits for real time.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js'
import {
  AFTER_WAKE_CALLER_GRACE_MS, AFTER_WAKE_GRACE_MS, AFTER_WAKE_RELAY_GRACE_MS, AFTER_WAKE_SELF_CALL_GRACE_MS,
  AWAKE_WALL_CAP_MS, AWAKE_WALL_FACTOR, armAwake, awakeLeftMs, awakeTimeoutSignal, setAwakeTimeout, type AwakeOpts,
} from '../../src/lib/awake-deadline.js'

const MIN = 60_000

type Due = { due: number; fn: () => void; id: number }

/**
 * Two clocks and a timer queue on the wall clock. A process does not run while its machine sleeps,
 * so at the wake every timer that came due fires at once, as Bun's do; awake time steps 100 ms.
 */
function machine() {
  let wall = 1_700_000_000_000
  let mono = 1_000
  __resetSleepLedgerForTest({ now: () => wall, monoNow: () => mono })
  let queue: Due[] = []
  let seq = 0
  const run = () => {
    for (;;) {
      const next = queue.filter((t) => t.due <= wall).sort((a, b) => a.due - b.due || a.id - b.id)[0]
      if (!next) return
      queue = queue.filter((t) => t !== next)
      next.fn()
    }
  }
  const timers: AwakeOpts = {
    setTimer: (fn, ms) => { const t = { due: wall + ms, fn, id: ++seq }; queue.push(t); return t },
    clearTimer: (t) => { queue = queue.filter((x) => x !== t) },
  }
  return {
    timers,
    awake(ms: number) { for (let left = ms; left > 0;) { const step = Math.min(100, left); wall += step; mono += step; left -= step; run() } },
    sleep(ms: number, monoCountsSleep = false) { wall += ms; if (monoCountsSleep) mono += ms; run() },
    /** The wall clock is set (NTP, a person): it moves by `ms`, the monotonic clock does not. */
    step(ms: number) { wall += ms; run() },
    get wall() { return wall },
    /** setTimeout as it was: due on the wall clock, nothing else. */
    plain(fn: () => void, ms: number) { const t = timers.setTimer!(fn, ms); return { clear: () => timers.clearTimer!(t) } },
    awakeTimer(fn: () => void, ms: number) { return setAwakeTimeout(fn, ms, timers) },
  }
}

afterEach(() => { __resetSleepLedgerForTest(null) })

/** A call that waits `ms` for an answer; answer() is the other side's reply. */
function call(ms: number, timer: (fn: () => void, ms: number) => { clear(): void }) {
  const out: { result?: string } = {}
  const t = timer(() => { out.result ??= 'timed out' }, ms)
  return { out, answer() { if (!out.result) { out.result = 'answered'; t.clear() } } }
}

describe('local work nobody waits on', () => {
  it('a night of dark wakes ends it no sooner than its awake time, and a call that has a ceiling ends', () => {
    const m = machine()
    let ended = 0
    let called = 0
    setAwakeTimeout(() => { ended++ }, 30 * MIN, { ...m.timers, wallCeiling: false })
    setAwakeTimeout(() => { called++ }, 30 * MIN, m.timers)
    for (let i = 0; i < 30; i++) { m.sleep(16 * MIN); m.awake(30_000) } // 8 hours, 15 minutes awake
    expect([ended, called]).toEqual([0, 1])
    m.awake(16 * MIN)
    expect(ended).toBe(1)
  })
})

describe('a deadline armed, a sleep longer than it, and the call still answered after the wake', () => {
  it('a plain timer gives the call up at the wake (the bug this replaces)', () => {
    const m = machine()
    const c = call(15_000, m.plain)
    m.awake(2_000)
    m.sleep(11 * MIN)
    m.awake(1_000)
    c.answer()
    expect(c.out.result).toBe('timed out')
  })

  it('setAwakeTimeout keeps it waiting: the answer one second after the wake is taken', () => {
    const m = machine()
    const c = call(15_000, m.awakeTimer)
    m.awake(2_000)
    m.sleep(11 * MIN)
    m.awake(1_000)
    c.answer()
    expect(c.out.result).toBe('answered')
  })

  it('a wait the machine slept through ends after its awake time, and no sooner than the grace after the wake', () => {
    const m = machine()
    let fired = false
    m.awakeTimer(() => { fired = true }, 10_000)
    m.awake(9_000)
    m.sleep(20 * MIN)
    // 1 s of its own time is left, but the wake gives it the grace.
    m.awake(AFTER_WAKE_GRACE_MS - 1_000)
    expect(fired).toBe(false)
    m.awake(1_500)
    expect(fired).toBe(true)
  })

  it('a long wait keeps the awake time it had not had at the sleep', () => {
    const m = machine()
    let fired = false
    m.awakeTimer(() => { fired = true }, 70_000)
    m.awake(10_000)
    m.sleep(15 * MIN)
    m.awake(59_000)
    expect(fired).toBe(false)
    m.awake(1_500)
    expect(fired).toBe(true)
  })

  it('after a wake the inner wait still ends first: a host dial, the self-call around it, the daemon relay, the session socket', () => {
    const m = machine()
    const order: string[] = []
    // Nested as with no sleep (a 5 s dial in a 10 s self-call in the 20 s relay in the 30 s socket wait),
    // and each with less of its own time left at the wake than its grace: only the graces order them.
    setAwakeTimeout(() => order.push('dial'), 5_000, m.timers)
    setAwakeTimeout(() => order.push('self-call'), 10_000, { ...m.timers, graceMs: AFTER_WAKE_SELF_CALL_GRACE_MS })
    setAwakeTimeout(() => order.push('relay'), 20_000, { ...m.timers, graceMs: AFTER_WAKE_RELAY_GRACE_MS })
    setAwakeTimeout(() => order.push('socket'), 30_000, { ...m.timers, graceMs: AFTER_WAKE_CALLER_GRACE_MS })
    m.awake(4_000)
    m.sleep(15 * MIN)
    m.awake(AFTER_WAKE_GRACE_MS - 100)
    expect(order).toEqual([])
    m.awake(AFTER_WAKE_SELF_CALL_GRACE_MS - AFTER_WAKE_GRACE_MS)
    expect(order).toEqual(['dial'])
    m.awake(AFTER_WAKE_RELAY_GRACE_MS - AFTER_WAKE_SELF_CALL_GRACE_MS)
    expect(order).toEqual(['dial', 'self-call'])
    m.awake(AFTER_WAKE_CALLER_GRACE_MS - AFTER_WAKE_RELAY_GRACE_MS)
    expect(order).toEqual(['dial', 'self-call', 'relay'])
    m.awake(1_000)
    expect(order).toEqual(['dial', 'self-call', 'relay', 'socket'])
    // Strictly larger, layer by layer.
    expect(AFTER_WAKE_GRACE_MS).toBeLessThan(AFTER_WAKE_SELF_CALL_GRACE_MS)
    expect(AFTER_WAKE_SELF_CALL_GRACE_MS).toBeLessThan(AFTER_WAKE_RELAY_GRACE_MS)
    expect(AFTER_WAKE_RELAY_GRACE_MS).toBeLessThan(AFTER_WAKE_CALLER_GRACE_MS)
  })

  it('with no sleep it fires at its time, as setTimeout does', () => {
    const m = machine()
    let fired = false
    m.awakeTimer(() => { fired = true }, 10_000)
    m.awake(9_999)
    expect(fired).toBe(false)
    m.awake(1)
    expect(fired).toBe(true)
  })

  it('where the monotonic clock counts sleep too (Node), nothing reads as sleep and it ends at the wake as before', () => {
    const m = machine()
    let fired = false
    m.awakeTimer(() => { fired = true }, 10_000)
    m.sleep(11 * MIN, true)
    expect(fired).toBe(true)
  })

  for (const ms of [10_000, 70_000]) {
    it(`a machine that dark-wakes for three seconds at a time ends a ${ms / 1000} s wait nothing answers within its wall ceiling`, () => {
      const m = machine()
      let firedAt = -1
      m.awakeTimer(() => { firedAt = m.wall }, ms)
      const armedAt = m.wall
      let firstWake = -1
      for (let wakes = 0; firedAt < 0 && wakes < 200; wakes++) {
        m.sleep(12 * MIN)
        if (firstWake < 0) firstWake = m.wall
        m.awake(3_000)
      }
      expect(firedAt).toBeGreaterThan(0)
      // Never past the ceiling after the first wake, but for the sleep it ended in (2026-11-28 review:
      // without it, the 70 s wait stayed open about 10 hours of wall time).
      expect(firedAt - firstWake).toBeLessThanOrEqual(AWAKE_WALL_FACTOR * ms + AWAKE_WALL_CAP_MS + 12 * MIN + 3_000)
      expect(firedAt - armedAt).toBeLessThan(60 * MIN) // wall-clock-ok: m.wall is the test's own clock, moved by sleep() and awake()
    })
  }

  it('a steady machine after one long sleep still gives a wait its awake time: the ceiling counts from the wake', () => {
    const m = machine()
    let fired = false
    m.awakeTimer(() => { fired = true }, 70_000)
    m.awake(10_000)
    m.sleep(3 * 60 * MIN)
    m.awake(59_000)
    expect(fired).toBe(false)
    m.awake(1_500)
    expect(fired).toBe(true)
  })

  it('a wall clock step never moves the awake count: back, no sleep is read; forward, at most a grace', () => {
    const m = machine()
    // A sleep before the wait was armed, then the clock set back over it.
    m.sleep(20 * MIN)
    const mark = armAwake()
    m.awake(5_000)
    m.step(-30 * MIN)
    expect(awakeLeftMs(mark, 10_000)).toBe(0)
    let fired = false
    const m2 = machine()
    m2.awakeTimer(() => { fired = true }, 10_000)
    m2.awake(9_000)
    // Set forward an hour: it reads as a sleep, so a grace after it, but no awake time is lost or added.
    m2.step(60 * MIN)
    expect(fired).toBe(false)
    m2.awake(AFTER_WAKE_GRACE_MS + 100)
    expect(fired).toBe(true)
  })

  it('cleared, it never fires, across a sleep too', () => {
    const m = machine()
    let fired = false
    const t = m.awakeTimer(() => { fired = true }, 10_000)
    m.sleep(11 * MIN)
    t.clear()
    m.awake(AFTER_WAKE_GRACE_MS * 2)
    expect(fired).toBe(false)
  })

  it('awakeTimeoutSignal aborts with a TimeoutError once its time passed awake, not at the wake', () => {
    const m = machine()
    const signal = awakeTimeoutSignal(10_000, m.timers)
    m.awake(5_000)
    m.sleep(30 * MIN)
    expect(signal.aborted).toBe(false)
    m.awake(AFTER_WAKE_GRACE_MS + 1)
    expect(signal.aborted).toBe(true)
    expect((signal.reason as Error).name).toBe('TimeoutError')
  })

  it('awakeLeftMs is 0 for a wait with no sleep in it (its own timer judges it)', () => {
    const m = machine()
    const at = armAwake()
    m.awake(30_000)
    expect(awakeLeftMs(at, 10_000)).toBe(0)
    m.sleep(10 * MIN)
    expect(awakeLeftMs(at, 10_000)).toBe(AFTER_WAKE_GRACE_MS)
    expect(awakeLeftMs(at, 100_000)).toBe(70_000)
  })
})
