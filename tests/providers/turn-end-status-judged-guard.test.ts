/**
 * A status the session's stream reports is judged by the row: a row a person ended keeps their end.
 *
 * A person's Stop (the stop coordinator's confirm, the runner's own Stop, terminate) writes the row
 * stopped. The CLI or worker they stopped can still read lines it already had (a turn's end, a withheld
 * turn end, a late mid-turn line, a new turn's init, an ACP turn end) before it ends,
 * and each of those used to write 'idle' or 'running' over the stop: a row left live for a process
 * about to end (src/core/sessions/ended-since.ts endedByPerson). The session's status commit
 * (emitStatusChanged) judges every write by default; only new work opts out (a delivery the CLI took,
 * a start decided on the row it read).
 *
 * What it scans (the TypeScript AST):
 * - src/providers/claude-code-session.ts, where a Claude Code session's stream writes its status
 *   (ClaudeCodeSession) and the runner writes a turn's end (SessionRunner):
 *   - emitStatusChanged writes its patch as it is only for a delivery, judges every other write
 *     through keepPersonEnd, and every conditional write in it is judged (keepPersonEnd, endedSince,
 *     or a predicate that reads endedByPerson); its three judgements (the default arrow, the decidedOn
 *     condition, the merge path's person's-end line) read word for word as they do today;
 *   - keepPersonEnd keeps its one rule and its list of the fields a person's end keeps;
 *   - every emitStatusChanged call that opts out (decidedOn, a delivery) is on OPT_OUTS;
 * - that file, src/providers/acp-session.ts (an ACP session's own turn end) and
 *   src/providers/session-server-client.ts (an SDK worker's status): every object literal that names
 *   process_status, and every assignment to a process_status property, is on STATUS_WRITES, each judged
 *   by the row, an end (never a live status) or reviewed; a judged function holds only its listed
 *   number of plain updateSessionRecord calls (JUDGED_PLAIN).
 * - every updateSessionRecordConditionally call in src/: its updates and predicate (a function there,
 *   or one of the same file a name means) change nothing from outside them (a delete, an assignment,
 *   ++ or --, push/add/set/delete/splice and the other changing methods, Object.assign), nor does a
 *   function they call that the scan reads through (one of the same file, a method of the same class,
 *   one imported from src/, to any depth: scanner); a section may run again (the session writer's
 *   conflict), so what decides is the write's answer, not a flag a pass set. A call the scan cannot
 *   read through (a callback or option of the caller, a member of `this` past its methods, a package
 *   or a value) is reported too, unless kept as read-only: READ_ONLY_CALLS. Kept with its reason:
 *   CHANGES_OUTSIDE; a function passed in as a parameter is its caller's: PASSED_IN; a patch built
 *   before the call: UNREAD_ARGS.
 * A new status write, an opt-out, a new conditional write or a change of the rule fails it until it
 * is judged or listed with its reason.
 * Not seen:
 * - a patch built in another module and spread in;
 * - a tracker function called under another name (`const { updateSessionRecord: put } = ...`): calls
 *   are matched by the callee's own name;
 * - a quoted or computed key (`{ 'process_status': ... }`, `{ [STATUS]: ... }`);
 * - an opt-out spread into emitStatusChanged's options (`{ ...decision }` carrying decidedOn);
 * - a status a tracker function these files call writes itself: createSessionRecord through
 *   persistSessionRecord (running when the pid changes) and acceptAcpPrompt (an ACP prompt's
 *   acceptance writes running), both driven by stream lines;
 * - status writes in other files (the stop coordinator, the reconciler, the health monitor, the daemon
 *   connection's ACP recovery);
 * - for the conditional writes' rule: an object reached through a value a call answered (its methods
 *   are the function's own), a global's function, and a name built at run time.
 * Not covered: the process-exit path (ClaudeCodeSession.handleRemoteProcessExit). Its writes are on
 * STATUS_WRITES as ends, but its daemon_reported_exit 'error' is a plain write that replaces a
 * person's Stop with an error (pinned as it is today, a known debt, in
 * tests/providers/turn-end-status-write.test.ts); it is outside this rule and is the next change's
 * first step.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(__dirname, '../..')
const MAIN = 'src/providers/claude-code-session.ts'
const STATUS_FILES = [MAIN, 'src/providers/acp-session.ts', 'src/providers/session-server-client.ts']

/** emitStatusChanged calls that are not judged by keepPersonEnd, by the function that makes them. */
const OPT_OUTS = new Map<string, { count: number; reason: string }>([
  ['ClaudeCodeSession > send [decidedOn]', { count: 2,
    reason: 'a start\'s live status: judged by endedSince on the row it read when it decided, so a resume writes its turn running over yesterday\'s stop' }],
  ['ClaudeCodeSession > _handleStreamLine [decidedOn]', { count: 1,
    reason: 'the init line\'s live status: judged by endedSince on the row read at the line, so a new process\'s first init writes its turn running over an end made before it; an init of a process already read (a new turn of the same CLI) also keeps a person\'s end (personEndHolds)' }],
  ['ClaudeCodeSession > writeMessage [delivery]', { count: 1,
    reason: 'the CLI took a new line: its running is that CLI\'s own, over any end (a Stop the CLI outlived, then a message to it)' }],
])

/** The fields a person's end keeps (keepPersonEnd): its status, and who and why and when. */
const PERSON_END_KEEPS = ['activity', 'errorKind', 'errorMessage', 'last_status_change', 'pid', 'process_status', 'status_changed_by', 'status_reason']

type Kind = 'judged' | 'end' | 'reviewed'
/** Writes of process_status (object literals, assignments), by file and the function that builds them. */
const STATUS_WRITES = new Map<string, { count: number; kind: Kind; reason: string }>([
  [`${MAIN} > ClaudeCodeSession > emitStatusChanged`, { count: 1, kind: 'judged',
    reason: 'the status commit: judged by its own rule (the first tests here)' }],
  [`${MAIN} > ClaudeCodeSession > _onTurnStartEdge`, { count: 1, kind: 'judged',
    reason: 'a turn the stream opens: none of it over a person\'s end' }],
  [`${MAIN} > SessionRunner > init > writeTurnEnd > write`, { count: 1, kind: 'judged',
    reason: 'the runner\'s turn-end write: judged on the row inside the write' }],
  [`${MAIN} > ClaudeCodeSession > handleRemoteProcessExit`, { count: 2, kind: 'end',
    reason: 'the process exited (an expected teardown, a daemon-reported exit): an end over any end' }],
  [`${MAIN} > SessionRunner > failUnspawnedStart`, { count: 1, kind: 'end',
    reason: 'a start that spawned no process: an end, judged against a spawn\'s pid in its own write' }],
  [`${MAIN} > ClaudeCodeSession > downgradeOnAttach`, { count: 1, kind: 'reviewed',
    reason: 'an assignment to the attach\'s in-memory copy of the row, after the reconciler wrote its verdict: no store write' }],
  [`${MAIN} > SessionRunner > performNativeReinitialize`, { count: 1, kind: 'reviewed',
    reason: 'a restart a person asked for: their own write, it says who' }],
  [`${MAIN} > SessionRunner > restartThrough`, { count: 1, kind: 'reviewed',
    reason: 'a restart a person or the runner asked for: their own write, it says who' }],
  ['src/providers/acp-session.ts > AcpSession > commitTerminal', { count: 1, kind: 'judged',
    reason: 'an ACP session\'s own turn end: a person\'s end keeps its status, the read position still moves' }],
  ['src/providers/session-server-client.ts > SessionServerClient > commitStatusEvent', { count: 1, kind: 'reviewed',
    reason: 'the SDK worker\'s own status: running only when it takes a message (new work, as a delivery), otherwise stopped (an end)' }],
])

/** Plain updateSessionRecord calls each judged function may hold (the delivery path, in the commit). */
const JUDGED_PLAIN = new Map<string, number>([
  [`${MAIN} > ClaudeCodeSession > emitStatusChanged`, 1],
  [`${MAIN} > ClaudeCodeSession > _onTurnStartEdge`, 0],
  [`${MAIN} > SessionRunner > init > writeTurnEnd > write`, 0],
  ['src/providers/acp-session.ts > AcpSession > commitTerminal', 0],
])

const parse = (file: string): ts.SourceFile => ts.createSourceFile(file, fs.readFileSync(path.join(repoRoot, file), 'utf8'), ts.ScriptTarget.Latest, true)
const src = parse(MAIN)

type Fn = ts.FunctionLikeDeclaration
const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n)
  || ts.isFunctionExpression(n) || ts.isGetAccessor(n) || ts.isConstructorDeclaration(n)

function fnName(fn: Fn): string | null {
  if (fn.name) return fn.name.getText()
  const p = fn.parent
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.name.getText()
  return null
}

/** The named classes and functions around `n`, outermost first, and the innermost named function. */
function siteOf(n: ts.Node): { site: string; fn: Fn | null } {
  const names: string[] = []
  let inner: Fn | null = null
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isClassDeclaration(p) && p.name) names.unshift(p.name.text)
    else if (isFn(p)) {
      const name = fnName(p)
      if (name) {
        names.unshift(name)
        inner ??= p
      }
    }
  }
  return { site: names.join(' > '), fn: inner }
}

const line = (n: ts.Node): number => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1
const propNamed = (o: ts.ObjectLiteralExpression, name: string): ts.ObjectLiteralElementLike | undefined =>
  o.properties.find((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === name)

function walk(n: ts.Node, visit: (n: ts.Node) => void): void {
  visit(n)
  ts.forEachChild(n, (c) => walk(c, visit))
}

function calls(root: ts.Node, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = []
  walk(root, (n) => {
    if (!ts.isCallExpression(n)) return
    const callee = n.expression
    const called = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
    if (called === name) out.push(n)
  })
  return out
}

function method(className: string, name: string): ts.MethodDeclaration {
  let found: ts.MethodDeclaration | undefined
  walk(src, (n) => {
    if (ts.isMethodDeclaration(n) && n.name.getText() === name && ts.isClassDeclaration(n.parent) && n.parent.name?.text === className) found = n
  })
  if (!found) throw new Error(`${className}.${name} not found in ${MAIN}`)
  return found
}

function functionNamed(name: string): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined
  walk(src, (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n })
  if (!found) throw new Error(`${name} not found in ${MAIN}`)
  return found
}

function identifiersIn(n: ts.Node): string[] {
  const out = new Set<string>()
  walk(n, (m) => { if (ts.isIdentifier(m)) out.add(m.text) })
  return [...out].sort()
}

/**
 * The function a name means where it is used: a function declared (with a body: not an overload's
 * signature), or a const holding one, in the scopes around `at` (this file only). 'param': a
 * parameter of a function around it (the caller's).
 */
function resolveFn(at: ts.Node, name: string): Fn | 'param' | null {
  for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
    if (isFn(p) && p.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === name)) return 'param'
    const statements = ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) ? p.statements : null
    if (!statements) continue
    for (const st of statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body) return st
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer && isFn(d.initializer)) return d.initializer
        }
      }
    }
  }
  return null
}

/** `arg` as a function: itself, or the function a name of it means (resolveFn). */
function fnOf(_scope: ts.Node, arg: ts.Node | undefined): Fn | null {
  if (!arg) return null
  if (isFn(arg)) return arg
  if (!ts.isIdentifier(arg)) return null
  const found = resolveFn(arg, arg.text)
  return found === 'param' ? null : found
}

/** Every name a function declares: its parameters, locals, inner functions, destructured names, catch variables. */
function declaredIn(fn: Fn): Set<string> {
  const own = new Set<string>()
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) own.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bind(el.name)
  }
  walk(fn, (n) => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) bind(n.name)
    else if (ts.isFunctionDeclaration(n) && n.name) own.add(n.name.text)
    else if (ts.isCatchClause(n) && n.variableDeclaration) bind(n.variableDeclaration.name)
  })
  return own
}

/** Methods that change the object they are called on (a list, a set, a map). */
const CHANGING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'add', 'set', 'delete', 'clear'])

/** The name a value's path starts at: an identifier, 'this', or null for a fresh value (a call's answer, a literal). */
const rootOf = (e: ts.Expression): string | null => {
  let x: ts.Expression = e
  while (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x)) x = x.expression
  return ts.isIdentifier(x) ? x.text : x.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null
}

/** A file by its path from the repository root, or undefined when there is none. */
type Read = (rel: string) => string | undefined
const readRepo: Read = (rel) => {
  const at = path.join(repoRoot, rel)
  return fs.existsSync(at) ? fs.readFileSync(at, 'utf8') : undefined
}

/** The longest chain of calls the scan reads through; a callee past it is not known, and fails the guard. */
const MAX_DEPTH = 24

/** One change: its text, and for a change through a parameter of the function that makes it, that parameter's index. */
interface Change { text: string; param?: number }

/**
 * What the functions of the files `read` gives change or call that reaches outside them (writesOutside).
 * A function reached by a call is read through: one of the same file (by name, a hoisted declaration
 * included), a method of the same class (`this.m()`), and one imported from a file of src/ (a named
 * import, a namespace's member, a dynamic import's destructured name, a re-export, a const alias), to
 * any depth up to MAX_DEPTH. A change it makes through one of its parameters is the caller's change of
 * what it passed there (nothing when the caller passed its own value, or a fresh one).
 * A call it cannot read through is reported as `call: <callee>`: a parameter of a function around it or
 * a member of one, a member of `this` past its methods, a name bound to no function the scan can read
 * (a value from the session port, a package or node built-in import). The guard keeps those that only
 * read on READ_ONLY_CALLS.
 * A call chain longer than MAX_DEPTH is `not known`. Calls that loop back are read once each: a cycle
 * whose functions change nothing is read-only, one that changes anything is `not known`.
 * `memos`: functions (`file > name`) not read through, whose only changes outside are a memo of what
 * they answer (MEMO_FUNCTIONS); `memosMet` says which were met.
 */
function scanner(read: Read, memos: ReadonlyMap<string, string> = new Map()) {
  const memosMet = new Set<string>()
  const sources = new Map<string, ts.SourceFile | null>()
  const parseRel = (rel: string): ts.SourceFile | null => {
    if (!sources.has(rel)) {
      const text = read(rel)
      sources.set(rel, text === undefined ? null : ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true))
    }
    return sources.get(rel)!
  }
  const hasExport = (n: ts.Node): boolean => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0

  /** The module and the name a binding of `sf` is imported under (static, or a dynamic import destructured anywhere in it). */
  function importOf(sf: ts.SourceFile, name: string): { spec: string; exported: string } | null {
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteral(st.moduleSpecifier)) continue
      const spec = st.moduleSpecifier.text
      const clause = st.importClause
      if (clause.name?.text === name) return { spec, exported: 'default' }
      const bound = clause.namedBindings
      if (bound && ts.isNamespaceImport(bound) && bound.name.text === name) return { spec, exported: '*' }
      if (bound && ts.isNamedImports(bound)) for (const e of bound.elements) if (e.name.text === name) return { spec, exported: (e.propertyName ?? e.name).text }
    }
    let found: { spec: string; exported: string } | null = null
    walk(sf, (n) => {
      if (found || !ts.isVariableDeclaration(n) || !n.initializer || !ts.isObjectBindingPattern(n.name)) return
      const init = ts.isAwaitExpression(n.initializer) ? n.initializer.expression : n.initializer
      if (!ts.isCallExpression(init) || init.expression.kind !== ts.SyntaxKind.ImportKeyword || !init.arguments[0] || !ts.isStringLiteral(init.arguments[0])) return
      for (const el of n.name.elements) {
        if (ts.isIdentifier(el.name) && el.name.text === name) found = { spec: (init.arguments[0] as ts.StringLiteral).text, exported: (el.propertyName ?? el.name).getText() }
      }
    })
    return found
  }

  /** The file of src/ a relative import of `from` names; null for a package or a node built-in. */
  function fileOfImport(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null
    const base = path.posix.join(path.posix.dirname(from), spec).replace(/\.js$/, '')
    for (const rel of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (parseRel(rel)) return rel
    return null
  }

  /** The function `rel` exports as `name`: declared, a const holding one or naming one, or re-exported. */
  function exportedFn(rel: string, name: string, depth = 0): Fn | null {
    const sf = parseRel(rel)
    if (!sf || depth > MAX_DEPTH) return null
    const local = (at: ts.Node, local: string): Fn | null => {
      const fn = resolveFn(at, local)
      if (fn && fn !== 'param') return fn
      const imp = importOf(sf, local)
      const to = imp && fileOfImport(rel, imp.spec)
      return to ? exportedFn(to, imp!.exported, depth + 1) : null
    }
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body && hasExport(st)) return st
      if (ts.isVariableStatement(st) && hasExport(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) continue
          if (isFn(d.initializer)) return d.initializer
          if (ts.isIdentifier(d.initializer)) return local(d.initializer, d.initializer.text)
        }
      }
      if (!ts.isExportDeclaration(st) || !st.exportClause || !ts.isNamedExports(st.exportClause)) {
        if (ts.isExportDeclaration(st) && !st.exportClause && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
          const to = fileOfImport(rel, st.moduleSpecifier.text)
          const fn = to ? exportedFn(to, name, depth + 1) : null
          if (fn) return fn
        }
        continue
      }
      for (const e of st.exportClause.elements) {
        if (e.name.text !== name) continue
        const inner = (e.propertyName ?? e.name).text
        if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
          const to = fileOfImport(rel, st.moduleSpecifier.text)
          return to ? exportedFn(to, inner, depth + 1) : null
        }
        return local(st, inner)
      }
    }
    return null
  }

  /** The method `name` of the class around `at` (or a property of it holding a function). */
  function classMethod(at: ts.Node, name: string): Fn | null {
    for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
      if (!ts.isClassDeclaration(p) && !ts.isClassExpression(p)) continue
      for (const m of p.members) {
        if ((ts.isMethodDeclaration(m) || ts.isGetAccessor(m)) && m.name.getText() === name && m.body) return m
        if (ts.isPropertyDeclaration(m) && m.name.getText() === name && m.initializer && isFn(m.initializer)) return m.initializer
      }
      return null
    }
    return null
  }

  const memo = new Map<Fn, Change[]>()
  /** The cycle heads met (a function on the stack called again) while one function was read. */
  let heads = new Set<Fn>()

  function changes(fn: Fn, top: boolean, stack: Fn[]): Change[] {
    if (!top && memo.has(fn)) return memo.get(fn)!
    const sf = fn.getSourceFile()
    const own = declaredIn(fn)
    // A followed function's parameters hold its caller's values; the conditional write's own are the row's.
    const params = top ? [] : fn.parameters.map((q) => ts.isIdentifier(q.name) ? q.name.text : '')
    for (const p of params) own.delete(p)
    const via = (root: string): number | undefined => { const i = params.indexOf(root); return i >= 0 && root !== '' ? i : undefined }
    const out: Change[] = []
    const change = (text: string, root: string | null): void => {
      if (root === null) { out.push({ text }); return }
      if (own.has(root)) return
      const i = via(root)
      out.push(i === undefined ? { text } : { text, param: i })
    }
    const outerHeads = heads
    heads = new Set()
    const follow = (callee: string, target: Fn, call: ts.CallExpression): void => {
      const key = `${target.getSourceFile().fileName} > ${fnName(target) ?? ''}`
      if (memos.has(key)) { memosMet.add(key); return }
      if (stack.includes(target) || target === fn) { heads.add(target); return }
      if (stack.length >= MAX_DEPTH) { out.push({ text: `not known: ${callee} (a chain of calls longer than ${MAX_DEPTH})` }); return }
      for (const w of changes(target, false, [...stack, fn])) {
        const text = `${callee}: ${w.text}`
        if (w.param === undefined) { out.push({ text }); continue }
        const arg = call.arguments[w.param]
        if (!arg || isFn(arg)) continue
        const root = rootOf(arg)
        if (root === null || (own.has(root) && via(root) === undefined)) continue
        const i = via(root)
        out.push(i === undefined ? { text } : { text, param: i })
      }
    }
    walk(fn, (n) => {
      const target = ts.isDeleteExpression(n) ? n.expression
        : ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left
        : (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ? n.operand
        : null
      if (target) change(squash(n), rootOf(target))
      if (!ts.isCallExpression(n)) return
      const callee = n.expression
      if (squash(callee) === 'Object.assign' && n.arguments[0]) { const root = rootOf(n.arguments[0]); if (root !== null) change(squash(n), root) }
      if (ts.isIdentifier(callee)) {
        const name = callee.text
        if (own.has(name)) return
        if (via(name) !== undefined) { out.push({ text: `call: ${name}`, param: via(name) }); return }
        const helper = resolveFn(n, name)
        if (helper === 'param') { out.push({ text: `call: ${name}` }); return }
        if (helper) { follow(name, helper, n); return }
        const imp = importOf(sf, name)
        const to = imp && fileOfImport(sf.fileName, imp.spec)
        const fnThere = to ? exportedFn(to, imp!.exported) : null
        if (fnThere) follow(name, fnThere, n)
        else if (imp || !(name in globalThis)) out.push({ text: `call: ${name}` })
        return
      }
      if (!ts.isPropertyAccessExpression(callee)) return
      const obj = callee.expression
      // A method that changes its object; a fresh value (a call's answer, a literal) is the function's own.
      if (CHANGING_METHODS.has(callee.name.text)) { const root = rootOf(obj); if (root !== null) change(squash(n), root); return }
      if (obj.kind === ts.SyntaxKind.ThisKeyword) {
        const m = classMethod(n, callee.name.text)
        if (m) follow(`this.${callee.name.text}`, m, n)
        else out.push({ text: `call: ${squash(callee)}` })
        return
      }
      const root = rootOf(obj)
      if (root === null) return
      if (root === 'this') { out.push({ text: `call: ${squash(callee)}` }); return }
      if (own.has(root)) return
      if (via(root) !== undefined) { out.push({ text: `call: ${squash(callee)}`, param: via(root) }); return }
      if (resolveFn(n, root) === 'param') { out.push({ text: `call: ${squash(callee)}` }); return }
      const imp = importOf(sf, root)
      if (!imp) return
      const to = imp.exported === '*' && ts.isIdentifier(obj) ? fileOfImport(sf.fileName, imp.spec) : null
      const fnThere = to ? exportedFn(to, callee.name.text) : null
      if (fnThere) follow(squash(callee), fnThere, n)
      else out.push({ text: `call: ${squash(callee)}` })
    })
    // A cycle: each of its functions is read once, where it is first reached. One that changes anything
    // is not known (a call that loops back may pass other values); its head says so.
    if (heads.has(fn)) {
      heads.delete(fn)
      if (out.length > 0) out.push({ text: `not known: ${fnName(fn) ?? '(a function)'} (calls that loop back to it, and change something)` })
    }
    const open = heads.size > 0
    for (const h of heads) outerHeads.add(h)
    heads = outerHeads
    // Read inside a cycle not yet closed: its changes are partial, so it is read again where it is met next.
    if (!top && !open) memo.set(fn, out)
    return out
  }

  return {
    parse: parseRel,
    memosMet,
    /** What `fn` (a conditional write's updates or predicate) changes or calls outside itself (see scanner). */
    writesOutside: (fn: Fn): string[] => changes(fn, true, []).map((c) => c.text),
  }
}

/**
 * Functions the scan does not read through: their only changes outside them are a memo of what they
 * answer, which gives the same answer on every pass and decides nothing. Keyed `file > name`.
 */
const MEMO_FUNCTIONS = new Map<string, string>([
  ['src/core/sessions/instruction-text-cache.ts > hashOf', 'a long text\'s hash, remembered in a budgeted cache with its counters (instruction-diff.ts hash): the same text answers the same hash on every pass'],
])

const repoScan = scanner(readRepo, MEMO_FUNCTIONS)
const writesOutside = (fn: Fn): string[] => repoScan.writesOutside(fn)

/**
 * Calls a conditional write's functions make that the scan cannot read through, kept with why each
 * changes nothing outside them. Keyed by the callee as written.
 */
const READ_ONLY_CALLS = new Map<string, string>([
  ['canRecoverConnection', 'applySnapshot\'s parameter, passed by the health monitor and the daemon link: it reads the row and the host link\'s state'],
  ['createHash', 'node:crypto: a new hash object, fed the prompt text and read at once (place-notice heldPlace)'],
  ['epoch.indexOf', 'a method of a string (stream-epoch-core.ts streamEpochIdentity takes the epoch as a string)'],
  ['epoch.slice', 'a method of a string (stream-epoch-core.ts streamEpochIdentity)'],
  ['isNoOpUpdate', 'session-tracker.ts isNoOpUpdate, loaded through the session port: compares a patch with the row it is given'],
  ['log.session.info', 'a log line'],
  ['opts.nobodyHolds', 'writeTurnEnd\'s option: the runner\'s nobodyHolds, which reads its maps of live sessions'],
  ['reason.slice', 'a method of a string (failSession\'s reason)'],
  ['sessionRunner.findSessionByClaudeId', 'SessionRunner.findSessionByClaudeId: a lookup in the runner\'s map of live sessions'],
  ['this._pendingPermissionRequests.has', 'a lookup in the session\'s map of open permission requests'],
])

/** A change or call the guard reports: anything but a call kept on READ_ONLY_CALLS. */
const reported = (w: string): boolean => {
  if (w.includes('not known: ')) return true
  const at = w.lastIndexOf('call: ')
  return at < 0 || !READ_ONLY_CALLS.has(w.slice(at + 'call: '.length))
}

const mentions = (n: ts.Node, names: string[]): boolean => identifiersIn(n).some((id) => names.includes(id))
const squash = (n: ts.Node): string => n.getText().replace(/\s+/g, '')

describe('a session\'s status writes judge a row a person ended', () => {
  it('the status commit writes its patch as it is only for a delivery, and judges the rest', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const plain = calls(emit, 'updateSessionRecord')
    expect(plain.length).toBeGreaterThan(0)
    for (const call of plain) {
      let side: ts.Node = call
      while (ts.isAwaitExpression(side.parent) || ts.isParenthesizedExpression(side.parent)) side = side.parent
      const choice = side.parent
      expect(ts.isConditionalExpression(choice) && choice.whenFalse === side, `plain write at line ${line(call)} is not the other side of the rule`).toBe(true)
      const rule = choice as ts.ConditionalExpression
      // What decides: only a delivery opts out.
      expect(identifiersIn(rule.condition)).toEqual(['delivery', 'opts'])
      expect(calls(rule.whenTrue, 'keepPersonEnd').length, `line ${line(rule)}: the judged side calls keepPersonEnd`).toBe(1)
      const judged = calls(rule.whenTrue, 'updateSessionRecordConditionally')
      expect(judged.length).toBe(1)
      // The judged side's updates are keepPersonEnd itself, nothing around it.
      expect(squash(judged[0].arguments[1])).toBe('(row)=>keepPersonEnd(row,patch,sessionId,phase)')
    }
  })

  it('the status commit\'s other two judgements read as they do today', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    // The decidedOn side: a live status lands unless the row ended since the decision, or a person's
    // end holds when asked.
    const decided = calls(emit, 'endedSince').map((c) => {
      let n: ts.Node = c
      while (!ts.isIfStatement(n)) n = n.parent
      return squash((n as ts.IfStatement).expression)
    })
    expect(decided).toEqual(['!endedSince(row,decidedOn)&&!(opts?.personEndHolds&&endedByPerson(row))'])
    // The merge path after the runner's write: a person's end drops every field it keeps.
    const merges: string[] = []
    walk(emit, (n) => { if (ts.isIfStatement(n) && squash(n.expression) === 'endedByPerson(current)') merges.push(squash(n)) })
    expect(merges).toEqual(['if(endedByPerson(current))for(constkeyofPERSON_END_KEEPS)deleteleft[key]'])
  })

  it('every conditional write in the status commit is judged by the row', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const conditional = calls(emit, 'updateSessionRecordConditionally')
    expect(conditional.length).toBeGreaterThan(0)
    for (const call of conditional) {
      const [, updatesArg, predicateArg] = call.arguments
      const updates = fnOf(emit, updatesArg)
      const predicate = fnOf(emit, predicateArg)
      // The updates judge the row they are built on, or the predicate reads a person's end on it.
      const judgedUpdates = !!updates && (calls(updates, 'keepPersonEnd').length > 0 || calls(updates, 'endedSince').length > 0 || mentions(updates, ['endedByPerson']))
      const judgedPredicate = !!predicate && mentions(predicate, ['endedByPerson'])
      expect(judgedUpdates || judgedPredicate, `line ${line(call)}: a conditional write in emitStatusChanged that judges no row`).toBe(true)
      // A section may run again (the session writer's conflict): its updates and predicate change
      // nothing but what they declare, so a second pass judges the whole patch on the row it finds.
      for (const fn of [updates, predicate]) {
        if (fn) expect(writesOutside(fn).filter(reported), `line ${line(call)}: a conditional write's function changes what it did not declare`).toEqual([])
      }
    }
  })

  it('keepPersonEnd keeps its one rule and the fields a person\'s end keeps', () => {
    const keep = functionNamed('keepPersonEnd')
    const ifs: ts.IfStatement[] = []
    walk(keep, (n) => { if (ts.isIfStatement(n)) ifs.push(n) })
    expect(ifs.map((s) => [squash(s.expression), squash(s.thenStatement)])).toEqual([['!endedByPerson(row)', 'returnpatch']])
    const returns: string[] = []
    walk(keep, (n) => { if (ts.isReturnStatement(n)) returns.push(squash(n)) })
    expect(returns).toEqual(['returnpatch', 'returnrest'])
    expect(squash(keep).includes('for(constkeyofPERSON_END_KEEPS)deleterest[key]')).toBe(true)
    let keeps: string[] | null = null
    walk(src, (n) => {
      if (ts.isVariableDeclaration(n) && n.name.getText() === 'PERSON_END_KEEPS') {
        const strings: string[] = []
        walk(n.initializer!, (m) => { if (ts.isStringLiteral(m)) strings.push(m.text) })
        keeps = strings.sort()
      }
    })
    expect(keeps).toEqual(PERSON_END_KEEPS)
  })

  it('every emitStatusChanged call that opts out of the rule is listed with its reason', () => {
    const seen = new Map<string, number[]>()
    for (const call of calls(src, 'emitStatusChanged')) {
      if (!ts.isPropertyAccessExpression(call.expression)) continue
      const opts = call.arguments[3]
      const kinds: string[] = []
      if (opts && ts.isObjectLiteralExpression(opts)) {
        if (propNamed(opts, 'decidedOn')) kinds.push('decidedOn')
        if (propNamed(opts, 'delivery')) kinds.push('delivery')
      } else if (opts) kinds.push('options not written out')
      for (const kind of kinds) {
        const key = `${siteOf(call).site} [${kind}]`
        seen.set(key, [...(seen.get(key) ?? []), line(call)])
      }
    }
    const counts = Object.fromEntries([...seen].map(([key, lines]) => [key, lines.length]))
    expect(counts, `opt-outs at: ${JSON.stringify(Object.fromEntries(seen))}`).toEqual(
      Object.fromEntries([...OPT_OUTS].map(([key, { count }]) => [key, count])))
  })

  it('the init line\'s status write keeps a person\'s end when the same process opens a new turn', () => {
    const inits = calls(method('ClaudeCodeSession', '_handleStreamLine'), 'emitStatusChanged').filter((call) => {
      const opts = call.arguments[3]
      return !!opts && ts.isObjectLiteralExpression(opts) && !!propNamed(opts, 'decidedOn')
    })
    expect(inits.length).toBe(1)
    for (const call of inits) {
      const opts = call.arguments[3] as ts.ObjectLiteralExpression
      expect(!!propNamed(opts, 'personEndHolds'), `line ${line(call)}: the init's write says whether a person's end holds`).toBe(true)
    }
    // The decidedOn side of the status commit reads it, and judges a person's end with it.
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const judged = calls(emit, 'endedSince').map((c) => {
      let fn: ts.Node = c
      while (!isFn(fn)) fn = fn.parent
      return fn
    })
    expect(judged.some((fn) => mentions(fn, ['personEndHolds']) && mentions(fn, ['endedByPerson'])), 'the decidedOn write judges a person\'s end when asked').toBe(true)
  })

  it('every process_status write is judged by the row, an end, or reviewed', () => {
    const seen = new Map<string, Array<{ line: number; node: ts.Node; fn: Fn | null }>>()
    const note = (file: string, n: ts.Node): void => {
      const { site, fn } = siteOf(n)
      const key = `${file} > ${site}`
      seen.set(key, [...(seen.get(key) ?? []), { line: line(n), node: n, fn }])
    }
    for (const file of STATUS_FILES) {
      walk(parse(file), (n) => {
        if (ts.isObjectLiteralExpression(n) && propNamed(n, 'process_status')) note(file, n)
        // An assignment to a process_status property is a write too (`patch.process_status = ...`).
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
          const left = n.left
          const named = ts.isPropertyAccessExpression(left) ? left.name.text
            : ts.isElementAccessExpression(left) && ts.isStringLiteral(left.argumentExpression) ? left.argumentExpression.text : null
          if (named === 'process_status') note(file, n)
        }
      })
    }
    const counts = Object.fromEntries([...seen].map(([site, at]) => [site, at.length]))
    expect(counts, `status writes at: ${JSON.stringify(Object.fromEntries([...seen].map(([s, at]) => [s, at.map((a) => a.line)])))}`).toEqual(
      Object.fromEntries([...STATUS_WRITES].map(([site, { count }]) => [site, count])))

    for (const [site, { kind }] of STATUS_WRITES) {
      for (const at of seen.get(site) ?? []) {
        if (kind === 'judged') {
          // Judged inside the write: the conditional write, and the person's end read on its row.
          expect(at.fn && calls(at.fn, 'updateSessionRecordConditionally').length > 0, `${site} line ${at.line}: a conditional write`).toBe(true)
          expect(at.fn && mentions(at.fn, ['endedByPerson', 'keepPersonEnd']), `${site} line ${at.line}: judges a person's end`).toBe(true)
          // No plain write beside it but the listed ones (one reusing the judged patch would pass the above).
          expect(at.fn ? calls(at.fn, 'updateSessionRecord').length : -1, `${site}: plain updateSessionRecord calls`).toBe(JUDGED_PLAIN.get(site))
        } else if (kind === 'end') {
          const status = ts.isObjectLiteralExpression(at.node) ? propNamed(at.node, 'process_status') : undefined
          const value = status && ts.isPropertyAssignment(status) && ts.isStringLiteral(status.initializer) ? status.initializer.text : null
          expect(['stopped', 'error'], `${site} line ${at.line}: an end writes no live status`).toContain(value)
        }
      }
    }
  })
})

/**
 * A conditional write's updates and predicate, at a call in src/ that changes a name from outside
 * them, kept with its reason: the pass that answered must decide it (a later pass's value replaces
 * an earlier one's), except where the reason says otherwise.
 */
const CHANGES_OUTSIDE = new Map<string, { writes: string[]; reason: string }>([
  ['src/core/sessions/instruction-notice.ts > recordTold', { writes: ['patch.taskRoutingNoted=next'],
    reason: 'the predicate fills the patch from the whole row (its prompt texts: the updates function gets only stubs), on every pass that passes; recordTold says told from the write\'s answer, null when a pass refuses' }],
  ['src/core/sessions/place-notice.ts > recordTold', { writes: ['patch.placeNoted={...stated,...statementBoundary(current),...(prior?{prior}:{})}'],
    reason: 'the predicate fills the patch from the whole row (heldPlace reads the prompt text\'s hash: the updates function gets only stubs), on every pass, and always passes: the pass that answered wrote what it filled, and nothing reads the patch after' }],
  ['src/core/session-snapshot-apply.ts > applySnapshot', { writes: ['statusChanged=current.process_status!==projected'],
    reason: 'assigned on every pass that gets past the predicate\'s first refusals, before any later return: the pass that answered set it, and it is read only after an answer (a null answer returns first)' }],
  ['src/providers/claude-code-session.ts > ClaudeCodeSession > healStaleWatermark', { writes: ['movedOn=refuse?current:undefined'],
    reason: 'set on every pass the predicate judges, so the pass that answered decides; left from an earlier pass only when a later pass finds no row at all, and the attach then seeds its watermark from a row that is gone, which no write reads again (the tracker answers null for both a refusal and a missing row)' }],
])

/**
 * Conditional writes whose updates or predicate is a parameter of a function no call in the same
 * file reaches by name (its callers are elsewhere): kept with its reason. A parameter of a function
 * the same file calls by name is read at those calls (each argument there that is a function).
 */
const PASSED_IN = new Map<string, { count: number; reason: string }>([])

/**
 * Updates arguments that are neither a function the scan reads nor an object literal: a patch built
 * before the call, kept with its reason (how many at the site).
 */
const UNREAD_ARGS = new Map<string, { count: number; reason: string }>([
  ['src/core/hints/hint-send.ts > writeHintState', { count: 1, reason: 'a patch the caller\'s change function built before the write: a value, run by nothing' }],
  ['src/core/session-snapshot-apply.ts > applySnapshot', { count: 1, reason: 'the snapshot\'s patch, built before the write: a value, run by nothing' }],
  ['src/core/sessions/instruction-notice.ts > recordTold', { count: 1, reason: 'the patch its predicate fills (CHANGES_OUTSIDE): a value, run by nothing' }],
  ['src/core/sessions/place-notice.ts > recordTold', { count: 1, reason: 'the patch its predicate fills (CHANGES_OUTSIDE): a value, run by nothing' }],
])

/** Every function the guard reads at a conditional write in src/ today; one more or fewer changes it. */
const CHECKED = 81

/** An argument as written, through `x as T`, `x satisfies T` and parentheses. */
const unwrap = (e: ts.Expression): ts.Expression => {
  let x = e
  while (ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression
  return x
}
/** A patch written out: an object literal, or a choice between two. */
const literalPatch = (e: ts.Expression): boolean => {
  const x = unwrap(e)
  return ts.isObjectLiteralExpression(x) || (ts.isConditionalExpression(x) && literalPatch(x.whenTrue) && literalPatch(x.whenFalse))
}

describe('every conditional write in src/ changes only what its functions declare', () => {
  const files: string[] = []
  const walkDir = (dir: string): void => {
    for (const e of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`
      if (e.isDirectory()) walkDir(rel)
      else if (/\.tsx?$/.test(e.name) && fs.readFileSync(path.join(repoRoot, rel), 'utf8').includes('updateSessionRecordConditionally')) files.push(rel)
    }
  }
  walkDir('src')

  it('each call\'s updates and predicate change nothing from outside them, or are kept with their reason', () => {
    const found = new Map<string, string[]>()
    const passedIn = new Map<string, number>()
    const unread = new Map<string, number>()
    const readOnlySeen = new Set<string>()
    let checked = 0
    const check = (site: string, fn: Fn): void => {
      checked++
      const all = writesOutside(fn)
      for (const w of all) if (!reported(w)) readOnlySeen.add(w.slice(w.lastIndexOf('call: ') + 'call: '.length))
      const writes = all.filter(reported)
      if (writes.length > 0) found.set(site, [...(found.get(site) ?? []), ...writes])
    }
    const count = (map: Map<string, number>, site: string): void => { map.set(site, (map.get(site) ?? 0) + 1) }
    for (const file of files) {
      const source = repoScan.parse(file)!
      for (const call of calls(source, 'updateSessionRecordConditionally')) {
        const site = `${file} > ${siteOf(call).site}`
        for (const raw of [call.arguments[1], call.arguments[2]]) {
          if (!raw || literalPatch(raw)) continue
          const arg = unwrap(raw)
          const fn = isFn(arg) ? arg : ts.isIdentifier(arg) ? resolveFn(arg, arg.text) : null
          if (fn && fn !== 'param') { check(site, fn); continue }
          if (!fn || !ts.isIdentifier(arg)) { count(unread, site); continue }
          // A parameter: read what the same file's calls of that function pass in its place.
          let owner: ts.Node | undefined = arg.parent
          while (owner && !(isFn(owner) && owner.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === arg.text))) owner = owner.parent
          const ownerFn = owner as Fn
          const at = ownerFn.parameters.findIndex((q) => ts.isIdentifier(q.name) && q.name.text === arg.text)
          const name = fnName(ownerFn)
          const callers = name ? calls(source, name).filter((c) => !isFn(c.parent) || c.parent !== ownerFn) : []
          if (callers.length === 0) { count(passedIn, site); continue }
          for (const c of callers) {
            const given = c.arguments[at]
            if (!given || literalPatch(given)) continue
            const plain = unwrap(given)
            const givenFn = isFn(plain) ? plain : ts.isIdentifier(plain) ? resolveFn(plain, plain.text) : null
            if (givenFn && givenFn !== 'param') check(`${file} > ${siteOf(c).site}`, givenFn)
            else count(unread, `${file} > ${siteOf(c).site}`)
          }
        }
      }
    }
    expect(checked).toBe(CHECKED)
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries([...CHANGES_OUTSIDE].map(([site, { writes }]) => [site, writes])))
    expect(Object.fromEntries(passedIn)).toEqual(Object.fromEntries([...PASSED_IN].map(([site, { count: n }]) => [site, n])))
    expect(Object.fromEntries(unread)).toEqual(Object.fromEntries([...UNREAD_ARGS].map(([site, { count: n }]) => [site, n])))
    // Each kept read-only call is still made (one no longer made comes off the list); one more changes this number.
    expect([...readOnlySeen].sort()).toEqual([...READ_ONLY_CALLS.keys()].sort())
    expect(READ_ONLY_CALLS.size).toBe(10)
    expect([...repoScan.memosMet].sort()).toEqual([...MEMO_FUNCTIONS.keys()].sort())
  })

  /** A scanner over files given as text, and the function passed third to the first `update(...)` call of `file`. */
  const fixture = (files: Record<string, string>) => {
    const s = scanner((rel) => files[rel])
    return (file = 'src/x.ts'): string[] => {
      let target: Fn | null = null
      walk(s.parse(file)!, (n) => {
        if (!target && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'update' && n.arguments[2] && isFn(n.arguments[2])) target = n.arguments[2] as Fn
      })
      return s.writesOutside(target!)
    }
  }
  const one = (text: string): string[] => fixture({ 'src/x.ts': text })()

  it('the scan sees a change through a list, a set, a map, Object.assign and a local helper', () => {
    expect(one('const seen = []; update(id, {}, (row) => { seen.push(row.id); return true })')).toEqual(['seen.push(row.id)'])
    expect(one('const ids = new Set(); update(id, {}, (row) => { ids.add(row.id); return true })')).toEqual(['ids.add(row.id)'])
    expect(one('const m = new Map(); update(id, {}, (row) => { m.set(row.id, 1); return true })')).toEqual(['m.set(row.id,1)'])
    expect(one('const patch = {}; update(id, {}, (row) => { Object.assign(patch, row); return true })')).toEqual(['Object.assign(patch,row)'])
    expect(one('const patch = {}; const drop = (k) => { delete patch[k] }; update(id, {}, (row) => { drop(row.k); return true })')).toEqual(['drop: deletepatch[k]'])
    // A predicate written as a function expression is read as an arrow is.
    expect(one('const seen = []; update(id, {}, function (row) { seen.push(row.id); return true })')).toEqual(['seen.push(row.id)'])
    // What the function declares itself, and a fresh value, are its own.
    expect(one('update(id, {}, (row) => { const left = { ...row }; delete left.k; [...row.ids].sort(); return true })')).toEqual([])
  })

  it('the scan sees a callback, an option, a method of this and a call it cannot read', () => {
    // Round 1's N1b shape: the caller's callback, called from inside the predicate.
    expect(one('function write(opts) { return update(id, {}, (row) => { if (row.taken) opts.gaveWay?.(); return true }) }')).toEqual(['call: opts.gaveWay'])
    expect(one('function write(cb) { return update(id, {}, (row) => { cb(); return true }) }')).toEqual(['call: cb'])
    // A method of the same class is read through; a member of this that is no method is a call it cannot read.
    expect(one('class S { gaveWay = false; noteGaveWay() { this.gaveWay = true } write() { return update(id, {}, (row) => { this.noteGaveWay(); return true }) } }')).toEqual(['this.noteGaveWay: this.gaveWay=true'])
    expect(one('class S { write() { return update(id, {}, (row) => { this.hooks.onTaken(); return true }) } }')).toEqual(['call: this.hooks.onTaken'])
    // A package's function, and a value from elsewhere, are not read: reported.
    expect(one('import { mark } from \'some-package\'\nupdate(id, {}, (row) => { mark(row); return true })')).toEqual(['call: mark'])
    expect(one('const { mark } = port()\nupdate(id, {}, (row) => { mark(row); return true })')).toEqual(['call: mark'])
    // A global's function is no call it reports.
    expect(one('update(id, {}, (row) => String(row.id) !== \'\' && Number.isFinite(row.n))')).toEqual([])
  })

  it('the scan reads an imported function through, to any depth: a mutator is red, a pure helper green', () => {
    const tree = {
      'src/x.ts': 'import { dropKept, isEnded, judge } from \'./helpers.js\'\nconst patch = {}\nupdate(id, {}, (row) => { dropKept(patch, row); return isEnded(row) })',
      'src/pure.ts': 'import { isEnded } from \'./helpers.js\'\nupdate(id, {}, (row) => isEnded(row))',
      'src/deep.ts': 'import { judge } from \'./helpers.js\'\nconst patch = {}\nupdate(id, {}, (row) => judge(patch, row))',
      'src/own.ts': 'import { dropKept } from \'./helpers.js\'\nupdate(id, {}, (row) => { const left = { ...row }; dropKept(left, row); return true })',
      'src/helpers.ts': [
        'export function dropKept(patch, row) { for (const k of row.keep) delete patch[k] }',
        'export const isEnded = (row) => row.status === \'stopped\' && endedBy(row)',
        'function endedBy(row) { return row.by === \'user\' }',
        'export { sift as judge } from \'./sift.js\'',
      ].join('\n'),
      'src/sift.ts': 'import { trim } from \'./trim.js\'\nexport function sift(p, r) { return trim(p, r.k) }',
      'src/trim.ts': 'export function trim(p, k) { delete p[k]; return true }',
    }
    const scan = fixture(tree)
    expect(scan('src/x.ts')).toEqual(['dropKept: deletepatch[k]'])
    expect(scan('src/pure.ts')).toEqual([])
    // Pure itself, it hands its argument two calls down to one that changes it.
    expect(scan('src/deep.ts')).toEqual(['judge: trim: deletep[k]'])
    // Handed a value the predicate made itself: its own.
    expect(scan('src/own.ts')).toEqual([])
  })

  it('calls that loop back are read once each; a chain past the depth limit is not known', () => {
    expect(one('function even(n) { return n === 0 || odd(n - 1) }\nfunction odd(n) { return n !== 0 && even(n - 1) }\nupdate(id, {}, (row) => even(row.n))')).toEqual([])
    const looped = one('const patch = {}\nfunction a(p, q) { delete p.k; b(q, p) }\nfunction b(p, q) { a(p, q) }\nupdate(id, {}, (row) => { a({}, patch); return true })')
    expect(looped.some((w) => w.startsWith('not known: ') || w.includes(': not known: '))).toBe(true)
    const chain = Array.from({ length: MAX_DEPTH + 2 }, (_, i) => `function f${i}(n) { return f${i + 1}(n) }`).join('\n')
    const deep = one(`${chain}\nfunction f${MAX_DEPTH + 2}(n) { return n }\nupdate(id, {}, (row) => f0(row.n) > 0)`)
    expect(deep).toHaveLength(1)
    expect(deep[0]).toMatch(/not known: f\d+ \(a chain of calls longer than \d+\)$/)
  })
})
