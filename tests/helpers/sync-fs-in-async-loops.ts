/**
 * The scanner behind tests/core/sync-fs-in-async-loop-ratchet.test.ts: every sync fs call (direct,
 * or through a same-file helper whose own body makes one) inside a loop or an array callback of an
 * async function.
 */
import ts from 'typescript'

const ARRAY_CALLBACKS = new Set(['forEach', 'map', 'filter', 'flatMap', 'some', 'every', 'reduce', 'find', 'findIndex'])
const isLoop = (n: ts.Node) => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n)
const isAsync = (f: ts.Node) => (ts.getCombinedModifierFlags(f as ts.Declaration) & ts.ModifierFlags.Async) !== 0

/** node:fs, and removeTreeSync (src/utils/remove-tree.ts), which is an rmSync by another name. */
const NODE_FS = /^(?:node:)?fs$|\/remove-tree\.js$/

/** The `<line>:<callee>` of every hit in one file's text. */
export function syncFsInAsyncLoops(text: string, name = 'x.ts'): string[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  // What names node:fs here: its default / namespace bindings, and named `<x>Sync` imports.
  const fsNames = new Set<string>()
  const syncNames = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
    if (!NODE_FS.test(st.moduleSpecifier.text) || !st.importClause) continue
    const c = st.importClause
    if (c.name) fsNames.add(c.name.text)
    if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) fsNames.add(c.namedBindings.name.text)
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
      for (const el of c.namedBindings.elements) if (/Sync$/.test((el.propertyName ?? el.name).text)) syncNames.add(el.name.text)
    }
  }
  const isSyncFs = (n: ts.Node): boolean => {
    if (!ts.isCallExpression(n)) return false
    const e = n.expression
    if (ts.isIdentifier(e)) return syncNames.has(e.text)
    return ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && fsNames.has(e.expression.text) && /Sync$/.test(e.name.text)
  }
  const fnName = (f: ts.FunctionLikeDeclaration): string | null =>
    f.name && ts.isIdentifier(f.name) ? f.name.text : ts.isVariableDeclaration(f.parent) && ts.isIdentifier(f.parent.name) ? f.parent.name.text : null
  // Same-file sync helpers that make a sync fs call: in their own body (not a nested function), or
  // through another such helper (to a fixpoint). An async function is judged on its own loops instead.
  const helpers = new Set<string>()
  const fns: Array<{ name: string; node: ts.Node }> = []
  const collect = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && (n as ts.FunctionLikeDeclaration).body && !isAsync(n)) {
      const nm = fnName(n as ts.FunctionLikeDeclaration)
      if (nm) fns.push({ name: nm, node: n })
    }
    ts.forEachChild(n, collect)
  }
  collect(sf)
  const makesSync = (f: ts.Node): boolean => {
    let hit = false
    const walk = (n: ts.Node) => {
      if (hit || (n !== f && ts.isFunctionLike(n))) return
      if (isSyncFs(n) || (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && helpers.has(n.expression.text))) hit = true
      else ts.forEachChild(n, walk)
    }
    walk(f)
    return hit
  }
  for (let grew = true; grew;) {
    grew = false
    for (const f of fns) if (!helpers.has(f.name) && makesSync(f.node)) { helpers.add(f.name); grew = true }
  }
  const hits: string[] = []
  const walk = (n: ts.Node, inAsync: boolean, inLoop: boolean): void => {
    if (ts.isFunctionLike(n) && (n as ts.FunctionLikeDeclaration).body) {
      const p = n.parent
      const callback = !!p && ts.isCallExpression(p) && ts.isPropertyAccessExpression(p.expression) && ARRAY_CALLBACKS.has(p.expression.name.text)
      // An array callback of an async function runs in its loop; any other nested function starts fresh.
      const a = isAsync(n) || (callback && inAsync)
      ts.forEachChild(n, (c) => walk(c, a, callback ? inAsync || inLoop : false))
      return
    }
    if (isLoop(n)) {
      // What a loop's head evaluates once (`for (const x of fs.readdirSync(d))`, a for's initializer) is no per-item cost.
      const once = ts.isForOfStatement(n) || ts.isForInStatement(n) ? n.expression : ts.isForStatement(n) ? n.initializer : undefined
      ts.forEachChild(n, (c) => walk(c, inAsync, c === once ? inLoop : true))
      return
    }
    const at = (x: ts.Node, what: string) => hits.push(`${sf.getLineAndCharacterOfPosition(x.getStart()).line + 1}:${what}`)
    if (inAsync && inLoop && ts.isCallExpression(n) && (isSyncFs(n) || (ts.isIdentifier(n.expression) && helpers.has(n.expression.text)))) {
      at(n, n.expression.getText())
    }
    // A helper handed to an array callback by name (`paths.map(real)`) runs once per item too.
    if (inAsync && ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && ARRAY_CALLBACKS.has(n.expression.name.text)) {
      for (const arg of n.arguments) if (ts.isIdentifier(arg) && (helpers.has(arg.text) || syncNames.has(arg.text))) at(arg, `${n.expression.name.text}(${arg.text})`)
    }
    ts.forEachChild(n, (c) => walk(c, inAsync, inLoop))
  }
  walk(sf, false, false)
  return hits
}


/**
 * Every sync fs call in one file's text, loop or not: `fs.<x>Sync(` through a default or namespace
 * import of node:fs, or through an fs handed in (a parameter or variable named fs, a property named
 * fs), or a named `<x>Sync` import called. `<line>:<callee>` each. The scanner behind
 * the per-run and per-session class in tests/core/sync-fs-in-async-loop-ratchet.test.ts.
 */
export function syncFsCalls(text: string, name = 'x.ts'): string[] {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true)
  const fsNames = new Set<string>()
  const syncNames = new Set<string>()
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
    if (!NODE_FS.test(st.moduleSpecifier.text) || !st.importClause) continue
    const c = st.importClause
    if (c.name) fsNames.add(c.name.text)
    if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) fsNames.add(c.namedBindings.name.text)
    if (c.namedBindings && ts.isNamedImports(c.namedBindings)) {
      for (const el of c.namedBindings.elements) if (/Sync$/.test((el.propertyName ?? el.name).text)) syncNames.add(el.name.text)
    }
  }
  const hits: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const e = n.expression
      // `fs` handed in rather than imported counts too: a parameter or variable named fs
      // (`fs.openSync`), or a property named fs (`io.fs.writeFileSync`, `deps.fs.statSync`).
      const viaFs = (o: ts.Expression): boolean => ts.isIdentifier(o) ? fsNames.has(o.text) || o.text === 'fs'
        : ts.isPropertyAccessExpression(o) && o.name.text === 'fs'
      const hit = ts.isIdentifier(e) ? syncNames.has(e.text)
        : ts.isPropertyAccessExpression(e) && viaFs(e.expression) && /Sync$/.test(e.name.text)
      if (hit) hits.push(`${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}:${e.getText()}`)
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return hits
}
