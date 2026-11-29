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
  AFTER_WAKE_CALLER_GRACE_MS, AFTER_WAKE_EXTRA_MAX_MS, AFTER_WAKE_GRACE_MS, AFTER_WAKE_RELAY_GRACE_MS, armAwake, awakeLeftMs, awakeTimeoutSignal, setAwakeTimeout, type AwakeOpts,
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

  it('after a wake the inner wait still ends first: a server self-call, then the daemon relay, then the session socket', () => {
    const m = machine()
    const order: string[] = []
    // As with no sleep: the self-call's 10 s inside the relay's 20 s inside the socket's 30 s.
    setAwakeTimeout(() => order.push('self-call'), 10_000, m.timers)
    setAwakeTimeout(() => order.push('relay'), 20_000, { ...m.timers, graceMs: AFTER_WAKE_RELAY_GRACE_MS })
    setAwakeTimeout(() => order.push('socket'), 30_000, { ...m.timers, graceMs: AFTER_WAKE_CALLER_GRACE_MS })
    m.awake(9_000)
    m.sleep(15 * MIN)
    m.awake(40_000)
    expect(order).toEqual(['self-call', 'relay', 'socket'])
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

  it('a machine that dark-wakes for three seconds at a time still ends a wait nothing answers', () => {
    const m = machine()
    let fired = false
    let awakeAtFire = -1
    let awake = 0
    m.awakeTimer(() => { fired = true; awakeAtFire = awake }, 10_000)
    for (let wakes = 0; !fired && wakes < 200; wakes++) { m.sleep(12 * MIN); m.awake(3_000); awake += 3_000 }
    expect(fired).toBe(true)
    // Bounded by its own time and the extra a wake may add, counted awake (it ends at the first wake past them).
    expect(awakeAtFire).toBeGreaterThanOrEqual(10_000 + AFTER_WAKE_EXTRA_MAX_MS)
    expect(awakeAtFire).toBeLessThanOrEqual(10_000 + AFTER_WAKE_EXTRA_MAX_MS + 3_000)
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
