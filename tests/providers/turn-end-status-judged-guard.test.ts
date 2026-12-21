/**
 * A status the session's stream reports is judged by the row: a row a person ended keeps their end.
 *
 * A person's Stop (the stop coordinator's confirm, the runner's own Stop) writes the row stopped. The
 * CLI they stopped can still read lines it already had (a turn's end, a withheld turn end, a team's
 * timeout, a late mid-turn line) before it exits, and each of those used to write 'idle' or
 * 'running' over the stop: a row left live for a CLI about to exit (src/core/sessions/ended-since.ts
 * endedByPerson). The session's status commit (emitStatusChanged) now judges every write by
 * default, and the writes that are not judged are named here with their reason.
 *
 * This scan reads the TypeScript AST of src/providers/claude-code-session.ts, where the session's
 * stream writes its status (ClaudeCodeSession) and the runner writes a turn's end (SessionRunner):
 * - emitStatusChanged writes its patch as it is only on a condition made of the listed opt-outs,
 *   and otherwise through keepPersonEnd;
 * - every emitStatusChanged call that opts out (a stamp, decidedOn, a delivery) is on OPT_OUTS;
 * - every object literal there that writes process_status is on STATUS_WRITES, each judged by the
 *   row, an end (never a live status) or reviewed.
 * A new status write, an opt-out or a change of the rule's condition fails it until it is judged or
 * listed with its reason.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(__dirname, '../..')
const FILE = 'src/providers/claude-code-session.ts'

/** emitStatusChanged calls that write their status as it is, by the function that makes them. */
const OPT_OUTS = new Map<string, { count: number; reason: string }>([
  ['ClaudeCodeSession > send [decidedOn]', { count: 2,
    reason: 'a start: judged by endedSince on the row it read when it decided, so a resume writes its turn running over yesterday\'s stop' }],
  ['ClaudeCodeSession > _handleStreamLine [decidedOn]', { count: 1,
    reason: 'the init line: judged by endedSince on the row read at the line, so a new process\'s first init writes its turn running over an end made before it; an init of a process already read (a new turn of the same CLI) also keeps a person\'s end (personEndHolds, the fourth test)' }],
  ['ClaudeCodeSession > writeMessage [delivery]', { count: 1,
    reason: 'the CLI took a new line: its running is that CLI\'s own, over any end (a Stop the CLI outlived, then a message to it)' }],
  ['ClaudeCodeSession > send [stamp]', { count: 2,
    reason: 'a start\'s own failure verdict (spawn_outcome_unknown, message_not_delivered): an end with its reason' }],
  ['ClaudeCodeSession > hardInterrupt [stamp]', { count: 1,
    reason: 'the person\'s own Stop (user_stopped): it is the end the rule keeps' }],
  ['ClaudeCodeSession > handleQuietProcessExit [stamp]', { count: 1,
    reason: 'the CLI exited: an end with its reason (normal_completion), never a live status' }],
  ['ClaudeCodeSession > keepRefusedSession [stamp]', { count: 1,
    reason: 'a message that was not delivered: an end with its reason' }],
])

type Kind = 'judged' | 'end' | 'reviewed'
/** Object literals that write process_status, by the function that builds them. */
const STATUS_WRITES = new Map<string, { count: number; kind: Kind; reason: string }>([
  ['ClaudeCodeSession > emitStatusChanged', { count: 1, kind: 'judged',
    reason: 'the status commit: judged by its own rule (the first test here)' }],
  ['ClaudeCodeSession > _onTurnStartEdge', { count: 1, kind: 'judged',
    reason: 'a turn the stream opens: none of it over a person\'s end' }],
  ['SessionRunner > init > writeTurnEnd > write', { count: 1, kind: 'judged',
    reason: 'the runner\'s turn-end write: judged on the row inside the write' }],
  ['ClaudeCodeSession > handleRemoteProcessExit', { count: 2, kind: 'end',
    reason: 'the process exited (an expected teardown, a daemon-reported exit): an end over any end' }],
  ['SessionRunner > failUnspawnedStart', { count: 1, kind: 'end',
    reason: 'a start that spawned no process: an end, judged against a spawn\'s pid in its own write' }],
  ['SessionRunner > performNativeReinitialize', { count: 1, kind: 'reviewed',
    reason: 'a restart a person asked for: their own write, it says who' }],
  ['SessionRunner > restartThrough', { count: 1, kind: 'reviewed',
    reason: 'a restart a person or the runner asked for: their own write, it says who' }],
])

const text = fs.readFileSync(path.join(repoRoot, FILE), 'utf8')
const src = ts.createSourceFile(FILE, text, ts.ScriptTarget.Latest, true)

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

const line = (n: ts.Node): number => src.getLineAndCharacterOfPosition(n.getStart()).line + 1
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
  if (!found) throw new Error(`${className}.${name} not found in ${FILE}`)
  return found
}

function functionNamed(name: string): ts.FunctionDeclaration {
  let found: ts.FunctionDeclaration | undefined
  walk(src, (n) => { if (ts.isFunctionDeclaration(n) && n.name?.text === name) found = n })
  if (!found) throw new Error(`${name} not found in ${FILE}`)
  return found
}

function identifiersIn(n: ts.Node): string[] {
  const out = new Set<string>()
  walk(n, (m) => { if (ts.isIdentifier(m)) out.add(m.text) })
  return [...out].sort()
}

const mentions = (n: ts.Node, names: string[]): boolean => identifiersIn(n).some((id) => names.includes(id))

describe('a session\'s status writes judge a row a person ended', () => {
  it('the status commit writes its patch as it is only for the listed opt-outs, and judges the rest', () => {
    const emit = method('ClaudeCodeSession', 'emitStatusChanged')
    const plain = calls(emit, 'updateSessionRecord')
    expect(plain.length).toBeGreaterThan(0)
    for (const call of plain) {
      let side: ts.Node = call
      while (ts.isAwaitExpression(side.parent) || ts.isParenthesizedExpression(side.parent)) side = side.parent
      const choice = side.parent
      expect(ts.isConditionalExpression(choice) && choice.whenFalse === side, `plain write at line ${line(call)} is not the other side of the rule`).toBe(true)
      const rule = choice as ts.ConditionalExpression
      // What decides: the turn's end with no hand-over judges; a stamp, decidedOn or a delivery opts out.
      expect(identifiersIn(rule.condition)).toEqual(['afterTurnVerdict', 'decidedOn', 'delivery', 'opts', 'stamp'])
      expect(calls(rule.whenTrue, 'keepPersonEnd').length, `line ${line(rule)}: the judged side calls keepPersonEnd`).toBe(1)
      expect(calls(rule.whenTrue, 'updateSessionRecordConditionally').length).toBe(1)
    }
    expect(mentions(functionNamed('keepPersonEnd'), ['endedByPerson'])).toBe(true)
  })

  it('every emitStatusChanged call that opts out of the rule is listed with its reason', () => {
    const seen = new Map<string, number[]>()
    for (const call of calls(src, 'emitStatusChanged')) {
      if (!ts.isPropertyAccessExpression(call.expression)) continue
      const [, , stamp, opts] = call.arguments
      const kinds: string[] = []
      if (stamp && stamp.getText() !== 'undefined') kinds.push('stamp')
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
    const seen = new Map<string, Array<{ line: number; literal: ts.ObjectLiteralExpression; fn: Fn | null }>>()
    walk(src, (n) => {
      if (!ts.isObjectLiteralExpression(n) || !propNamed(n, 'process_status')) return
      const { site, fn } = siteOf(n)
      seen.set(site, [...(seen.get(site) ?? []), { line: line(n), literal: n, fn }])
    })
    const counts = Object.fromEntries([...seen].map(([site, at]) => [site, at.length]))
    expect(counts, `status writes at: ${JSON.stringify(Object.fromEntries([...seen].map(([s, at]) => [s, at.map((a) => a.line)])))}`).toEqual(
      Object.fromEntries([...STATUS_WRITES].map(([site, { count }]) => [site, count])))

    for (const [site, { kind }] of STATUS_WRITES) {
      for (const at of seen.get(site) ?? []) {
        if (kind === 'judged') {
          // Judged inside the write: the conditional write, and the person's end read on its row.
          expect(at.fn && calls(at.fn, 'updateSessionRecordConditionally').length > 0, `${site} line ${at.line}: a conditional write`).toBe(true)
          expect(at.fn && mentions(at.fn, ['endedByPerson', 'keepPersonEnd']), `${site} line ${at.line}: judges a person's end`).toBe(true)
        } else if (kind === 'end') {
          const status = propNamed(at.literal, 'process_status')
          const value = status && ts.isPropertyAssignment(status) && ts.isStringLiteral(status.initializer) ? status.initializer.text : null
          expect(['stopped', 'error'], `${site} line ${at.line}: an end writes no live status`).toContain(value)
        }
      }
    }
  })
})
