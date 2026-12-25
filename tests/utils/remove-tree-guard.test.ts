/**
 * Guard: nothing in src/ or in a TypeScript script removes a folder with `rm`/`rmSync` itself; it calls removeTree or
 * removeTreeSync (src/utils/remove-tree.ts). Under bun a recursive `rm` with `force` stops at the first entry another write
 * took meanwhile and still reports success, with the rest of the folder in place (2026-12-25; that file says more).
 *
 * The build and release scripts written as .mjs are left out: they remove their own build output, where nobody else writes.
 * The two of them that remove a copy of the user's data are named here (COPIES).
 */
import { describe, expect, it } from 'vitest'
import path from 'node:path'
import ts from 'typescript'
import { loadSources } from '../helpers/source-files.js'

const HELPER = 'src/utils/remove-tree.ts'
const COPIES = ['scripts/lib/rollback-data-check.mjs', 'scripts/reflection-replay.mjs']

const REMOVERS = new Set(['rm', 'rmSync', 'rmdir', 'rmdirSync'])
const NODE_FS = /^(?:node:)?fs(?:\/promises)?$/

/** Every removal in `source` that can take a folder, as it is written. */
export function rawTreeRemovals(source: string, name = 'x.ts'): string[] {
  if (!/\brm(?:dir)?(?:Sync)?\b/.test(source)) return []
  const sf = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true)
  /** What names node:fs here, and what names one of its removers. */
  const fsNames = new Set(['fs', 'fsp', 'promises'])
  const removers = new Map<string, string>()
  const isFs = (e: ts.Expression): boolean => {
    if (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e)) return isFs(e.expression)
    if (ts.isIdentifier(e)) return fsNames.has(e.text)
    if (ts.isPropertyAccessExpression(e)) return fsNames.has(e.name.text)
    if (!ts.isCallExpression(e)) return false
    const from = e.arguments[0]
    return (e.expression.kind === ts.SyntaxKind.ImportKeyword || e.expression.getText() === 'require') && !!from && ts.isStringLiteral(from) && NODE_FS.test(from.text)
  }
  const names = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && NODE_FS.test(n.moduleSpecifier.text)) {
      const c = n.importClause
      if (c?.name) fsNames.add(c.name.text)
      if (c?.namedBindings && ts.isNamespaceImport(c.namedBindings)) fsNames.add(c.namedBindings.name.text)
      else if (c?.namedBindings) for (const el of (c.namedBindings as ts.NamedImports).elements) {
        const real = (el.propertyName ?? el.name).text
        if (REMOVERS.has(real)) removers.set(el.name.text, real)
        if (real === 'promises') fsNames.add(el.name.text)
      }
    }
    if (ts.isVariableDeclaration(n) && n.initializer) {
      if (ts.isObjectBindingPattern(n.name) && isFs(n.initializer)) for (const el of n.name.elements) {
        const real = (el.propertyName ?? el.name).getText()
        if (REMOVERS.has(real)) removers.set(el.name.getText(), real)
      }
      if (ts.isIdentifier(n.name)) {
        const init = n.initializer
        if (isFs(init)) fsNames.add(n.name.text)
        else if (ts.isPropertyAccessExpression(init) && REMOVERS.has(init.name.text) && isFs(init.expression)) removers.set(n.name.text, init.name.text)
      }
    }
    ts.forEachChild(n, names)
  }
  names(sf)

  const found: string[] = []
  const calls = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const e = n.expression
      const what = ts.isIdentifier(e) ? removers.get(e.text)
        : ts.isPropertyAccessExpression(e) && REMOVERS.has(e.name.text) && isFs(e.expression) ? e.name.text : undefined
      const o = n.arguments[1]
      if (what && o && !ts.isArrowFunction(o) && !ts.isFunctionExpression(o)) {
        // Options not written out at the call (a name, a spread, a cast) hide whether they are recursive.
        const plain = ts.isObjectLiteralExpression(o) && !o.properties.some((p) => ts.isSpreadAssignment(p))
        const recursive = ts.isObjectLiteralExpression(o) && o.properties.some((p) => p.name?.getText().replace(/['"]/g, '') === 'recursive')
        if (recursive || !plain) found.push(n.getText().replace(/\s+/g, ' ').slice(0, 120))
      }
    }
    ts.forEachChild(n, calls)
  }
  calls(sf)
  return found
}

describe('every folder is removed by removeTree', () => {
  it('no raw recursive rm in src/, a TypeScript script or a script that copies user data', async () => {
    const sources = await loadSources(path.resolve(import.meta.dirname, '../..'), ['src', 'scripts'])
    const files = [...sources.files.filter((f) => f !== HELPER), ...COPIES]
    expect(files.length).toBeGreaterThan(1000)
    const hits = files.flatMap((f) => rawTreeRemovals(sources.text(f), f).map((h) => `${f}: ${h}`))
    expect(hits, 'use removeTree / removeTreeSync (src/utils/remove-tree.ts): under bun a raw recursive rm can stop halfway and report success').toEqual([])
    // The scan sees the one place that may: were it blind, the line above would pass on anything.
    expect(rawTreeRemovals(sources.text(HELPER).replaceAll('on.promises', 'fs.promises'))).toHaveLength(2)
  }, 60_000)

  it.each([
    'await fsp.rm(dir, { recursive: true, force: true })',
    'fs.promises.rm(path.join(a, b), {\n  force: true,\n  recursive: true,\n})',
    'deps.fs.promises.rm(dir, { recursive, force: false })',
    'fs.rmSync(dir, { recursive: true })',
    'fs.rm(dir, { recursive: true }, () => {})',
    'fs.rmSync(dir, RM_OPTIONS)',
    'fs.rmSync(dir, { ...RM_OPTIONS })',
    'fs.rmSync(dir, { force: true } as Opts)',
    'await fsp.rmdir(dir, { recursive: true })',
    "import { rm } from 'node:fs/promises'\nawait rm(dir, { recursive: true, force: true })",
    "import { rm as remove } from 'node:fs/promises'\nawait remove(dir, { recursive: true })",
    "import nodeFs, { existsSync } from 'node:fs'\nnodeFs.rmSync(dir, { recursive: true })",
    "const { rm } = await import('node:fs/promises')\nawait rm(dir, { recursive: true })",
    'const { rm } = fs.promises\nawait rm(dir, { recursive: true })',
    'const gone = fs.rmSync\ngone(dir, { recursive: true })',
    "export {}\nawait (await import('node:fs/promises')).rm(dir, { recursive: true })",
  ])('sees %s', (bad) => { expect(rawTreeRemovals(bad)).toHaveLength(1) })

  it.each([
    'await fsp.rm(file, { force: true })',
    'await fsp.rm(file)',
    'fs.rm(file, () => {})',
    'await fsp.rmdir(dir)',
    '// fs.rmSync(dir, { recursive: true })',
    'interface F { rm(p: string, opts: { recursive: boolean }): Promise<void> }',
    'const rm = (p: string, recursive = false) => {}\nrm(p, true)',
    'store.rm(id, reason)',
    'await removeTree(dir)',
  ])('passes %s', (good) => { expect(rawTreeRemovals(good)).toEqual([]) })
})
