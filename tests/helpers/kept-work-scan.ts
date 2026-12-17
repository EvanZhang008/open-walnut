/**
 * Source scans for work nobody holds that reads or writes the session store after a test ends
 * (tests/providers/host-run-work-teardown-guard.test.ts): a session record write left bare in src,
 * a trackerLater callback that drops its write, and a test teardown that removes a store before it
 * waits for kept work (src/lib/kept-work.ts). Each takes source text, so the guard proves on
 * examples that it finds each shape. No side effects on import.
 */

/** Comments blanked, same length, so positions and line numbers hold. */
export function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:'"`\\])\/\/.*$/gm, (m, p: string) => p + ' '.repeat(m.length - p.length))
}

const lineOf = (src: string, index: number): number => src.slice(0, index).split('\n').length

/** The text from `open` (a `(` or `{`) to its match, both included. */
function balanced(src: string, open: number): string {
  const close = src[open] === '(' ? ')' : '}'
  let depth = 0
  for (let i = open; i < src.length; i++) {
    if (src[i] === src[open]) depth++
    else if (src[i] === close && --depth === 0) return src.slice(open, i + 1)
  }
  return src.slice(open)
}

const RECORD_WRITE = /(?<![\w.$])(?:[\w$]+(?:\(\))?\.)*(?:updateSessionRecord\w*|createSessionRecord)\(/g
/** Held: awaited, returned, an arrow's value, or a value or argument of something else. */
const HELD_WRITE = /(?:\bawait|\breturn|=>|[(,=?:]|&&|\|\|)\s*$/
const TRACKER_LOAD = /(?:records\.loadTracker\(\)|import\(\s*['"][^'"]*session-tracker\.js['"]\s*\))\s*\.then\(/g
/** Held: awaited, returned, kept, or a value (a field, an argument) someone else holds. */
const HELD_LOAD = /(?:\bawait|\breturn|keepStoreWork\(|[=(,])\s*$/

/**
 * Session record writes nobody holds in one source file: a call dropped as a statement or with
 * `void`, a tracker load's callback run later with nobody holding it (loadTracker: any; an import of
 * session-tracker.js: one that writes). Each as `line N: what`.
 */
export function bareRecordWrites(source: string): string[] {
  const src = stripComments(source)
  const out: string[] = []
  for (const m of src.matchAll(RECORD_WRITE)) {
    const before = src.slice(Math.max(0, m.index! - 200), m.index!)
    // Its declaration (a function, or an async method), not a call.
    if (/\b(?:function|async)\s*$/.test(before)) continue
    if (/\bvoid\s*$/.test(before) || !HELD_WRITE.test(before)) out.push(`line ${lineOf(src, m.index!)}: ${m[0]}`)
  }
  for (const m of src.matchAll(TRACKER_LOAD)) {
    const before = src.slice(Math.max(0, m.index! - 200), m.index!).replace(/(?:sessionPort\(\)|[\w$]+)\.$/, '')
    if (HELD_LOAD.test(before)) continue
    const callback = balanced(src, m.index! + m[0].length - 1)
    if (m[0].startsWith('records.') || new RegExp(RECORD_WRITE.source).test(callback)) out.push(`line ${lineOf(src, m.index!)}: ${m[0]}`)
  }
  return out
}

/** The task store and the message queue (the session store's loads are bareRecordWrites'). */
const PORT_LOAD = /sessionPort\(\)\.(?:tasks|messages)\.load\w+\(\)\s*\.then\(/g
const ASYNC_IIFE = /(?:^[ \t]*;|\bvoid\s*)\(async\s*\(\)\s*=>\s*\{/gm
const STORE_TOUCH = /\.load(?:Tracker|Phase|TaskManager|StartLink|MessageQueue)\(\)|\b(?:updateSessionRecord\w*|createSessionRecord|persistSessionRecord)\(|\bimport\(\s*['"][^'"]*\/(?:session-tracker|task-manager|message-queue|task-complete-stop|session-stop)\.js['"]\s*\)/

/**
 * A session provider's store work nobody holds (src/providers/): a load of a store's module through
 * the session port whose work runs later with nobody holding it, and an async IIFE dropped as a
 * statement whose body touches a store. Each as `line N: what`.
 */
export function bareSessionStoreWork(source: string): string[] {
  const src = stripComments(source)
  const out: string[] = []
  for (const m of src.matchAll(PORT_LOAD)) {
    if (HELD_LOAD.test(src.slice(Math.max(0, m.index! - 200), m.index!))) continue
    out.push(`line ${lineOf(src, m.index!)}: ${m[0]}`)
  }
  // Work that waits for a session's id first: armed (armWait), its start run through `.run(`.
  for (const m of src.matchAll(/\bsessionReady\.then\(/g)) {
    if (!/\.run\(/.test(balanced(src, m.index! + m[0].length - 1))) out.push(`line ${lineOf(src, m.index!)}: sessionReady.then`)
  }
  for (const m of src.matchAll(ASYNC_IIFE)) {
    if (STORE_TOUCH.test(balanced(src, m.index! + m[0].length - 1))) out.push(`line ${lineOf(src, m.index!)}: an async IIFE`)
  }
  return out
}

/** trackerLater callbacks (claude-code-session.ts) whose read or write is not what they return or await. */
export function unheldTrackerLaterCalls(source: string): string[] {
  const src = stripComments(source)
  const out: string[] = []
  for (const m of src.matchAll(/\btrackerLater\(/g)) {
    if (/\bfunction\s*$/.test(src.slice(Math.max(0, m.index! - 20), m.index!))) continue
    const arg = balanced(src, m.index! + m[0].length - 1)
    for (const call of arg.matchAll(/(?<![\w.$])(?:updateSessionRecord\w*|createSessionRecord|getSessionByClaudeId)\(/g)) {
      const before = arg.slice(0, call.index!)
      if (/\bvoid\s*$/.test(before) || !/(?:\bawait|\breturn|=>)\s*$/.test(before)) out.push(`line ${lineOf(src, m.index! + call.index!)}: ${call[0]}`)
    }
  }
  return out
}

const DRIVES_SESSION = /\bnew (?:ClaudeCodeSession|SessionRunner)\(/
const WAITS_KEPT = /\b(?:probeTeardown|settleBackgroundWork|endKeptWork)\(/

/** Each hook body, and each body of a function the file passes to a hook by name. */
function teardownBlocks(src: string): Array<{ open: number; end: number }> {
  const out: Array<{ open: number; end: number }> = []
  const add = (open: number) => out.push({ open, end: open + balanced(src, open).length })
  for (const m of src.matchAll(/\b(?:beforeEach|afterEach|beforeAll|afterAll)\(\s*(?:async\s*)?\(\s*\)\s*=>\s*\{/g)) add(m.index! + m[0].length - 1)
  const named = new Set([...src.matchAll(/\b(?:beforeEach|afterEach|beforeAll|afterAll)\(\s*([\w$]+)\s*[,)]/g)].map((m) => m[1]))
  for (const name of named) {
    const decl = new RegExp(`\\bfunction\\s+${name}\\s*\\([^)]*\\)[^{]*\\{|\\b(?:const|let)\\s+${name}\\s*=\\s*(?:async\\s*)?\\(\\s*\\)\\s*(?::[^=]*)?=>\\s*\\{`, 'g')
    for (const m of src.matchAll(decl)) add(m.index! + m[0].length - 1)
  }
  return out
}

/**
 * In a test file that drives a session: each removal (rm, rmSync) in a hook, or in a function the
 * file passes to a hook, with no kept-work wait before it in that block. Any path: a store's folder
 * goes by many names (`const tmpBase = WALNUT_HOME`). Each as `line N`.
 */
export function unwaitedRemovals(source: string): string[] {
  const src = stripComments(source)
  if (!DRIVES_SESSION.test(src)) return []
  const blocks = teardownBlocks(src)
  const out: string[] = []
  for (const m of src.matchAll(/\b(?:rm|rmSync)\(/g)) {
    const block = blocks.filter((b) => b.open < m.index! && m.index! < b.end).sort((a, b) => b.open - a.open)[0]
    if (block && !WAITS_KEPT.test(src.slice(block.open, m.index!))) out.push(`line ${lineOf(src, m.index!)}`)
  }
  return out
}

/** Whether a test file drives a session and removes something in its hooks: what unwaitedRemovals is about. */
export function removesInTeardown(source: string): boolean {
  const src = stripComments(source)
  if (!DRIVES_SESSION.test(src)) return false
  const blocks = teardownBlocks(src)
  return [...src.matchAll(/\b(?:rm|rmSync)\(/g)].some((m) => blocks.some((b) => b.open < m.index! && m.index! < b.end))
}
