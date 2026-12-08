/**
 * Every value a test file imports from another file of the repo is one that file exports.
 * The test tree is not type-checked, and a spec that runs only in the nightly extra tests
 * fails only there: 2026-12-08, Nightly extra tests run 48137860090, "SyntaxError: The
 * requested module './thread-close-motion-helpers' does not provide an export named
 * 'expectHeld'", after a change removed the helper and left its one importer. This reads each
 * file's imports and exports with TypeScript's parser (no type check, so it is quick) and
 * names each import with no export behind it.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const DIR = path.join(ROOT, 'tests')
const SKIP_DIRS = new Set(['node_modules', 'fixtures', 'test-results'])

/** Imports still broken on main, each owned by the task that is fixing it. Remove a line once it is fixed. */
const KNOWN: string[] = [
  // Threads V2 (2c4f53be1 removed the helper); handed to its task on 2026-12-08.
  'tests/e2e/browser/thread-close-keeps-copies.spec.ts imports expectHeld from ./thread-close-motion-helpers',
]

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return SKIP_DIRS.has(e.name) ? [] : files(p)
    return /\.(ts|tsx|mts)$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : []
  })
}

const parsed = new Map<string, ts.SourceFile>()
function parse(file: string): ts.SourceFile {
  let sf = parsed.get(file)
  if (!sf) {
    sf = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    parsed.set(file, sf)
  }
  return sf
}

/** The aliases vitest resolves ('@' and '@open-walnut/*'), read from its own config so they never drift. */
const ALIASES: Array<[string, string]> = (() => {
  const out: Array<[string, string]> = []
  const visit = (n: ts.Node): void => {
    // '@x': path.resolve(import.meta.dirname, 'dir/file.ts')
    if (ts.isPropertyAssignment(n) && ts.isStringLiteral(n.name) && n.name.text.startsWith('@') && ts.isCallExpression(n.initializer)) {
      const last = n.initializer.arguments.at(-1)
      if (last && ts.isStringLiteral(last)) out.push([n.name.text, path.join(ROOT, last.text)])
    }
    ts.forEachChild(n, visit)
  }
  visit(parse(path.join(ROOT, 'vitest.config.ts')))
  return out.sort((a, b) => b[0].length - a[0].length)
})()

/** The repo file a specifier names, or null for one outside TypeScript (a .mjs, .json, a package). */
function resolve(from: string, spec: string): string | null {
  let base: string
  if (spec.startsWith('.')) base = path.resolve(path.dirname(from), spec)
  else {
    const hit = ALIASES.find(([a]) => spec === a || spec.startsWith(`${a}/`))
    if (!hit) return null
    base = spec === hit[0] ? hit[1] : path.join(hit[1], spec.slice(hit[0].length + 1))
  }
  const stem = base.replace(/\.(js|mjs|ts|tsx)$/, '')
  for (const c of [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (/\.(ts|tsx|mts)$/.test(c) && fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

const hasExport = (n: ts.Node) => !!(ts.canHaveModifiers(n) && ts.getModifiers(n)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))

/** Names `file` exports, or null when it re-exports a module this cannot read (all names then pass). */
function exportsOf(file: string, seen = new Set<string>()): Set<string> | null {
  if (seen.has(file)) return new Set()
  seen.add(file)
  const out = new Set<string>()
  for (const st of parse(file).statements) {
    if (ts.isExportDeclaration(st)) {
      const spec = st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) ? st.moduleSpecifier.text : null
      if (!st.exportClause) {
        // export * from '...'
        const target = spec ? resolve(file, spec) : null
        const inner = target ? exportsOf(target, seen) : null
        if (!inner) return null
        for (const n of inner) if (n !== 'default') out.add(n)
      } else if (ts.isNamedExports(st.exportClause)) {
        for (const el of st.exportClause.elements) out.add(el.name.text)
      } else {
        out.add(st.exportClause.name.text)
      }
    } else if (ts.isExportAssignment(st)) {
      out.add('default')
    } else if (hasExport(st)) {
      const isDefault = ts.getModifiers(st as ts.HasModifiers)?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
      if (isDefault) { out.add('default'); continue }
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name)) out.add(d.name.text)
          else d.name.elements.forEach((e) => { if (ts.isBindingElement(e) && ts.isIdentifier(e.name)) out.add(e.name.text) })
        }
      } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isEnumDeclaration(st) || ts.isModuleDeclaration(st)) && st.name && ts.isIdentifier(st.name)) {
        out.add(st.name.text)
      }
    }
  }
  return out
}

function brokenImports(): string[] {
  const broken: string[] = []
  for (const file of files(DIR)) {
    for (const st of parse(file).statements) {
      // A type-only import or re-export is erased before the file runs: it cannot fail at load.
      const names: string[] = []
      let spec: string
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause && !st.importClause.isTypeOnly) {
        spec = st.moduleSpecifier.text
        if (st.importClause.name) names.push('default')
        const nb = st.importClause.namedBindings
        if (nb && ts.isNamedImports(nb)) for (const el of nb.elements) if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text)
      } else if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && !st.isTypeOnly && st.exportClause && ts.isNamedExports(st.exportClause)) {
        spec = st.moduleSpecifier.text
        for (const el of st.exportClause.elements) if (!el.isTypeOnly) names.push((el.propertyName ?? el.name).text)
      } else continue
      if (!names.length) continue
      const target = resolve(file, spec)
      if (!target) continue
      const exported = exportsOf(target)
      if (!exported) continue
      for (const n of names) if (!exported.has(n)) broken.push(`${path.relative(ROOT, file)} imports ${n} from ${spec}`)
    }
  }
  return broken
}

describe('test files import only what their helpers export', () => {
  const broken = brokenImports()

  it('finds the imports it reads', () => {
    // A parser that read nothing would pass everything.
    expect(files(DIR).length).toBeGreaterThan(500)
    expect(ALIASES.map(([a]) => a)).toEqual(expect.arrayContaining(['@', '@open-walnut/core']))
    expect(resolve(path.join(DIR, 'web/x.test.ts'), '@open-walnut/core')).toBe(path.join(ROOT, 'src/core/types.ts'))
  })

  it('every imported value is exported by the file it comes from', () => {
    expect(broken.filter((b) => !KNOWN.includes(b))).toEqual([])
  })

  it('a known broken import that is fixed leaves the list', () => {
    expect(KNOWN.filter((k) => !broken.includes(k))).toEqual([])
  })
})
