/**
 * Every place in src/core and src/hooks that clears a session pid, on a reviewed list.
 *
 * The tracker keeps the pid an end cleared (endedPid, sessions/ended-since.ts) so the runner's later
 * persist of it reads as the ended process's echo, not a new process. applyUpdateToSession records it
 * for every patch that goes through it, and completeTaskSessions, which writes its rows itself,
 * records it there. A new way of clearing a pid that skips both (a raw SQL write, a record built and
 * written whole) would bring back the write-back of a dead process's pid. This scan reads the
 * TypeScript AST (comments never count) for each such clear: an object property `pid: undefined` or
 * `pid: null`, an assignment `x.pid = undefined|null`, `delete x.pid`, and SQL text that sets the
 * pid column NULL or removes `$.pid` from the payload. Each is named by file, enclosing function and
 * kind, and must be on the list below with why it records endedPid or need not. A listed site that
 * no longer exists fails too, so the list stays true.
 *
 * Adding a site? A patch passed to updateSessionRecord, updateSessionRecordConditionally or
 * batchUpdateSessionRecords is recorded by applyUpdateToSession: list it with that reason. Anything
 * else must record endedPid itself, or say why its row is never persisted by a runner here.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(__dirname, '../../..')
const ROOTS = ['src/core', 'src/hooks']

const VIA_TRACKER = 'a patch through applyUpdateToSession, which records endedPid'
const REVIEWED = new Map<string, string>([
  ['src/core/session-tracker.ts > applyUpdateToSession: .pid = undefined', 'the terminal clear; endedPid recorded right after it'],
  ['src/core/session-tracker.ts > completeTaskSessions: .pid = undefined', 'writes its rows itself; records endedPid before the clear'],
  ['src/core/session-tracker.ts > scrubInheritedSessionPids: sql pid = NULL', 'ephemeral homes drop pids a copied database named; not an end, the status is unchanged'],
  ['src/core/session-tracker.ts > scrubInheritedSessionPids: sql $.pid', 'the same scrub, for a pid kept in the payload'],
  ['src/core/session-snapshot-apply.ts > applySnapshot: pid: undefined', VIA_TRACKER],
  ['src/core/session-reconciler.ts > reconcileSessions: pid: undefined', VIA_TRACKER],
  ['src/core/session-reconcile.ts > reconcileProcessStatus: pid: undefined', VIA_TRACKER],
  ['src/core/sessions/session-lifecycle.ts > terminateSession: pid: undefined', VIA_TRACKER],
  ['src/core/sessions/session-stop.ts > confirm: pid: undefined', VIA_TRACKER],
  ['src/core/sessions/session-stop.ts > lost: pid: undefined', VIA_TRACKER],
  ['src/core/session-channel/rows-snapshot.ts > orphanedRow: pid: undefined', 'a lost host\'s row: no runner here persists it'],
  ['src/core/leader/switch/standby-switch.ts > startStandbyCommand: pid: null', 'a standby command record, not a session row'],
  ['src/core/leader/switch/window-switch.ts > startFromWindow: pid: null', 'a leader switch record, not a session row'],
])

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(path.join(repoRoot, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...filesUnder(rel))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

const isNullish = (n: ts.Expression): boolean =>
  n.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(n) && n.text === 'undefined')

function enclosingName(n: ts.Node): string {
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name) return p.name.getText()
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p))
      && (ts.isVariableDeclaration(p.parent) || ts.isPropertyAssignment(p.parent))) return p.parent.name.getText()
  }
  return '<anonymous>'
}

function pidClearsOf(file: string): string[] {
  const text = fs.readFileSync(path.join(repoRoot, file), 'utf8')
  if (!/\bpid\b/i.test(text)) return []
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const add = (n: ts.Node, kind: string) => found.push(`${file} > ${enclosingName(n)}: ${kind}`)
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && n.name.getText() === 'pid' && isNullish(n.initializer)) {
      add(n, `pid: ${n.initializer.getText()}`)
    } else if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken
      && ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'pid' && isNullish(n.right)) {
      add(n, `.pid = ${n.right.getText()}`)
    } else if (ts.isDeleteExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'pid') {
      add(n, 'delete .pid')
    } else if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n)
      || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) {
      if (/\bpid\s*=\s*NULL\b/i.test(n.text)) add(n, 'sql pid = NULL')
      if (/json_remove\([^)]*'\$\.pid'/.test(n.text)) add(n, 'sql $.pid')
    }
    ts.forEachChild(n, visit)
  }
  visit(src)
  return found
}

describe('places that clear a session pid', () => {
  const found = new Set(ROOTS.flatMap(filesUnder).flatMap(pidClearsOf))

  it('are each on the reviewed list, with why endedPid is recorded or need not be', () => {
    expect([...found].filter((site) => !REVIEWED.has(site)).sort()).toEqual([])
  })

  it('lists no place that is gone', () => {
    expect([...REVIEWED.keys()].filter((site) => !found.has(site)).sort()).toEqual([])
  })
})
