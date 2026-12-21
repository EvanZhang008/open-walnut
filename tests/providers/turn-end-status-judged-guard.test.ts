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
 *   connection's ACP recovery).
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

/** `arg` as a function: itself, or the local const function of emitStatusChanged it names. */
function fnOf(scope: ts.Node, arg: ts.Node | undefined): Fn | null {
  if (!arg) return null
  if (isFn(arg)) return arg
  if (!ts.isIdentifier(arg)) return null
  let found: Fn | null = null
  walk(scope, (n) => {
    if (ts.isVariableDeclaration(n) && n.name.getText() === arg.text && n.initializer && isFn(n.initializer)) found = n.initializer
  })
  return found
}

/** Deletes and assignments in `fn` whose target is a name it did not declare (a parameter or a local). */
function writesOutside(fn: Fn): string[] {
  const own = new Set<string>()
  walk(fn, (n) => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name)) own.add(n.name.text)
  })
  const rootOf = (e: ts.Expression): string | null => {
    let x: ts.Expression = e
    while (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isParenthesizedExpression(x)) x = x.expression
    return ts.isIdentifier(x) ? x.text : x.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null
  }
  const out: string[] = []
  walk(fn, (n) => {
    const target = ts.isDeleteExpression(n) ? n.expression
      : ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left
      : (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ? n.operand
      : null
    if (!target) return
    const root = rootOf(target)
    if (!root || !own.has(root)) out.push(squash(n))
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
