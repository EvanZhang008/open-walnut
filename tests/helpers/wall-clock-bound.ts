/**
 * Finds test lines that hold elapsed wall clock under a fixed number of milliseconds:
 * `expect(Date.now() - t0).toBeLessThan(1_000)`, or the same through a variable
 * (`const took = performance.now() - t0` ... `expect(took).toBeLessThan(500)`), a measured
 * field (`expect(r.waitedFor.ms).toBeLessThan(1_500)`), two stamps subtracted
 * (`firstDownAt - startedAt`), or a deadline read off the clock (`expect(Date.now()).toBeLessThan(by)`).
 *
 * Such a line passes alone and fails on a busy machine: how long a step takes under load
 * says nothing about whether it waited for the wrong thing (2026-12-01, the voice tests).
 * The cure is never a larger number. Make the wrong path outlast the test (the thing it
 * would wait for never ends), check which path was taken (the result, the error, or the
 * delay handed to a timer: tests/helpers/wall-clock-cures.ts timersArmed), or compare with
 * a pass over the same work timed on the same machine (timeBase, timePerCall, growth).
 *
 * A bound is fixed unless it names such a pass: a value timed in the same file (a clock
 * delta, what timeBase, timePerCall, slowerBy or growth returned, or a name made from one)
 * or a clock read. So `LIMIT_MS + 500`, `opts.quietMs / 2`, `budget * 2` and
 * `cfg.deadline() - 1_000` are all fixed.
 *
 * A line whose clock is fake (vi.useFakeTimers, a clock the test drives), whose "span" is no
 * clock at all (a duration in a fixture, positions in an audio clip), or whose bound is another
 * reading of the same event (two timings of one late tick), or that holds a thread's CPU time
 * rather than wall clock (tests/helpers/loop-hold.ts holdMs), says so on the same line:
 * `// wall-clock-ok: <why, 10+ characters>`.
 *
 * Read by tests/core/wall-clock-bound-ratchet.test.ts.
 */

/** A clock read: what a span of real time is made from. */
const CLOCK_READ = String.raw`(?:Date\.now\(\)|performance\.now\(\)|process\.hrtime(?:\.bigint)?\([^)]*\)|new Date\(\)\.getTime\(\))`
const CLOCK_READ_RE = new RegExp(CLOCK_READ)
const CLOCK_READ_ALL = new RegExp(CLOCK_READ, 'g')
const STAMP_EXPR = new RegExp(String.raw`^(?:await\s+)?${CLOCK_READ}(?:\s*[+-]\s*[\w.]+)*$`)
/** `printedAt = performance.now()`: a stamp set by assignment alone. */
const STAMP_SET = new RegExp(String.raw`(?<![\w.$])([A-Za-z_$][\w$]*)\s*=\s*${CLOCK_READ}`, 'g')
/** A file with none of these holds no bound: most test files skip the line-by-line read. */
const ANY_BOUND = /toBeLessThan|\b(?:expect(?:\.soft)?|assert(?:\.ok)?)\([^\n]*</
const CLOCK_READ_ONLY = new RegExp(`^${CLOCK_READ}$`)
/** A clock read minus a start: the elapsed time itself. */
const CLOCK_DELTA = new RegExp(String.raw`${CLOCK_READ}\s*-\s*[\w.[\]]+`)
/** Two clock stamps subtracted (`firstDownAt - startedAt`, `st.reportedAt - st.since`, `end - start`): a span too. */
const STAMP = String.raw`[\w.[\]]*(?:[a-z]At|[a-z]AtMs|\bt\d|\bstarted|\bsince|\bend|\bended|\bstart)\]?`
const STAMP_DELTA = new RegExp(String.raw`(?:^|[\s(])${STAMP}\s*-\s*${STAMP}\b`)
/** A name the code under test or the test gives a measured span. */
const SPAN_FIELD = /^(?:ms|silentFor|elapsed|elapsedMs|took|tookMs|duration|durationMs|waited|waitedMs|wallMs|latencyMs|dt|holdMs|maxLateMs|lateMs|openMs|maxGap|gapMs|ageMs|lagMs|roundTripMs|worstPingMs)$/
/** `const took = Date.now() - t0`, `took = Math.round(performance.now() - t0)`. */
const MEASURED_ASSIGN = new RegExp(String.raw`(?:\b(?:const|let|var)\s+|^\s*)(\w+)\s*=\s*[^;=]*?${CLOCK_READ}\s*-\s*[\w.[\]]+`)
/** `const base = await timeBase(...)`: a pass timed on this machine, which a bound may name. */
const BASE_ASSIGN = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:timeBase|timePerCall|slowerBy|growth)\(/
/** `const limit = 40 * base`: a name made from another; it is a base when what it is made of is. */
const ANY_ASSIGN = /\b(?:const|let|var)\s+(\w+|\{[^}]*\}|\[[^\]]*\])\s*=\s*([^;]+)/
/** The opt-out: the clock is fake, or nothing real is timed. */
const WALL_CLOCK_OK = /\/\/\s*wall-clock-ok:\s*(.{10,})$/
/** An upper-bound matcher; its argument starts just past it. */
const UPPER = /\.toBeLessThan(?:OrEqual)?\(/
/** An expect, soft or not. */
const EXPECT = /\bexpect(?:\.soft)?\(/
const EXPECT_ALL = new RegExp(EXPECT.source, 'g')
/** `expect(<subject> < <bound>).toBe(true)`, `assert.ok(<subject> < <bound>)`: the same bound written as a boolean. */
const BOOLEAN_BOUND = /(?:\bexpect(?:\.soft)?|\bassert(?:\.ok)?)\(\s*([^<>]+?)\s*<=?\s*([^,<>]+?)\s*\)/

export interface WallClockBound { line: number; text: string }

/** The argument that starts at `open` (just past a `(`), up to its `)` or a top-level comma, or null. */
function argAt(s: string, open: number): string | null {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return s.slice(open, i).trim(); depth-- }
    else if (c === ',' && depth === 0) return s.slice(open, i).trim()
  }
  return null
}

/** The subject of the last `expect(<subject>, <message>?)` that opens before `at`, or ''. */
function subjectBefore(s: string, at: number): string {
  const head = s.slice(0, at)
  const m = [...head.matchAll(EXPECT_ALL)].at(-1)
  return m ? (argAt(head, m.index + m[0].length) ?? '') : ''
}

/** Every line of `src` that holds elapsed wall clock under a fixed number. */
export function wallClockBounds(src: string): WallClockBound[] {
  if (!ANY_BOUND.test(src)) return []
  const lines = src.split('\n')
  const measured = new Set<string>()
  const bases = new Set<string>()
  const assigns: [string, string][] = []
  for (const line of lines) {
    const m = MEASURED_ASSIGN.exec(line)
    if (m) measured.add(m[1])
    const b = BASE_ASSIGN.exec(line)
    if (b) bases.add(b[1])
    const a = ANY_ASSIGN.exec(line)
    // `const { took, base } = await growth(...)`: each name it binds.
    if (a) for (const name of a[1].replace(/\w+\s*:/g, '').match(/[A-Za-z_$][\w$]*/g) ?? []) assigns.push([name, a[2]])
  }
  const namesIn = (expr: string) => expr.match(/[A-Za-z_$][\w$]*/g) ?? []
  // A value the test got by running something (`const cap = capWorkMs()`, `await timeIt(...)`) may be a
  // pass timed on this machine; a clock read, Math and Number are not such a run.
  // Only a call whose name says it times something counts (`capWorkMs()`, `timeIt()`, `measure()`):
  // `const cap = routes(name).length * 500` is still a fixed number.
  // Only the cures' own timers and a call named for timing (`timeIt()`, `measureWork()`) count:
  // `witnessHoldMs(...)` or `routes(name).length * 500` is a fixed number by another name.
  const RUN_CALL = /(?<![\w.$])(?:[A-Za-z_$][\w$]*\.)*(?:timeBase|timePerCall|slowerBy|growth|(?:time|timed|measure|bench|reference)[A-Z_$][\w$]*)\(/
  // A stamp: a clock read kept by name (`const t0 = Date.now()`). Two stamps subtracted are a span.
  const stamps = new Set<string>()
  for (const [name, expr] of assigns) {
    // A run: a call, or an async block the test times (`const aloneMs = (async () => { ... })()`).
    if (RUN_CALL.test(expr.replace(CLOCK_READ_ALL, '')) || /^\(\s*async\b/.test(expr)) bases.add(name)
    // A stamp is a clock read alone, or moved by an offset (`Date.now() + 5_000`); a value worked out
    // from one (`(endsAt - Date.now()) / span`, a fraction) is not.
    else if (STAMP_EXPR.test(expr.trim().replace(/;$/, ''))) stamps.add(name)
  }
  // A stamp set later by assignment alone (`printedAt = performance.now()` in a callback).
  for (const line of lines) for (const m of line.matchAll(STAMP_SET)) stamps.add(m[1])
  // Two stamps subtracted make a span timed here (`const work = printedAt - startedAt`).
  for (const [name, expr] of assigns) {
    if ([...expr.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))) bases.add(name)
  }
  // Spans gathered in a list (`batchMs.push(performance.now() - batchStart)`) and bounded later
  // (`Math.max(...batchMs)`, `pct(times, 0.99)`); and an event-loop delay histogram
  // (`monitorEventLoopDelay`), whose max or mean is wall clock between two turns of the loop.
  for (const line of lines) {
    for (const m of line.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\.push\(/g)) {
      const arg = argAt(line, m.index + m[0].length) ?? ''
      if (CLOCK_DELTA.test(arg) || [...arg.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))) measured.add(m[1])
    }
  }
  const loopDelays = new Set<string>()
  for (const [name, expr] of assigns) if (/\bmonitorEventLoopDelay\(/.test(expr)) loopDelays.add(name)
  const timed = (n: string) => measured.has(n) || bases.has(n)
  // A name made from a timed span is timed too (`const limit = 40 * base`), to a fixpoint. A bare
  // clock read is a stamp, not a span: `const by = Date.now() + 5_000` is a fixed deadline.
  for (let grew = true; grew;) {
    grew = false
    for (const [name, expr] of assigns) {
      if (!bases.has(name) && namesIn(expr).some(timed)) { bases.add(name); grew = true }
    }
  }
  // A loop delay histogram (`h.max`, `h.mean`, `h.percentile(99)`). Under bun every
  // monitorEventLoopDelay() is one shared object (bun 1.4.4: `a === b`), so a histogram set beside
  // another as its idle control is compared with itself and always passes (2026-12-03,
  // task-replica-host-target); beside a fixed number it is wall clock. Either way it bounds nothing.
  const readsLoopDelay = (expr: string) => [...expr.matchAll(/([A-Za-z_$][\w$]*)\.(?:max|mean|min|percentile|stddev)\b/g)].some(([, n]) => loopDelays.has(n))
  const isElapsed = (subject: string) => {
    // The last name of the subject, a call's empty parentheses aside (`lag.ms()`).
    const last = /([A-Za-z_$][\w$]*)\s*(?:\(\))?\s*(?:\)|!)*\s*$/.exec(subject)?.[1] ?? ''
    // `at[0] - t0`, `fire.atMs - slot`: a stamp this file kept, or an `at` field, on either side.
    const stampSides = [...subject.matchAll(/([\w$.[\]]+)\s*-\s*([\w$.[\]]+)/g)].some(([, x, y]) =>
      [x, y].some((side) => stamps.has(side.replace(/\[.*$|\..*$/, '')) || /\.(?:at|atMs)$/.test(side)))
    const loopDelay = readsLoopDelay(subject)
    const listed = [...subject.matchAll(/\.\.\.([A-Za-z_$][\w$]*)|([A-Za-z_$][\w$]*)\s*\[/g)].some(([, x, y]) => measured.has(x ?? y))
    return CLOCK_DELTA.test(subject) || STAMP_DELTA.test(subject) || stampSides || measured.has(subject) || measured.has(last) || SPAN_FIELD.test(last) || loopDelay || listed
  }
  /** A deadline read off the clock (`expect(Date.now()).toBeLessThan(by)`) is a span too. */
  const isSpan = (subject: string) => !!subject && (isElapsed(subject) || CLOCK_READ_ONLY.test(subject))
  /** A bound that names no pass timed on this machine and no clock read. */
  const stampDelta = (bound: string) => STAMP_DELTA.test(` ${bound}`)
    || [...bound.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))
  const isFixed = (bound: string | null) => !!bound && !CLOCK_READ_RE.test(bound) && !namesIn(bound).some(timed) && !stampDelta(bound)
  /** Strings and template literals hold no clock: `pin.indexOf('Date.now() - started')` times nothing. */
  const noStrings = (s: string) => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
  /** TypeScript's non-null `!` and `as T` casts say nothing about time: `endedAt! - t0`, `r.durationMs as number`. */
  const plain = (s: string) => s.replace(/([\w)\]])!(?!=)/g, '$1').replace(/\s+as\s+[A-Za-z_$][\w$.<>[\]|' ]*?(?=\s*(?:[-+*/<>),]|$))/g, '')

  const out: WallClockBound[] = []
  lines.forEach((text, i) => {
    if (WALL_CLOCK_OK.test(text)) return
    let hit = false
    const upper = UPPER.exec(text)
    if (upper) {
      // A multi-line expect: join the matcher's line with the lines above it up to its `expect(`.
      let joined = text
      let at = upper.index
      for (let k = 1; k <= 4 && i - k >= 0 && !EXPECT.test(joined.slice(0, at)); k++) {
        joined = `${lines[i - k]} ${joined}`
        at += lines[i - k].length + 1
      }
      const bound = argAt(joined, at + upper[0].length)
      const subject = plain(noStrings(subjectBefore(joined, at)))
      hit = (isSpan(subject) && isFixed(bound === null ? null : plain(bound))) || readsLoopDelay(subject) || (bound !== null && readsLoopDelay(bound))
    }
    const asBoolean = BOOLEAN_BOUND.exec(text)
    if (!hit && asBoolean) hit = isSpan(plain(asBoolean[1].trim())) && isFixed(plain(asBoolean[2].trim()))
    if (hit) out.push({ line: i + 1, text: text.trim() })
  })
  return out
}
