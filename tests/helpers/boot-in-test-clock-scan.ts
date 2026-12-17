/**
 * The tests that boot a Walnut server inside their own short clock: the scanner behind
 * tests/web/boot-outside-test-clock-ratchet.test.ts.
 *
 * A member is an `it(...)` or `test(...)` whose last argument is a number under BOOT_CLOCK_MS and
 * whose body calls `startServer(`, itself or through a function of its own file (followed through
 * any number of such calls). It parses the file with the TypeScript compiler, so a comment or a
 * string that names `startServer(` is not a call.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

/**
 * The clock a boot needs on a loaded runner. A cold first `startServer` took 19 to 27 s at load
 * 110 on 48 cores (2026-12-17), and the hooks of the focus and e2e configs get 60 s for it.
 */
export const BOOT_CLOCK_MS = 60_000

export interface BootInClock { file: string; line: number; title: string; clockMs: number }

const TEST_CALLEES = new Set(['it', 'test'])

function calleeIsTest(expr: ts.Expression): boolean {
  if (ts.isIdentifier(expr)) return TEST_CALLEES.has(expr.text)
  // it.only, test.skip, it.concurrent ... (but not it.each(...)(...): its callee is a call).
  return ts.isPropertyAccessExpression(expr) && ts.isIdentifier(expr.expression) && TEST_CALLEES.has(expr.expression.text)
}

function calledNames(node: ts.Node): Set<string> {
  const names = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) names.add(n.expression.text)
    ts.forEachChild(n, visit)
  }
  visit(node)
  return names
}

/** The members in one file's source. */
export function scanSource(file: string, text: string): BootInClock[] {
  if (!text.includes('startServer')) return []
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  // The file's own named functions: declarations, and consts that hold an arrow or a function.
  const bodies = new Map<string, ts.Node>()
  const collect = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.name && n.body) bodies.set(n.name.text, n.body)
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer
      && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) bodies.set(n.name.text, n.initializer.body)
    ts.forEachChild(n, collect)
  }
  collect(sf)
  // Which of them boot, to a fixpoint (a helper that calls a helper that boots boots).
  const boots = new Set<string>()
  const calls = new Map([...bodies].map(([name, body]) => [name, calledNames(body)]))
  for (let changed = true; changed;) {
    changed = false
    for (const [name, names] of calls) {
      if (boots.has(name)) continue
      if (names.has('startServer') || [...names].some((x) => boots.has(x))) { boots.add(name); changed = true }
    }
  }
  const found: BootInClock[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && calleeIsTest(n.expression) && n.arguments.length >= 3) {
      const last = n.arguments[n.arguments.length - 1]
      const fn = n.arguments[1]
      if (ts.isNumericLiteral(last) && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) {
        const clockMs = Number(last.text.replace(/_/g, ''))
        const names = calledNames(fn.body)
        if (clockMs < BOOT_CLOCK_MS && (names.has('startServer') || [...names].some((x) => boots.has(x)))) {
          const title = ts.isStringLiteralLike(n.arguments[0]) ? n.arguments[0].text : n.arguments[0].getText(sf)
          found.push({ file, line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, title, clockMs })
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

/** Every member under `<root>/tests`, paths relative to `root`. */
export function findBootsInsideTestClock(root: string): BootInClock[] {
  const out: BootInClock[] = []
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'fixtures') walk(p); continue }
      if (!e.name.endsWith('.test.ts')) continue
      out.push(...scanSource(path.relative(root, p), fs.readFileSync(p, 'utf8')))
    }
  }
  walk(path.join(root, 'tests'))
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
}
