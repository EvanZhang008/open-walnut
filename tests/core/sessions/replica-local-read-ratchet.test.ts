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

/** `file|the call's text`: why it may name '__local__'. */
const ALLOWED: Record<string, string> = {
  "src/providers/claude-code-session.ts|link('__local__')":
    'an area router asks this server\'s own process manager for walnut-mcp-v1; a host replica is refused, so it says it cannot serve isolated routing tools, which is true there (routers start on the leader)',
  "src/providers/acp-session-history.ts|new DaemonFileReader(readHostOf(record) ?? '__local__')":
    'readHostOf is the row\'s own read name (an own row on a host carries the host key); a row with none is the Mac\'s',
}

const CALLEES = /^(link|linkWithin|createFileReader|resolve\w*LaunchMode)$/

function isLocalLiteral(n: ts.Expression): boolean {
  return ts.isStringLiteral(n) && n.text === '__local__'
}

function localArg(n: ts.Expression | undefined): boolean {
  if (!n) return false
  while (ts.isParenthesizedExpression(n)) n = n.expression
  if (isLocalLiteral(n)) return true
  return ts.isBinaryExpression(n)
    && (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || n.operatorToken.kind === ts.SyntaxKind.BarBarToken)
    && isLocalLiteral(n.right)
}

function calleeName(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text
  if (ts.isPropertyAccessExpression(e)) return e.name.text
  return ''
}

function offenders(file: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && calleeName(node.expression) === 'DaemonFileReader' && localArg(node.arguments?.[0])) out.push(node.getText(sf))
    if (ts.isCallExpression(node) && CALLEES.test(calleeName(node.expression)) && localArg(node.arguments[0])) out.push(node.getText(sf))
    ts.forEachChild(node, walk)
  }
  walk(sf)
  return out.map((t) => `${file}|${t.replace(/\s+/g, ' ')}`)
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
    const sf = ts.createSourceFile('x.ts', "new DaemonFileReader(h ?? '__local__'); link(h || '__local__'); resolveClaudeLaunchMode('__local__')", ts.ScriptTarget.Latest, true)
    const hits: string[] = []
    const walk = (node: ts.Node): void => {
      if (ts.isNewExpression(node) && localArg(node.arguments?.[0])) hits.push('new')
      if (ts.isCallExpression(node) && CALLEES.test(calleeName(node.expression)) && localArg(node.arguments[0])) hits.push(calleeName(node.expression))
      ts.forEachChild(node, walk)
    }
    walk(sf)
    expect(hits).toEqual(['new', 'link', 'resolveClaudeLaunchMode'])
  })
})
