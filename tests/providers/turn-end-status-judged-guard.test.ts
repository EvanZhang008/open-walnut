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
 *   function of the same file they call by name; a section may run again (the session writer's
 *   conflict), so what decides is the write's answer, not a flag a pass set. Kept with its reason:
 *   CHANGES_OUTSIDE; a function passed in as a parameter is its caller's: PASSED_IN.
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
 * - for the conditional writes' rule: a change made through a parameter of a called helper, a call
 *   into another module, or an object reached through a value the function computed.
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
 * The function a name means where it is used: a function declared, or a const holding one, in the
 * scopes around `at` (this file only). 'param': a parameter of a function around it (the caller's).
 */
function resolveFn(at: ts.Node, name: string): Fn | 'param' | null {
  for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
    if (isFn(p) && p.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === name)) return 'param'
    const statements = ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) ? p.statements : null
    if (!statements) continue
    for (const st of statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name) return st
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

const rootOf = (e: ts.Expression): string | null => {
  let x: ts.Expression = e
  while (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x)) x = x.expression
  return ts.isIdentifier(x) ? x.text : x.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null
}

/**
 * What `fn` changes that it did not declare (a parameter or a local): a delete, an assignment, ++ or
 * --, a changing method (CHANGING_METHODS) or Object.assign on a name from outside it; and the same in
 * each function of this file it calls by name, read through (`seen` stops a cycle).
 */
function writesOutside(fn: Fn, seen = new Set<Fn>()): string[] {
  if (seen.has(fn)) return []
  seen.add(fn)
  const own = declaredIn(fn)
  const outside = (e: ts.Expression, allowFresh: boolean): boolean => {
    const root = rootOf(e)
    return root === null ? !allowFresh : !own.has(root)
  }
  const out: string[] = []
  walk(fn, (n) => {
    const target = ts.isDeleteExpression(n) ? n.expression
      : ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left
      : (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ? n.operand
      : null
    if (target && outside(target, false)) out.push(squash(n))
    if (!ts.isCallExpression(n)) return
    const callee = n.expression
    // A method that changes its object; a fresh value (a call's answer, a literal) is the function's own.
    if (ts.isPropertyAccessExpression(callee) && CHANGING_METHODS.has(callee.name.text) && outside(callee.expression, true)) out.push(squash(n))
    if (squash(callee) === 'Object.assign' && n.arguments[0] && outside(n.arguments[0], true)) out.push(squash(n))
    // A function of this file it calls by name: what that changes outside itself counts here too.
    if (ts.isIdentifier(callee) && !own.has(callee.text)) {
      const helper = resolveFn(n, callee.text)
      if (helper && helper !== 'param') out.push(...writesOutside(helper, seen).map((w) => `${callee.text}: ${w}`))
    }
  })
  return out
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
        if (fn) expect(writesOutside(fn), `line ${line(call)}: a conditional write's function changes what it did not declare`).toEqual([])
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
    let checked = 0
    const check = (site: string, fn: Fn): void => {
      checked++
      const writes = writesOutside(fn)
      if (writes.length > 0) found.set(site, [...(found.get(site) ?? []), ...writes])
    }
    for (const file of files) {
      const source = parse(file)
      for (const call of calls(source, 'updateSessionRecordConditionally')) {
        const site = `${file} > ${siteOf(call).site}`
        for (const arg of [call.arguments[1], call.arguments[2]]) {
          if (!arg) continue
          const fn = isFn(arg) ? arg : ts.isIdentifier(arg) ? resolveFn(arg, arg.text) : null
          if (fn !== 'param') { if (fn) check(site, fn); continue }
          // A parameter: read what the same file's calls of that function pass in its place.
          let owner: ts.Node | undefined = arg.parent
          while (owner && !(isFn(owner) && owner.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === (arg as ts.Identifier).text))) owner = owner.parent
          const ownerFn = owner as Fn
          const at = ownerFn.parameters.findIndex((q) => ts.isIdentifier(q.name) && q.name.text === (arg as ts.Identifier).text)
          const name = fnName(ownerFn)
          const callers = name ? calls(source, name).filter((c) => !isFn(c.parent) || c.parent !== ownerFn) : []
          if (callers.length === 0) { passedIn.set(site, (passedIn.get(site) ?? 0) + 1); continue }
          for (const c of callers) {
            const given = c.arguments[at]
            const givenFn = given && (isFn(given) ? given : ts.isIdentifier(given) ? resolveFn(given, given.text) : null)
            if (givenFn && givenFn !== 'param') check(`${file} > ${siteOf(c).site}`, givenFn)
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(40)
    expect(Object.fromEntries(found)).toEqual(Object.fromEntries([...CHANGES_OUTSIDE].map(([site, { writes }]) => [site, writes])))
    expect(Object.fromEntries(passedIn)).toEqual(Object.fromEntries([...PASSED_IN].map(([site, { count }]) => [site, count])))
  })

  it('the scan sees a change through a list, a set, a map, Object.assign and a local helper', () => {
    const fnIn = (text: string): Fn => {
      const f = ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest, true)
      let target: Fn | null = null
      walk(f, (n) => { if (ts.isArrowFunction(n) && ts.isCallExpression(n.parent) && n.parent.arguments[2] === n) target = n })
      return target!
    }
    expect(writesOutside(fnIn('const seen = []; update(id, {}, (row) => { seen.push(row.id); return true })'))).toEqual(['seen.push(row.id)'])
    expect(writesOutside(fnIn('const ids = new Set(); update(id, {}, (row) => { ids.add(row.id); return true })'))).toEqual(['ids.add(row.id)'])
    expect(writesOutside(fnIn('const m = new Map(); update(id, {}, (row) => { m.set(row.id, 1); return true })'))).toEqual(['m.set(row.id,1)'])
    expect(writesOutside(fnIn('const patch = {}; update(id, {}, (row) => { Object.assign(patch, row); return true })'))).toEqual(['Object.assign(patch,row)'])
    expect(writesOutside(fnIn('const patch = {}; const drop = (k) => { delete patch[k] }; update(id, {}, (row) => { drop(row.k); return true })'))).toEqual(['drop: deletepatch[k]'])
    // What the function declares itself, and a fresh value, are its own.
    expect(writesOutside(fnIn('update(id, {}, (row) => { const left = { ...row }; delete left.k; [...row.ids].sort(); return true })'))).toEqual([])
  })
})

