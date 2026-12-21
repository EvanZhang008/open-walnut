/**
 * The patterns tests/helpers/wall-clock-bound.ts reads a test file with: what a clock read, a stamp,
 * a measured span, a sampled field and an upper bound look like. Its header says what they find.
 */

/**
 * A clock read: what a span of real time is made from. The cures' work clock (workClockMs(), the
 * thread's CPU clock threadCpuMs()) counts too: workClockMs() is the wall clock where the runtime has
 * no thread clock, and CPU time grows on a slower machine (2026-12-18: three budgets held it under a
 * fixed number; they now count the work instead).
 */
export const CLOCK_READ = String.raw`(?:Date\.now\(\)|performance\.now\(\)|process\.hrtime(?:\.bigint)?\([^)]*\)|new Date\(\)\.getTime\(\)|workClockMs\(\)|threadCpuMs\(\))`
export const CLOCK_READ_RE = new RegExp(CLOCK_READ)
/** Whether `text` may hold a clock read, by substring alone: the cheap test before a clock regex runs on it. */
export const mayReadClock = (text: string) => text.includes('now()') || text.includes('hrtime') || text.includes('getTime()')
  || text.includes('ClockMs()') || text.includes('CpuMs()')
export const CLOCK_READ_ALL = new RegExp(CLOCK_READ, 'g')
export const STAMP_EXPR = new RegExp(String.raw`^(?:await\s+)?${CLOCK_READ}(?:\s*[+-]\s*[\w.]+)*$`)
/** `printedAt = performance.now()`: a stamp set by assignment alone. */
export const STAMP_SET = new RegExp(String.raw`(?<![\w.$])([A-Za-z_$][\w$]*)\s*=\s*${CLOCK_READ}`, 'g')
/** A file with none of these holds no bound: most test files skip the line-by-line read. */
export const ANY_BOUND = /toBeLessThan|\b(?:expect(?:\.soft)?|assert(?:\.ok)?)\([^\n]*</
export const CLOCK_READ_ONLY = new RegExp(`^${CLOCK_READ}$`)
/** A clock read minus a start: the elapsed time itself. */
export const CLOCK_DELTA = new RegExp(String.raw`${CLOCK_READ}\s*-\s*[\w.[\]]+`)
/** Two clock stamps subtracted (`firstDownAt - startedAt`, `st.reportedAt - st.since`, `end - start`): a span too. */
const STAMP = String.raw`[\w.[\]]*(?:[a-z]At|[a-z]AtMs|\bt\d|\bstarted|\bsince|\bend|\bended|\bstart)\]?`
export const STAMP_DELTA = new RegExp(String.raw`(?:^|[\s(])${STAMP}\s*-\s*${STAMP}\b`)
/** A name the code under test or the test gives a measured span. */
export const SPAN_FIELD = /^(?:ms|silentFor|elapsed|elapsedMs|took|tookMs|duration|durationMs|waited|waitedMs|wallMs|latencyMs|dt|holdMs|maxLateMs|lateMs|openMs|maxGap|gapMs|ageMs|lagMs|roundTripMs|worstPingMs)$/
/** Such a name ending a subject (`r.waitedFor.ms)`, `durationMs as number)`, `took <`): what the prefilter looks for. */
export const SPAN_FIELD_SUBJECT = new RegExp(String.raw`\b(?:${SPAN_FIELD.source.slice(4, -2)})\b(?:\(\))?[\s!)]*(?:as\s[^\n,)]*)?[),<]`)
/** A superset of STAMP_DELTA that starts at a stamp's ending (`startedAt -`), not at every word. */
export const STAMP_DELTA_LOOSE = /(?:[a-z]At(?:Ms)?|\bt\d|\bstarted|\bsince|\bend(?:ed)?|\bstart)[\]!)]*(?:\s+as\s+[\w.<>|[\]]+)?\s*-\s*\(?[\w.[\]]*(?:[a-z]At(?:Ms)?|\bt\d|\bstarted|\bsince|\bend(?:ed)?|\bstart)\b/
/** A stamp field subtracted (`fire.atMs - slot`, `now - st.at`). */
export const AT_FIELD_DELTA = /\.(?:at|atMs)\b[\]!)]*\s*-|-\s*\(?[\w$.[\]]+\.(?:at|atMs)\b/
/**
 * A field the code under test measured, kept in a list of samples (`costs.push(r.appendMs as number)`,
 * `cpus.push(r.appendCpuMs)`): a span named above, or any field named for milliseconds, so a statistic
 * of the list under a number is a span under a number (2026-12-20, journal-v2-twins: an append's wall
 * p99 24 to 129 ms against a bound of 11 to 20). Not a setting read off a configuration
 * (`timeouts.push(cfg.timeoutMs)`): a field named for a timeout, an interval, a ttl, a retry delay, a
 * deadline, a budget or a delay (CONFIGURED_FIELD), or read off an object named for settings
 * (CONFIG_OBJECT), is a number someone chose, not one that was timed. `maxMs`, `idleMs` or `windowMs`
 * may be either, so they stay samples, and so does a field of a loop variable (`spec.durationMs`).
 * A field read through Number() or a Math rounding is the same sample.
 */
const SAMPLED_FIELD = /^(?:await\s+)?(?:(?:Number|Math\.(?:round|ceil|floor|trunc))\()?([A-Za-z_$][\w$]*)(?:\??\.[A-Za-z_$][\w$]*|\[[^\]]*\])*\??\.([A-Za-z_$][\w$]*)\)?$/
const CONFIGURED_FIELD = /(?:timeout|interval|ttl|retryAfter|deadline|budget|delay)(?:Ms|Millis)$/i
const CONFIG_OBJECT = /^(?:cfg|conf|config|configs|opts|options|settings|defaults|limits)$/i
export const sampledField = (arg: string) => {
  const m = SAMPLED_FIELD.exec(arg.replace(/!(?!=)/g, '').replace(/\s+as\s+[A-Za-z_$][\w$.<>[\]|' ]*$/, '').trim())
  if (!m || CONFIG_OBJECT.test(m[1]) || CONFIGURED_FIELD.test(m[2])) return false
  return SPAN_FIELD.test(m[2]) || /[a-z0-9](?:Ms|Millis)$/.test(m[2])
}
/** The prefilter's view of it: a push of a field so named. */
export const SAMPLED_FIELD_PUSH = new RegExp(String.raw`\.push\([^)\n]*\.(?:${SPAN_FIELD.source.slice(4, -2)}|[A-Za-z_$][\w$]*[a-z0-9](?:Ms|Millis))\b`)
/** What makes a span with no clock read in the file: a loop delay histogram or a cure's own pass. */
export const SPAN_WORDS = ['monitorEventLoopDelay', 'timeBase', 'timePerCall', 'timeOnProcess']

/** `const took = Date.now() - t0`, `took = Math.round(performance.now() - t0)`. */
export const MEASURED_ASSIGN = new RegExp(String.raw`(?:\b(?:const|let|var)\s+|^\s*)(\w+)\s*=\s*[^;=]*?${CLOCK_READ}\s*-\s*[\w.[\]]+`)
/** `const base = await timeBase(...)`: a pass timed on this machine, which a bound may name. */
export const BASE_ASSIGN = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:timeBase|timePerCall|slowerBy|growth)\(/
/** `const limit = 40 * base`: a name made from another; it is a base when what it is made of is. */
export const ANY_ASSIGN = /\b(?:const|let|var)\s+(\w+|\{[^}]*\}|\[[^\]]*\])\s*=\s*([^;]+)/
/** The opt-out: the clock is fake, or nothing real is timed. */
export const WALL_CLOCK_OK = /\/\/\s*wall-clock-ok:\s*(.{10,})$/
/** An upper-bound matcher; its argument starts just past it. */
export const UPPER = /\.toBeLessThan(?:OrEqual)?\(/
/** An expect, soft or not. */
export const EXPECT = /\bexpect(?:\.soft)?\(/
export const EXPECT_ALL = new RegExp(EXPECT.source, 'g')
/** `expect(<subject> < <bound>).toBe(true)`, `assert.ok(<subject> < <bound>)`: the same bound written as a boolean. */
export const BOOLEAN_BOUND = /(?:\bexpect(?:\.soft)?|\bassert(?:\.ok)?)\(\s*([^<>]+?)\s*<=?\s*([^,<>]+?)\s*\)/
