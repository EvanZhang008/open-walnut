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
 * reads too, where it is run: utils/markdown.ts gave it renderers that read the store. It is run
 * by `marked.parse(...)`, `marked.parseInline(...)`, `marked(...)`, and by `parse` or `parseInline`
 * imported by name from the package. A helper that reads passes the read on to who names it. A
 * component, a hook or a file's own code cannot pass it on: there the read is either inside
 * `labels.read(...)`, or the unit is reported, with what it reads. A helper the caller holds
 * (`held`) is reported the same way and passes nothing on; the units that name it are reported
 * with it, once for each time (`heldBy`), since one of those may be a render.
 *
 * A reader is another object after a name it read changed, so what keeps a value made through it
 * has to know: a hook that is handed a list (useMemo, useEffect, any other, `React.useMemo` too)
 * lists each reader named in a function written in what it is handed (the function itself, or one
 * wrapped: `debounce(() => ...)`, `(() => ...) as F`), and useState and useRef, which keep what
 * they were first given, are handed none (`missingDeps`). A hook with no list is taken to run its
 * function each time.
 *
 * WHAT IT DOES NOT SEE. Each of these is a read outside every scope, or a value kept past its
 * reader, that stays unreported; none is written in web/src today (review of the label readers,
 * rounds 2 and 3):
 *  - a read reached through a member of what a hook returns, or through a function or an object
 *    that came by a prop (a member of an object declared at a file's top level is seen: the
 *    object is a unit);
 *  - a namespace import used any other way than `names.titleOf`: destructured
 *    (`const { titleOf } = names`), indexed (`names['titleOf']`), handed on; `export * as names`;
 *    a dynamic `import('...')`; `require('...').titleOf(id)`; the parser reached through a
 *    namespace import of its package;
 *  - the parser under a second local name (`const md = marked`), destructured
 *    (`const { parse } = marked`), or run as `marked.parser(tokens)` or `Parser.parse(tokens)`;
 *  - a function of the store that reads one of its tables and does not call `note` (today
 *    isTaskTokenMissing, whose one caller stands beside a noted read, and peekTaskLabel, whose
 *    one caller is told by a subscription of its own);
 *  - a hook that reaches its reader through a function of its component: `const make = () =>
 *    labels.read(() => titleOf(id))`, then `useMemo(make, [id])` or `useMemo(() => make(), [id])`
 *    (the hook's own text names no reader);
 *  - a held helper reached through a helper that is on its list: a render that calls a helper
 *    which calls it (`heldBy` lists who names the held helper itself, no further);
 *  - a function or an element made inside a scope and run after it has closed
 *    (`labels.read(() => (id) => titleOf(id))`, a row renderer handed to a list);
 *  - a parameter whose type is spelled LabelReader and is no reader, and a name declared again
 *    inside a function: both go by the name as written (the second reports too much or too little);
 *  - a component named in capitals only (`FAQ`): it is taken for a helper, so its read goes to
 *    whoever names it, and to nobody when it is mounted through lazy();
 *  - which of two reads of one name a unit makes: a unit is held by the names it reads and how
 *    often, not by their lines;
 *  - a hook that is handed no list and does not run its function each time.
 */
import path from 'node:path'
import ts from 'typescript'
import { ModuleGraph, isReference, readSources } from '../agent-guard-ast'

export const WEB_SRC = path.resolve(import.meta.dirname, '../../../web/src')
const MODULE = '<module>'
/** Hooks that take a list of what their function reads: a second argument that is no list is still theirs. */
const WITH_DEPS = new Set(['useMemo', 'useCallback', 'useEffect', 'useLayoutEffect'])
/** Hooks that keep what they were first given. */
const KEEPS_FIRST = new Set(['useState', 'useRef'])
/** The shared parser of the `marked` package, the calls of it that run its renderers, and the name they go by here. */
const PARSER = { spec: 'marked', name: 'marked', members: new Set(['parse', 'parseInline']), key: 'marked#marked.parse', shown: 'marked.parse' }

export type UnitKind = 'component' | 'hook' | 'helper' | 'module'

/** A unit a name written in another unit stands for (a graph key), with whether a reader's scope stands around the name. */
interface Ref { to: string; scoped: boolean; line: number }

export interface LabelReadScan {
  /** `file: unit` of every unit that reads the store and passes the read on to who names it. */
  reads: string[]
  /** `file: unit` to what it reads outside any reader's scope, each read by its name, sorted: components, hooks, a file's own code, and the helpers held. */
  unscoped: Record<string, string[]>
  /** `file:line` of each of those reads, with what is read. */
  sites: string[]
  /** `file: unit` of each held helper to the units that name it, a unit once for each time it names it, sorted. */
  heldBy: Record<string, string[]>
  /** `file:line name`: a hook keeps a value made through the reader `name` and does not know when it is another (its list leaves `name` out, or it has none). */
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

/** The hook a call is of, by the name it is called by (`useMemo`, `React.useMemo`), else null. */
function hookOf(call: ts.CallExpression): string | null {
  const callee = ts.isIdentifier(call.expression) ? call.expression.text : ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : ''
  return /^use[A-Z0-9]/.test(callee) ? callee : null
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
    // What the graph does not follow: a namespace import (`names.titleOf`), and the parser's own names here.
    const spaces = new Map<string, string>()
    let parser: string | null = null
    const parserRuns = new Set<string>()
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.importClause || st.importClause.isTypeOnly) continue
      const named = st.importClause.namedBindings
      const from = graph.resolveSpec(abs, st.moduleSpecifier.text)
      if (named && ts.isNamespaceImport(named) && from) spaces.set(named.name.text, from)
      if (named && ts.isNamedImports(named) && st.moduleSpecifier.text === PARSER.spec) {
        for (const e of named.elements) {
          const theirs = (e.propertyName ?? e.name).text
          if (theirs === PARSER.name) parser = e.name.text
          else if (PARSER.members.has(theirs)) parserRuns.add(e.name.text)
        }
      }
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
      /** A hook that keeps a value: the readers named in what it is handed, against the list it is handed. */
      const keeps = (call: ts.CallExpression, hook: string) => {
        const first = KEEPS_FIRST.has(hook)
        const named = new Set<string>()
        const find = (c: ts.Node) => { if (ts.isIdentifier(c) && readers.has(c.text) && isReference(c)) named.add(c.text); ts.forEachChild(c, find) }
        // Each function written in what it is handed, however it is wrapped: debounce(() => ...), (() => ...) as F.
        const fns = (c: ts.Node) => { if (ts.isArrowFunction(c) || ts.isFunctionExpression(c)) find(c); else ts.forEachChild(c, fns) }
        for (const arg of call.arguments) { if (first) find(arg); else fns(arg) }
        const lists = call.arguments.filter(ts.isArrayLiteralExpression)
        if (first) for (const r of named) missingDeps.push(`${rel}:${line(call)} ${r} (${hook} keeps what it was first given)`)
        else if (lists.length > 0 || (WITH_DEPS.has(hook) && call.arguments.length >= 2)) {
          const listed = new Set(lists.flatMap((l) => l.elements.filter(ts.isIdentifier).map((e) => e.text)))
          for (const r of named) if (!listed.has(r)) missingDeps.push(`${rel}:${line(call)} ${r}`)
        }
      }

      const out: Ref[] = []
      const visit = (n: ts.Node, scoped: boolean) => {
        if (ts.isTypeNode(n)) return
        if (readerOf(n)) { for (const arg of (n as ts.CallExpression).arguments) visit(arg, true); return }
        if (ts.isCallExpression(n) && readers.size > 0) { const hook = hookOf(n); if (hook) keeps(n, hook) }
        if (ts.isIdentifier(n)) {
          const p = n.parent
          if (ts.isPropertyAccessExpression(p) && p.name === n && ts.isIdentifier(p.expression)) {
            const space = spaces.get(p.expression.text)
            if (space) out.push({ to: graph.resolveExport(space, n.text), scoped, line: line(n) })
            else if (p.expression.text === parser && PARSER.members.has(n.text)) out.push({ to: PARSER.key, scoped, line: line(n) })
          } else if (isReference(n) && n.text !== name) {
            // The parser called by its own name, or one of its two runs imported by name.
            const run = (n.text === parser && ts.isCallExpression(p) && p.expression === n) || parserRuns.has(n.text)
            out.push({ to: run ? PARSER.key : graph.resolveBinding(file, n.text), scoped, line: line(n) })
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
  const heldUnits = new Set(held.size > 0 ? [...refs.keys()].filter((unit) => held.has(shown(unit))) : [])
  const isHeld = (unit: string) => heldUnits.has(unit)
  const passesOn = (unit: string) => kindOf(nameOf(unit)) === 'helper' && !isHeld(unit)
  for (let grew = true; grew;) {
    grew = false
    for (const [unit, { refs: list }] of refs) {
      if (reading.has(unit) || !passesOn(unit)) continue
      if (list.some((r) => !r.scoped && reading.has(r.to))) { reading.add(unit); grew = true }
    }
  }
  const readName = (r: Ref) => (r.to === PARSER.key ? PARSER.shown : nameOf(r.to))
  const unscoped: Record<string, string[]> = {}
  const sites: string[] = []
  const heldBy: Record<string, string[]> = {}
  for (const [unit, { rel, refs: list }] of refs) {
    if (isHeld(unit)) heldBy[shown(unit)] ??= []
    // Who names a held helper, inside a scope or not, once for each time it names it: the helper
    // passes nothing on, so each naming is read here, and one more in a unit already listed shows.
    for (const r of list) if (isHeld(r.to)) (heldBy[shown(r.to)] ??= []).push(shown(unit))
    if (passesOn(unit)) continue
    const found = list.filter((r) => !r.scoped && reading.has(r.to))
    if (found.length === 0) continue
    unscoped[shown(unit)] = found.map(readName).sort()
    for (const r of found) sites.push(`${rel}:${r.line} ${readName(r)}`)
  }
  for (const users of Object.values(heldBy)) users.sort()
  reading.delete(PARSER.key)
  return { reads: [...reading].map(shown).sort(), unscoped, sites: sites.sort(), heldBy, missingDeps: missingDeps.sort() }
}
