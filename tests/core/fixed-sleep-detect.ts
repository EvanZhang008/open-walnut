/**
 * The reader behind fixed-sleep-wait-guard.test.ts: which lines of a test file are a fixed sleep
 * (a standalone `await` of a sleep of N ms, N a number or a CONSTANT expression, not 0 or 1), by
 * any name the file gives it. Plain text reading, no TypeScript parse: good enough for test code,
 * and every shape it knows has a unit case in the guard.
 */

/** A fixed ms: a number, a CONSTANT or a member CONSTANT (`T.SETTLE_MS`), and sums of them. */
const ATOM = String.raw`(?:[\d_]+|(?:\w+\.)*[A-Z][A-Z0-9_]*)`
const ARG = String.raw`${ATOM}(?:\s*[-+*/]\s*${ATOM})*`
/** The sleep helpers every file is read for, whatever it defines. */
export const BASE_SLEEPS: readonly string[] = ['sleep', 'delay', 'wait', 'pause']
const sleepRes = new Map<string, RegExp>()
function sleepRe(names: readonly string[]): RegExp {
  const key = [...new Set(names)].sort().join('|')
  let re = sleepRes.get(key)
  if (!re) {
    re = new RegExp(
      String.raw`^\s*await\s+(?:new\s+Promise(?:<[^>]*>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\1\s*,\s*(${ARG})\s*\)\s*;?\s*\}?\s*\)` +
      String.raw`|(?:${key})\(\s*(${ARG})\s*\)|setTimeout\(\s*(${ARG})\s*\))\s*;?\s*(?:\/\/.*)?$`,
    )
    sleepRes.set(key, re)
  }
  return re
}

/** The sleep's argument when `line` is a standalone fixed sleep of 2 ms or more, else null. */
export function fixedSleepArg(line: string, names: readonly string[] = BASE_SLEEPS): string | null {
  const m = sleepRe(names).exec(line)
  if (!m) return null
  const arg = (m[2] ?? m[3] ?? m[4] ?? '').trim()
  return /^[01]$/.test(arg) ? null : arg
}

/**
 * A function whose whole body is a setTimeout promise on its one ms parameter: a fixed sleep by
 * whatever name the file gives it (2026-12-11: `await settle(50)` in host-judged-runner.test.ts
 * failed 3 of 3 runs at load 110, unseen by a scan that knew only sleep, delay, wait and pause).
 */
const SLEEP_DEF = new RegExp(
  String.raw`(?:const|let|function)\s+(\w+)\s*(?:=\s*(?:async\s*)?)?\(\s*(\w+)\s*(?::\s*number)?\s*(?:=\s*(\w+))?\s*\)\s*(?::\s*Promise<\w+>\s*)?(?:=>)?\s*\{?\s*` +
  String.raw`(?:return\s+)?(?:await\s+)?new\s+Promise(?:<\w+>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\4\s*,\s*\2\s*\)`,
  'g',
)

/** The names `text` defines as a fixed sleep on its ms parameter (SLEEP_DEF). */
export function sleepHelperNames(text: string): string[] {
  return [...new Set([...text.matchAll(SLEEP_DEF)].map((m) => m[1]))]
}

/** SLEEP_DEF names whose ms parameter has a default of 2 ms or more: `await settle()` sleeps it. */
function defaultSleepNames(text: string): string[] {
  return [...new Set([...text.matchAll(SLEEP_DEF)].filter((m) => m[3] && !/^[01]$/.test(m[3]) && new RegExp(`^${ARG}$`).test(m[3])).map((m) => m[1]))]
}

/** The index of the bracket closing the one at `open` (quotes skipped), or -1. */
function closeOf(text: string, open: number): number {
  const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  const stack: string[] = []
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++
      continue
    }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; continue }
    if (pairs[c]) stack.push(pairs[c])
    else if (c === ')' || c === ']' || c === '}') {
      if (stack.pop() !== c) return -1
      if (stack.length === 0) return i
    }
  }
  return -1
}

/** The statements of a block's text at its top level (split on `;` and new lines outside brackets). */
function statements(body: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]
    if (c === '"' || c === "'" || c === '`') {
      for (i++; i < body.length && body[i] !== c; i++) if (body[i] === '\\') i++
      continue
    }
    if (c === '/' && body[i + 1] === '/') { while (i < body.length && body[i] !== '\n') i++; i--; continue }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (depth === 0 && (c === ';' || c === '\n')) { out.push(body.slice(start, i)); start = i + 1 }
  }
  out.push(body.slice(start))
  return out.map((s) => s.replace(/\/\/.*$/gm, '').trim()).filter(Boolean)
}

/** One function the text defines: its name, whether it is called on a receiver (a method), and its last statement. */
interface FnDef { name: string; method: boolean; params: string; last: string; body: string }

/** Where a definition opens: the name's group and whether it is a method. Each pattern ends at its parameters' `(`. */
const DEF_PATTERNS: Array<{ re: RegExp; method: boolean }> = [
  // function name(  /  async function name(
  { re: /^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*(?:<[^>]*>)?\s*\(/gm, method: false },
  // const name = (  /  const name = async (  /  const name: T = async (
  { re: /^[ \t]*(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::(?:[^=\n]|=>)+)?=\s*(?:async\s*)?\(/gm, method: false },
  // async name(  (a class or object method)
  { re: /^[ \t]*(?:(?:public|private|protected|static|override)\s+)*async\s+(\w+)\s*\(/gm, method: true },
  // name: [async] (  /  name = [async] (  (an object property or class field)
  { re: /^[ \t]*(?:(?:public|private|protected|static|readonly)\s+)*(\w+)\s*(?::|=)\s*(?:async\s*)?\(/gm, method: true },
  // name(...) {  (a method that is not async; the line ends in its body's brace)
  {
    re: /^[ \t]*(?:(?:public|private|protected|static|override)\s+)*(?!(?:if|for|while|switch|catch|function|return|await|new|typeof|else|do|with|describe|it|test)\b)(\w+)\s*\((?=[^\n]*\)\s*(?::\s*[^{=\n]+)?\{\s*(?:\/\/.*)?$)/gm,
    method: true,
  },
]

/** The last text read and its definitions: one file is read several times in a row. */
let read: { text: string; defs: FnDef[] } | null = null

/** Every function `text` defines, by the shapes DEF_PATTERNS knows. */
function fnDefs(text: string): FnDef[] {
  if (read?.text === text) return read.defs
  const out: FnDef[] = []
  for (const { re, method } of DEF_PATTERNS) {
    for (const m of text.matchAll(re)) {
      if (m[1] === 'function') continue
      const paren = m.index! + m[0].length - 1
      const paramsEnd = closeOf(text, paren)
      if (paramsEnd < 0) continue
      const params = text.slice(paren + 1, paramsEnd)
      // After the parameters: an optional return type, an optional `=>`, then a block or an expression.
      const after = /^\s*(?::\s*[^={\n]+)?\s*(=>)?\s*/.exec(text.slice(paramsEnd + 1))!
      const at = paramsEnd + 1 + after[0].length
      if (text[at] === '{') {
        const end = closeOf(text, at)
        if (end < 0) continue
        const body = text.slice(at + 1, end)
        out.push({ name: m[1], method, params, last: statements(body).at(-1) ?? '', body })
      } else if (after[1]) {
        // An expression body: it runs to the end of its statement or property (its line, or its brackets).
        let end = at
        while (end < text.length && !'\n;,)}]'.includes(text[end])) {
          if ('([{'.includes(text[end])) { const close = closeOf(text, end); if (close < 0) break; end = close }
          end++
        }
        const body = text.slice(at, end)
        out.push({ name: m[1], method, params, last: body.trim(), body })
      }
    }
  }
  read = { text, defs: out }
  return out
}

/** A call that moves fake timers instead of waiting on the clock. */
const FAKE_ADVANCE = /\b(?:vi|jest)\.(?:advanceTimersByTime|advanceTimersToNextTimer|runAllTimers|runOnlyPendingTimers)(?:Async)?\s*\(/

/**
 * The names `text` defines as a function that advances fake timers, like
 * `async function wait(ms) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }`: a
 * call of one moves a fake clock and waits on nothing real, whatever its name (2026-12-11: the
 * composer tests' `wait` took the base sleep name, so 51 allowlist entries said "fake timers" one by
 * one, and a helper ending in `await wait(10)` read as a real sleep).
 */
export function fakeAdvanceNames(text: string): string[] {
  return [...new Set(fnDefs(text).filter((d) => FAKE_ADVANCE.test(d.body)).map((d) => d.name))]
}

/** The sleeps a file's own text names: the base names and its SLEEP_DEF helpers, less any it defines as a fake-timer advance. */
export function ownSleeps(text: string): string[] {
  const fake = new Set(fakeAdvanceNames(text))
  return [...BASE_SLEEPS, ...sleepHelperNames(text)].filter((n) => !fake.has(n))
}

/** A standalone awaited call of one of `fns` (`await name(...)`) or `methods` (`await x.name(...)`); `bare`: with no arguments only. */
function callOf(line: string, fns: readonly string[], methods: readonly string[] = [], bare = false): boolean {
  const args = bare ? String.raw`\(\s*\)` : String.raw`\(.*\)`
  const tail = String.raw`\s*;?\s*(?:\/\/.*)?$`
  if (fns.length && new RegExp(String.raw`^\s*await\s+(?:${fns.join('|')})${args}${tail}`).test(line)) return true
  return methods.length > 0 && new RegExp(String.raw`^\s*await\s+[\w$?!.\[\]]+?\??\.(?:${methods.join('|')})${args}${tail}`).test(line)
}

/** The helpers of one file a call of which is a fixed sleep. */
export interface SleepEndings {
  /** Functions whose last statement is a fixed sleep (or a call of another of these): any call. */
  fns: string[]
  /** The same, defined as methods: a call on a receiver (`await h.settle()`). */
  methods: string[]
  /** Sleep helpers on an ms parameter with a fixed default: a call with no argument (`await settle()`). */
  bare: string[]
}

/**
 * The helpers `text` defines whose call ends in a fixed sleep, whatever came before it: the last
 * statement of the body (a block's, a one-line block's, or an expression's), read as awaited, is a
 * fixed sleep or a call of another such helper (2026-12-11: thread-answer-reads.test.ts's
 * `settled(file)` waited for the file, then slept 50 ms, and its callers asserted at once; 2 to 3
 * of 26 failed per run at load 108. Then a review found zero-argument sleeps, `return new Promise`
 * endings, one-line bodies and methods the first version missed, some 400 sites).
 */
export function sleepEndings(text: string, sleeps: readonly string[] = ownSleeps(text)): SleepEndings {
  const fake = new Set(fakeAdvanceNames(text))
  const defs = fnDefs(text).filter((d) => !fake.has(d.name))
  const fns = new Set<string>()
  const methods = new Set<string>()
  const bare = defaultSleepNames(text).filter((n) => sleeps.includes(n))
  // A helper ending in a call of another one ends in its sleep too: read until nothing new joins.
  for (let round = 0; round < 5; round++) {
    const before = fns.size + methods.size
    for (const d of defs) {
      // `return x`, an unawaited `x` and `x.then(...)` all end in x.
      const last = d.last.replace(/^return\s+/, '').replace(/^(?!await\s)/, 'await ').replace(/\)\s*\.then\([\s\S]*\)\s*;?$/, ')')
      const ends = fixedSleepArg(last, sleeps) !== null || callOf(last, [...fns], [...methods]) || callOf(last, bare, [], true)
      if (ends) (d.method ? methods : fns).add(d.name)
    }
    if (fns.size + methods.size === before) break
  }
  return { fns: [...fns], methods: [...methods], bare }
}

/** The names of sleepEndings, functions and methods together. */
export function sleepEndingHelperNames(text: string, sleeps?: readonly string[]): string[] {
  const e = sleepEndings(text, sleeps)
  return [...e.fns, ...e.methods]
}

/** The names `text` imports by name from a file under tests/. */
function importedNames(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]*)['"]/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim()
      if (name && /^\w+$/.test(name)) out.push(name)
    }
  }
  return out
}

const EXPECT = /\bexpect(?:\.soft)?\s*\(/

/**
 * The `n` code lines after line `i`: blank lines and comment lines do not count, so a comment
 * between a sleep and its expect never hides the pair (2026-12-11 review: some 40 such sites).
 */
function nextCodeLines(lines: readonly string[], i: number, n: number): string[] {
  const out: string[] = []
  for (let j = i + 1; j < lines.length && out.length < n; j++) {
    const t = lines[j].trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue
    out.push(lines[j])
  }
  return out
}

/**
 * Sites in one file's text: the trimmed sleep line of each fixed sleep followed within 3 code lines by
 * an expect. Its sleeps are the base names, the ones it defines, the helpers that end in one, and
 * `shared`: the sleep helpers other test files export, as far as it imports them.
 */
export function fixedSleepSites(text: string, shared: ReadonlySet<string> = new Set()): Array<{ line: number; sleep: string }> {
  const fake = new Set(fakeAdvanceNames(text))
  const imported = importedNames(text).filter((n) => shared.has(n) && !fake.has(n))
  const names = [...ownSleeps(text), ...imported]
  const ending = sleepEndings(text, names)
  const fns = [...ending.fns, ...imported]
  const lines = text.split('\n')
  const sites: Array<{ line: number; sleep: string }> = []
  lines.forEach((line, i) => {
    const sleeps = fixedSleepArg(line, names) !== null || callOf(line, fns, ending.methods) || callOf(line, ending.bare, [], true)
    if (!sleeps) return
    if (nextCodeLines(lines, i, 3).some((next) => EXPECT.test(next))) sites.push({ line: i + 1, sleep: line.trim() })
  })
  return sites
}

/** The sleep helpers `text` exports by name (a SLEEP_DEF helper, or a function that ends in a sleep). */
export function exportedSleepNames(text: string): string[] {
  const e = sleepEndings(text)
  return [...new Set([...sleepHelperNames(text), ...e.fns])]
    .filter((name) => new RegExp(String.raw`export\s+(?:async\s+)?(?:const|let|function)\s+${name}\b`).test(text))
}
