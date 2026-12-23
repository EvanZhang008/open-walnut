/**
 * Every read of the shared node view in src names its reader (src/core/org/node-view-readers.ts), so
 * the `node view readers` line says who asks. Fails here: a new call of nodeThreadsView, or of
 * poppedIndex and poppedThreadsFor that read it for their caller, without `reader: '<label>'` (a
 * label of NODE_VIEW_READERS, never 'unlabeled'); one of them passed on as a value, taken under
 * another name (an import, a binding, a re-export) or by a string key, since its calls could not be
 * found. A label no call uses leaves the list.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { NODE_VIEW_READERS } from '../../../src/core/org/node-view-readers.js'

const SRC = path.resolve(__dirname, '../../../src')
/** Each function that takes a reader, and which argument holds it. */
const READS = new Map([['nodeThreadsView', 1], ['poppedIndex', 0], ['poppedThreadsFor', 1]])

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

interface Use { where: string; label: string | null; problem?: string }

/** The function of READS whose own body holds `n`: its calls hand on the reader its caller named, and those calls are checked. */
function insideRead(n: ts.Node): boolean {
  for (let p = n.parent; p; p = p.parent) if (ts.isFunctionDeclaration(p)) return !!p.name && READS.has(p.name.text)
  return false
}

/** `reader: opts.reader` or `...opts`. */
const handsOn = (x: ts.ObjectLiteralElementLike): boolean =>
  (ts.isPropertyAssignment(x) && x.name.getText() === 'reader' && x.initializer.getText() === 'opts.reader')
  || (ts.isSpreadAssignment(x) && x.expression.getText() === 'opts')

/** Every mention of the READS functions in `text`: each call with its reader label, and any other use. */
function usesIn(rel: string, text: string): Use[] {
  const out: Use[] = []
  if (![...READS.keys()].some((name) => text.includes(name))) return out
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const visit = (n: ts.Node) => {
    if (ts.isIdentifier(n) && READS.has(n.text)) {
      const where = `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`
      const p = n.parent
      const callee = ts.isPropertyAccessExpression(p) && p.name === n ? p : n
      const call = callee.parent
      if (ts.isCallExpression(call) && call.expression === callee) {
        const opts = call.arguments[READS.get(n.text)!]
        const props = opts && ts.isObjectLiteralExpression(opts) ? [...opts.properties] : []
        const reader = props.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && x.name.getText() === 'reader')
        if (reader && ts.isStringLiteral(reader.initializer)) out.push({ where, label: reader.initializer.text })
        else if (!(insideRead(call) && props.some(handsOn))) out.push({ where, label: null })
      } else if ((ts.isImportSpecifier(p) || ts.isBindingElement(p) || ts.isExportSpecifier(p)) && p.propertyName === n) {
        out.push({ where, label: null, problem: `taken under another name (${p.name.getText()}): its calls cannot be found` })
      } else if (ts.isTypeQueryNode(p) || ts.isFunctionDeclaration(p) || ts.isImportSpecifier(p) || ts.isBindingElement(p) || ts.isExportSpecifier(p)) {
        // Its type, its definition, an import of it, or `const { nodeThreadsView } = await import(...)`.
      } else {
        out.push({ where, label: null, problem: 'used as a value, not called' })
      }
    }
    // m['nodeThreadsView'], const { 'nodeThreadsView': v } = m
    if (ts.isStringLiteralLike(n) && READS.has(n.text) && (ts.isElementAccessExpression(n.parent) || ts.isBindingElement(n.parent))) {
      out.push({ where: `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`, label: null, problem: 'taken by a string key' })
    }
    n.forEachChild(visit)
  }
  visit(sf)
  return out
}

const uses = (): Use[] => files(SRC).flatMap((file) => usesIn(path.relative(SRC, file), fs.readFileSync(file, 'utf8')))

/** What is wrong with each use, by file and line. */
function problems(all: readonly Use[]): string[] {
  const known = new Set<string>(NODE_VIEW_READERS)
  return all.filter((u) => u.problem || !u.label || !known.has(u.label) || u.label === 'unlabeled')
    .map((u) => `${u.where}: ${u.problem ?? (u.label ? `reader '${u.label}' is no label of NODE_VIEW_READERS (or is 'unlabeled')` : 'no { reader: ... } string literal')}`)
}

describe('every read of the shared node view names its reader', () => {
  const all = uses()
  it('finds the readers (the scan works)', () => {
    expect(all.length).toBeGreaterThanOrEqual(10)
  })

  it('each call names a reader of the list, never "unlabeled"', () => {
    const bad = problems(all)
    expect(bad, 'name the reader: nodeThreadsView(id, { reader: \'<label>\' }), adding a label to node-view-readers.ts NODE_VIEW_READERS if it is a new reader').toEqual([])
  })

  it('every label but "unlabeled" has a call', () => {
    const used = new Set(all.map((u) => u.label))
    expect(NODE_VIEW_READERS.filter((r) => r !== 'unlabeled' && !used.has(r))).toEqual([])
  })
})

describe('the scan finds every way round the label', () => {
  const at = (text: string) => problems(usesIn('invented.ts', text))
  it.each([
    ['an import under another name', "import { nodeThreadsView as view } from './node-view.js'\nawait view('a')"],
    ['a binding under another name', "const { nodeThreadsView: view } = await import('./node-view.js')\nawait view('a')"],
    ['a re-export under another name', "export { nodeThreadsView as view } from './node-view.js'"],
    ['poppedIndex under another name', "import { poppedIndex as above } from './thread-popup.js'\nawait above({ all })"],
    ['a call by a string key', "const m = await import('./node-view.js')\nawait m['nodeThreadsView']('a')"],
    ['a binding by a string key', "const { 'nodeThreadsView': view } = await import('./node-view.js')\nawait view('a')"],
    ['a value handed on', "ids.map(nodeThreadsView)"],
    ['a call with no reader', "await nodeThreadsView('a', { carry: false })"],
    ['poppedThreadsFor with no reader', "await poppedThreadsFor('a')"],
    ['the reader of an outer function that is not one of these', "async function mine(opts) { return nodeThreadsView('a', { reader: opts.reader }) }"],
    ['a label that is not in the list', "await nodeThreadsView('a', { reader: 'somebody' })"],
  ])('%s', (_what, text) => { expect(at(text)).toHaveLength(1) })

  it.each([
    ['a call that names its reader', "import { nodeThreadsView } from './node-view.js'\nawait nodeThreadsView('a', { carry: false, reader: 'web' })"],
    ['a re-export under its own name: its calls are found by it', "export { nodeThreadsView } from './node-view.js'"],
    ['a reader handed on inside one of these functions', "async function poppedIndex(opts) { return nodeThreadsView('a', { reader: opts.reader }) }\nasync function poppedThreadsFor(id, opts) { return poppedIndex({ onlyViewer: id, ...opts }) }"],
    ['its type', "let below: ReturnType<typeof poppedIndex> | undefined"],
  ])('takes %s', (_what, text) => { expect(at(text)).toEqual([]) })
})
