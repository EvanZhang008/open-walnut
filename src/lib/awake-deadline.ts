/**
 * Deadlines that count the time this machine was awake, not the time it slept.
 *
 * Under Bun on macOS a timer counts system sleep: one armed before the lid closed fires the
 * moment the Mac wakes, however little of its time passed awake. 2026-11-28, a Mac asleep on
 * battery that dark-woke every 10 to 20 minutes: at the 08:13:41Z wake (679 s asleep) a 120 s
 * file read, a 14 s host.preflight, a 15 s leader.claim and a 120 s model turn all timed out
 * within 200 ms of the wake line, and 15 of the 18 failed Walnut tool calls of that night came
 * within 30 s of a wake (`hub_timeout` from the daemon's relay to its server, `no_daemon` from
 * the session's socket wait, a host dial's `dial timeout`). The other side never had a chance to
 * answer: both ends of a loopback link slept together.
 *
 * Sleep is what lib/sleep-ledger.ts sees: process.hrtime stops while the machine is suspended
 * (Bun on macOS, and Linux), the wall clock does not, so their difference is sleep. That works in
 * every process (the server, the daemon, the CLI), with no monitor running: the ledger looks at
 * its clocks when a wait is armed and when it fires. Where the monotonic clock counts sleep too
 * (Node on Apple Silicon) nothing reads as sleep and every wait ends as it did before.
 *
 * A wait the machine slept through ends only once it ran its whole time awake, and never sooner
 * than AFTER_WAKE_GRACE_MS after the latest wake (a remote link redials, a loaded server catches
 * up), up to AFTER_WAKE_EXTRA_MAX_MS awake past its own time: a machine that dark-wakes for three
 * seconds at a time still ends a wait nothing answers.
 *
 * Use setAwakeTimeout for a new timeout, awakeTimeoutSignal for a fetch, and awakeLeftMs where a
 * timer of its own already re-arms (the daemon connection's command timeout). The class is pinned
 * by tests/lib/awake-deadline-ratchet.test.ts.
 *
 * No Walnut imports: the CLI bundle and the daemon carry this file.
 */
import { noteSleepSinceLastLook, sleepIntervals, sleepLedgerNow, sleptBetween } from './sleep-ledger.js'

/**
 * After a wake, a wait in flight has at least this much awake time left: the innermost waits (a
 * server's call to its own API, its command to a host daemon, a host dial). The waits around them
 * get more, so the inner one still answers first, as it does with no sleep: a daemon's relay to its
 * server AFTER_WAKE_RELAY_GRACE_MS, a session's call on its daemon socket AFTER_WAKE_CALLER_GRACE_MS
 * (the relay's, plus the slack the socket keeps past the relay, gateway-request.ts).
 */
export const AFTER_WAKE_GRACE_MS = 15_000
export const AFTER_WAKE_RELAY_GRACE_MS = 20_000
export const AFTER_WAKE_CALLER_GRACE_MS = 30_000
/** The most awake time a wake adds past a wait's own time. */
export const AFTER_WAKE_EXTRA_MAX_MS = 60_000

/** Arm a wait now: the clocks are looked at, so a sleep from here on is told from one before. Returns the wall time. */
export function armAwake(): number {
  noteSleepSinceLastLook()
  return sleepLedgerNow()
}

/** Milliseconds this machine slept since `since` (wall clock), as far as this process saw. */
export function sleptSince(since: number): number {
  return sleptBetween(since, sleepLedgerNow())
}

/**
 * How much longer a wait of `ms` armed at `armedAt` (armAwake) must run: 0 when it has had its
 * time, or when the machine never slept in it (the caller's own timer judges that wait, as before).
 * A wait slept through gets back the awake time it has not had, and at least `graceMs` after the
 * latest wake, while it has run less than AFTER_WAKE_EXTRA_MAX_MS awake past `ms`.
 */
export function awakeLeftMs(armedAt: number, ms: number, graceMs = AFTER_WAKE_GRACE_MS): number {
  const now = sleepLedgerNow()
  const slept = sleepIntervals(armedAt, now)
  if (slept.length === 0) return 0
  let asleep = 0
  for (const s of slept) asleep += s.end - s.start
  const awake = Math.max(0, now - armedAt - asleep)
  let left = ms - awake
  if (awake < ms + AFTER_WAKE_EXTRA_MAX_MS) left = Math.max(left, graceMs - (now - slept[slept.length - 1].end))
  return Math.max(0, Math.ceil(left))
}

export interface AwakeTimer {
  /** Stop the wait: `fn` never runs. */
  clear(): void
  /** The wait does not keep the process alive (as a timer's unref). */
  unref(): AwakeTimer
}

/** The timer a wait re-arms on (tests give their own scheduler), and its grace after a wake. */
export type AwakeOpts = {
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  graceMs?: number
}

/** setTimeout, counted in awake time (awakeLeftMs): `fn` runs once the wait had its time awake. */
export function setAwakeTimeout(fn: () => void, ms: number, timers: AwakeOpts = {}): AwakeTimer {
  const set = timers.setTimer ?? ((f: () => void, d: number) => setTimeout(f, d))
  const clear = timers.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const armedAt = armAwake()
  let handle: unknown
  let weak = false
  let cleared = false
  const arm = (d: number) => {
    handle = set(fire, Math.max(1, d))
    if (weak) (handle as { unref?: () => void } | undefined)?.unref?.()
  }
  function fire(): void {
    if (cleared) return
    const left = awakeLeftMs(armedAt, ms, timers.graceMs)
    if (left > 0) return arm(left)
    cleared = true
    fn()
  }
  arm(ms)
  const timer: AwakeTimer = {
    clear() { cleared = true; clear(handle) },
    unref() { weak = true; (handle as { unref?: () => void } | undefined)?.unref?.(); return timer },
  }
  return timer
}

/**
 * AbortSignal.timeout, counted in awake time: aborts with a `TimeoutError` once `ms` passed awake.
 * Its timer keeps no process alive, as AbortSignal.timeout's does not.
 */
export function awakeTimeoutSignal(ms: number, timers: AwakeOpts = {}): AbortSignal {
  const ctl = new AbortController()
  setAwakeTimeout(() => ctl.abort(new DOMException(`The operation timed out after ${ms}ms`, 'TimeoutError')), ms, timers).unref()
  return ctl.signal
}

/**
 * How long a wait has run while the machine was awake, read at each look (a poll loop's bound,
 * link-wait.ts). A look `jumpMs` or more after the one before counts only `jumpCountMs`: where the
 * monotonic clock counts sleep too (Node's hrtime on macOS) a poll that late was asleep, or frozen,
 * and a wait whose every look is that slow still ends.
 */
export function awakeStopwatch(jumpMs = Infinity, jumpCountMs = 0, now: () => number = sleepLedgerNow): { ms(): number } {
  let last = now()
  let awake = 0
  return {
    ms() {
      const t = now()
      const span = Math.max(0, t - last)
      const up = span - sleptBetween(last, t)
      awake += up < jumpMs ? Math.max(0, up) : Math.min(up, jumpCountMs)
      last = t
      return awake
    },
  }
}
