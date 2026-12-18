/**
 * The app's timers under the test's hand, for the rig that counts what a step draws (panel-rig.ts).
 *
 * A step is judged with everything it set off: a hold that ends 700 ms later, a first check held
 * 3 s, a poll that asks again after 2 s. Waiting those out on the real clock made a step's wait a
 * guess (a draw that came later than the wait was read against the next step, or not at all), and
 * made the tests as slow as the waits. Here `setTimeout` and `setInterval` are this module's: a
 * timer runs when the rig moves the app's time on (`advance`), in the order a browser would run
 * them, and no real time passes for it.
 *
 * The date is not this module's: the test files hold it still (vitest's own fake Date), so a
 * "5 min ago" reads the same at every look. Promises are real: after each timer that runs, one
 * turn of the real event loop lets what it started (a fetch answered, a `then`) go on.
 *
 * A timer set for longer than a step's span is no step's consequence (an hourly look at a clock,
 * a request's deadline): left to run with the app's time it would fall due in whichever step
 * came an hour on, and what it draws be read against that one. Such a timer waits apart, and runs
 * when the test says so (`runLong`: a step of its own, judged as any other). Each is kept by where
 * it was set (`longTimers`): the tests list those and why no step waits for them, so a new longer
 * timer in a panel is seen.
 */

type Fn = (...args: unknown[]) => void
interface AppTimer { id: number; at: number; every: number | null; fn: Fn; args: unknown[]; long: boolean }

const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, setImmediate: globalThis.setImmediate }

const clock = {
  held: false,
  /** The app's time, in ms since the timers were taken. */
  now: 0,
  seq: 1_000_000,
  timers: new Map<number, AppTimer>(),
  /** A timer longer than this is noted by where it was set. */
  longFrom: Number.POSITIVE_INFINITY,
  long: new Map<string, number>(),
}

/** Where a timer was set: the file and the function of the first frame that is the app's (or a package's name). */
function setFrom(): string {
  for (const line of (new Error().stack ?? '').split('\n').slice(1)) {
    const m = /at (?:async )?([\w$.<>]+)? ?\(?([^()\s]+):\d+:\d+\)?\s*$/.exec(line)
    if (!m || /\/tests\/web\/helpers\//.test(m[2]!)) continue
    const pkg = /node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(m[2]!)
    if (pkg) return pkg[1]!
    const fn = m[1] && !/^<|^Object\.|^Timeout\./.test(m[1]) ? ` ${m[1].replace(/\d+$/, '')}` : ''
    return `${m[2]!.slice(m[2]!.lastIndexOf('/') + 1).replace(/\?.*$/, '')}${fn}`
  }
  return '(unknown)'
}

function set(fn: unknown, delay: unknown, args: unknown[], repeat: boolean): number {
  const ms = Math.max(0, Number(delay) || 0)
  const long = ms > clock.longFrom
  if (long) {
    const from = setFrom()
    clock.long.set(from, Math.max(clock.long.get(from) ?? 0, ms))
  }
  const id = ++clock.seq
  clock.timers.set(id, { id, at: clock.now + ms, every: repeat ? Math.max(1, ms) : null, fn: fn as Fn, args, long })
  return id
}

/**
 * Take `setTimeout`, `setInterval` and their clears, from here on. Call before the app's modules
 * load. `longFrom`: the span a step is given; a timer set for longer waits for `runLong`.
 */
export function holdTimers(longFrom: number): void {
  if (clock.held) return
  clock.held = true
  clock.longFrom = longFrom
  const g = globalThis as unknown as Record<string, unknown>
  g.setTimeout = (fn: unknown, delay?: unknown, ...args: unknown[]) => set(fn, delay, args, false)
  g.setInterval = (fn: unknown, delay?: unknown, ...args: unknown[]) => set(fn, delay, args, true)
  // A handle from before the timers were taken (or a library's own) is the real clock's.
  const clear = (was: (id: never) => void) => (id: unknown) => { if (typeof id !== 'number' || !clock.timers.delete(id)) was(id as never) }
  g.clearTimeout = clear(real.clearTimeout as (id: never) => void)
  g.clearInterval = clear(real.clearInterval as (id: never) => void)
}

/** Give the timers back to the runtime; what was still waiting is dropped. */
export function releaseTimers(): void {
  if (!clock.held) return
  clock.held = false
  clock.timers.clear()
  Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval })
}

/** One turn of the real event loop: what a timer started with a promise goes on. */
const turn = () => new Promise<void>((done) => real.setImmediate(done))

/**
 * The app's time moves on by `ms`: every timer due in it runs, earliest first (set first, among
 * those due together), one a turn of the event loop. A timer set by one that ran is run too when
 * it falls due inside the same `ms`. One that throws is thrown again as an uncaught error, as a
 * browser reports it. A timer set for longer than a step's span is left waiting (`runLong`).
 */
export async function advance(ms: number): Promise<void> {
  const end = clock.now + ms
  for (;;) {
    let next: AppTimer | null = null
    for (const t of clock.timers.values()) if (!t.long && t.at <= end && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t
    if (!next) break
    clock.now = Math.max(clock.now, next.at)
    await run(next)
  }
  clock.now = end
  await turn()
}

async function run(timer: AppTimer): Promise<void> {
  if (timer.every === null) clock.timers.delete(timer.id)
  else timer.at = clock.now + timer.every
  try { timer.fn(...timer.args) } catch (e) { queueMicrotask(() => { throw e }) }
  await turn()
}

/**
 * Every timer set for longer than a step's span that waits now runs, once each, in the order
 * they were set: the hour has passed, the deadline has come. How many ran.
 */
export async function runLong(): Promise<number> {
  const due = [...clock.timers.values()].filter((t) => t.long).sort((a, b) => a.id - b.id)
  for (const timer of due) if (clock.timers.has(timer.id)) await run(timer)
  return due.length
}

/** Every place that set a timer for longer than a step's span since the timers were taken, with the longest it set (ms). */
export function longTimers(): Record<string, number> {
  return Object.fromEntries([...clock.long].sort(([a], [b]) => a.localeCompare(b)))
}

/** How many timers wait now. */
export function timersWaiting(): number {
  return clock.timers.size
}
