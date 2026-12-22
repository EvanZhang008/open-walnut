/**
 * Every read of the shared node view in src names its reader (src/core/org/node-view-readers.ts), so
 * the `node view readers` line says who asks. A new call of nodeThreadsView without
 * `{ reader: '<label>' }` (a label of NODE_VIEW_READERS, never 'unlabeled'), or the function passed on
 * as a value (its reads could not say whose they are), fails here. A label no call uses leaves the list.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { NODE_VIEW_READERS } from '../../../src/core/org/node-view-readers.js'

const SRC = path.resolve(__dirname, '../../../src')
const NAME = 'nodeThreadsView'

function files(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) files(p, out)
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')) out.push(p)
  }
  return out
}

interface Use { where: string; label: string | null; problem?: string }

/** Every mention of nodeThreadsView in code: each call with its reader label, and any other use. */
function uses(): Use[] {
  const out: Use[] = []
  for (const file of files(SRC)) {
    const text = fs.readFileSync(file, 'utf8')
    if (!text.includes(NAME)) continue
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const rel = path.relative(SRC, file)
    const visit = (n: ts.Node) => {
      if (ts.isIdentifier(n) && n.text === NAME) {
        const where = `${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`
        const p = n.parent
        const callee = ts.isPropertyAccessExpression(p) && p.name === n ? p : n
        const call = callee.parent
        if (ts.isCallExpression(call) && call.expression === callee) {
          const opts = call.arguments[1]
          const reader = opts && ts.isObjectLiteralExpression(opts)
            ? opts.properties.find((x): x is ts.PropertyAssignment => ts.isPropertyAssignment(x) && ts.isIdentifier(x.name) && x.name.text === 'reader')
            : undefined
          out.push({ where, label: reader && ts.isStringLiteral(reader.initializer) ? reader.initializer.text : null })
        } else if (ts.isFunctionDeclaration(p) || ts.isImportSpecifier(p) || ts.isBindingElement(p) || ts.isExportSpecifier(p)) {
          // Its definition, an import of it, or `const { nodeThreadsView } = await import(...)`.
        } else {
          out.push({ where, label: null, problem: 'used as a value, not called' })
        }
      }
      n.forEachChild(visit)
    }
    visit(sf)
  }
  return out
}

describe('every read of the shared node view names its reader', () => {
  const all = uses()
  it('finds the readers (the scan works)', () => {
    expect(all.length).toBeGreaterThanOrEqual(10)
  })

  it('each call names a reader of the list, never "unlabeled"', () => {
    const known = new Set<string>(NODE_VIEW_READERS)
    const bad = all.filter((u) => u.problem || !u.label || !known.has(u.label) || u.label === 'unlabeled')
      .map((u) => `${u.where}: ${u.problem ?? (u.label ? `reader '${u.label}' is no label of NODE_VIEW_READERS (or is 'unlabeled')` : 'no { reader: ... } string literal')}`)
    expect(bad, 'name the reader: nodeThreadsView(id, { reader: \'<label>\' }), adding a label to node-view-readers.ts NODE_VIEW_READERS if it is a new reader').toEqual([])
  })

  it('every label but "unlabeled" has a call', () => {
    const used = new Set(all.map((u) => u.label))
    expect(NODE_VIEW_READERS.filter((r) => r !== 'unlabeled' && !used.has(r))).toEqual([])
  })
})
