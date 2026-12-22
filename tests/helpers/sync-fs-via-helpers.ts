/**
 * The scanner behind the request-path block of tests/core/sync-fs-in-async-loop-ratchet.test.ts:
 * every call, inside a loop or an array callback of an async function, that reaches a sync fs call
 * through helpers in OTHER modules too (tests/helpers/sync-fs-in-async-loops.ts follows helpers of
 * the same file only). 2026-12-22: linkPathsStat (src/web/routes/files.ts) looped over a request's
 * paths calling assertPathAllowed (file-content.ts, a dynamic import), whose sqliteHasOpen
 * (lib/sqlite.ts) took fileIdOf's fs.statSync once or twice per path; no scan saw it, the call
 * being two modules away from the loop.
 *
 * A helper is a named sync function (a declaration, or a const holding an arrow or a function
 * expression) of a module under the repo, found by its name in its own file or through a relative
 * import: a static named import, a namespace import (`ns.f()`), a re-export (`export { f } from`,
 * `export * from`), and a dynamic import's destructured binding (`const { f } = await import(...)`,
 * `(await import(...)).f()`). It reaches a sync fs call when its own body makes one (as
 * syncFsCalls sees it: fs by its import, or under the name fs) or calls a helper that does, to any
 * depth; an array callback inside it (`xs.map((x) => fs.statSync(x))`) counts as its body, any
 * other nested function does not (it may never run). An async helper is judged on its own loops,
 * as in the same-file scan.
 *
 * What it cannot see, each a way a reach stays hidden: a method (`obj.f()`, `this.f()`, a class's),
 * a function handed in as a value (a parameter, a callback given to a helper), a default import,
 * a module reached by a package name, a module object passed around, a sync call in a nested
 * function other than an array callback, an async helper's own sync calls outside its loops, and
 * now and then a reach through helpers that call each other in a cycle (one is cut where the walk
 * met it first).
 * What it over-counts: a helper whose sync call runs only once (a cached answer) or only in one
 * mode (a Demo, a cloud box) is counted as if it ran every turn, and a name declared twice in one
 * file is taken as its first sync declaration.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ARRAY_CALLBACKS = new Set(['forEach', 'map', 'filter', 'flatMap', 'some', 'every', 'reduce', 'find', 'findIndex'])
const isLoop = (n: ts.Node) => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)
const isAsync = (f: ts.Node) => (ts.getCombinedModifierFlags(f as ts.Declaration) & ts.ModifierFlags.Async) !== 0
const isArrayCallback = (n: ts.Node) => {
  const p = n.parent
  return !!p && ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && ARRAY_CALLBACKS.has(p.expression.name.text) && p.arguments.includes(n as ts.Expression)
}

interface Binding { spec: string; name: string }
interface Mod {
  file: string
  fsNames: Set<string>
  syncNames: Set<string>
  /** Named sync functions anywhere in the file. */
  fns: Map<string, ts.FunctionLikeDeclaration>
  /** Named async functions (never a helper here). */
  asyncFns: Set<string>
  /** A local name bound to another module's export: a named import, or a dynamic import's destructuring. */
  imports: Map<string, Binding>
  /** A local name bound to a whole module: `import * as ns`, `const ns = await import(...)`. */
  namespaces: Map<string, string>
  reexports: Map<string, Binding>
  stars: string[]
  sf: ts.SourceFile
}

/** The repo-relative .ts file a relative specifier names, or null (a package, or no such file). */
function resolveSpec(has: (file: string) => boolean, from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))
  const stem = base.replace(/\.(?:js|ts|mjs|cjs)$/, '')
  for (const c of [`${stem}.ts`, `${stem}.tsx`, `${stem}/index.ts`]) if (has(c)) return c
  return null
}

/** `import('<spec>')` or `await import('<spec>')`, possibly parenthesized: its spec. */
function dynamicImportSpec(e: ts.Expression | undefined): string | null {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e))) e = e.expression
  if (!e || !ts.isCallExpression(e) || e.expression.kind !== ts.SyntaxKind.ImportKeyword) return null
  const a = e.arguments[0]
  return a && ts.isStringLiteral(a) ? a.text : null
}

export class SyncFsReach {
  private mods = new Map<string, Mod | null>()
  private memo = new Map<string, string[] | null>()
  private busy = new Set<string>()

  /**
   * `stops`: helpers (`<file>#<name>`) taken as reaching no sync fs call, each one whose sync call
   * runs once per process and is kept (the caller's list says why). `read`: a file's text (tests).
   */
  constructor(
    private readonly root: string,
    private readonly stops: ReadonlySet<string> = new Set(),
    private readonly read: (file: string) => string = (f) => fs.readFileSync(path.join(root, f), 'utf8'),
  ) {}

  private readonly texts = new Map<string, string | null>()
  private text(file: string): string | null {
    if (!this.texts.has(file)) {
      let t: string | null
      try { t = this.read(file) } catch { t = null }
      this.texts.set(file, t)
    }
    return this.texts.get(file)!
  }
  private readonly has = (file: string): boolean => this.text(file) !== null

  private mod(file: string): Mod | null {
    if (this.mods.has(file)) return this.mods.get(file)!
    const text = this.text(file)
    if (text === null) { this.mods.set(file, null); return null }
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
    const m: Mod = { file, fsNames: new Set(), syncNames: new Set(), fns: new Map(), asyncFns: new Set(), imports: new Map(), namespaces: new Map(), reexports: new Map(), stars: [], sf }
    const spec = (s: string) => resolveSpec(this.has, file, s)
    for (const st of sf.statements) {
      if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier) && st.importClause && !st.importClause.isTypeOnly) {
        const c = st.importClause
        if (/^(node:)?fs$/.test(st.moduleSpecifier.text)) {
          if (c.name) m.fsNames.add(c.name.text)
          if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) m.fsNames.add(c.namedBindings.name.text)
          if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
            for (const el of c.namedBindings.elements) if (/Sync$/.test((el.propertyName ?? el.name).text)) m.syncNames.add(el.name.text)
          }
          continue
        }
        const target = spec(st.moduleSpecifier.text)
        if (!target) continue
        if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) m.namespaces.set(c.namedBindings.name.text, target)
        if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
          for (const el of c.namedBindings.elements) if (!el.isTypeOnly) m.imports.set(el.name.text, { spec: target, name: (el.propertyName ?? el.name).text })
        }
      }
      if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && !st.isTypeOnly) {
        const target = spec(st.moduleSpecifier.text)
        if (!target) continue
        if (!st.exportClause) m.stars.push(target)
        else if (ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) m.reexports.set(el.name.text, { spec: target, name: (el.propertyName ?? el.name).text })
        }
      }
    }
    const fnName = (f: ts.FunctionLikeDeclaration): string | null =>
      f.name && ts.isIdentifier(f.name) ? f.name.text : ts.isVariableDeclaration(f.parent) && ts.isIdentifier(f.parent.name) ? f.parent.name.text : null
    const visit = (n: ts.Node) => {
      if (ts.isFunctionLike(n) && (n as ts.FunctionLikeDeclaration).body && (ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n))) {
        const nm = fnName(n as ts.FunctionLikeDeclaration)
        if (nm) {
          if (isAsync(n)) m.asyncFns.add(nm)
          else if (!m.fns.has(nm)) m.fns.set(nm, n as ts.FunctionLikeDeclaration)
        }
      }
      // `const { a, b: c } = await import('./x.js')` and `const ns = await import('./x.js')`.
      if (ts.isVariableDeclaration(n)) {
        const s = dynamicImportSpec(n.initializer)
        const target = s ? spec(s) : null
        if (target && ts.isObjectBindingPattern(n.name)) {
          for (const el of n.name.elements) {
            if (!ts.isIdentifier(el.name)) continue
            const prop = el.propertyName && ts.isIdentifier(el.propertyName) ? el.propertyName.text : el.name.text
            m.imports.set(el.name.text, { spec: target, name: prop })
          }
        } else if (target && ts.isIdentifier(n.name)) m.namespaces.set(n.name.text, target)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
    this.mods.set(file, m)
    return m
  }

  /** The module and name of the function an export of `file` is, following re-exports. */
  private exportOf(file: string, name: string, seen = new Set<string>()): { file: string; name: string } | null {
    const key = `${file}#${name}`
    if (seen.has(key)) return null
    seen.add(key)
    const m = this.mod(file)
    if (!m) return null
    if (m.fns.has(name) || m.asyncFns.has(name)) return { file, name }
    const imp = m.imports.get(name) // `import { f } from './x.js'; export { f }`
    if (imp) return this.exportOf(imp.spec, imp.name, seen)
    const re = m.reexports.get(name)
    if (re) return this.exportOf(re.spec, re.name, seen)
    for (const s of m.stars) {
      const hit = this.exportOf(s, name, seen)
      if (hit) return hit
    }
    return null
  }

  /** The function a callee expression of `m` names, or null when it is none this scan follows. */
  private target(m: Mod, e: ts.Expression): { file: string; name: string } | null {
    if (ts.isIdentifier(e)) {
      if (m.fns.has(e.text) || m.asyncFns.has(e.text)) return { file: m.file, name: e.text }
      const imp = m.imports.get(e.text)
      return imp ? this.exportOf(imp.spec, imp.name) : null
    }
    if (ts.isPropertyAccessExpression(e)) {
      const o = e.expression
      if (ts.isIdentifier(o) && m.namespaces.has(o.text)) return this.exportOf(m.namespaces.get(o.text)!, e.name.text)
      const s = dynamicImportSpec(o)
      const t = s ? resolveSpec(this.has, m.file, s) : null
      if (t) return this.exportOf(t, e.name.text)
    }
    return null
  }

  private isSyncFs(m: Mod, n: ts.CallExpression): boolean {
    const e = n.expression
    if (ts.isIdentifier(e)) return m.syncNames.has(e.text)
    if (!ts.isPropertyAccessExpression(e) || !/Sync$/.test(e.name.text)) return false
    const o = e.expression
    return ts.isIdentifier(o) ? m.fsNames.has(o.text) || o.text === 'fs' : ts.isPropertyAccessExpression(o) && o.name.text === 'fs'
  }

  /** The chain from a call (or a helper handed by name to an array callback) to a sync fs call, or null. */
  private callChain(m: Mod, callee: ts.Expression, call?: ts.CallExpression): string[] | null {
    if (call && this.isSyncFs(m, call)) return [callee.getText()]
    if (!call && ts.isIdentifier(callee) && m.syncNames.has(callee.text)) return [callee.text]
    const t = this.target(m, callee)
    if (!t) return null
    const rest = this.reaches(t.file, t.name)
    return rest ? [callee.getText(), ...rest] : null
  }

  /** Whether the sync function `name` of `file` reaches a sync fs call: the chain of callees below it, or null. */
  reaches(file: string, name: string): string[] | null {
    const key = `${file}#${name}`
    if (this.memo.has(key)) return this.memo.get(key)!
    if (this.busy.has(key) || this.stops.has(key)) return null
    const m = this.mod(file)
    const f = m?.fns.get(name)
    if (!m || !f) { this.memo.set(key, null); return null }
    this.busy.add(key)
    let found: string[] | null = null
    const walk = (n: ts.Node): void => {
      if (found) return
      if (n !== f && ts.isFunctionLike(n) && !isArrayCallback(n)) return
      if (ts.isCallExpression(n)) {
        found = this.callChain(m, n.expression, n)
        if (!found && ts.isPropertyAccessExpression(n.expression) && ARRAY_CALLBACKS.has(n.expression.name.text)) {
          for (const a of n.arguments) if (!found && ts.isIdentifier(a)) found = this.callChain(m, a)
        }
        if (found) return
      }
      ts.forEachChild(n, walk)
    }
    walk(f)
    this.busy.delete(key)
    this.memo.set(key, found)
    return found
  }

  /** `<line>:<callee> > ... > <sync fs call>` of every call in a loop or array callback of an async function of `file`. */
  inAsyncLoops(file: string): string[] {
    const m = this.mod(file)
    if (!m) return []
    const hits: string[] = []
    const at = (x: ts.Node, chain: string[]) => hits.push(`${m.sf.getLineAndCharacterOfPosition(x.getStart()).line + 1}:${chain.join(' > ')}`)
    const walk = (n: ts.Node, inAsync: boolean, inLoop: boolean): void => {
      if (ts.isFunctionLike(n) && (n as ts.FunctionLikeDeclaration).body) {
        const callback = isArrayCallback(n)
        // An array callback of an async function runs in its loop; any other nested function starts fresh.
        const a = isAsync(n) || (callback && inAsync)
        ts.forEachChild(n, (c) => walk(c, a, callback ? inAsync || inLoop : false))
        return
      }
      if (isLoop(n)) {
        // What a loop's head evaluates once is no per-item cost.
        const once = ts.isForOfStatement(n) || ts.isForInStatement(n) ? n.expression : ts.isForStatement(n) ? n.initializer : undefined
        ts.forEachChild(n, (c) => walk(c, inAsync, c === once ? inLoop : true))
        return
      }
      if (inAsync && inLoop && ts.isCallExpression(n)) {
        const chain = this.callChain(m, n.expression, n)
        if (chain) at(n, chain)
      }
      // A helper handed to an array callback by name (`paths.map(real)`) runs once per item too.
      if (inAsync && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ARRAY_CALLBACKS.has(n.expression.name.text)) {
        for (const arg of n.arguments) {
          if (!ts.isIdentifier(arg)) continue
          const chain = this.callChain(m, arg)
          if (chain) at(arg, [`${n.expression.name.text}(${arg.text})`, ...chain.slice(1)])
        }
      }
      ts.forEachChild(n, (c) => walk(c, inAsync, inLoop))
    }
    walk(m.sf, false, false)
    return hits
  }
}
