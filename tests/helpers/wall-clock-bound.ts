/**
 * Finds test lines that hold elapsed wall clock under a fixed number of milliseconds:
 * `expect(Date.now() - t0).toBeLessThan(1_000)`, or the same through a variable
 * (`const took = performance.now() - t0` ... `expect(took).toBeLessThan(500)`) or a
 * measured field (`expect(r.waitedFor.ms).toBeLessThan(1_500)`).
 *
 * Such a line passes alone and fails on a busy machine: how long a step takes under load
 * says nothing about whether it waited for the wrong thing (2026-12-01, the voice tests).
 * The cure is never a larger number. Make the wrong path outlast the test (the thing it
 * would wait for never ends), check which path was taken (the result or the error that
 * names it), or compare with a pass over the same work timed on the same machine.
 *
 * A line whose clock is fake (vi.useFakeTimers, a clock the test drives) or that times
 * nothing real says so on the same line: `// wall-clock-ok: <why, 10+ characters>`.
 *
 * Read by tests/core/wall-clock-bound-ratchet.test.ts.
 */

/** A fixed number: a literal, a constant, or a sum or product of them. */
const FIXED = String.raw`(?:[\d_.]+|[A-Z][A-Z0-9_]*)(?:\s*[*+]\s*(?:[\d_.]+|[A-Z][A-Z0-9_]*))*`
/** `.toBeLessThan(<bound>)`: the bound's text. */
const UPPER_BOUND = /\.toBeLessThan(?:OrEqual)?\(\s*([^,()]+?)\s*[,)]/
/** `expect(<subject> < <bound>).toBe(true)`: the same bound written as a boolean. */
const BOOLEAN_BOUND = /expect\(\s*([^<>]+?)\s*<=?\s*([^,()<>]+?)\s*\)\s*\.toBe(?:Truthy\(|\(true)/
/** `const budget = 1_000`: a local name that holds a fixed number. */
const NUMERIC_LOCAL = new RegExp(String.raw`\b(?:const|let|var)\s+(\w+)\s*=\s*(${FIXED})\s*(?:[;,]|$)`)
/** A clock read minus a start: the elapsed time itself. */
const CLOCK_DELTA = /\b(?:Date\.now\(\)|performance\.now\(\))\s*-\s*[\w.[\]]+/
/** Two clock stamps subtracted (`firstDownAt - startedAt`, `st.reportedAt - st.since`): a span too. */
const STAMP_DELTA = /(?:^|[\s(])[\w.[\]]*(?:[a-z]At|\bt\d|\bstarted|\bsince)\]?\s*-\s*[\w.[\]]*(?:[a-z]At|\bt\d|\bstarted|\bsince|\bstart)\b/
/** A name the code under test or the test gives a measured span. */
const SPAN_FIELD = /^(?:ms|elapsed|elapsedMs|took|tookMs|duration|durationMs|waited|waitedMs|wallMs|latencyMs)$/
/** `const took = Date.now() - t0`, `took = Math.round(performance.now() - t0)`. */
const MEASURED_ASSIGN = /(?:\b(?:const|let|var)\s+|^\s*)(\w+)\s*=\s*[^;=]*?(?:Date\.now\(\)|performance\.now\(\))\s*-\s*[\w.[\]]+/
/** The opt-out: the clock is fake, or nothing real is timed. */
const WALL_CLOCK_OK = /\/\/\s*wall-clock-ok:\s*(.{10,})$/

export interface WallClockBound { line: number; text: string }

/** The subject of `expect(<subject>, <message>?).toBeLessThan(...)` on this line, or ''. */
function subjectOf(line: string): string {
  const at = line.search(/\.toBeLessThan/)
  if (at < 0) return ''
  const head = line.slice(0, at)
  const open = head.lastIndexOf('expect(')
  if (open < 0) return ''
  let depth = 0
  let end = -1
  for (let i = open + 'expect('.length; i < head.length; i++) {
    const c = head[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) { end = i; break } depth-- }
    else if (c === ',' && depth === 0) { end = i; break }
  }
  return end < 0 ? '' : head.slice(open + 'expect('.length, end).trim()
}

/** Every line of `src` that holds elapsed wall clock under a fixed number. */
export function wallClockBounds(src: string): WallClockBound[] {
  const lines = src.split('\n')
  const measured = new Set<string>()
  const numeric = new Set<string>()
  for (const line of lines) {
    const m = MEASURED_ASSIGN.exec(line)
    if (m) measured.add(m[1])
    const n = NUMERIC_LOCAL.exec(line)
    if (n) numeric.add(n[1])
  }
  const fixedNumber = new RegExp(`^${FIXED}$`)
  const isFixed = (bound: string) => fixedNumber.test(bound) || numeric.has(bound)
  const isElapsed = (subject: string) => {
    // The last name of the subject, a call's empty parentheses aside (`lag.ms()`).
    const last = /([A-Za-z_$][\w$]*)\s*(?:\(\))?\s*(?:\)|!)*\s*$/.exec(subject)?.[1] ?? ''
    return CLOCK_DELTA.test(subject) || STAMP_DELTA.test(subject) || measured.has(subject) || measured.has(last) || SPAN_FIELD.test(last)
  }
  const out: WallClockBound[] = []
  lines.forEach((text, i) => {
    if (WALL_CLOCK_OK.test(text)) return
    const upper = UPPER_BOUND.exec(text)
    const asBoolean = BOOLEAN_BOUND.exec(text)
    const hit = (upper && isFixed(upper[1].trim()) && isElapsed(subjectOf(text)))
      || (asBoolean && isFixed(asBoolean[2].trim()) && isElapsed(asBoolean[1].trim()))
    if (hit) out.push({ line: i + 1, text: text.trim() })
  })
  return out
}
