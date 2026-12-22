/**
 * A browser spec reads an event's time only through tests/e2e/browser/event-start.ts.
 *
 * 2026-12-22: macOS WebKit under automation stamps the events it is sent on another clock than
 * performance.now(). Each spec that started a clock at `e.timeStamp` then read every time from the
 * input as a huge negative number: page-switch-working-draws.webkit.spec.ts waited 30 s for a
 * click whose frames had long settled, and a budget held as "at most N ms" passed there whatever
 * the page did. Five specs had each written their own guard; eight had none, or one against a zero
 * stamp only. event-start.ts is the
 * one guard now: a stamp that is not on the page's clock falls back to the listener's
 * performance.now(), and the record says so.
 *
 * The scan, by syntax (a comment or a string is not a read, and `console.timeStamp(...)` is a call,
 * not an event's time): every read of a `timeStamp` property in a source file under tests/e2e, as
 * `x.timeStamp`, `x['timeStamp']` or a destructured `{ timeStamp }`. There is no list of files let
 * through: event-start.ts reads it only inside the script it puts on the page. And a file whose
 * listener calls the page's `__walnutEventStart` installs it (installEventStart), or the call throws
 * in the listener and the spec waits out its timeout for a record that never comes.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../..')
const E2E = path.join(REPO, 'tests/e2e')
const SOURCE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/

function walk(dir: string): string[] {
  const out: string[] = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue
    const p = path.join(dir, ent.name)
    if (ent.isDirectory()) out.push(...walk(p))
    else if (SOURCE.test(ent.name)) out.push(p)
  }
  return out
}

function parse(file: string, text: string): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
}

/** `node` is the callee of a call: `console.timeStamp(...)` names a method, it reads no time. */
const isCallee = (node: ts.Node): boolean => ts.isCallExpression(node.parent) && node.parent.expression === node

/** Each read of a `timeStamp` property in `src`, as `line: code`. */
function timeStampReads(file: string, src: string): string[] {
  // Only a file that names it can read it: the rest are not parsed (a scan of every e2e file takes seconds).
  if (!src.includes('timeStamp')) return []
  const sf = parse(file, src)
  const out: string[] = []
  const at = (n: ts.Node) => `${sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1}: ${n.getText(sf).replace(/\s+/g, ' ').slice(0, 80)}`
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && n.name.text === 'timeStamp' && !isCallee(n)) out.push(at(n))
    else if (ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && n.argumentExpression.text === 'timeStamp' && !isCallee(n)) out.push(at(n))
    else if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const key = n.propertyName ?? n.name
      if ((ts.isIdentifier(key) || ts.isStringLiteralLike(key)) && key.text === 'timeStamp') out.push(at(n))
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** Whether `src` reads a property named `name` (any receiver), or calls a function named `name`. */
function usesName(file: string, src: string, name: string, how: 'property' | 'call'): boolean {
  if (!src.includes(name)) return false
  const sf = parse(file, src)
  let found = false
  const visit = (n: ts.Node): void => {
    if (found) return
    if (how === 'property' && ts.isPropertyAccessExpression(n) && n.name.text === name) found = true
    if (how === 'call' && ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name) found = true
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

const files = walk(E2E).map((f) => ({ rel: path.relative(REPO, f), src: fs.readFileSync(f, 'utf8') }))

describe('a browser spec reads an event\'s time only through event-start.ts', () => {
  it('the scan tells a read of an event\'s time from a call, a comment and a string', () => {
    const src = [
      'const a = e.timeStamp',
      "const b = e['timeStamp']",
      'const { timeStamp } = e',
      'const { timeStamp: c } = e',
      "console.timeStamp('mark')",
      '// e.timeStamp in a comment',
      "const d = 'e.timeStamp in a string'",
    ].join('\n')
    expect(timeStampReads('x.ts', src).map((r) => r.split(':')[0])).toEqual(['1', '2', '3', '4'])
  })

  it('reads no event timeStamp under tests/e2e outside event-start.ts\'s page script', () => {
    expect(files.length, 'the scan found the e2e sources').toBeGreaterThan(100)
    const reads = files.flatMap(({ rel, src }) => timeStampReads(rel, src).map((r) => `${rel}:${r}`))
    expect(reads, 'an event\'s own timeStamp read directly: macOS WebKit under automation stamps it on another clock. Read it with the page\'s __walnutEventStart(e) (tests/e2e/browser/event-start.ts), which says when it fell back to the listener').toEqual([])
  })

  it('every file that calls the page\'s __walnutEventStart installs it', () => {
    const missing = files
      .filter(({ rel, src }) => usesName(rel, src, '__walnutEventStart', 'property') && !usesName(rel, src, 'installEventStart', 'call'))
      .map(({ rel }) => rel)
    expect(missing, 'call installEventStart(page) before the listener that uses window.__walnutEventStart is put on the page').toEqual([])
  })
})
