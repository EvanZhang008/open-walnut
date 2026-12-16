/**
 * What a test uses instead of holding elapsed wall clock under a fixed number
 * (tests/helpers/wall-clock-bound.ts says why; tests/core/wall-clock-bound-ratchet.test.ts enforces it).
 */
// No top-level `vitest` import: Playwright specs import never() and timeBase() from here, and
// loading vitest under Playwright's runner throws (both define the jest matchers symbol).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { threadCpuMs } from './thread-cpu.js'

/** The real timer, taken as this module loads: a poll here still runs while a test fakes setTimeout or spies on it. */
const realSetTimeout = globalThis.setTimeout

/** Vitest's hooks, loaded only under vitest (never under Playwright, see above) and lazily, so a sync helper can use them. */
type TestHooks = { onTestFinished: (fn: () => void) => void }
let testHooks: TestHooks | null = null
const loadTestHooks = (): Promise<TestHooks | null> => (process.env.VITEST ? import('vitest').then((m) => (testHooks = m), () => null) : Promise.resolve(null))
void loadTestHooks()

/**
 * Runs `undo` when the running test ends, also when the test fails or hangs before its own `finally`
 * (the patch would stay for the rest of the file). Outside vitest, or outside a test (a hook), it does
 * nothing: the caller's own stop then is the only undo. `undo` must be safe to run twice.
 */
function atTestEnd(undo: () => void): void {
  const register = (h: TestHooks | null) => { try { h?.onTestFinished(undo) } catch { /* not inside a test */ } }
  if (testHooks) register(testHooks)
  else void loadTestHooks().then(register)
}

/**
 * Puts `wrapper` on globalThis.setTimeout in place of what is there; the returned undo puts that back,
 * once, also at the test's end (atTestEnd). An undo whose wrapper is no longer on top (another patch went
 * on after it) only turns it into a pass-through, so the later patch stays as it is.
 */
function patchSetTimeout(make: (original: typeof setTimeout, on: () => boolean) => typeof setTimeout): () => void {
  const original = globalThis.setTimeout
  let on = true
  const wrapper = make(original, () => on)
  globalThis.setTimeout = wrapper
  const undo = () => {
    if (!on) return
    on = false
    if (globalThis.setTimeout === wrapper) globalThis.setTimeout = original
  }
  atTestEnd(undo)
  return undo
}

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
    const cpu0 = threadCpuMs()
    let now = t0
    do { await fn(); calls++; now = performance.now() } while (now - t0 < spanMs)
    // The thread's own CPU where the runtime has the clock: a machine with every CPU busy takes
    // the thread off its core for whole slices, which wall time counts and the work never cost
    // (2026-12-03: growth checks failed with 48 spinners on 48 CPUs). The span stays on the wall.
    const cpu = threadCpuMs()
    const spent = cpu0 === undefined || cpu === undefined ? now - t0 : cpu - cpu0
    best = Math.min(best, Math.max(spent, 1e-6) / calls)
  }
  return best
}

/**
 * A clock for one piece of work compared with timePerCall's: the thread's CPU clock where the runtime
 * has one, else the wall clock, the same choice timePerCall makes. Both sides of a ratio read the
 * same clock, so a busy machine moves neither.
 */
export function workClockMs(): number {
  return threadCpuMs() ?? performance.now()
}

/**
 * The best of `runs` timings of `fn` on the CPU clock of another process (`pid`, such as a spawned
 * daemon that does the work), summed over all its threads, its GC helpers included, from the
 * scheduler's own count (/proc/<pid>/task/<tid>/schedstat, ns); the wall clock where there is no such
 * file (macOS). A machine with every CPU busy keeps that process waiting for a CPU, which wall time
 * counts and its work never cost (2026-12-03: a daemon's 3 MB rebuild took 7 ms idle and 99 ms with
 * 48 spinners on 48 CPUs, against 1.4 and 3.2 ms for a tenth of it).
 */
export async function timeOnProcess(pid: number, fn: () => unknown, runs = 3): Promise<number> {
  let best = Infinity
  for (let i = 0; i < runs; i++) {
    const cpu0 = processCpuMs(pid)
    const t0 = performance.now()
    await fn()
    const cpu = processCpuMs(pid)
    best = Math.min(best, cpu0 === undefined || cpu === undefined ? performance.now() - t0 : cpu - cpu0)
  }
  return Math.max(best, 1e-3)
}

function processCpuMs(pid: number): number | undefined {
  try {
    let ns = 0
    for (const tid of readdirSync(`/proc/${pid}/task`)) {
      try { ns += Number(readFileSync(`/proc/${pid}/task/${tid}/schedstat`, 'utf8').split(' ')[0]) } catch { /* a thread that ended */ }
    }
    return ns / 1e6
  } catch {
    return undefined
  }
}

/**
 * A beat on every turn of the event loop (setImmediate) until `stop()`, which answers the most of
 * this thread's CPU time spent between two turns: how long one piece of work held the loop. A loop
 * delay histogram (monitorEventLoopDelay) reads the wall clock between turns instead, which a machine
 * with every CPU busy fills with time the thread spent off its core (2026-12-03: a 6,500-task replica
 * round read 89 ms of loop delay with 48 spinners on 48 CPUs). The wall clock where the runtime has no
 * thread CPU clock.
 */
export function loopHoldMs(): { stop: () => number } {
  let running = true
  let last = workClockMs()
  let worst = 0
  const beat = (): void => {
    const now = workClockMs()
    worst = Math.max(worst, now - last)
    last = now
    if (running) setImmediate(beat)
  }
  setImmediate(beat)
  return { stop: () => { running = false; beat(); return worst } }
}


/**
 * The delays of every timer `work` arms, and how it settled. A step bounded by a deadline the test
 * gives arms its timer for that deadline; one that ignored it would arm its own default. The delay
 * says which, where a span of wall clock under load says neither
 * (`expect(delays).toContain(150)`, or `expect(Math.max(...delays)).toBeLessThanOrEqual(50)`).
 * `from`: count only the timers armed once it holds (a stream's pace from its first picture on).
 */
export async function timersArmed<T>(work: () => Promise<T>, o: { from?: () => boolean } = {}): Promise<{ outcome: PromiseSettledResult<T>; delays: number[] }> {
  const delays: number[] = []
  const undo = patchSetTimeout((original, on) => ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (on() && (!o.from || o.from())) delays.push(Number(ms ?? 0))
    return original(fn, ms, ...args)
  }) as typeof setTimeout)
  try {
    const [outcome] = await Promise.allSettled([work()])
    return { outcome, delays: [...delays] }
  } finally {
    undo()
  }
}

/**
 * Watches the timers armed with one delay (a deadline some path waits on) until `stop()` (or the test's
 * end): how many were armed, how many ran out, and how many were armed only after one had run out.
 * Which path a step took reads off them: answered before its deadline ran out (`fired() === 0`), or
 * asks made one after the other, each waiting its own deadline (`armedLate() > 0`).
 * `match`: count only the timers it accepts (by their callback, say), where another part of the
 * process arms timers of the same delay.
 */
export function watchTimers(delayMs: number, match?: (fn: (...a: unknown[]) => void) => boolean): { armed: () => number; fired: () => number; armedLate: () => number; stop: () => void } {
  let armed = 0
  let fired = 0
  let armedLate = 0
  const stop = patchSetTimeout((original, on) => ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (!on() || ms !== delayMs || (match && !match(fn))) return original(fn, ms, ...args)
    armed++
    if (fired > 0) armedLate++
    return original((...a: unknown[]) => { fired++; fn(...a) }, ms, ...args)
  }) as typeof setTimeout)
  return { armed: () => armed, fired: () => fired, armedLate: () => armedLate, stop }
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
  const undo = patchSetTimeout((original, on) => ((fn: (...a: unknown[]) => void, ms?: number, ...args: unknown[]) =>
    original((...a: unknown[]) => { if (on()) ranOut.push(Number(ms ?? 0)); fn(...a) }, ms, ...args)) as typeof setTimeout)
  try {
    const [outcome] = await Promise.allSettled([work()])
    return { outcome, ranOut: [...ranOut] }
  } finally {
    undo()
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
 * not on a span of wall clock), or up to `timeoutMs` when given. It polls on the real timer, so it works
 * while the test fakes setTimeout (a `timeoutMs` reads Date, which a fake clock may hold still). The daemon writes its log in order, so once that line is there every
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
    await new Promise((r) => realSetTimeout(r, 50))
  }
}

/**
 * Waits until `there()` is true: until a process manager's log holds the line the caller's next
 * assertion reads. A process manager's log lines are queued and appended by one async write at a
 * time (src/providers/log-appender-core.ts), so the line a handler logged can reach the file a moment
 * after the answer, or the socket event, the test waited for; a log read once right there may come
 * before it. It asks every 50 ms for `timeoutMs` at most and resolves either way (a `there` that
 * throws counts as not yet): the assertion after it stays as it was and makes the failure, on a
 * fresh read, with what the log held. It polls on the real timer, as daemonLogUntil does
 * (`await logLineLanded(() => logHas(d, LINE)); expect(logHas(d, LINE)).toBe(true)`).
 */
export async function logLineLanded(there: () => boolean, timeoutMs = 20_000): Promise<void> {
  const landed = (): boolean => { try { return there() } catch { return false } }
  const by = Date.now() + timeoutMs
  while (!landed() && Date.now() < by) await new Promise((r) => realSetTimeout(r, 50))
}

/**
 * How many times longer one call of `big` takes than one call of `small`, both timed per call on
 * this machine right now (timePerCall), so a busy machine slows both alike. A growth check gives
 * `big` 100 times the input: linear work is about 100 times slower, quadratic about 10,000 times,
 * so `expect(await slowerBy(small, big)).toBeLessThan(1_000)` holds the line between them.
 * The two sides are timed in turn, best of `rounds` each (as growth does): a burst of load during
 * one side's spans slows only that span, never all of one side.
 */
export async function slowerBy(small: () => unknown, big: () => unknown, rounds = 3): Promise<number> {
  let base = Infinity
  let took = Infinity
  for (let r = 0; r < rounds; r++) {
    base = Math.min(base, await timePerCall(small, 1))
    took = Math.min(took, await timePerCall(big, 1))
  }
  return took / Math.max(base, 1e-6)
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
 * The undo arms the timers stretched meanwhile again at their own delays (a timeout with what was left
 * of it, an interval at its period), so the page runs on as it would have; the page's clearTimeout and
 * clearInterval still reach them by their first ids. Timers armed before stay as they were; a reload drops it.
 */
export async function stretchTimersOver(target: BrowserTarget, overMs: number): Promise<() => Promise<void>> {
  await target.evaluate((over: number) => {
    type Fn = (...a: unknown[]) => void
    type Stretched = { interval: boolean; fn: Fn; d: number; args: unknown[]; at: number }
    type Stretch = { over: number; stretched: Map<number, Stretched>; alias: Map<number, number> }
    const w = window as unknown as { __wallClockStretch?: Stretch }
    if (!w.__wallClockStretch) {
      const s: Stretch = { over: Infinity, stretched: new Map(), alias: new Map() }
      w.__wallClockStretch = s
      const st = window.setTimeout.bind(window)
      const si = window.setInterval.bind(window)
      const ct = window.clearTimeout.bind(window)
      const long = (d: unknown): d is number => typeof d === 'number' && d > s.over
      window.setTimeout = ((fn: TimerHandler, d?: number, ...a: unknown[]) => {
        if (!long(d)) return st(fn, d, ...a)
        if (typeof fn !== 'function') return st(fn, 600_000, ...a)
        const id: number = st(() => { s.stretched.delete(id); (fn as Fn)(...a) }, 600_000)
        s.stretched.set(id, { interval: false, fn: fn as Fn, d, args: a, at: Date.now() })
        return id
      }) as typeof window.setTimeout
      window.setInterval = ((fn: TimerHandler, d?: number, ...a: unknown[]) => {
        if (!long(d)) return si(fn, d, ...a)
        const id: number = si(fn, 600_000, ...a)
        if (typeof fn === 'function') s.stretched.set(id, { interval: true, fn: fn as Fn, d, args: a, at: Date.now() })
        return id
      }) as typeof window.setInterval
      const clear = (id?: number) => {
        if (id === undefined) return ct(id)
        s.stretched.delete(id)
        const real = s.alias.get(id)
        s.alias.delete(id)
        ct(real ?? id)
      }
      window.clearTimeout = clear as typeof window.clearTimeout
      window.clearInterval = clear as typeof window.clearInterval
    }
    w.__wallClockStretch.over = over
  }, overMs)
  return async () => {
    await target.evaluate(() => {
      type Fn = (...a: unknown[]) => void
      const s = (window as unknown as { __wallClockStretch?: { over: number; stretched: Map<number, { interval: boolean; fn: Fn; d: number; args: unknown[]; at: number }>; alias: Map<number, number> } }).__wallClockStretch
      if (!s) return
      s.over = Infinity
      // The wrappers above pass these delays through now (over is Infinity), so these are the real timers.
      for (const [id, t] of s.stretched) {
        window.clearTimeout(id)
        const real = t.interval
          ? window.setInterval(t.fn, t.d, ...t.args)
          : window.setTimeout(() => { s.alias.delete(id); t.fn(...t.args) }, Math.max(0, t.d - (Date.now() - t.at)))
        s.alias.set(id, real)
      }
      s.stretched.clear()
    }, null).catch(() => undefined)
  }
}
