/**
 * Who reads the entity-label store, and for whom: read from the sources of web/src with the
 * TypeScript parser (syntax only, no types), on the module graph the agent text guards share
 * (tests/web/agent-guard-ast.ts: which definition a name stands for, through imports under
 * another name, re-exports and `export *`).
 *
 * A read of the store is noted for the reader whose scope is open around it, `labels.read(() =>
 * ...)` of hooks/useEntityLabels.ts, and for nobody when none is. So every read on the render
 * path has to stand inside such a scope, in the text, or its component is never told when the
 * name it shows changes. This scan finds the ones that do not.
 *
 * A unit is a top-level declaration of a file (a function, a const, a class), all that is written
 * inside it included; what a file runs as it loads is its `<module>` unit. A unit reads the store
 * when it names another unit that does, outside any reader's scope: from the store's own `note`
 * outward, through every helper (a lower case name), to a fixed point. The shared markdown parser
 * reads too, where it is run (`marked.parse`, `marked.parseInline`): utils/markdown.ts gave it
 * renderers that read the store. A helper that reads passes the read on to who names it. A
 * component, a hook or a file's own code cannot pass it on: there the read is either inside
 * `labels.read(...)`, or the unit is reported, with how many such reads it holds. A helper the
 * caller holds (`held`) is reported the same way and passes nothing on.
 *
 * What it does not see: a read reached only through a member of an object (`kit.render(...)`),
 * and a name declared again inside a function, which it takes for the file's own (it then
 * reports too much, never too little).
 */
import path from 'node:path'
import ts from 'typescript'
import { ModuleGraph, isReference, readSources } from '../agent-guard-ast'

export const WEB_SRC = path.resolve(import.meta.dirname, '../../../web/src')
const MODULE = '<module>'
/** Hooks that take a list of what their function reads. */
const WITH_DEPS = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect'])
/** The shared parser of the `marked` package, the calls of it that run its renderers, and the name they go by here. */
const PARSER = { spec: 'marked', name: 'marked', members: new Set(['parse', 'parseInline']), key: 'marked#marked.parse' }

export type UnitKind = 'component' | 'hook' | 'helper' | 'module'

/** A unit a name written in another unit stands for (a graph key), with whether a reader's scope stands around the name. */
interface Ref { to: string; scoped: boolean; line: number }

export interface LabelReadScan {
  /** `file: unit` of every unit that reads the store and passes the read on to who names it. */
  reads: string[]
  /** `file: unit` to the number of reads it makes outside any reader's scope: components, hooks, a file's own code, and the helpers held. */
  unscoped: Record<string, number>
  /** `file:line` of each of those reads, with what is read. */
  sites: string[]
  /** `file:line name`: a hook's function reads through the reader `name`, and its list of dependencies leaves `name` out. */
  missingDeps: string[]
}

export function kindOf(name: string): UnitKind {
  if (name === MODULE) return 'module'
  if (/^use[A-Z0-9]/.test(name)) return 'hook'
  if (/^[A-Z]/.test(name) && /[a-z]/.test(name)) return 'component'
  return 'helper'
}

/** A file's units: each top-level declaration by its name, and the rest of what the file runs as `<module>`. */
function unitsOf(sf: ts.SourceFile): Map<string, ts.Node[]> {
  const units = new Map<string, ts.Node[]>()
  const unit = (name: string, node: ts.Node) => { units.set(name, [...(units.get(name) ?? []), node]) }
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) || ts.isExportDeclaration(st) || ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st)) continue
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) unit(st.name.text, st)
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) unit(ts.isIdentifier(d.name) ? d.name.text : MODULE, d)
    else unit(MODULE, st)
  }
  return units
}

/**
 * Scans web/src, or `page`: a few files by their path under web/src, for a case of the scan's own test.
 * `held`: the helpers, as `file: unit`, that read at a time of their own and pass nothing on.
 */
export function scanLabelReads(held: ReadonlySet<string> = new Set(), page?: Record<string, string>): LabelReadScan {
  const root = page ? path.resolve('/label-read-scan-page') : WEB_SRC
  const graph = new ModuleGraph(page ? Object.fromEntries(Object.entries(page).map(([rel, text]) => [path.join(root, rel), text])) : readSources(WEB_SRC), root)
  const fileKey = (rel: string) => graph.keyOf(path.join(root, rel))
  /** A graph key (`/abs/path#name`) as `file: unit`. */
  const shown = (unit: string) => {
    const at = unit.lastIndexOf('#')
    const abs = graph.paths.get(unit.slice(0, at))
    return `${abs ? path.relative(root, abs).split(path.sep).join('/') : unit.slice(0, at)}: ${unit.slice(at + 1)}`
  }
  const nameOf = (unit: string) => unit.slice(unit.lastIndexOf('#') + 1)
  const readerHook = `${fileKey('hooks/useEntityLabels.ts')}#useLabelReader`

  const refs = new Map<string, { rel: string; refs: Ref[] }>()
  const missingDeps: string[] = []
  for (const [abs, sf] of graph.sources) {
    const file = graph.keyOf(abs)
    const rel = path.relative(root, abs).split(path.sep).join('/')
    const line = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
    // What the graph does not follow: a namespace import (`names.titleOf`), and the parser's own name here.
    const spaces = new Map<string, string>()
    let parser: string | null = null
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause || st.importClause.isTypeOnly) continue
      const named = st.importClause.namedBindings
      const from = graph.resolveSpec(abs, st.moduleSpecifier.text)
      if (named && ts.isNamespaceImport(named) && from) spaces.set(named.name.text, from)
      if (named && ts.isNamedImports(named) && st.moduleSpecifier.text === PARSER.spec) for (const e of named.elements) if ((e.propertyName ?? e.name).text === PARSER.name) parser = e.name.text
    }
    for (const [name, nodes] of unitsOf(sf)) {
      // The readers of this unit: `const labels = useLabelReader()`, and a parameter typed LabelReader.
      const readers = new Set<string>()
      const findReaders = (n: ts.Node) => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isCallExpression(n.initializer)
          && ts.isIdentifier(n.initializer.expression) && graph.resolveBinding(file, n.initializer.expression.text) === readerHook) readers.add(n.name.text)
        if (ts.isParameter(n) && ts.isIdentifier(n.name) && n.type && ts.isTypeReferenceNode(n.type) && n.type.typeName.getText(sf) === 'LabelReader') readers.add(n.name.text)
        ts.forEachChild(n, findReaders)
      }
      nodes.forEach(findReaders)
      const readerOf = (n: ts.Node): string | null =>
        ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'read'
          && ts.isIdentifier(n.expression.expression) && readers.has(n.expression.expression.text) ? n.expression.expression.text : null

      const out: Ref[] = []
      const visit = (n: ts.Node, scoped: boolean) => {
        if (ts.isTypeNode(n)) return
        if (readerOf(n)) { for (const arg of (n as ts.CallExpression).arguments) visit(arg, true); return }
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && WITH_DEPS.has(n.expression.text) && n.arguments.length >= 2) {
          const used = new Set<string>()
          const find = (c: ts.Node) => { const r = readerOf(c); if (r) used.add(r); ts.forEachChild(c, find) }
          find(n.arguments[0]!)
          const deps = n.arguments[1]!
          const listed = ts.isArrayLiteralExpression(deps) ? new Set(deps.elements.filter(ts.isIdentifier).map((e) => e.text)) : null
          for (const r of used) if (!listed?.has(r)) missingDeps.push(`${rel}:${line(n)} ${r}`)
        }
        if (ts.isIdentifier(n)) {
          const p = n.parent
          if (ts.isPropertyAccessExpression(p) && p.name === n && ts.isIdentifier(p.expression)) {
            const space = spaces.get(p.expression.text)
            if (space) out.push({ to: graph.resolveExport(space, n.text), scoped, line: line(n) })
            else if (p.expression.text === parser && PARSER.members.has(n.text)) out.push({ to: PARSER.key, scoped, line: line(n) })
          } else if (isReference(n) && n.text !== name) {
            out.push({ to: graph.resolveBinding(file, n.text), scoped, line: line(n) })
          }
          return
        }
        ts.forEachChild(n, (c) => visit(c, scoped))
      }
      nodes.forEach((n) => visit(n, false))
      refs.set(`${file}#${name}`, { rel, refs: out })
    }
  }

  // From the store's own `note` outward: a helper that names a reading unit outside any scope reads too.
  const reading = new Set([`${fileKey('stores/entity-label-store.ts')}#note`, PARSER.key])
  const passesOn = (unit: string) => kindOf(nameOf(unit)) === 'helper' && !held.has(shown(unit))
  for (let grew = true; grew;) {
    grew = false
    for (const [unit, { refs: list }] of refs) {
      if (reading.has(unit) || !passesOn(unit)) continue
      if (list.some((r) => !r.scoped && reading.has(r.to))) { reading.add(unit); grew = true }
    }
  }
  const unscoped: Record<string, number> = {}
  const sites: string[] = []
  for (const [unit, { rel, refs: list }] of refs) {
    if (passesOn(unit)) continue
    const found = list.filter((r) => !r.scoped && reading.has(r.to))
    if (found.length === 0) continue
    unscoped[shown(unit)] = found.length
    for (const r of found) sites.push(`${rel}:${r.line} ${r.to === PARSER.key ? 'marked.parse' : nameOf(r.to)}`)
  }
  reading.delete(PARSER.key)
  return { reads: [...reading].map(shown).sort(), unscoped, sites: sites.sort(), missingDeps: missingDeps.sort() }
}
