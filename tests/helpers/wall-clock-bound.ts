/**
 * Finds test lines that hold elapsed wall clock under a fixed number of milliseconds:
 * `expect(Date.now() - t0).toBeLessThan(1_000)`, or the same through a variable
 * (`const took = performance.now() - t0` ... `expect(took).toBeLessThan(500)`), a measured
 * field (`expect(r.waitedFor.ms).toBeLessThan(1_500)`), two stamps subtracted
 * (`firstDownAt - startedAt`), or a deadline read off the clock (`expect(Date.now()).toBeLessThan(by)`).
 * The span may come from a helper that times something and returns it (`const best = (xs) => { ...
 * ms = Math.min(ms, performance.now() - t0) ... return ms }`, in the file or imported from another),
 * and a ratio of two such spans under a fixed number is the same bound: a busy machine slows two
 * passes timed one after the other by different amounts (2026-12-18, thread-layers-one-level: 25.08
 * against a bound of 24). Only the cures time the two sides so that load cannot tip the ratio.
 *
 * Such a line passes alone and fails on a busy machine: how long a step takes under load
 * says nothing about whether it waited for the wrong thing (2026-12-01, the voice tests).
 * The cure is never a larger number. Make the wrong path outlast the test (the thing it
 * would wait for never ends), check which path was taken (the result, the error, or the
 * delay handed to a timer: tests/helpers/wall-clock-cures.ts timersArmed), count the work
 * (tests/helpers/work-count.ts: what the code read, at two sizes or against an exact bound), or
 * compare with a pass over the same work timed on the same machine (timeBase, timePerCall, growth).
 *
 * A bound is fixed unless it names such a pass (what timeBase, timePerCall, slowerBy or growth
 * returned, or a name made from one) or a clock read. So `LIMIT_MS + 500`, `opts.quietMs / 2`,
 * `budget * 2` and `cfg.deadline() - 1_000` are all fixed. A bound made only of spans timed in
 * the same file and fixed numbers (`10 * idle`, `idle + 50`) is the same bound: a ratio written
 * as a product, two passes timed one after the other that load slows by different amounts.
 * A span passes through anything that keeps it a span: `Math.min`/`Math.max` (spread too), a
 * name reassigned in a loop (`fastest = Math.min(fastest, dt)`), a list it is pushed into and
 * a copy or sort of that list (2026-12-18, thread-tree-rows: 33.54 against a bound of 16).
 *
 * A line whose clock is fake (vi.useFakeTimers, a clock the test drives), whose "span" is no
 * clock at all (a duration in a fixture, positions in an audio clip), or whose bound is another
 * reading of the same event (two timings of one late tick), or that holds a thread's CPU time
 * rather than wall clock (tests/helpers/loop-hold.ts holdMs), says so on the same line:
 * `// wall-clock-ok: <why, 10+ characters>`.
 *
 * Not seen: a list of measured fields made by `.map()` (`const costs = replies.map((r) => r.appendMs)`,
 * then `p(costs, 0.99)` under a number): only a list filled by `.push()` is followed.
 *
 * Read by tests/core/wall-clock-bound-ratchet.test.ts.
 */

/**
 * A clock read: what a span of real time is made from. The cures' work clock (workClockMs(), the
 * thread's CPU clock threadCpuMs()) counts too: workClockMs() is the wall clock where the runtime has
 * no thread clock, and CPU time grows on a slower machine (2026-12-18: three budgets held it under a
 * fixed number; they now count the work instead).
 */
const CLOCK_READ = String.raw`(?:Date\.now\(\)|performance\.now\(\)|process\.hrtime(?:\.bigint)?\([^)]*\)|new Date\(\)\.getTime\(\)|workClockMs\(\)|threadCpuMs\(\))`
const CLOCK_READ_RE = new RegExp(CLOCK_READ)
/** Whether `text` may hold a clock read, by substring alone: the cheap test before a clock regex runs on it. */
const mayReadClock = (text: string) => text.includes('now()') || text.includes('hrtime') || text.includes('getTime()')
  || text.includes('ClockMs()') || text.includes('CpuMs()')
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
/** Such a name ending a subject (`r.waitedFor.ms)`, `durationMs as number)`, `took <`): what the prefilter looks for. */
const SPAN_FIELD_SUBJECT = new RegExp(String.raw`\b(?:${SPAN_FIELD.source.slice(4, -2)})\b(?:\(\))?[\s!)]*(?:as\s[^\n,)]*)?[),<]`)
/** A superset of STAMP_DELTA that starts at a stamp's ending (`startedAt -`), not at every word. */
const STAMP_DELTA_LOOSE = /(?:[a-z]At(?:Ms)?|\bt\d|\bstarted|\bsince|\bend(?:ed)?|\bstart)[\]!)]*(?:\s+as\s+[\w.<>|[\]]+)?\s*-\s*\(?[\w.[\]]*(?:[a-z]At(?:Ms)?|\bt\d|\bstarted|\bsince|\bend(?:ed)?|\bstart)\b/
/** A stamp field subtracted (`fire.atMs - slot`, `now - st.at`). */
const AT_FIELD_DELTA = /\.(?:at|atMs)\b[\]!)]*\s*-|-\s*\(?[\w$.[\]]+\.(?:at|atMs)\b/
/**
 * A field the code under test measured, kept in a list of samples (`costs.push(r.appendMs as number)`,
 * `cpus.push(r.appendCpuMs)`): a span named above, or any field named for milliseconds, so a statistic
 * of the list under a number is a span under a number (2026-12-20, journal-v2-twins: an append's wall
 * p99 24 to 129 ms against a bound of 11 to 20). Not a setting read off a configuration
 * (`timeouts.push(cfg.timeoutMs)`): a field named for a limit or a period (CONFIGURED_FIELD), or read
 * off an object named for settings (CONFIG_OBJECT), is a number someone chose, not one that was timed.
 */
const SAMPLED_FIELD = /^(?:await\s+)?(?:Number\()?([A-Za-z_$][\w$]*)(?:\??\.[A-Za-z_$][\w$]*|\[[^\]]*\])*\??\.([A-Za-z_$][\w$]*)\)?$/
const CONFIGURED_FIELD = /(?:timeout|interval|delay|limit|budget|ttl|deadline|max|min|quiet|window|retry|retryAfter|period|poll|grace|stale|idle|cap|every|backoff|debounce|throttle)(?:Ms|Millis)$/i
const CONFIG_OBJECT = /^(?:cfg|conf|config|configs|opts|options|settings|defaults|params|spec|limits)$/i
const sampledField = (arg: string) => {
  const m = SAMPLED_FIELD.exec(arg.replace(/!(?!=)/g, '').replace(/\s+as\s+[A-Za-z_$][\w$.<>[\]|' ]*$/, '').trim())
  if (!m || CONFIG_OBJECT.test(m[1]) || CONFIGURED_FIELD.test(m[2])) return false
  return SPAN_FIELD.test(m[2]) || /[a-z0-9](?:Ms|Millis)$/.test(m[2])
}
/** The prefilter's view of it: a push of a field so named. */
const SAMPLED_FIELD_PUSH = new RegExp(String.raw`\.push\([^)\n]*\.(?:${SPAN_FIELD.source.slice(4, -2)}|[A-Za-z_$][\w$]*[a-z0-9](?:Ms|Millis))\b`)
/** What makes a span with no clock read in the file: a loop delay histogram or a cure's own pass. */
const SPAN_WORDS = ['monitorEventLoopDelay', 'timeBase', 'timePerCall', 'timeOnProcess']

/**
 * Whether `src` may hold a bound at all, by a few tests of its whole text: an upper bound, and
 * something a span is made of (a clock read, a span helper it imports, a field the code under test
 * measured, two stamps or a stamp field subtracted, a loop delay histogram, a cure's pass). Every
 * span the line-by-line read finds is made of one of these, so a file without any holds none; most
 * test files have none (2026-12-18: the read of all of them took 7 to 19 s on a loaded host).
 */
/** Whether `src` holds an upper bound at all: with none it holds no wall-clock bound, whatever it imports. */
export const hasUpperBound = (src: string): boolean => ANY_BOUND.test(src)

export function mayHoldBound(src: string, timers: ReadonlySet<string> = new Set()): boolean {
  if (!ANY_BOUND.test(src)) return false
  if (timers.size > 0 || mayReadClock(src) || SPAN_WORDS.some((w) => src.includes(w))) return true
  if (src.includes('.push(') && SAMPLED_FIELD_PUSH.test(src)) return true
  // No clock read here: a span can only be a field the code under test measured or stamps it made,
  // and the read below takes a bound's subject and limit from its own line and the four above it.
  const lines = src.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (!line.includes('toBeLessThan') && !(line.includes('<') && BOOLEAN_BOUND.test(line))) continue
    const around = lines.slice(Math.max(0, i - 4), i + 1).join('\n')
    if (SPAN_FIELD_SUBJECT.test(around) || STAMP_DELTA_LOOSE.test(around) || AT_FIELD_DELTA.test(around)) return true
  }
  return false
}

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

/**
 * The cures (tests/helpers/wall-clock-cures.ts): what they return is a pass timed on this machine, best
 * of several and on the thread's CPU clock where there is one, which a bound may name. growth and
 * slowerBy return a ratio of two such passes, which a fixed number may bound.
 */
const CURES = new Set(['timeBase', 'timePerCall', 'timeOnProcess', 'slowerBy', 'growth'])
/** The cures that return one pass (a span), which no fixed number may bound. */
const SPAN_CURES = new Set(['timeBase', 'timePerCall', 'timeOnProcess'])
/** `function best(`, `const best = (`, `const lag = async () =>`, `const ms = function (`: a helper and its parameters. */
const FN_DEF = /(?:\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?:<[^>()]*>)?\s*\(|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;\n]+)?=\s*(?:async\s+)?(?:function\b[^(\n]*\(|\(|(?=[A-Za-z_$][\w$]*\s*=>)))/g
/** `ms = Math.min(ms, performance.now() - t0)`, `total += performance.now() - t0`: a statement that gives a name a value. */
const SET_STATEMENT = /(?:^|[;{]|\b(?:const|let|var)\b)\s*([A-Za-z_$][\w$]*)\s*(?:[-+*/]|\?\?)?=(?![=>])\s*([^;\n]+)/gm
/** Strings and template literals hold no clock: `pin.indexOf('Date.now() - started')` times nothing. */
const noStringsIn = (s: string) => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
/** Nor do comments: a doc comment's example helper is no helper. */
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
/** A call and its whole name, a namespace's included (`best(`, `timing.best(`, `Math.min(`). */
const CALL = /(?<![\w.$])((?:[A-Za-z_$][\w$]*\.)*[A-Za-z_$][\w$]*)\s*\(/g
/** A statistic over a list of spans is a span too (`median(runs)`, `percentile(runs, 0.9)`, `p(costs, 0.99)`). */
const STAT_CALL = /^(?:median|mean|avg|average|percentile|quantile|pct|p\d\d)$/i
/**
 * `p(costs, 0.99)`: a one-letter name is a statistic only when handed a list and a quantile (a number
 * from 0 to 1), never `p(dir)` or `p(x, 3)`; it reads as `median(costs)`.
 */
const QUANTILE_P = /(?<![\w.$])p\(\s*([A-Za-z_$][\w$]*)\s*,\s*(?:0?\.\d+|0|1)\s*\)/g
/** The names an expression reads, spread ones too, not the fields it reads off them (`r.ms` reads `r`). */
const ownNames = (expr: string) => expr.replace(/\.\.\./g, ' ')
  // A list's length is a count, not a span (`runs.length`).
  .replace(/(?<![\w.$])[A-Za-z_$][\w$]*\s*\.\s*length\b/g, '0').match(/(?<![\w.$])[A-Za-z_$][\w$]*/g) ?? []

/** From `open` (just past an opening bracket), the index of the bracket that closes it, or -1. */
function closeOf(s: string, open: number): number {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return i; depth-- }
  }
  return -1
}

/**
 * Whether `expr` is arithmetic on values: names, numbers, operators, Math and Number, clock reads,
 * and calls `callable` allows. `took / 1_000`, `best(big) / Math.max(best(small), 0.05)` and
 * `await timeClose(server)` are; `measureLanguage(code).letters`, `new Date(Date.now() - h).toISOString()`
 * and `(await call('POST', url)).status` are not, so no other work's result reads as a span.
 */
function arithmetic(expr: string, callable: (name: string) => boolean): boolean {
  let x = noStringsIn(expr).replace(new RegExp(CLOCK_READ, 'g'), '0').replace(/\bawait\s+/g, '').replace(QUANTILE_P, 'median($1)')
    // A number written with fewer digits is the same number (`(performance.now() - t0).toFixed(1)`).
    .replace(/\.(?:toFixed|toPrecision)\(\s*\d*\s*\)/g, '').trim()
  // What an allowed call is handed is its own business (`timePerCall(() => render(text))`).
  for (let from = 0, m: RegExpExecArray | null; (m = new RegExp(CALL.source).exec(x.slice(from))); ) {
    const open = from + m.index + m[0].length
    const close = callable(m[1]) ? closeOf(x, open) : -1
    if (close > open) x = x.slice(0, open) + x.slice(close)
    from = open
  }
  if (!x || /\bnew\b|['"`{}]|=>/.test(x) || !/^[\w$.\s()*/+\-!,?%[\]]+$/.test(x)) return false
  return [...x.matchAll(CALL)].every(([, n]) =>
    n.startsWith('Math.') || n === 'Number' || n === 'parseFloat' || STAT_CALL.test(n) || callable(n))
}

/** Each helper `src` defines: its name and its body (a block's inside, or an arrow's expression). */
function helpersIn(src: string): { name: string; body: string; block: boolean }[] {
  const out: { name: string; body: string; block: boolean }[] = []
  for (const m of src.matchAll(FN_DEF)) {
    const name = m[1] ?? m[2]
    let at = m.index + m[0].length
    // Past the parameters: a list in parentheses, or one bare name before `=>`.
    if (m[0].endsWith('(')) { const close = closeOf(src, at); if (close < 0) continue; at = close + 1 } else at = src.indexOf('=>', at)
    // Past a return type, to the arrow or the block (`): number =>`, `): Promise<number> {`).
    const head = /^\s*(?::\s*[^={;\n]+?)?\s*(?:(=>)\s*(\{)?|(\{))/.exec(src.slice(at))
    // `const x = (a + b) * 2`: no function at all; a `function` goes on to its block.
    if (!head || (!head[1] && !/\bfunction\b/.test(m[0]))) continue
    at += head[0].length
    if (head[2] || head[3]) { const close = closeOf(src, at); if (close > 0) out.push({ name, body: src.slice(at, close), block: true }) } else {
      const end = src.slice(at).search(/[;\n]/)
      out.push({ name, body: src.slice(at, end < 0 ? undefined : at + end), block: false })
    }
  }
  return out
}

/**
 * The helpers in `src` that time something and return the span: `const best = (xs) => { let ms =
 * Infinity; for (...) { const t0 = performance.now(); work(xs); ms = Math.min(ms, performance.now() - t0) }
 * return ms }`, `const since = () => Date.now() - t0`. A helper that reads the clock only for a log line,
 * to stop a loop at a deadline or to make a timestamp returns no span, and the cures (CURES) are passes
 * a bound may name. `timers` are helpers known from elsewhere (another helper may call one).
 */
export function spanHelpers(src: string, timers: ReadonlySet<string> = new Set()): Set<string> {
  const found = new Set<string>()
  // A helper's span is a clock read of its own or a span helper's: a file with neither has no helper.
  if (timers.size === 0 && !CLOCK_READ_RE.test(src)) return found
  const all = helpersIn(noStringsIn(noComments(src))).filter((h) => !CURES.has(h.name))
  // Only a helper that reads a clock itself, or calls a helper already known to return a span, can
  // return one: the others are tried only once such a helper is known (most modules have none).
  const clocked = new Set(all.filter((h) => mayReadClock(h.body) && CLOCK_READ_RE.test(h.body)))
  for (let grew = true; grew;) {
    grew = false
    const known = new Set([...timers, ...found])
    for (const h of all) {
      if (found.has(h.name) || (!clocked.has(h) && !(known.size > 0 && callsOneOf(h.body, known)))) continue
      if (returnsSpan(h.body, h.block, known)) { found.add(h.name); known.add(h.name); grew = true }
    }
  }
  return found
}

/** A call of one of `timers` by its whole name: `best()`, or `timing.best()` for a namespace import, never `x.best()`. */
const callsOneOf = (expr: string, timers: ReadonlySet<string>) => [...expr.matchAll(CALL)].some(([, n]) => timers.has(n))

/** `body` without the blocks of the functions inside it: what they return is not what it returns. */
function withoutInnerFunctions(body: string): string {
  let out = body
  // An arrow's block, a function's, and a method's (`async waitAway(token, ms = 5) {`), never `if (x) {`.
  const inner = /=>\s*\{|\bfunction\b[^{;]*\{|(?<![\w.$])(?!(?:if|for|while|switch|catch|with)\b)[A-Za-z_$][\w$]*\s*\([^()]*\)\s*(?::\s*[^{;=]+)?\{/
  for (let at = 0, m: RegExpExecArray | null; (m = inner.exec(out.slice(at))); ) {
    const open = at + m.index + m[0].length
    const close = closeOf(out, open)
    if (close < 0) break
    out = out.slice(0, open) + out.slice(close)
    at = open
  }
  return out
}

/** Whether a helper's body (or an arrow's expression) hands back a span of the clock it read. */
function returnsSpan(body: string, block: boolean, timers: ReadonlySet<string>): boolean {
  const sets = [...body.matchAll(SET_STATEMENT)]
  const stamps = new Set(sets.filter((m) => STAMP_EXPR.test(m[2].trim().replace(/[;,}\s]+$/, ''))).map((m) => m[1]))
  const spanned = new Set<string>()
  const isSpanExpr = (e: string) => arithmetic(e, (n) => timers.has(n)) && (CLOCK_DELTA.test(e) || callsOneOf(e, timers)
    || [...e.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))
    || ownNames(e).some((n) => spanned.has(n)))
  // Spans kept in a list (`runs.push(performance.now() - t0)`), returned as one of them, a minimum or a median.
  const pushes = [...body.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\.push\(/g)].map((m) => [m[1], argAt(body, m.index + m[0].length) ?? ''] as const)
  for (let grew = true; grew;) {
    grew = false
    for (const m of sets) {
      // `ms = Math.min(ms, performance.now() - t0) }`: the statement, not the block that closes after it.
      const value = m[2].replace(/[\s}]+$/, '')
      if (!spanned.has(m[1]) && !stamps.has(m[1]) && isSpanExpr(value)) { spanned.add(m[1]); grew = true }
    }
    for (const [list, value] of pushes) if (!spanned.has(list) && isSpanExpr(value)) { spanned.add(list); grew = true }
  }
  // What it returns: one value made from the span, never an object or list of them (a field is read by its
  // name), nor a test of the clock (`return Date.now() - t0 < ms`, a deadline loop's answer).
  const returned = block ? [...withoutInnerFunctions(body).matchAll(/\breturn\s+([^;\n]+)/g)].map((m) => m[1].replace(/[\s}]+$/, '')) : [body]
  return returned.some((e) => !/[<>]=?|[!=]==?|&&|\|\||\?(?![?.])/.test(e) && isSpanExpr(e.trim()))
}

/** What wallClockBounds knows beyond the file: the names it imports that are helpers returning a span. */
export interface WallClockContext { timers?: ReadonlySet<string> }

/**
 * The names `src` imports (`import { best, lag as since } from './timing.js'`) that the file they
 * come from defines as helpers returning a span, each as `src` calls it. `helpersOf(from)` answers
 * spanHelpers of the file an import path names (empty when it is a package or not found).
 */
export function importedTimers(src: string, helpersOf: (from: string) => ReadonlySet<string>): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(/\bimport\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    if (!m[2].startsWith('.')) continue
    const there = helpersOf(m[2])
    for (const part of m[1].split(',')) {
      const [orig, alias] = part.replace(/^\s*type\s+/, '').trim().split(/\s+as\s+/)
      if (orig && there.has(orig.trim())) out.add((alias ?? orig).trim())
    }
  }
  // `import * as timing from './timing.js'`: each helper is called as `timing.best()`.
  for (const m of src.matchAll(/\bimport\s+\*\s+as\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]/g)) {
    if (m[2].startsWith('.')) for (const name of helpersOf(m[2])) out.add(`${m[1]}.${name}`)
  }
  return out
}

/** Every line of `src` that holds elapsed wall clock under a fixed number. */
export function wallClockBounds(src: string, ctx: WallClockContext = {}): WallClockBound[] {
  if (!mayHoldBound(src, ctx.timers)) return []
  // Helpers that return a span: this file's own, and those it imports from another file (importedTimers).
  const imported = ctx.timers ?? new Set<string>()
  const timers = spanHelpers(src, imported)
  for (const n of imported) timers.add(n)
  const isTimer = (n: string) => timers.has(n)
  const lines = src.split('\n')
  const measured = new Set<string>()
  const bases = new Set<string>()
  const assigns: [string, string][] = []
  for (const line of lines) {
    if (!line.includes('=')) continue
    const m = mayReadClock(line) ? MEASURED_ASSIGN.exec(line) : null
    if (m) measured.add(m[1])
    const b = line.includes('(') ? BASE_ASSIGN.exec(line) : null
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
  const RUN_CALL_RE = /(?<![\w.$])(?:[A-Za-z_$][\w$]*\.)*(?:timeBase|timePerCall|slowerBy|growth|(?:time|timed|measure|bench|reference)[A-Z_$][\w$]*)\(/
  // A helper found to return a span is a span timed here whatever its name (`function timeIt()`), not such a pass.
  const RUN_CALL = { test: (expr: string) => RUN_CALL_RE.test(timers.size ? expr.replace(CALL, (call, n: string) => (timers.has(n) ? 'span(' : call)) : expr) }
  // A stamp: a clock read kept by name (`const t0 = Date.now()`). Two stamps subtracted are a span.
  const stamps = new Set<string>()
  // What a cure or a call named for timing returned: a pass a bound may name (`cured`). What
  // timeBase, timePerCall or timeOnProcess returned is one pass, a span no fixed number may bound
  // (`curedSpans`); growth and slowerBy return a ratio of two passes, which one may.
  const cured = new Set<string>()
  const curedSpans = new Set<string>()
  const spanCure = (n: string) => SPAN_CURES.has(n)
  for (const [name, expr] of assigns) {
    // A run: a call, or an async block the test times (`const aloneMs = (async () => { ... })()`).
    if (expr.includes('(') && (RUN_CALL.test(expr.replace(CLOCK_READ_ALL, '')) || /^\(\s*async\b/.test(expr))) {
      bases.add(name)
      cured.add(name)
      if (callsOneOf(expr, SPAN_CURES) && arithmetic(expr, spanCure)) curedSpans.add(name)
    }
    // A stamp is a clock read alone, or moved by an offset (`Date.now() + 5_000`); a value worked out
    // from one (`(endsAt - Date.now()) / span`, a fraction) is not.
    else if (mayReadClock(expr) && STAMP_EXPR.test(expr.trim().replace(/;$/, ''))) stamps.add(name)
  }
  // A stamp set later by assignment alone (`printedAt = performance.now()` in a callback).
  for (const line of lines) if (mayReadClock(line)) for (const m of line.matchAll(STAMP_SET)) stamps.add(m[1])
  // Two stamps subtracted make a span timed here (`const work = printedAt - startedAt`).
  if (stamps.size > 0) for (const [name, expr] of assigns) {
    if (expr.includes('-') && [...expr.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))) {
      bases.add(name)
      if (arithmetic(expr, isTimer)) measured.add(name)
    }
  }
  // A statement that gives a name a clock delta (`ms = Math.min(ms, performance.now() - t0)` in a loop).
  // Every such statement, and every value stored in a list, is kept for the fixpoint below.
  const later: [string, string][] = []
  const pushedInto: [string, string][] = []
  for (const line of lines) {
    if (!line.includes('=')) continue
    const bare = /['"`]/.test(line) ? noStringsIn(line) : line
    for (const m of bare.matchAll(SET_STATEMENT)) {
      if (CLOCK_DELTA.test(m[2]) && arithmetic(m[2].replace(/[\s}]+$/, ''), isTimer)) measured.add(m[1])
      later.push([m[1], m[2].replace(/[\s};]+$/, '')])
    }
    // `laps[i] = performance.now() - t0`: a list given a span at an index.
    if (bare.includes('[')) for (const m of bare.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\s*\[[^\]]+\]\s*=(?![=>])\s*([^;\n]+)/g)) pushedInto.push([m[1], m[2].replace(/[\s};]+$/, '')])
  }
  // Spans gathered in a list (`batchMs.push(performance.now() - batchStart)`) and bounded later
  // (`Math.max(...batchMs)`, `pct(times, 0.99)`); and an event-loop delay histogram
  // (`monitorEventLoopDelay`), whose max or mean is wall clock between two turns of the loop.
  for (const line of lines) {
    if (!line.includes('.push(')) continue
    for (const m of line.matchAll(/(?<![\w.$])([A-Za-z_$][\w$]*)\.push\(/g)) {
      const arg = argAt(line, m.index + m[0].length) ?? ''
      pushedInto.push([m[1], arg])
      if (CLOCK_DELTA.test(arg) || [...arg.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y)) || sampledField(arg)) measured.add(m[1])
    }
  }
  const loopDelays = new Set<string>()
  for (const [name, expr] of assigns) if (/\bmonitorEventLoopDelay\(/.test(expr)) loopDelays.add(name)
  const timed = (n: string) => measured.has(n) || bases.has(n)
  // A name made from a timed span is timed too (`const limit = 40 * base`), to a fixpoint. A bare
  // clock read is a stamp, not a span: `const by = Date.now() + 5_000` is a fixed deadline. One made
  // only of spans timed here (`const secs = took / 1000`, `const ratio = big / small`) is such a span
  // itself; one that names a cure's pass (`const rel = took / base`) is measured against that pass.
  const namesCure = (expr: string) => ownNames(expr).some((n) => cured.has(n)) || RUN_CALL.test(expr)
  /** Arithmetic on spans timed here and on what helpers that return one gave, with no cure's pass in it. */
  const madeOfSpans = (expr: string) => ((timers.size > 0 && callsOneOf(expr, timers)) || (measured.size > 0 && ownNames(expr).some((n) => measured.has(n))))
    && !namesCure(expr) && arithmetic(expr, isTimer)
  // Where a span goes after its first name: a statement that gives a name a value later (`fastest =
  // Math.min(fastest, dt)` in a loop), a list it is pushed into or stored in (`best.push(fastest)`,
  // `laps[i] = dt`), and a copy or a sort of such a list (`[...runs].sort(...)`, `runs.toSorted()`). Each is a span when what it takes is.
  const LIST_COPY = /^(?:\[\s*\.\.\.\s*([A-Za-z_$][\w$]*)\s*\]|([A-Za-z_$][\w$]*))\s*\.\s*(?:slice|sort|toSorted|toReversed|reverse|concat)\(/
  // Each statement's names are read once; the slow checks (arithmetic, no cure's pass) run once, and
  // only for a statement that names a span: most name none.
  const flows = (pairs: [string, string][]) => pairs.filter(([, e]) => e).map(([name, expr]) => {
    const direct = CLOCK_DELTA.test(expr) || (timers.size > 0 && callsOneOf(expr, timers))
    let names: string[] | undefined
    let plainMath: boolean | undefined
    return {
      name, direct,
      namesSpan: () => measured.size > 0 && (names ??= ownNames(expr)).some((n) => measured.has(n)),
      ok: () => (plainMath ??= !namesCure(expr) && arithmetic(expr, isTimer)),
    }
  })
  const laterFlows = flows(later)
  const listFlows = flows(pushedInto)
  const spanValue = (f: ReturnType<typeof flows>[number]) => (f.direct || f.namesSpan()) && f.ok()
  for (let grew = true; grew;) {
    grew = false
    for (const [name, expr] of assigns) {
      if (!bases.has(name) && (measured.size > 0 || bases.size > 0) && namesIn(expr).some(timed)) { bases.add(name); grew = true }
      if (!measured.has(name) && !cured.has(name) && madeOfSpans(expr)) { measured.add(name); grew = true }
      const copy = measured.size > 0 && !measured.has(name) ? LIST_COPY.exec(expr.trim()) : null
      if (copy && measured.has(copy[1] ?? copy[2])) { measured.add(name); grew = true }
    }
    for (const f of laterFlows) {
      if (!measured.has(f.name) && !cured.has(f.name) && !stamps.has(f.name) && spanValue(f)) { measured.add(f.name); grew = true }
    }
    for (const f of listFlows) if (!measured.has(f.name) && spanValue(f)) { measured.add(f.name); grew = true }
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
    // A cure's own pass, alone or worked on with no other pass beside it: `expect(await timePerCall(fn)).toBeLessThan(5)`.
    const curedSpan = arithmetic(subject, spanCure) && !subject.includes('/')
      && (callsOneOf(subject, SPAN_CURES) || ownNames(subject).some((n) => curedSpans.has(n)))
    // A span timed here, read through a helper that returns it, or worked into a ratio of two
    // (`best(big) / best(small)`, `took / 1000`); a ratio to a cure's pass is measured against that pass.
    return CLOCK_DELTA.test(subject) || STAMP_DELTA.test(subject) || stampSides || measured.has(subject) || measured.has(last) || SPAN_FIELD.test(last) || loopDelay || listed || madeOfSpans(subject) || curedSpan
  }
  /** A deadline read off the clock (`expect(Date.now()).toBeLessThan(by)`) is a span too. */
  const isSpan = (subject: string) => !!subject && (isElapsed(subject) || CLOCK_READ_ONLY.test(subject))
  /** A bound that names no pass timed on this machine and no clock read. */
  const stampDelta = (bound: string) => STAMP_DELTA.test(` ${bound}`)
    || [...bound.matchAll(/([A-Za-z_$][\w$]*)\s*-\s*([A-Za-z_$][\w$]*)/g)].some(([, x, y]) => stamps.has(x) && stamps.has(y))
  const isFixed = (bound: string | null) => !!bound && !CLOCK_READ_RE.test(bound) && !namesIn(bound).some(timed) && !stampDelta(bound) && !callsOneOf(bound, timers)
  /**
   * A bound that is itself a span timed here, alone or with fixed numbers (`10 * idle`, `idle + 50`,
   * `Math.max(...warm)`): two passes timed one after the other, so a ratio of them under a fixed
   * number written as a product. Only a cure's pass may stand beside a span.
   */
  const spanBound = (bound: string) => !namesCure(bound) && isElapsed(bound)
  const isBound = (bound: string | null) => isFixed(bound) || (!!bound && spanBound(bound))
  const noStrings = noStringsIn
  /** TypeScript's non-null `!` and `as T` casts say nothing about time: `endedAt! - t0`, `r.durationMs as number`. */
  const plain = (s: string) => s.replace(/([\w)\]])!(?!=)/g, '$1').replace(/\s+as\s+[A-Za-z_$][\w$.<>[\]|' ]*?(?=\s*(?:[-+*/<>),]|$))/g, '')

  const out: WallClockBound[] = []
  lines.forEach((text, i) => {
    if (text.includes('wall-clock-ok') && WALL_CLOCK_OK.test(text)) return
    let hit = false
    const upper = text.includes('toBeLessThan') ? UPPER.exec(text) : null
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
      hit = (isSpan(subject) && isBound(bound === null ? null : plain(noStrings(bound)))) || readsLoopDelay(subject) || (bound !== null && readsLoopDelay(bound))
    }
    const asBoolean = text.includes('<') ? BOOLEAN_BOUND.exec(text) : null
    if (!hit && asBoolean) hit = isSpan(plain(asBoolean[1].trim())) && isBound(plain(asBoolean[2].trim()))
    if (hit) out.push({ line: i + 1, text: text.trim() })
  })
  return out
}
