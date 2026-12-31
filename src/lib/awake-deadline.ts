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
 * than a grace after the latest wake (a remote link redials, a loaded server catches up), up to
 * AFTER_WAKE_EXTRA_MAX_MS awake past its own time. Awake time is the monotonic clock's own
 * difference: the ledger only says whether a sleep came and when the latest wake was, so a step of
 * the wall clock never adds or removes awake time (a step forward reads as a sleep, which can only
 * add a grace). A wall clock ceiling bounds a wait that dark wakes keep alive: it ends at the latest
 * AWAKE_WALL_FACTOR times its own time plus AWAKE_WALL_CAP_MS after the first wake it saw.
 *
 * Use setAwakeTimeout for a new timeout, awakeTimeoutSignal for a fetch, and awakeLeftMs where a
 * timer of its own already re-arms (the daemon connection's command timeout). The class is pinned
 * by tests/lib/awake-deadline-ratchet.test.ts.
 *
 * No Walnut imports: the CLI bundle and the daemon carry this file.
 */
import type { execFile } from 'node:child_process'
import { noteSleepSinceLastLook, sleepIntervals, sleepLedgerMonoNow, sleepLedgerNow, sleptBetween, wakesWithoutSleep } from './sleep-ledger.js'

/**
 * After a wake, a wait in flight has at least this much awake time left. Each wait around another
 * gets strictly more, so the inner one still ends first, as it does with no sleep:
 *  - AFTER_WAKE_GRACE_MS, the innermost: a host dial, a command to a host daemon, a host's read;
 *  - AFTER_WAKE_SELF_CALL_GRACE_MS: a server's call to its own API, whose routes make those;
 *  - AFTER_WAKE_RELAY_GRACE_MS: a daemon's relay to its server, which makes that self-call;
 *  - AFTER_WAKE_CALLER_GRACE_MS: a session's call on its daemon socket (the relay's, plus the
 *    slack the socket keeps past the relay, gateway-request.ts).
 */
export const AFTER_WAKE_GRACE_MS = 15_000
export const AFTER_WAKE_SELF_CALL_GRACE_MS = 18_000
export const AFTER_WAKE_RELAY_GRACE_MS = 20_000
export const AFTER_WAKE_CALLER_GRACE_MS = 30_000
/** The most awake time a wake adds past a wait's own time. */
export const AFTER_WAKE_EXTRA_MAX_MS = 60_000
/**
 * The wall clock ceiling, from the first wake a wait saw: AWAKE_WALL_FACTOR times its own time plus
 * AWAKE_WALL_CAP_MS. 2026-11-28 the Mac slept 7 to 17 minutes between dark wakes of a few seconds:
 * 20 minutes takes a wait through the next dark wake as well, where a loopback answer lands in its
 * first second, and twice its own time keeps a long wait (a 10 minute host run) its time on a steady
 * machine. Past it a wait ends as a plain timer would; the caller's lost-call path takes over. Without
 * it a 70 s wait that each dark wake grants a grace could stay open about 10 hours of wall time.
 */
export const AWAKE_WALL_FACTOR = 2
export const AWAKE_WALL_CAP_MS = 20 * 60_000

/** Where a wait began on both clocks (armAwake). */
export interface AwakeMark { readonly wall: number; readonly mono: number }

/** Arm a wait now: the clocks are looked at, so a sleep from here on is told from one before. */
export function armAwake(): AwakeMark {
  noteSleepSinceLastLook()
  return { wall: sleepLedgerNow(), mono: sleepLedgerMonoNow() }
}

/** This machine slept since `mark`, as far as this process saw. */
export function sleptSince(mark: AwakeMark): boolean {
  return sleepIntervals(mark.wall, sleepLedgerNow()).length > 0
}

/** This machine woke since `mark`: from a sleep, or a dark wake that turned full with none (sleep-ledger.ts wakesWithoutSleep). */
function wokeSince(mark: AwakeMark): boolean {
  return sleptSince(mark) || wakesWithoutSleep(mark.wall, sleepLedgerNow()).length > 0
}

/** How long this machine was awake since `mark`, on the monotonic clock (a wall clock step moves none of it). */
export function awakeSinceMs(mark: AwakeMark): number {
  return Math.max(0, sleepLedgerMonoNow() - mark.mono)
}

/**
 * How much longer a wait of `ms` armed at `mark` must run: 0 when it has had its time, or when the
 * machine never slept in it (the caller's own timer judges that wait, as before). A wait slept
 * through gets back the awake time it has not had, and at least `graceMs` after the latest wake,
 * while it has run less than AFTER_WAKE_EXTRA_MAX_MS awake past `ms`, and never past its wall
 * ceiling (AWAKE_WALL_FACTOR, AWAKE_WALL_CAP_MS), unless it has none (AwakeOpts.wallCeiling).
 */
export function awakeLeftMs(mark: AwakeMark, ms: number, graceMs = AFTER_WAKE_GRACE_MS, wallCeiling = true): number {
  const wall = sleepLedgerNow()
  const slept = sleepIntervals(mark.wall, wall)
  // A full wake that ended a dark wake with no sleep is a wake too: the grace runs from it.
  const wakes = [...slept.map((s) => s.end), ...wakesWithoutSleep(mark.wall, wall)]
  if (wakes.length === 0) return 0
  // Awake time on the monotonic clock alone: a step of the wall clock moves none of it.
  const awake = Math.max(0, sleepLedgerMonoNow() - mark.mono)
  const ceilingLeft = !wallCeiling ? Infinity : Math.min(...wakes) + AWAKE_WALL_FACTOR * ms + AWAKE_WALL_CAP_MS - wall
  let left = ms - awake
  if (awake < ms + AFTER_WAKE_EXTRA_MAX_MS) left = Math.max(left, graceMs - (wall - Math.max(...wakes)))
  return Math.max(0, Math.ceil(Math.min(left, ceilingLeft)))
}

/**
 * What is left of a budget of `ms` armed at `mark`, for a loop that reads it at each look: its awake
 * time left, or, once the machine slept in it, awakeLeftMs's (at least `graceMs` after the latest
 * wake). The same deadline setAwakeTimeout keeps, so a loop and the timer inside it never disagree
 * (2026-12-17 17:33:46Z: two host reads begun in a dark wake answered 503 with under a second of
 * their dial's awake time left, 3 s before the link came back; the dial's own timer had the grace).
 */
export function awakeBudgetLeftMs(mark: AwakeMark, ms: number, graceMs = AFTER_WAKE_GRACE_MS): number {
  return wokeSince(mark) ? awakeLeftMs(mark, ms, graceMs) : ms - awakeSinceMs(mark)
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
  /** False: no wall clock ceiling, for local work nobody waits on, which goes on where it was after a night asleep. */
  wallCeiling?: boolean
}

/** setTimeout, counted in awake time (awakeLeftMs): `fn` runs once the wait had its time awake. */
export function setAwakeTimeout(fn: () => void, ms: number, timers: AwakeOpts = {}): AwakeTimer {
  const set = timers.setTimer ?? ((f: () => void, d: number) => setTimeout(f, d))
  const clear = timers.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const mark = armAwake()
  let handle: unknown
  let weak = false
  let cleared = false
  const arm = (d: number) => {
    handle = set(fire, Math.max(1, d))
    if (weak) (handle as { unref?: () => void } | undefined)?.unref?.()
  }
  function fire(): void {
    if (cleared) return
    const left = awakeLeftMs(mark, ms, timers.graceMs, timers.wallCeiling)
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
 * A short helper's output (git, ps) through `run`, an execFile, or its error; given up on once `ms`
 * passed awake, or once `signal` aborts. Giving up sends it SIGTERM and rejects at once, never after
 * its pipes close: what it started may hold them for as long as it likes (git's own ssh on a link that
 * hangs), and a child started on the spawn pool's thread has no pipes here to close. `input` goes to its stdin.
 */
export function execFileAwake(
  run: typeof execFile, file: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; maxBuffer?: number },
  limits: { ms: number; signal?: AbortSignal; input?: string },
): Promise<string> {
  return new Promise((resolve, reject) => {
    let timer: AwakeTimer | undefined
    let ended = false
    const settle = (): boolean => {
      if (ended) return false
      ended = true
      timer?.clear()
      limits.signal?.removeEventListener('abort', onAbort)
      return true
    }
    const giveUp = (why: string) => {
      if (!settle()) return
      try { child.kill('SIGTERM') } catch { /* gone */ }
      try { child.stdout?.destroy(); child.stderr?.destroy() } catch { /* gone */ }
      reject(new Error(`${file} ${args[0] ?? ''}: ${why}`))
    }
    const onAbort = () => giveUp('stopped')
    const child = run(file, args, { ...options, encoding: 'utf8' }, (err, stdout) => {
      if (!settle()) return
      if (err) reject(err); else resolve(String(stdout))
    })
    if (ended) return
    timer = setAwakeTimeout(() => giveUp(`no answer in ${limits.ms} ms`), limits.ms, { wallCeiling: false })
    if (limits.signal?.aborted) return onAbort()
    limits.signal?.addEventListener('abort', onAbort, { once: true })
    if (limits.input !== undefined) {
      child.stdin?.on('error', () => { /* it ended early: its exit code says why */ })
      child.stdin?.end(limits.input)
    }
  })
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
