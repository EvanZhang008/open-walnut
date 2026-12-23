/**
 * A session write notes its store epoch at its entry, before its first await, and hands that note to
 * the lock or the section that runs it (session-tracker.ts sessionWriteCall, session-db.ts
 * sessionStoreEpoch).
 *
 * Why: a writer that awaits before it notes the epoch (ensureSessionInit, a snapshot read, an
 * import) can be waiting there when a test closes or wipes the store. It then notes the new epoch
 * and writes its row into the store opened after (tests/core/session-store-epoch.test.ts, "the
 * same turn" cases). The epoch must be the one of the moment the write was called.
 *
 * The rule, read from the syntax tree of every function at the top of a file (a declaration, or a
 * const holding an arrow or a function expression):
 *   - src/core/session-tracker.ts: a function that calls withWriteLock hands it an identifier made by
 *     `const <id> = sessionWriteCall(...)` in its own body, before its first await;
 *   - src/core/session-db.ts: a function that calls whenFree hands it, as the last argument, the epoch
 *     read by sessionStoreEpoch() in its own body, before its first await;
 *   - either: an internal function that hands on a parameter of its own instead is held as the one it calls
 *     is, its callers making the note;
 *   - both files: a function that reaches one of these through internal functions of the file, any
 *     number of calls away, makes its call before its own first await, never in a callback and never in
 *     a loop that awaits, so the note is still the one of its caller's call;
 *   - every other file under src/: a function that calls transactionWhenFree itself (its section notes the
 *     epoch at that call) does so before its first await, never in a callback.
 * What breaks the rule today, on purpose or not fixed yet, is in KNOWN_LATE with its reason. A writer
 * added without its note, or late, fails here; so does an entry of KNOWN_LATE that is late no more.
 *
 * Not read: a call after an await inside a withWriteLock body (it runs under the write's own note,
 * session-tracker.ts runInSessionStoreEpoch), a class method, a session write that opens no section
 * (session-db.ts transaction(): the synchronous writers, and the legacy import of session-db-migration.ts).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(__dirname, '../..')
const TRACKER = 'src/core/session-tracker.ts'
const SESSION_DB = 'src/core/session-db.ts'

/** What notes late in src/ today: `<file> <function>`, and why it may. Only shrinks. */
const KNOWN_LATE: Record<string, string> = {
  [`${SESSION_DB} applySessionCopyInSlices`]: 'known gap: each slice notes the epoch when it starts, so a slice after a close lands in the '
    + 'store opened after (tests/core/session-store-epoch.test.ts, the known gaps). Stage 2 notes it once, at the call',
  'src/core/org/host-held-lines.ts write': 'known gap: a queued write notes the epoch when its turn comes, not when it was queued '
    + '(tests/core/session-store-epoch.test.ts, the known gaps). Stage 2 notes it when it is queued',
  'src/core/session-channel/handed-sessions.ts pruneLinesHanded': 'its own stop: each batch checks pruneEpoch before its section and '
    + 'inside it, and a closeDb moves pruneEpoch',
}

type Body = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression
interface Fn { name: string; exported: boolean; node: Body }
interface Rule { opener: string; noteBy: string; arg: number }
const RULES: Record<string, Rule> = {
  [TRACKER]: { opener: 'withWriteLock', noteBy: 'sessionWriteCall', arg: 0 },
  [SESSION_DB]: { opener: 'whenFree', noteBy: 'sessionStoreEpoch', arg: -1 },
}

/** The functions at the top of a file: declarations, and consts holding an arrow or a function expression. */
function topLevelFunctions(source: ts.SourceFile): Fn[] {
  const out: Fn[] = []
  for (const s of source.statements) {
    const exported = ts.canHaveModifiers(s) && !!ts.getModifiers(s)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    if (ts.isFunctionDeclaration(s) && s.name && s.body) out.push({ name: s.name.text, exported, node: s })
    if (!ts.isVariableStatement(s)) continue
    for (const d of s.declarationList.declarations) {
      const init = d.initializer
      if (init && ts.isIdentifier(d.name) && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) out.push({ name: d.name.text, exported, node: init })
    }
  }
  return out
}

function each(node: ts.Node, visit: (n: ts.Node) => void): void {
  ts.forEachChild(node, (n) => { visit(n); each(n, visit) })
}
const isFn = (n: ts.Node): boolean => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)
const isLoop = (n: ts.Node): boolean => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)
const isAwait = (n: ts.Node): boolean => ts.isAwaitExpression(n) || (ts.isForOfStatement(n) && !!n.awaitModifier)

/** The calls of the plain name `name` inside `fn` (a call with type arguments too; never `x.name(...)`). */
function callsOf(fn: Fn, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = []
  each(fn.node, (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) out.push(n) })
  return out
}

/** Why `n`, inside `fn`, may run after fn's caller let go of the turn it called in; null when it runs in it. */
function lateIn(fn: Fn, n: ts.Node, source: ts.SourceFile): string | null {
  for (let p = n.parent; p && p !== fn.node; p = p.parent) {
    if (isFn(p)) return 'in a callback'
    if (isLoop(p)) {
      let awaits = isAwait(p)
      each(p, (c) => { if (isAwait(c)) awaits = true })
      if (awaits) return 'in a loop that awaits'
    }
  }
  let after = false
  // An await that holds the call (`await writer()`) runs it first: only one that ended before it counts.
  each(fn.node, (c) => { if (isAwait(c) && c.getEnd() <= n.getStart(source)) after = true })
  return after ? 'after an await' : null
}

/** What breaks the rule in the source of one of the two store files, by function; and the functions that open a section or the lock. */
function entryNoteProblems(file: string, text: string, rule: Rule): { problems: Array<{ fn: string; why: string }>; writers: string[] } {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const fns = topLevelFunctions(source)
  const problems: Array<{ fn: string; why: string }> = []
  const writers = new Set<string>()
  // The opener, and the internal functions that hand it a parameter of theirs: name -> which argument is the note.
  const openers = new Map([[rule.opener, rule.arg]])
  const noteOf = (call: ts.CallExpression): ts.Expression | undefined => call.arguments.at(openers.get((call.expression as ts.Identifier).text)!)
  const openings = (f: Fn): ts.CallExpression[] => [...openers.keys()].flatMap((o) => callsOf(f, o))
  for (let grew = true; grew;) {
    grew = false
    for (const f of fns) {
      if (f.exported || openers.has(f.name)) continue
      const at = f.node.parameters.findIndex((p) => openings(f).some((c) => noteOf(c)?.getText(source) === p.name.getText(source)))
      if (at >= 0) { openers.set(f.name, at); grew = true }
    }
  }
  for (const f of fns) {
    if (openers.has(f.name)) continue
    const calls = openings(f)
    if (calls.length > 0) writers.add(f.name)
    const said = new Set<string>()
    const say = (why: string): void => { if (!said.has(why)) { said.add(why); problems.push({ fn: f.name, why }) } }
    for (const call of calls) {
      const opener = (call.expression as ts.Identifier).text
      const arg = noteOf(call)
      const given = arg?.getText(source) ?? 'nothing'
      // The expression that makes the note: the argument itself, or the initializer of the const it names.
      let made: ts.Node | undefined = arg
      if (arg && ts.isIdentifier(arg)) {
        made = undefined
        each(f.node, (n) => { if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === arg.text && n.parent.flags & ts.NodeFlags.Const) made = n.initializer })
      }
      const notes = callsOf(f, rule.noteBy).filter((n) => made && n.getStart(source) >= made.getStart(source) && n.getEnd() <= made.getEnd())
      if (notes.length === 0) { say(`${opener} is handed ${given}, not a note made by ${rule.noteBy} in this function`); continue }
      const late = lateIn(f, notes[0], source)
      if (late) say(`${rule.noteBy} is called ${late}`)
    }
  }
  // A function that reaches the opener through internal functions of the file, any number of calls away. An
  // exported writer's own call is a write called then: the walk stops at one.
  const internal = new Set(fns.filter((f) => !f.exported && writers.has(f.name)).map((f) => f.name))
  for (let grew = true; grew;) {
    grew = false
    for (const f of fns) {
      if (f.exported || internal.has(f.name) || openers.has(f.name)) continue
      if ([...internal].some((w) => callsOf(f, w).length > 0)) { internal.add(f.name); grew = true }
    }
  }
  for (const f of fns) {
    for (const w of internal) {
      if (w === f.name) continue
      const late = callsOf(f, w).map((c) => lateIn(f, c, source)).find(Boolean)
      if (late) problems.push({ fn: f.name, why: `calls the writer ${w} ${late} (its note would be late)` })
    }
  }
  return { problems, writers: [...writers] }
}

/** The functions of another file that open a section themselves, late. */
function lateSections(file: string, text: string): Array<{ fn: string; why: string }> {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  return topLevelFunctions(source).flatMap((f) => {
    const late = callsOf(f, 'transactionWhenFree').map((c) => lateIn(f, c, source)).find(Boolean)
    return late ? [{ fn: f.name, why: `calls transactionWhenFree ${late}` }] : []
  })
}

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')
/** The other files under src/ that name transactionWhenFree. */
function otherFiles(): string[] {
  return (fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f)).map((f) => `src/${f.split(path.sep).join('/')}`)
    .filter((f) => f !== TRACKER && f !== SESSION_DB && read(f).includes('transactionWhenFree(')).sort()
}

describe('a session write notes its store epoch before its first await', () => {
  it('every caller of withWriteLock, whenFree and transactionWhenFree in src/, but the known late ones', () => {
    const found: Array<{ at: string; why: string }> = []
    const writers: Record<string, string[]> = {}
    for (const [file, rule] of Object.entries(RULES)) {
      const r = entryNoteProblems(file, read(file), rule)
      writers[file] = r.writers
      found.push(...r.problems.map((p) => ({ at: `${file} ${p.fn}`, why: p.why })))
    }
    const others = otherFiles()
    for (const file of others) found.push(...lateSections(file, read(file)).map((p) => ({ at: `${file} ${p.fn}`, why: p.why })))
    expect(found.filter((p) => !(p.at in KNOWN_LATE)).map((p) => `${p.at}: ${p.why}`),
      'note the epoch first: `const writeCall = sessionWriteCall(<label>)` as the writer\'s first statement, then withWriteLock(writeCall, ...)').toEqual([])
    expect([...new Set(found.map((p) => p.at))].filter((at) => at in KNOWN_LATE).sort(), 'late no more: take it out of KNOWN_LATE').toEqual(Object.keys(KNOWN_LATE).sort())
    // The scan sees the writers (a scan that finds none passes for nothing).
    expect(writers[TRACKER]).toEqual(expect.arrayContaining(['createSessionRecord', 'updateSessionRecord', 'completeTaskSessions', 'applyHostChannelBatch', 'retaskSessionRows', 'sweepOrphanedCancelledSnapshots']))
    expect(writers[TRACKER].length).toBeGreaterThanOrEqual(17)
    expect(writers[SESSION_DB].sort()).toEqual(['copyWriteWhenFree', 'transactionWhenFree'])
    expect(others).toEqual(expect.arrayContaining(['src/core/org/host-held-lines.ts', 'src/core/session-channel/handed-sessions.ts']))
  })

  const said = (r: { problems: Array<{ fn: string; why: string }> }): string[] => r.problems.map((p) => `${p.fn}: ${p.why}`)

  it('the lock: a writer that notes nothing or late, as a function or an arrow, and a late way to an internal writer are named', () => {
    const src = `
export async function noNote(): Promise<void> { await init(); return withWriteLock('tracker.x', async () => {}) }
export async function lateNote(): Promise<void> {
  await init();
  const writeCall = sessionWriteCall('tracker.y');
  return withWriteLock(writeCall, async () => {});
}
export const lateArrow = async (id: string): Promise<{ id: string }> => {
  await init();
  const writeCall = sessionWriteCall('tracker.a');
  return withWriteLock<{ id: string }>(writeCall, async () => ({ id }));
};
export const noNoteArrow = (fn: () => Promise<void>) => withWriteLock(fn);
export const goodArrow = async () => { const c = sessionWriteCall('tracker.b'); await init(); return withWriteLock(c, async () => {}) };
export async function goodNote(): Promise<void> {
  const writeCall = sessionWriteCall('tracker.z'); // an await in a comment is no await
  await init();
  const again = () => withWriteLock(writeCall, async () => {});
  await again();
}
async function inner(): Promise<void> {
  const writeCall = sessionWriteCall('tracker.w');
  await init();
  await withWriteLock(writeCall, async () => { await init(); });
}
async function middle(): Promise<void> { await inner() }
export async function callsInnerFirst(): Promise<void> { await inner() }
export async function callsInnerLate(): Promise<void> { await other(); await inner() }
export async function callsMiddleLate(): Promise<void> { await other(); await middle() }
export function callsInnerInCallback(): void { setImmediate(() => { void inner() }) }
export async function callsInnerInLoop(): Promise<void> { for (const _ of [1, 2]) await inner() }
`
    expect(said(entryNoteProblems('x.ts', src, RULES[TRACKER]))).toEqual([
      "noNote: withWriteLock is handed 'tracker.x', not a note made by sessionWriteCall in this function",
      'lateNote: sessionWriteCall is called after an await',
      'lateArrow: sessionWriteCall is called after an await',
      'noNoteArrow: withWriteLock is handed fn, not a note made by sessionWriteCall in this function',
      'callsInnerLate: calls the writer inner after an await (its note would be late)',
      'callsMiddleLate: calls the writer middle after an await (its note would be late)',
      'callsInnerInCallback: calls the writer inner in a callback (its note would be late)',
      'callsInnerInLoop: calls the writer inner in a loop that awaits (its note would be late)',
    ])
  })

  it('a section: an epoch read late or not at all, and another file\'s section opened late, are named', () => {
    const db = `
function whenFree<T>(label: string, h: () => Db, fn: () => T, epoch: number): T { return fn() }
async function lateCopy(): Promise<void> { await turn(); whenFree('x.copy', h, run, sessionStoreEpoch()) }
export function noEpoch(epoch: number): void { whenFree('x.none', h, run, epoch) }
async function passes(change: Change, epoch: number): Promise<void> { whenFree('x.passed', h, run, epoch) }
export async function goodPassed(): Promise<void> { const epoch = sessionStoreEpoch(); for (const c of cs) { await turn(); await passes(c, epoch) } }
export async function latePassed(): Promise<void> { await turn(); await passes(c, sessionStoreEpoch()) }
export function good(): void { const epoch = site.getStore()?.epoch ?? sessionStoreEpoch(); labelled(() => whenFree('x.good', h, run, epoch)) }
`
    expect(said(entryNoteProblems('db.ts', db, RULES[SESSION_DB]))).toEqual([
      'lateCopy: sessionStoreEpoch is called after an await',
      'noEpoch: whenFree is handed epoch, not a note made by sessionStoreEpoch in this function',
      'latePassed: sessionStoreEpoch is called after an await',
    ])
    const other = `
let tail = Promise.resolve();
export function queued(fn: Fn): void { tail = tail.then(() => transactionWhenFree('x.queued', fn)) }
export const afterAwait = async (): Promise<void> => { await turn(); await transactionWhenFree('x.late', fn) }
export async function atOnce(): Promise<void> { await transactionWhenFree('x.now', fn) }
`
    expect(lateSections('other.ts', other).map((p) => `${p.fn}: ${p.why}`)).toEqual([
      'queued: calls transactionWhenFree in a callback',
      'afterAwait: calls transactionWhenFree after an await',
    ])
  })
})
