/**
 * Ratchet: a check that compares a live process's command line with a session's recorded args
 * reads those args only through spawnedForms (cli-argv-files-core.ts), the spawn's own transform.
 *
 * 2026-12-06: the registry keeps a session's args inline (the prompt, the MCP config and the
 * settings JSON as values), but every CLI the daemon starts runs them as argv files
 * (`--append-system-prompt-file <file>`, `--settings <file>`). The stop's identity proof for a
 * CLI with no recorded start time compared its argv with the inline args token by token, so no
 * such CLI could ever prove itself: an idle one ran 8 days, refused about every 20 minutes.
 *
 * Rule: in any function that reads a process's command line (commandLineOf, argvNamesSession,
 * `ps ... args=` / `command=`, /proc/<pid>/cmdline), every session record's `.args` (`session`,
 * `entry`, `rec`, `row`, `data`, `sessions.get(...)`, ...; a `ps` row's own `args` is its command
 * line, NOT_SPAWN_ARGS) is the argument of
 * spawnedForms(...) (or of the argv file sweep, which applies the same transform), or only tested
 * by Array.isArray(...), and never destructured (`const { args } = session`). A function that hands the raw args
 * to such a check fails here; the fix is `cliArgvFiles.spawnedForms(<x>.args)`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(__dirname, '../..')

/** Reads a process's command line (its own text, nested functions included). */
const READS_COMMAND_LINE = /\bcommandLineOf\(|\bargvNamesSession\(|'args='|'command='|\/cmdline\b/

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full)
  }
  return out
}

function isFunctionLike(node: ts.Node): node is ts.FunctionLikeDeclaration {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node)
}

/**
 * Whether `node` sits in the arguments of an allowed call (`x.args.map(String)` inside one counts):
 * spawnedForms; Array.isArray (a test, no compare); cliArgvFiles.sweep, which plans each session's
 * files from its args by the same transform (it never compares a process with raw args).
 */
const ALLOWED_EXACT = ['Array.isArray', 'cliArgvFiles.sweep']
function insideAllowedCall(node: ts.Node): boolean {
  for (let n: ts.Node = node; n.parent; n = n.parent) {
    const p = n.parent
    if (ts.isCallExpression(p) && p.arguments.includes(n as ts.Expression)) {
      const callee = p.expression
      const name = ts.isPropertyAccessExpression(callee)
        ? (ts.isIdentifier(callee.expression) ? `${callee.expression.text}.${callee.name.text}` : callee.name.text)
        : ts.isIdentifier(callee) ? callee.text : ''
      if (ALLOWED_EXACT.includes(name) || name === 'spawnedForms' || name.endsWith('.spawnedForms')) return true
    }
  }
  return false
}

/** What a session record is called where the daemon and the server hold one. */
const SESSION_RECORD = /^(session|sess|s|entry|rec|record|row|data|spawn|native|latest|existing)$|\bsessions\.get\(/

/**
 * Functions whose `<record>.args` is no session's spawn args, with why. A `ps` row's `args` is the
 * command line itself.
 */
const NOT_SPAWN_ARGS: Record<string, string> = {
  'src/commands/ephemeral-owner.ts resolveEphemeralOwner': 'row is a parsed ps row: row.args is its command line',
}

/**
 * Each session record's `.args` read in a function that reads a command line (the innermost
 * function around the read: a runtime factory around everything is no check) and does not go
 * through spawnedForms.
 */
export function rawArgsIdentityReads(file: string, text: string): string[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (node: ts.Node, nearest: ts.FunctionLikeDeclaration | null) => {
    const fn = isFunctionLike(node) ? node : nearest
    const where = (n: ts.Node, what: string) => {
      const name = fn ? nameOf(fn, sf) : '<module>'
      if (NOT_SPAWN_ARGS[`${path.relative(ROOT, file)} ${name}`]) return
      const { line } = sf.getLineAndCharacterOfPosition(n.getStart(sf))
      out.push(`${path.relative(ROOT, file)}:${line + 1}: ${what} in ${name}`)
    }
    const readsCommandLine = !!fn && READS_COMMAND_LINE.test(fn.getText(sf))
    if (readsCommandLine && ts.isPropertyAccessExpression(node) && node.name.text === 'args'
      && SESSION_RECORD.test(node.expression.getText(sf)) && !insideAllowedCall(node)) {
      where(node, node.getText(sf))
    }
    // `const { args } = session`: the raw args under another name, never through spawnedForms.
    if (readsCommandLine && ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && node.initializer
      && SESSION_RECORD.test(node.initializer.getText(sf))
      && node.name.elements.some((e) => (e.propertyName ?? e.name).getText(sf) === 'args')) {
      where(node, `{ args } = ${node.initializer.getText(sf)}`)
    }
    ts.forEachChild(node, (child) => visit(child, fn))
  }
  visit(sf, null)
  return out
}

function nameOf(fn: ts.FunctionLikeDeclaration, sf: ts.SourceFile): string {
  if (fn.name) return fn.name.getText(sf)
  const p = fn.parent
  if (p && ts.isVariableDeclaration(p)) return p.name.getText(sf)
  return '<anonymous>'
}

describe('identity checks read a session\'s args only as the CLI runs them', () => {
  it('no function that reads a command line compares it with raw recorded args', () => {
    const hits: string[] = []
    for (const file of sourceFiles(path.join(ROOT, 'src'))) {
      const text = fs.readFileSync(file, 'utf8')
      if (!READS_COMMAND_LINE.test(text) || !/\.args\b/.test(text)) continue
      hits.push(...rawArgsIdentityReads(file, text))
    }
    expect(hits, 'compare against cliArgvFiles.spawnedForms(<x>.args), never the inline args').toEqual([])
  })

  it('each exception names a function that is still there', () => {
    for (const key of Object.keys(NOT_SPAWN_ARGS)) {
      const [rel, name] = key.split(' ')
      expect(fs.readFileSync(path.join(ROOT, rel!), 'utf8'), key).toMatch(new RegExp(`function ${name}\\(`))
    }
  })

  it('the two identity checks of the stop go through spawnedForms', () => {
    const stop = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-session-stop.ts'), 'utf8')
    expect(stop).toMatch(/argvNamesSession\(argv, sid, spawned\)/)
    expect(stop).toMatch(/const spawned = [^\n]*cliArgvFiles\.spawnedForms\(session\.args/)
    expect(stop).toMatch(/cliArgvFiles\.spawnedForms\(session\.args\.map\(String\)\)\.files/)
  })

  it('catches the 2026-12-06 bug: raw args handed to argvNamesSession', () => {
    const bug = `async function recordMissingStartTime(sid, session) {
  const argv = await commandLineOf(session.pid)
  if (!argv || !argvNamesSession(argv, sid, session.args)) return false
  return true
}`
    expect(rawArgsIdentityReads(path.join(ROOT, 'src/bug.ts'), bug)).toEqual([
      'src/bug.ts:3: session.args in recordMissingStartTime',
    ])
    const fixed = bug.replace('session.args)', 'cliArgvFiles.spawnedForms(session.args.map(String)))')
    expect(rawArgsIdentityReads(path.join(ROOT, 'src/bug.ts'), fixed)).toEqual([])
    const fileNames = `async function gone(sid, session) {
  const argv = await commandLineOf(session.pid)
  const files = Array.isArray(session.args) ? cliArgvFiles.namesIn(session.args.map(String)) : []
  return !files.some((n) => argv.includes(n))
}`
    expect(rawArgsIdentityReads(path.join(ROOT, 'src/bug.ts'), fileNames)).toEqual([
      'src/bug.ts:3: session.args in gone',
    ])
    const destructured = `async function proof(sid, row) {
  const { args, pid } = row
  const argv = await commandLineOf(pid)
  return argvNamesSession(argv, sid, args)
}`
    expect(rawArgsIdentityReads(path.join(ROOT, 'src/bug.ts'), destructured)).toEqual([
      'src/bug.ts:2: { args } = row in proof',
    ])
    const viaData = `async function proof(sid, data) {
  const argv = await commandLineOf(data.pid)
  return argvNamesSession(argv, sid, data.args)
}`
    expect(rawArgsIdentityReads(path.join(ROOT, 'src/bug.ts'), viaData)).toEqual([
      'src/bug.ts:3: data.args in proof',
    ])
  })
})
