/**
 * What a test uses instead of holding elapsed wall clock under a fixed number
 * (tests/helpers/wall-clock-bound.ts says why; tests/core/wall-clock-bound-ratchet.test.ts enforces it).
 */
// No top-level `vitest` import: Playwright specs import never() and timeBase() from here, and
// loading vitest under Playwright's runner throws (both define the jest matchers symbol).
import { existsSync, readFileSync } from 'node:fs'

/** The real timer, taken as this module loads: a poll here still runs while a test fakes setTimeout or spies on it. */
const realSetTimeout = globalThis.setTimeout

/** A promise that never settles: the wrong path waits on it, so a hang outlasts the test's own timeout. */
export function never<T = never>(): Promise<T> {
  return new Promise<T>(() => { /* never settles */ })
}

/**
 * Waits until `ready()` holds, with no deadline of its own: a wait for an event that must come (a
 * lease running out, a round of a watch, a write landing) fails on the test's own timeout, never on
 * a span of wall clock a busy machine outlasts (`until(fn, 10_000)` failed at random under load).
 * Never for a wait whose length is the claim. When the test fails while it still waits, it says
 * what it waited for (and `show()`), and it stops polling once the test is over. Its poll runs on
 * the real timer, so it works while the test fakes setTimeout.
 */
export async function eventually(what: string, ready: () => unknown, show?: () => unknown, everyMs = 50): Promise<void> {
  const { onTestFailed, onTestFinished } = await import('vitest')
  let waiting = true
  let over = false
  try {
    onTestFailed(() => { if (waiting) console.error(`still waiting for ${what}${show ? `: ${JSON.stringify(show())}` : ''}`) })
    onTestFinished(() => { over = true })
  } catch { /* outside a test (a hook): the hook's own timeout bounds it */ }
  try {
    while (!(await ready())) {
      if (over) throw new Error(`the test ended while waiting for ${what}`)
      await new Promise((r) => realSetTimeout(r, everyMs))
    }
  } finally {
    waiting = false
  }
}

/**
 * Whether process `pid` still runs. One that exited but is not reaped yet (a zombie: an orphan's
 * reaper, the container's init, runs late on a busy machine) is gone, where `kill(pid, 0)` alone
 * still finds it. Without /proc (macOS) kill(0) is all there is.
 */
export function processRuns(pid: number): boolean {
  try { process.kill(pid, 0) } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' }
  try {
    // Field 3 of /proc/<pid>/stat, after the command in parentheses: Z is a zombie, X dead.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return !/^\s*[ZX]\b/.test(stat.slice(stat.lastIndexOf(')') + 1))
  } catch {
    return !existsSync('/proc/self/stat')
  }
}

/**
 * How long `fn` takes on this machine right now: the fastest of `runs` passes, at least 1 ms.
 * A test compares its work with this base (`expect(took).toBeLessThan(40 * base)`), so a busy
 * machine slows both alike and only work that grew out of proportion fails.
 */
export async function timeBase(fn: () => unknown, runs = 3): Promise<number> {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    await fn()
    best = Math.min(best, performance.now() - t0)
  }
  return Math.max(1, best)
}

/**
 * How many times longer `run` takes on one input 10x long than on ten inputs 1x long, timed on the
 * same machine. Both cover the same amount of text, so linear work costs about the same (1x) and a
 * rescan per item about 10x (`expect(await growth(input, render, 200)).toBeLessThan(3)`). Each side is
 * timed as a mean over a span of repeated calls (timePerCall), the two sides interleaved, best of
 * `rounds`: a busy machine slows both alike, and one preempted call cannot tip the ratio. Every call
 * gets its own copy (a salt at the end), so no cache answers it; keep both sizes on the same side of
 * any cache's size limit.
 */
export async function growth(input: (n: number) => string, run: (text: string) => unknown, n: number, rounds = 3): Promise<number> {
  const long = input(10 * n)
  const short = input(n)
  let salt = 0
  const onceLong = async () => { await run(`${long} ${salt++}`) }
  const tenShort = async () => { for (let k = 0; k < 10; k++) await run(`${short} ${salt++}`) }
  let bestLong = Infinity
  let bestShort = Infinity
  for (let r = 0; r < rounds; r++) {
    bestLong = Math.min(bestLong, await timePerCall(onceLong, 1))
    bestShort = Math.min(bestShort, await timePerCall(tenShort, 1))
  }
  return bestLong / bestShort
}

/**
 * How long one call of `fn` takes on this machine right now, for work quicker than timeBase's
 * 1 ms floor: calls it again and again for `spanMs`, and keeps the fastest per-call mean of `runs`
 * such spans. A growth check compares two sizes of the same work with it
 * (`expect(await timePerCall(big)).toBeLessThan(30 * await timePerCall(small))` for 10x the input),
 * so a busy machine slows both alike and only work that grows by more than its size fails.
 */
export async function timePerCall(fn: () => unknown, runs = 3, spanMs = 20): Promise<number> {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    let calls = 0
    const t0 = performance.now()
    let now = t0
    do { await fn(); calls++; now = performance.now() } while (now - t0 < spanMs)
    best = Math.min(best, (now - t0) / calls)
  }
  return best
}

/**
 * The delays of every timer `work` arms, and how it settled. A step bounded by a deadline the test
 * gives arms its timer for that deadline; one that ignored it would arm its own default. The delay
 * says which, where a span of wall clock under load says neither
 * (`expect(delays).toContain(150)`, or `expect(Math.max(...delays)).toBeLessThanOrEqual(50)`).
 */
export async function timersArmed<T>(work: () => Promise<T>): Promise<{ outcome: PromiseSettledResult<T>; delays: number[] }> {
  const { vi } = await import('vitest')
  const spy = vi.spyOn(globalThis, 'setTimeout')
  try {
    const [outcome] = await Promise.allSettled([work()])
    return { outcome, delays: spy.mock.calls.map(([, ms]) => Number(ms ?? 0)) }
  } finally {
    spy.mockRestore()
  }
}

/**
 * Watches the timers armed with one delay (a deadline some path waits on) until `stop()`: how many
 * were armed, how many ran out, and how many were armed only after one had run out. Which path a
 * step took reads off them: answered before its deadline ran out (`fired() === 0`), or asks made one
 * after the other, each waiting its own deadline (`armedLate() > 0`).
 */
export function watchTimers(delayMs: number): { armed: () => number; fired: () => number; armedLate: () => number; stop: () => void } {
  let armed = 0
  let fired = 0
  let armedLate = 0
  const original = globalThis.setTimeout
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== delayMs) return original(fn, ms, ...args)
    armed++
    if (fired > 0) armedLate++
    return original((...a: unknown[]) => { fired++; fn(...a) }, ms, ...args)
  }) as typeof setTimeout
  return { armed: () => armed, fired: () => fired, armedLate: () => armedLate, stop: () => { globalThis.setTimeout = original } }
}

/**
 * The delays of the timers that ran out while `work` ran, and how it settled. A step that waits on a
 * deadline returns when that deadline's timer runs out, so the longest one that ran out is the wait
 * that held it: under a caller's deadline it is at most what that caller left (a busy machine only
 * shortens what is left), where a forgotten one would be the step's own longer default
 * (`expect(Math.max(...ranOut)).toBeLessThanOrEqual(callerLeftMs)`). A timer still pending when
 * `work` settles is not counted, so a wait that never ran out says nothing here.
 */
export async function timersRanOut<T>(work: () => Promise<T>): Promise<{ outcome: PromiseSettledResult<T>; ranOut: number[] }> {
  const ranOut: number[] = []
  const original = globalThis.setTimeout
  let on = true
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    original((...a: unknown[]) => { if (on) ranOut.push(Number(ms ?? 0)); fn(...a) }, ms, ...args)) as typeof setTimeout
  try {
    const [outcome] = await Promise.allSettled([work()])
    return { outcome, ranOut: [...ranOut] }
  } finally {
    on = false
    globalThis.setTimeout = original
  }
}

/**
 * Runs `fn` with setTimeout faked and never advanced: a step that waits on any timer (a glide, a
 * deadline, a retry) never returns, so returning at all proves it waited on none. Other clocks
 * (Date, setImmediate, I/O) stay real.
 */
export async function withTimersStopped<T>(fn: () => Promise<T>): Promise<T> {
  const { vi, onTestFinished } = await import('vitest')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // A step that hangs (the failure this proves) never reaches `finally`: the test's end puts the
  // real timers back, so the tests after it in the file do not hang on a stopped clock.
  onTestFinished(() => { vi.useRealTimers() })
  try { return await fn() } finally { vi.useRealTimers() }
}

/** One parsed line of a session daemon's log. */
export type DaemonLogLine = Record<string, unknown> & { msg: string }

/**
 * A session daemon's log lines (`daemon-*.log` in its dir) logged at or after `since` (its clock is
 * this machine's), parsed, in order, until the first one `until` matches; that line itself excluded.
 * Waits for it as long as the test runs (a line that never comes fails on the test's own timeout,
 * not on a span of wall clock), or up to `timeoutMs` when given. Needs real timers. The daemon writes its log in order, so once that line is there every
 * line before it is too: a call that took the slow path (relayed, waited) logged it before its answer
 * (`expect(before.filter((l) => /waiting for/.test(l.msg))).toEqual([])`).
 */
export async function daemonLogUntil(dir: string, since: number, until: (l: DaemonLogLine) => boolean, timeoutMs = Infinity): Promise<DaemonLogLine[]> {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const read = (): DaemonLogLine[] => fs.readdirSync(dir).filter((n) => /^daemon-.*\.log$/.test(n)).sort()
    .flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n'))
    .flatMap((l) => {
      try {
        const j = JSON.parse(l) as Record<string, unknown>
        return typeof j.msg === 'string' && Date.parse(String(j.ts ?? '')) >= since ? [j as DaemonLogLine] : []
      } catch { return [] }
    })
  const by = Date.now() + timeoutMs
  for (;;) {
    const seen = read()
    const at = seen.findIndex(until)
    if (at >= 0) return seen.slice(0, at)
    if (Date.now() > by) throw new Error(`daemonLogUntil: no matching line in ${dir} since ${new Date(since).toISOString()}; last: ${seen.slice(-5).map((l) => l.msg).join(' | ')}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

/**
 * How many times longer one call of `big` takes than one call of `small`, both timed per call on
 * this machine right now (timePerCall), so a busy machine slows both alike. A growth check gives
 * `big` 100 times the input: linear work is about 100 times slower, quadratic about 10,000 times,
 * so `expect(await slowerBy(small, big)).toBeLessThan(1_000)` holds the line between them.
 */
export async function slowerBy(small: () => unknown, big: () => unknown): Promise<number> {
  const base = await timePerCall(small)
  return (await timePerCall(big)) / Math.max(base, 1e-6)
}

/** A Playwright page or frame (only its `evaluate` is used, so this file needs no Playwright import). */
interface BrowserTarget { evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R> }

/**
 * In a browser page or frame (Playwright specs): from now on, every timer the page's own code arms
 * for longer than `overMs` (setTimeout and setInterval) waits ten minutes instead, until the returned
 * undo runs. A step claimed to show "within about a second" then shows only by a path with no slow
 * timer on it (a push, a click's own render); a path that waited on a poll, a debounce or a fallback
 * check outlasts the test, which fails on its own timeout. The delays it changes are the ones the code
 * hands its timers, which load never changes, where a span of wall clock under load says nothing.
 * Timers armed before stay as they were; a reload drops it.
 */
export async function stretchTimersOver(target: BrowserTarget, overMs: number): Promise<() => Promise<void>> {
  await target.evaluate((over: number) => {
    type Stretch = { over: number }
    const w = window as unknown as { __wallClockStretch?: Stretch }
    if (!w.__wallClockStretch) {
      const s: Stretch = { over: Infinity }
      w.__wallClockStretch = s
      const st = window.setTimeout.bind(window)
      const si = window.setInterval.bind(window)
      const ms = (d: unknown) => (typeof d === 'number' && d > s.over ? 600_000 : d) as number | undefined
      window.setTimeout = ((fn: TimerHandler, d?: number, ...a: unknown[]) => st(fn, ms(d), ...a)) as typeof window.setTimeout
      window.setInterval = ((fn: TimerHandler, d?: number, ...a: unknown[]) => si(fn, ms(d), ...a)) as typeof window.setInterval
    }
    w.__wallClockStretch.over = over
  }, overMs)
  return async () => {
    await target.evaluate(() => {
      const s = (window as unknown as { __wallClockStretch?: { over: number } }).__wallClockStretch
      if (s) s.over = Infinity
    }, null).catch(() => undefined)
  }
}
