/**
 * Source scans for work nobody holds that reads or writes the session store after a test ends
 * (tests/providers/host-run-work-teardown-guard.test.ts): a session record write left bare in src,
 * a notification store write left bare (tests/core/notifications/notification-writes-kept-guard.test.ts),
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

// The rows a session took leave the queue, and what was sent to a pod's session is kept after them (pods/sessions-back.ts).
const RECORD_WRITE = /(?<![\w.$])(?:[\w$]+(?:\(\))?\.)*(?:updateSessionRecord\w*|createSessionRecord|removeProcessed|removeTaken)\(/g

/** The index of the `(` or `[` that `close` (a `)` or `]`) ends. */
function openOf(src: string, close: number): number {
  let depth = 0
  for (let i = close; i >= 0; i--) {
    if (src[i] === ')' || src[i] === ']') depth++
    else if ((src[i] === '(' || src[i] === '[') && --depth === 0) return i
  }
  return 0
}

/** The unclosed `(`, `[` or `{` the text at `at` sits in, or -1. */
function enclosingOpen(src: string, at: number): number {
  let depth = 0
  for (let i = at - 1; i >= 0; i--) {
    const c = src[i]
    if (c === ')' || c === ']' || c === '}') depth++
    else if (c === '(' || c === '[' || c === '{') { if (depth === 0) return i; depth-- }
  }
  return -1
}

/** Where the expression chain that ends at `end` starts: `a.b().then` from the end of `then`. */
function chainStart(src: string, end: number): number {
  let i = end
  for (;;) {
    while (i > 0 && /[\w$]/.test(src[i - 1]!)) i--
    let j = i
    while (j > 0 && /\s/.test(src[j - 1]!)) j--
    if (j === 0 || src[j - 1] !== '.') return i
    i = j - 1
    while (i > 0 && /\s/.test(src[i - 1]!)) i--
    while (i > 0 && (src[i - 1] === ')' || src[i - 1] === ']')) i = openOf(src, i - 1)
  }
}

/** Where the arrow whose `=>` is at `arrow` starts: its parameters, and `async` before them. */
function arrowStart(src: string, arrow: number): number {
  let i = arrow
  while (i > 0 && /\s/.test(src[i - 1]!)) i--
  if (src[i - 1] === ')') i = openOf(src, i - 1)
  else while (i > 0 && /[\w$]/.test(src[i - 1]!)) i--
  const async = /\basync\s*$/.exec(src.slice(Math.max(0, i - 20), i))
  return async ? i - async[0].length : i
}

/** What holds the work handed to it: a keep (src/lib/kept-work.ts), the tracker's queue, an armed start. */
const KEEPS = /(?:^|[^\w$.])(?:keepStoreWork|keepRunning|trackerLater|armKept)$|\.run$/
/** What drops the work handed to it: it runs later, and nobody holds what it returns. */
const TIMERS = /(?:^|[^\w$.])(?:setTimeout|setInterval|setImmediate|queueMicrotask|setAwakeTimeout)$/

/**
 * Whether the expression at `at` is held: awaited, returned, kept, a value someone holds (a field,
 * a variable, an object's or an array's), or an argument or an arrow's value whose own call is held
 * that way. An arrow passed to a timer, or a chain dropped as a statement (`x.then(() => w())
 * .catch(() => {})`, `Promise.resolve(w())`), is not.
 */
function heldAt(src: string, at: number, depth = 0): boolean {
  if (depth > 16) return true
  const before = src.slice(Math.max(0, at - 200), at)
  if (/\bvoid\s*$/.test(before)) return false
  const arrow = /=>\s*$/.exec(before)
  if (arrow) return heldAt(src, arrowStart(src, at - before.length + arrow.index), depth + 1)
  if (/(?:\bawait|\breturn|[=?:]|&&|\|\|)\s*$/.test(before)) return true
  if (!/[(,]\s*$/.test(before)) return false
  const open = enclosingOpen(src, at)
  if (open < 0) return false
  if (src[open] !== '(') return true
  const callee = src.slice(0, open).trimEnd()
  // A group, `if (...)` and the like: as held as the group is.
  if (!/[\w$)\]]$/.test(callee) || /\b(?:if|while|for|switch|return|await|typeof|catch)$/.test(callee)) return heldAt(src, open, depth + 1)
  if (TIMERS.test(callee)) return false
  if (KEEPS.test(callee)) return true
  return heldAt(src, chainStart(src, callee.length), depth + 1)
}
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
    if (!heldAt(src, m.index!)) out.push(`line ${lineOf(src, m.index!)}: ${m[0]}`)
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
    if (STORE_TOUCH.test(unkeptPart(balanced(src, m.index! + m[0].length - 1)))) out.push(`line ${lineOf(src, m.index!)}: an async IIFE`)
  }
  // A call of this file's own method that touches a store, dropped or `void`ed (2026-12-17: the
  // result handler's persistSessionRecord, every turn end).
  const touching = storeTouchingMethods(src)
  for (const m of src.matchAll(/\bthis\.([\w$]+)\(/g)) {
    if (!touching.has(m[1]!) || heldAt(src, m.index!)) continue
    out.push(`line ${lineOf(src, m.index!)}: this.${m[1]}(`)
  }
  // A store function a load handed out by name, its call a statement of its own that nobody holds
  // (2026-12-18: a send's touchLastSessionUpdate, and its humanInputAt stamp renamed stampHuman,
  // ran past the send's kept work and opened tasks.sqlite as cold-resume-cut-hold.test.ts's teardown
  // removed it). Whatever name it goes by: a rename hid the stamp from bareRecordWrites.
  const names = loadedStoreNames(src)
  if (names.size > 0) {
    for (const m of src.matchAll(/(?<![\w$.])([\w$]+)\(/g)) {
      if (!names.has(m[1]!) || NO_STORE_WORK.has(m[1]!) || !droppedStatement(src, m.index!)) continue
      out.push(`line ${lineOf(src, m.index!)}: ${m[1]}(`)
    }
  }
  return out
}

/**
 * Work put in a line of its own (`const job = (lines.get(key) ?? ...).then(...)`, `lines.set(key, job)`)
 * that touches the session store, kept nowhere a test's end sees: the table it is put in only orders
 * it (2027-01-01: pods/sessions-back.ts read sessions.sqlite as a teardown removed it). Each as `line N: what`.
 */
export function linedStoreWork(source: string): string[] {
  const src = stripComments(source)
  const out: string[] = []
  for (const m of src.matchAll(/\bconst ([\w$]+)(?:: [^=\n]+)? = ([^\n]*?)\.then\(/g)) {
    const name = m[1]!.replace(/\$/g, '\\$')
    const work = balanced(src, m.index! + m[0].length - 1)
    if (!new RegExp(`\\.set\\([^;\\n]*, ${name}\\)`).test(src.slice(m.index!, m.index! + m[0].length + work.length + 1_000))) continue
    if (/session-tracker\.js|SessionRecord|getSessionBy/.test(work) && !KEEPS_IT.test(m[2]!)) out.push(`line ${lineOf(src, m.index!)}: ${m[1]}`)
  }
  return out
}
const KEEPS_IT = /\bkeep(?:StoreWork|Running)\(/

/** A load of a store's module: through the session port, or by its path. */
const STORE_MODULE_LOAD = String.raw`(?:sessionPort\(\)\.(?:records|tasks|messages)\.load\w+\(\)|\bimport\(\s*['"][^'"]*\/(?:session-tracker|task-manager|session-message-queue|task-complete-stop|session-stop)\.js['"]\s*\))`
/** `const { a, b: c } = await <load>`, and `<load>.then(({ a, b: c }) =>`: the names it hands out are in group 1 or 2. */
const DESTRUCTURED_LOAD = new RegExp(String.raw`\bconst\s*\{([^{}]*)\}\s*=\s*await\s+${STORE_MODULE_LOAD}|${STORE_MODULE_LOAD}\s*\.then\(\s*(?:async\s*)?\(\s*\{([^{}]*)\}\s*\)\s*=>`, 'g')

/**
 * Names a store's module hands out that do no store work: true negatives, each with why. Only a
 * call such a name makes as a statement of its own is ever looked at.
 */
const NO_STORE_WORK = new Map<string, string>([
  ['emitSessionStatusChanged', 'emits a bus event from the record it is given, at once: no store read or write'],
])

/** The local names destructured from a store module's load in `src` (`b: c` gives `c`). */
function loadedStoreNames(src: string): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(DESTRUCTURED_LOAD)) {
    for (const part of (m[1] ?? m[2] ?? '').split(',')) {
      const name = part.split(':').pop()!.split('=')[0]!.trim()
      if (/^[\w$]+$/.test(name)) out.add(name)
    }
  }
  return out
}

/**
 * Whether the call at `at` is a statement of its own whose value nobody takes: it starts its line,
 * or follows `void`, `;`, `{` or `}` there, in a block (not inside a call's or an array's brackets),
 * and the line before ends no unfinished expression. A declaration (`name(a) {`) is not.
 */
function droppedStatement(src: string, at: number): boolean {
  const lineStart = src.lastIndexOf('\n', at - 1) + 1
  const lead = src.slice(lineStart, at)
  if (!/(?:^|[;{}])\s*(?:void\s+)?$/.test(lead)) return false
  if (/^\s*$/.test(lead) && /(?:[=?:&|,+\-*\/([.!<>]|\breturn|\bawait)$/.test(src.slice(0, lineStart).trimEnd())) return false
  const open = enclosingOpen(src, at)
  if (open >= 0 && src[open] !== '{') return false
  const paren = src.indexOf('(', at)
  const after = src.slice(paren + balanced(src, paren).length).trimStart()
  return !/^[{:]/.test(after)
}

/** A write of the notification store (src/core/notifications/store.ts). */
const NOTIFICATION_WRITE = /(?<![\w.$])(?:addNotification|upsertNotification|replaceNotification|reviseNotification|removeNotification|dismissNotifications|updateLetterNotification|attachNotificationFix|recoverNotifications|resolvePermissionNotification|mutateNotificationStore|expire\w*Notifications|expireOwnCardsOfUnloadedPlugins|pruneResolvedErrorNotifications|adoptKeylessTaskSyncCards)\(/g

/**
 * Notification store writes nobody holds in one source file: a call dropped as a statement or with
 * `void`, and an async IIFE dropped the same way whose body writes outside a keep. 2026-12-17: the
 * log-error bridge's card write (log-error-bridge.ts), set off by a log line, ran past its test and
 * landed in the next test's feed. Each as `line N: what`.
 */
export function bareNotificationWrites(source: string): string[] {
  // Most files write none: those are not read further (the guard reads every file of src).
  if (!new RegExp(NOTIFICATION_WRITE.source).test(source)) return []
  const src = stripComments(source)
  const out: string[] = []
  for (const m of src.matchAll(NOTIFICATION_WRITE)) {
    // Its declaration (a function, or an async method), not a call.
    if (/\b(?:function|async)\s*$/.test(src.slice(Math.max(0, m.index! - 200), m.index!))) continue
    if (!heldAt(src, m.index!)) out.push(`line ${lineOf(src, m.index!)}: ${m[0]}`)
  }
  for (const m of src.matchAll(ASYNC_IIFE)) {
    if (new RegExp(NOTIFICATION_WRITE.source).test(unkeptPart(balanced(src, m.index! + m[0].length - 1)))) out.push(`line ${lineOf(src, m.index!)}: an async IIFE`)
  }
  return out
}

/** A session record write. */
const STORE_WRITE = /\b(?:updateSessionRecord\w*|createSessionRecord)\(/
/**
 * A wait on a host or a process (a daemon command, a delivery): a method that waits so between its
 * store steps keeps its reads itself, never whole (a test's end would wait as long as the host
 * takes: 2026-12-17, a kept recovery ran 8 s past one).
 */
const HOST_WAIT = /\bthis\.(?:send|rpc)\(|\bthis\.processNext\(|\.flush\(hostKey/

/** `body` with each `keepStoreWork(...)` in it blanked: what it keeps is held. */
function unkeptPart(body: string): string {
  let out = body
  for (let at = out.search(/\bkeepStoreWork\(/); at >= 0; at = out.search(/\bkeepStoreWork\(/)) {
    const open = at + 'keepStoreWork'.length
    const kept = balanced(out, open)
    out = out.slice(0, at) + ' '.repeat('keepStoreWork'.length + kept.length) + out.slice(open + kept.length)
  }
  return out
}

/** The async methods declared in `src` whose own body writes the session store outside a keep, and waits on no host. */
function storeTouchingMethods(src: string): Set<string> {
  const out = new Set<string>()
  for (const m of src.matchAll(/^[ \t]*(?:(?:private|protected|public|static)\s+)*async\s+([\w$]+)\s*\(/gm)) {
    const params = balanced(src, m.index! + m[0].length - 1)
    const brace = src.indexOf('{', m.index! + m[0].length - 1 + params.length)
    if (brace < 0) continue
    const body = unkeptPart(balanced(src, brace))
    if (STORE_WRITE.test(body) && !HOST_WAIT.test(body)) out.add(m[1]!)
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
export function teardownBlocks(src: string): Array<{ open: number; end: number }> {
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

/** What starts its callback later, on a timer or the next turn. */
const TIMER_CALL = /(?<![\w$.])(?:setTimeout|setInterval|setImmediate|queueMicrotask)\(/g
/** A keep inside the callback: its work is held (src/lib/kept-work.ts; trackerLater in
 *  claude-code-session.ts is keepStoreWork over the tracker's load, as KEEPS above says). */
const KEPT_IN = /(?<![\w$.])(?:keepStoreWork|keepRunning|armKept|armWait|trackerLater)\(/

/**
 * Store work a timer starts and nobody holds, in one source file: a setTimeout, setInterval,
 * setImmediate or queueMicrotask whose callback calls one of `storeCalls` (the task store's and the
 * session store's exported async functions) with no keep in it. It runs after the test that set it
 * off and opens a store that test's teardown removes (2026-12-20: a held task delete's timer in
 * src/web/routes/tasks.ts ran deleteTasksByIds, whose session links opened sessions.sqlite as
 * tasks-batch.test.ts removed it). Arm it with armKept instead. Each as `line N: name`.
 */
export function timerStoreWork(source: string, storeCalls: ReadonlySet<string>): string[] {
  if (storeCalls.size === 0) return []
  const src = stripComments(source)
  const call = new RegExp(String.raw`(?<![\w$])(${[...storeCalls].join('|')})\(`)
  const out: string[] = []
  for (const m of src.matchAll(TIMER_CALL)) {
    const body = balanced(src, m.index! + m[0].length - 1)
    const hit = call.exec(body)
    if (hit && !KEPT_IN.test(body)) out.push(`line ${lineOf(src, m.index!)}: ${hit[1]}`)
  }
  return out
}
