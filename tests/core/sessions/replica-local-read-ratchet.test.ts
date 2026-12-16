/**
 * No module a host replica's start path loads reads this machine as '__local__'.
 *
 * On a host replica the link refuses '__local__' at once (NeedsLeaderError other_hosts_need_mac):
 * on clouddev every resume probe (323 in three days), every restored cost read (341) and every
 * launch-mode read of its own sessions failed that way (2026-12-16). This machine's files are read
 * by thisMachineReadHost / spawnReadHost (the host's own key there), the launch mode by
 * resolveClaudeLaunchMode with the raw host (it reads a replica's own disk), and a synced row's
 * '__local__' keeps meaning the Mac.
 *
 * The scan is over the TypeScript AST of every module below: a call of DaemonFileReader (new),
 * link, linkWithin, createFileReader or resolve*LaunchMode whose host argument is the literal
 * '__local__', or `x ?? '__local__'` / `x || '__local__'`, fails unless ALLOWED names it with why.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(__dirname, '../../..')

/** The start path of a host replica: the session classes, their preparation, launch mode, recovery. */
const MODULES = [
  'src/providers/claude-code-session.ts',
  'src/providers/session-folder-prep.ts',
  'src/providers/claude-launch-mode.ts',
  'src/providers/spawn-template.ts',
  'src/core/routines/offline-run.ts',
  'src/core/sessions/fresh-claude-start.ts',
  // The recovery port's modules (session-port-leader.ts recovery, which host-port.ts hands on).
  'src/core/sessions/session-record-recovery.ts',
  'src/core/sessions/session-stop.ts',
  'src/core/sessions/folder-gone.ts',
  'src/core/sessions/prompt-refresh.ts',
  'src/core/session-title-reconciler.ts',
  'src/core/session-hooks/builtins.ts',
  // The ACP and Codex session classes.
  'src/providers/acp-session.ts',
  'src/providers/acp-session-history.ts',
  'src/providers/codex-thread-provider.ts',
  ...fs.readdirSync(path.join(ROOT, 'src/providers/codex-app-server')).filter((f) => f.endsWith('.ts')).map((f) => `src/providers/codex-app-server/${f}`),
]

/** `file|enclosing function|the call's text`: why that one site may name '__local__'. */
const ALLOWED: Record<string, string> = {
  "src/providers/claude-code-session.ts|attachToExisting|link('__local__')":
    'an area router asks this server\'s own process manager for walnut-mcp-v1; a host replica is refused, so it says it cannot serve isolated routing tools, which is true there (routers start on the leader)',
  "src/providers/claude-code-session.ts|assertStartRouting|link('__local__')":
    'the same area router check, at its start',
  "src/providers/claude-code-session.ts|resolveResumeArgs|link('__local__')":
    'the same area router check, at its resume',
  "src/providers/acp-session-history.ts|readAcpSessionHistoryStateHere|new DaemonFileReader(readHostOf(record) ?? '__local__')":
    'readHostOf is the row\'s own read name (an own row on a host carries the host key); a row with none is the Mac\'s',
  "src/core/sessions/session-record-recovery.ts|recoverSessionRecordFromJsonl|new DaemonFileReader('__local__')":
    'reached only on the leader: a host replica leaves a lost record to the leader and returns before it (its rebuilt row would be refused there)',
  "src/providers/claude-launch-mode.ts|resolveClaudeLaunchMode|new DaemonFileReader(host)":
    'this machine reaches it only on a leader (its own process manager); on a host replica this machine is read from its own disk (replicaLocal)',
}

const CALLEES = /^(link|linkWithin|createFileReader|resolve\w*LaunchMode)$/

function isLocalLiteral(n: ts.Expression): boolean {
  return ts.isStringLiteral(n) && n.text === '__local__'
}

/** '__local__' itself, `x ?? '__local__'`, `x || '__local__'`, a ternary with it on a side, or a name given one of these. */
function localArg(n: ts.Expression | undefined, named: ReadonlySet<string>): boolean {
  if (!n) return false
  while (ts.isParenthesizedExpression(n)) n = n.expression
  if (isLocalLiteral(n)) return true
  if (ts.isIdentifier(n)) return named.has(n.text)
  if (ts.isConditionalExpression(n)) return localArg(n.whenTrue, named) || localArg(n.whenFalse, named)
  return ts.isBinaryExpression(n)
    && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    && localArg(n.right, named)
}

function calleeName(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return ''
}

/** The nearest named function, method or variable-held function around `node`. */
function enclosingName(node: ts.Node): string {
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) {
    if ((ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isGetAccessorDeclaration(n)) && n.name) return n.name.getText()
    if ((ts.isArrowFunction(n) || ts.isFunctionExpression(n)) && n.parent && (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent)) && n.parent.name) return n.parent.name.getText()
  }
  return '(module)'
}

/** The nearest function around `node` (a parameter's is its own function), else the file. */
function scopeOf(node: ts.Node): ts.Node {
  if (ts.isParameter(node)) return node.parent
  for (let n: ts.Node | undefined = node.parent; n; n = n.parent) if (ts.isFunctionLike(n) || ts.isSourceFile(n)) return n
  return node.getSourceFile()
}

/** Every banned call in `sf`, as `file|enclosing function|call text`. */
function scan(file: string, sf: ts.SourceFile): string[] {
  // Names given '__local__' (a variable, or a parameter by its default), per the function they live in.
  const given = new Map<ts.Node, Set<string>>()
  const visibleAt = (node: ts.Node): Set<string> => {
    const names = new Set<string>()
    for (let n: ts.Node | undefined = node; n; n = n.parent) if (ts.isFunctionLike(n) || ts.isSourceFile(n)) for (const v of given.get(n) ?? []) names.add(v)
    return names
  }
  const collect = (node: ts.Node): void => {
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && ts.isIdentifier(node.name) && node.initializer && localArg(node.initializer, visibleAt(node))) {
      const scope = scopeOf(node)
      given.set(scope, (given.get(scope) ?? new Set()).add(node.name.text))
    }
    ts.forEachChild(node, collect)
  }
  collect(sf)
  const out: string[] = []
  const walk = (node: ts.Node): void => {
    const hit = (ts.isNewExpression(node) && calleeName(node.expression) === 'DaemonFileReader' && localArg(node.arguments?.[0], visibleAt(node)))
      || (ts.isCallExpression(node) && CALLEES.test(calleeName(node.expression)) && localArg(node.arguments[0], visibleAt(node)))
    if (hit) out.push(`${file}|${enclosingName(node)}|${node.getText(sf).replace(/\s+/g, ' ')}`)
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return out
}

function offenders(file: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
  return scan(file, ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true))
}

describe('a host replica\'s start path never reads this machine as __local__', () => {
  const found = MODULES.flatMap(offenders)

  it('every listed module exists', () => {
    expect(MODULES.filter((f) => !fs.existsSync(path.join(ROOT, f)))).toEqual([])
  })

  it('no call names __local__ for a read unless it is allowed with its reason', () => {
    expect(found.filter((f) => !(f in ALLOWED))).toEqual([])
  })

  it('every allowed entry is still there (a stale entry goes)', () => {
    expect(Object.keys(ALLOWED).filter((k) => !found.includes(k))).toEqual([])
  })

  it('the scan sees the shapes it bans', () => {
    const src = [
      "function a(h?: string) { return new DaemonFileReader(h ?? '__local__') }",
      "function b(h?: string) { return link(h || '__local__') }",
      "function c() { return resolveClaudeLaunchMode('__local__') }",
      "const HERE = '__local__'",
      "function d() { return linkWithin(HERE, 1) }",
      "function e(h?: string) { return createFileReader(h ? h : '__local__') }",
      "function f(host = '__local__') { return new DaemonFileReader(host) }",
      "function g(h: string) { return link(h) }",
    ].join('\n')
    const hits = scan('x.ts', ts.createSourceFile('x.ts', src, ts.ScriptTarget.Latest, true)).map((h) => h.split('|')[1])
    expect(hits).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})
