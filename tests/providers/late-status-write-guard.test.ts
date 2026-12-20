/**
 * A runner status write made after an await carries the decision it was made on, or is reviewed.
 *
 * emitStatusChanged reads the runner's status in memory when it is called. In an async body, after
 * an await (a record persist waiting for the write lock), that is no longer the status at the event
 * that started the body: a stop another writer made meanwhile (the stop coordinator's confirm, a
 * reconcile) was written over with 'running' or 'idle' on a CLI that was gone. The init line and the
 * preassigned start now pass `decidedOn` (the row's status read when they decided,
 * src/core/sessions/ended-since.ts), and the write keeps an end made after it.
 *
 * This scan reads the TypeScript AST of src/providers and src/web: every `.emitStatusChanged(...)`
 * call inside an async function, with an await before it in that same function, must pass an
 * options object holding `decidedOn` (its fourth argument), or its function must be on the list
 * below with the reason its read is not late. A listed function with no such call fails too.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const repoRoot = path.resolve(__dirname, '../..')
const ROOTS = ['src/providers', 'src/web']

const REVIEWED = new Map<string, string>([
  ['src/providers/claude-code-session.ts > writeMessage',
    'its await is the decision: the CLI\'s delivery ack, and a turn that ended meanwhile returns before the write'],
  ['src/providers/claude-code-session.ts > hardInterrupt',
    'the runner\'s own stop: it sets the status itself, and the person\'s stop is the newest verdict for this process'],
  ['src/providers/claude-code-session.ts > keepRefusedSession',
    'a refused start with no process: the row has no other writer in the window, and the status it writes is stopped'],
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

type Fn = ts.FunctionLikeDeclaration
const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n)
  || ts.isFunctionExpression(n) || ts.isGetAccessor(n) || ts.isConstructorDeclaration(n)
const isAsync = (n: Fn): boolean => !!(ts.getCombinedModifierFlags(n) & ts.ModifierFlags.Async)

function nameOf(fn: Fn): string {
  if (fn.name) return fn.name.getText()
  const p = fn.parent
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.name.getText()
  return '<anonymous>'
}

/** Any await in `fn`'s own body (not a nested function's) before `pos`. */
function awaitsBefore(fn: Fn, pos: number): boolean {
  let seen = false
  const walk = (m: ts.Node): void => {
    if (seen || (m !== fn && isFn(m))) return
    if ((ts.isAwaitExpression(m) || (ts.isForOfStatement(m) && !!m.awaitModifier)) && m.getStart() < pos) seen = true
    ts.forEachChild(m, walk)
  }
  walk(fn)
  return seen
}

function passesDecision(call: ts.CallExpression): boolean {
  const opts = call.arguments[3]
  return !!opts && ts.isObjectLiteralExpression(opts)
    && opts.properties.some((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && p.name.getText() === 'decidedOn')
}

interface Late { site: string; line: number; decided: boolean }

function lateWritesOf(file: string): Late[] {
  const text = fs.readFileSync(path.join(repoRoot, file), 'utf8')
  if (!text.includes('emitStatusChanged(')) return []
  const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: Late[] = []
  const visit = (n: ts.Node, fn: Fn | null): void => {
    const here = isFn(n) ? n : fn
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'emitStatusChanged'
      && here && isAsync(here) && awaitsBefore(here, n.getStart())) {
      out.push({
        site: `${file} > ${nameOf(here)}`,
        line: src.getLineAndCharacterOfPosition(n.getStart()).line + 1,
        decided: passesDecision(n),
      })
    }
    ts.forEachChild(n, (c) => visit(c, here))
  }
  visit(src, null)
  return out
}

describe('runner status writes made after an await', () => {
  const late = ROOTS.flatMap(filesUnder).flatMap(lateWritesOf)

  it('pass the decision they were made on, or are on the reviewed list', () => {
    expect(late.filter((w) => !w.decided && !REVIEWED.has(w.site)).map((w) => `${w.site} (line ${w.line})`)).toEqual([])
  })

  it('lists no function that no longer makes such a write', () => {
    const sites = new Set(late.filter((w) => !w.decided).map((w) => w.site))
    expect([...REVIEWED.keys()].filter((site) => !sites.has(site))).toEqual([])
  })

  it('sees the writes that pass their decision (the init line\'s and the preassigned start\'s)', () => {
    expect(late.filter((w) => w.decided).length).toBeGreaterThanOrEqual(2)
  })
})
