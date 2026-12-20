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
/** The same list asks again for each of a file's lines: its pattern is found without building the key. */
const sleepResByList = new WeakMap<readonly string[], RegExp>()
function sleepRe(names: readonly string[]): RegExp {
  const known = sleepResByList.get(names)
  if (known) return known
  const key = [...new Set(names)].sort().join('|')
  let re = sleepRes.get(key)
  if (!re) {
    re = new RegExp(
      String.raw`^\s*await\s+(?:new\s+Promise(?:<[^>]*>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\1\s*,\s*(${ARG})\s*\)\s*;?\s*\}?\s*\)` +
      String.raw`|(?:${key})\(\s*(${ARG})\s*\)|setTimeout\(\s*(${ARG})\s*\))\s*;?\s*(?:\/\/.*)?$`,
    )
    sleepRes.set(key, re)
  }
  sleepResByList.set(names, re)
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

/** The setTimeout every SLEEP_DEF match holds: on two names, the second a parameter (never a number). */
const SLEEP_DEF_END = /setTimeout\(\s*\w+\s*,\s*[A-Za-z_$][\w$]*\s*\)/

/** The last text read for SLEEP_DEF and its matches: one file is asked several times in a row. */
let sleepDefsRead: { text: string; matches: RegExpMatchArray[] } | null = null
function sleepDefs(text: string): RegExpMatchArray[] {
  if (sleepDefsRead?.text === text) return sleepDefsRead.matches
  // SLEEP_DEF ends in `setTimeout(resolve, ms)` on a named parameter: a text without one has none,
  // and is not scanned (most files only sleep a literal, `setTimeout(r, 50)`).
  const matches = SLEEP_DEF_END.test(text) ? [...text.matchAll(SLEEP_DEF)] : []
  sleepDefsRead = { text, matches }
  return matches
}

/** The names `text` defines as a fixed sleep on its ms parameter (SLEEP_DEF). */
export function sleepHelperNames(text: string): string[] {
  return [...new Set(sleepDefs(text).map((m) => m[1]))]
}

/** SLEEP_DEF names whose ms parameter has a default of 2 ms or more: `await settle()` sleeps it. */
function defaultSleepNames(text: string): string[] {
  return [...new Set(sleepDefs(text).filter((m) => m[3] && !/^[01]$/.test(m[3]) && new RegExp(`^${ARG}$`).test(m[3])).map((m) => m[1]))]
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
  // Every FAKE_ADVANCE name holds "Timer": a text without it is not scanned for one.
  if (!text.includes('Timer') || !FAKE_ADVANCE.test(text)) return []
  return [...new Set(fnDefs(text).filter((d) => FAKE_ADVANCE.test(d.body)).map((d) => d.name))]
}

/** The sleeps a file's own text names: the base names and its SLEEP_DEF helpers, less any it defines as a fake-timer advance. */
export function ownSleeps(text: string): string[] {
  const fake = new Set(fakeAdvanceNames(text))
  return [...BASE_SLEEPS, ...sleepHelperNames(text)].filter((n) => !fake.has(n))
}

/** callOf's patterns, made once per set of names (a file asks the same ones for each of its lines). */
const callRes = new Map<string, { fn: RegExp | null; method: RegExp | null }>()

/** A standalone awaited call of one of `fns` (`await name(...)`) or `methods` (`await x.name(...)`); `bare`: with no arguments only. */
function callOf(line: string, fns: readonly string[], methods: readonly string[] = [], bare = false): boolean {
  const key = `${fns.join('|')}\u0000${methods.join('|')}\u0000${bare}`
  let res = callRes.get(key)
  if (!res) {
    const args = bare ? String.raw`\(\s*\)` : String.raw`\(.*\)`
    const tail = String.raw`\s*;?\s*(?:\/\/.*)?$`
    res = {
      fn: fns.length ? new RegExp(String.raw`^\s*await\s+(?:${fns.join('|')})${args}${tail}`) : null,
      method: methods.length ? new RegExp(String.raw`^\s*await\s+[\w$?!.\[\]]+?\??\.(?:${methods.join('|')})${args}${tail}`) : null,
    }
    callRes.set(key, res)
  }
  return (res.fn?.test(line) ?? false) || (res.method?.test(line) ?? false)
}

/**
 * The statement a wrapper ends with: the last of a `try` block, or of the callback a React `act`
 * runs (`await act(async () => { ...; await settle() })`), read through as many such wrappers as
 * it holds (2026-12-20: phone-layer-keep-on-breakpoint.test.ts's `step` ran `fn` and a 20 ms sleep
 * inside `act` inside `try`, its callers asserted at once, and an unwind that landed one timer turn
 * after the sleep failed a land at load 100). Any other statement is its own end.
 */
function endOf(stmt: string): string {
  for (let depth = 0; depth < 8; depth++) {
    const s = stmt.trim().replace(/^return\s+/, '').replace(/^await\s+/, '')
    const tryAt = /^try\s*\{/.exec(s)
    const actAt = /^act\(\s*async\s*\(\s*\)\s*=>\s*/.exec(s)
    if (tryAt) {
      const end = closeOf(s, tryAt[0].length - 1)
      if (end < 0) return stmt
      stmt = statements(s.slice(tryAt[0].length, end)).at(-1) ?? ''
    } else if (actAt) {
      const at = actAt[0].length
      if (s[at] !== '{') return s.slice(at).replace(/\)\s*;?\s*$/, '')
      const end = closeOf(s, at)
      if (end < 0) return stmt
      stmt = statements(s.slice(at + 1, end)).at(-1) ?? ''
    } else return stmt
  }
  return stmt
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
 * Whether `text` has a fixed sleep (fixedSleepArg's shapes, unanchored) or a bare call of one of
 * `sleeps` that can be the last statement of a function: an arrow's body, or a sleep with only `;`,
 * line comments and the block's closing brace (or a `.then(`) after it. Every chain of helpers
 * ending in a sleep bottoms out in one; a text without one ends no helper in a sleep.
 */
function mayEndInSleep(text: string, sleeps: readonly string[]): boolean {
  const names = sleeps.join('|')
  const sleep = String.raw`(?:new\s+Promise(?:<[^>]*>)?\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\{?\s*setTimeout\(\s*\1\s*,\s*${ARG}\s*\)\s*;?\s*\}?\s*\)` +
    String.raw`|(?:${names})\(\s*(?:${ARG})?\s*\)|setTimeout\(\s*${ARG}\s*\))`
  const prefix = String.raw`(?:return\s+)?(?:await\s+)?`
  // Two patterns, each with the one capture its setTimeout's resolver refers back to. The second
  // leaves out where its statement starts: a superset, and it scans much faster than one tried at
  // every line start.
  return new RegExp(String.raw`=>\s*${prefix}${sleep}`).test(text) ||
    new RegExp(String.raw`${sleep}(?:\s*\.then\(|(?:[\s;]|\/\/[^\n]*)*\})`).test(text)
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
  const bare = defaultSleepNames(text).filter((n) => sleeps.includes(n))
  // Every helper the rounds below find ends, at the bottom of its chain, in a statement that starts
  // with a sleep (a fixed one, or a bare call of a defaulted one): a text with no such statement
  // start ends no helper in a sleep, and its functions are not read at all.
  if (!mayEndInSleep(text, sleeps)) return { fns: [], methods: [], bare }
  const fake = new Set(fakeAdvanceNames(text))
  const defs = fnDefs(text).filter((d) => !fake.has(d.name))
  const fns = new Set<string>()
  const methods = new Set<string>()
  // A helper ending in a call of another one ends in its sleep too: read until nothing new joins.
  for (let round = 0; round < 5; round++) {
    const before = fns.size + methods.size
    for (const d of defs) {
      // `return x`, an unawaited `x` and `x.then(...)` all end in x.
      const last = endOf(d.last).replace(/^return\s+/, '').replace(/^(?!await\s)/, 'await ').replace(/\)\s*\.then\([\s\S]*\)\s*;?$/, ')')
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
/** The same test as EXPECT on a whole text, found by its word first (a scan from a `\b` is slow). */
function hasExpect(text: string): boolean {
  const rest = /(?:\.soft)?\s*\(/y
  for (let at = text.indexOf('expect'); at >= 0; at = text.indexOf('expect', at + 1)) {
    if (at > 0 && /\w/.test(text[at - 1])) continue
    rest.lastIndex = at + 'expect'.length
    if (rest.test(text)) return true
  }
  return false
}

/** How every sleep line the reader knows starts (fixedSleepArg's and callOf's patterns). */
const AWAIT_LINE = /^\s*await\s/

/**
 * The indexes of the `n` code lines after line `i`: blank lines and comment lines do not count, so a comment
 * between a sleep and its expect never hides the pair (2026-12-11 review: some 40 such sites).
 */
function nextCodeLines(lines: readonly string[], i: number, n: number): number[] {
  const out: number[] = []
  for (let j = i + 1; j < lines.length && out.length < n; j++) {
    const t = lines[j].trim()
    if (!t || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) continue
    out.push(j)
  }
  return out
}

/**
 * Every sleep the reader knows ends in a `setTimeout`, a base sleep's call (`sleep(`) or a call of a
 * name another file exports (`nap(`): a text with none of them holds no sleep, by any name it
 * defines (2026-12-12: the guard read every test file whole and held its worker's loop 16 s on a
 * loaded host, past the quick layer's test time; most files hold no sleep at all).
 */
const MAY_SLEEP = new RegExp(String.raw`setTimeout|\b(?:${BASE_SLEEPS.join('|')})\(`)
function maySleep(text: string, shared: ReadonlySet<string> = new Set()): boolean {
  if (text.includes('setTimeout')) return true
  if (BASE_SLEEPS.some((name) => text.includes(`${name}(`)) && MAY_SLEEP.test(text)) return true
  for (const name of shared) if (text.includes(`${name}(`)) return true
  return false
}

/**
 * Sites in one file's text: the trimmed sleep line of each fixed sleep followed within 3 code lines by
 * an expect. Its sleeps are the base names, the ones it defines, the helpers that end in one, and
 * `shared`: the sleep helpers other test files export, as far as it imports them.
 */
export function fixedSleepSites(text: string, shared: ReadonlySet<string> = new Set()): Array<{ line: number; sleep: string }> {
  // Most files hold no sleep or no expect: a site needs both, so their text is not read further.
  if (!hasExpect(text) || !maySleep(text, shared)) return []
  return sleepSitesBefore(text, shared, (lines, i) => nextCodeLines(lines, i, 3).some((j) => EXPECT.test(lines[j])))
}

/** A timer that fails the race it loses: its callback rejects (`reject(`, `rej(`) or throws. */
const FAILING_TIMER = /setTimeout\(\s*(?:\(\s*\)|\w+)\s*=>\s*\{?\s*(?:rej(?:ect)?\(|throw\b)/

/** Whether line `at` starts a `Promise.race(...)` one of whose sides is a FAILING_TIMER. */
function deadlineRaceAt(lines: readonly string[], at: number): boolean {
  const start = lines[at].indexOf('Promise.race(')
  if (start < 0) return false
  // The race's arguments may run over many lines: read them whole, to their closing bracket.
  const text = lines.slice(at, at + 40).join('\n')
  const open = text.indexOf('(', start)
  const close = closeOf(text, open)
  return FAILING_TIMER.test(close < 0 ? text.slice(open) : text.slice(open, close + 1))
}

/**
 * Sites of a fixed sleep followed within 3 code lines by a deadline race: `Promise.race` against a
 * timer that rejects (`setTimeout(() => reject(new Error('onExit did not fire')), 1500)`). The race's
 * reject is the test's assertion, so the sleep before it is the same wait on a clock as one before an
 * expect (2026-12-15: remote-session-dead-autorespawn.test.ts slept 200 ms, killed the session and
 * raced its onExit against 1.5 s; its expect came 7 lines on, outside fixedSleepSites' window, and it
 * failed with no change of ours on a dev host).
 */
export function deadlineRaceSites(text: string, shared: ReadonlySet<string> = new Set()): Array<{ line: number; sleep: string }> {
  if (!text.includes('Promise.race(') || !maySleep(text, shared)) return []
  return sleepSitesBefore(text, shared, (lines, i) => nextCodeLines(lines, i, 3).some((j) => deadlineRaceAt(lines, j)))
}

/** The fixed sleeps of `text` (by every name it knows) whose line `follows` accepts. */
function sleepSitesBefore(
  text: string,
  shared: ReadonlySet<string>,
  follows: (lines: readonly string[], i: number) => boolean,
): Array<{ line: number; sleep: string }> {
  // Every sleep shape is a line that starts with `await`: only such a line with the right thing after
  // it can be a site, and a file with none is not read for its helpers.
  const lines = text.split('\n')
  const candidates: number[] = []
  lines.forEach((line, i) => {
    if (AWAIT_LINE.test(line) && follows(lines, i)) candidates.push(i)
  })
  if (candidates.length === 0) return []
  const fake = new Set(fakeAdvanceNames(text))
  const imported = importedNames(text).filter((n) => shared.has(n) && !fake.has(n))
  const names = [...ownSleeps(text), ...imported]
  const ending = sleepEndings(text, names)
  const fns = [...ending.fns, ...imported]
  const sites: Array<{ line: number; sleep: string }> = []
  for (const i of candidates) {
    const line = lines[i]
    if (fixedSleepArg(line, names) !== null || callOf(line, fns, ending.methods) || callOf(line, ending.bare, [], true)) sites.push({ line: i + 1, sleep: line.trim() })
  }
  return sites
}

/** Where an exported name starts, as the filter below reads it. */
const EXPORTED_FN = /export\s+(?:async\s+)?(?:const|let|function)\s/

/** The sleep helpers `text` exports by name (a SLEEP_DEF helper, or a function that ends in a sleep). */
export function exportedSleepNames(text: string): string[] {
  if (!EXPORTED_FN.test(text) || !maySleep(text)) return []
  const e = sleepEndings(text)
  return [...new Set([...sleepHelperNames(text), ...e.fns])]
    .filter((name) => new RegExp(String.raw`export\s+(?:async\s+)?(?:const|let|function)\s+${name}\b`).test(text))
}

/** A browser spec's fixed wait: `await page.waitForTimeout(150)` (a number or a CONSTANT, never one read off a clock). */
const BROWSER_FIXED_WAIT = /^\s*await\s+[\w$.]+\.waitForTimeout\(\s*(?:[\d_]+|[A-Z][A-Z0-9_]*)\s*\)/

/**
 * Sites in a browser spec's text (tests/e2e/browser): a fixed `waitForTimeout` followed within 3 code
 * lines by an expect. The browser's work lands when the page gets to it, which a loaded runner
 * puts past any fixed wait (2026-12-19, CI: sheet-width-edges.spec.ts read the sheet 150 ms after
 * a drag, before the edges had measured it). Wait on what the step changes instead.
 */
export function browserFixedWaitSites(text: string): Array<{ line: number; sleep: string }> {
  if (!text.includes('waitForTimeout(') || !hasExpect(text)) return []
  const lines = text.split('\n')
  const out: Array<{ line: number; sleep: string }> = []
  lines.forEach((line, i) => {
    if (!BROWSER_FIXED_WAIT.test(line)) return
    if (nextCodeLines(lines, i, 3).some((j) => EXPECT.test(lines[j]))) out.push({ line: i + 1, sleep: line.trim() })
  })
  return out
}
