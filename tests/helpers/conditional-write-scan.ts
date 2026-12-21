/**
 * The scan of the conditional-write guard (tests/providers/turn-end-status-judged-guard.test.ts): what a
 * conditional write's updates and predicate change or call outside themselves (scanner), and the AST
 * helpers it and the guard share. Its rules and lists are in the guard's header.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import ts from 'typescript'

/** A file by its path from the repository root, or undefined when there is none. */
export type Read = (rel: string) => string | undefined

/** A node's text with its white space taken out. */
export const squash = (n: ts.Node): string => n.getText().replace(/\s+/g, '')

export type Fn = ts.FunctionLikeDeclaration
export const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n) || ts.isArrowFunction(n)
  || ts.isFunctionExpression(n) || ts.isGetAccessor(n) || ts.isConstructorDeclaration(n)

export function fnName(fn: Fn): string | null {
  if (fn.name) return fn.name.getText()
  const p = fn.parent
  if (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) return p.name.getText()
  return null
}

/** The named classes and functions around `n`, outermost first, and the innermost named function. */
export function siteOf(n: ts.Node): { site: string; fn: Fn | null } {
  const names: string[] = []
  let inner: Fn | null = null
  for (let p = n.parent; p; p = p.parent) {
    if (ts.isClassDeclaration(p) && p.name) names.unshift(p.name.text)
    else if (isFn(p)) {
      const name = fnName(p)
      if (name) {
        names.unshift(name)
        inner ??= p
      }
    }
  }
  return { site: names.join(' > '), fn: inner }
}

export function walk(n: ts.Node, visit: (n: ts.Node) => void): void {
  visit(n)
  ts.forEachChild(n, (c) => walk(c, visit))
}

export function calls(root: ts.Node, name: string): ts.CallExpression[] {
  const out: ts.CallExpression[] = []
  walk(root, (n) => {
    if (!ts.isCallExpression(n)) return
    const callee = n.expression
    const called = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
    if (called === name) out.push(n)
  })
  return out
}

/**
 * The function a name means where it is used: a function declared (with a body: not an overload's
 * signature), or a const holding one, in the scopes around `at` (this file only). 'param': a
 * parameter of a function around it (the caller's).
 */
export function resolveFn(at: ts.Node, name: string): Fn | 'param' | null {
  for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
    if (isFn(p) && p.parameters.some((q) => ts.isIdentifier(q.name) && q.name.text === name)) return 'param'
    const statements = ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) ? p.statements : null
    if (!statements) continue
    for (const st of statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body) return st
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.name.text === name && d.initializer && isFn(d.initializer)) return d.initializer
        }
      }
    }
  }
  return null
}

/** Methods that change the object they are called on (a list, a set, a map). */
export const CHANGING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'add', 'set', 'delete', 'clear'])

/** The longest chain of calls the scan reads through; a callee past it is not known, and fails the guard. */
export const MAX_DEPTH = 24

/**
 * One finding: its text; for a change through a parameter of the function that makes it, that
 * parameter's index; for a call the scan cannot read through, where that call is written (`file > site`).
 */
interface Change { text: string; param?: number; at?: string }

/**
 * Where a value comes from, as the function being read sees it: its own (a local made fresh, a literal,
 * the conditional write's row), a parameter of the followed function (its caller's argument), from
 * outside it (a closure, `this`, a module value, an import), or the answer of a call the scan reports.
 */
type Origin = { kind: 'own' } | { kind: 'param'; index: number } | { kind: 'outside' } | { kind: 'answer'; of: string }

/** A call the scan reads, reports, or accepts (a global's function, a method of the function's own value). */
type Callee = { kind: 'follow'; fns: Fn[]; name: string } | { kind: 'report'; text: string; param?: number } | { kind: 'ok' }

/**
 * Names the scan accepts as globals: their functions and methods change nothing outside (a fixed list,
 * not the runtime's globalThis). Object.assign and the Object functions that change an object are
 * read as changes before this list is asked.
 */
export const GLOBALS = new Set([
  'Array', 'ArrayBuffer', 'BigInt', 'Boolean', 'Buffer', 'DataView', 'Date', 'Error', 'Infinity', 'Intl', 'JSON',
  'Map', 'Math', 'NaN', 'Number', 'Object', 'Promise', 'RangeError', 'RegExp', 'Set', 'String', 'Symbol',
  'TextDecoder', 'TextEncoder', 'TypeError', 'URL', 'URLSearchParams', 'WeakMap', 'WeakSet', 'clearTimeout',
  'decodeURIComponent', 'encodeURIComponent', 'isFinite', 'isNaN', 'parseFloat', 'parseInt', 'queueMicrotask',
  'setImmediate', 'setTimeout', 'structuredClone', 'undefined',
])

/** Object functions that change their first argument. */
const OBJECT_CHANGES = new Set(['Object.assign', 'Object.defineProperty', 'Object.defineProperties', 'Object.setPrototypeOf',
  'Object.freeze', 'Object.seal', 'Object.preventExtensions'])

/** Calls whose function arguments are called back (with the elements of the object, for a method). */
const CALLS_BACK = new Set(['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'flatMap',
  'reduce', 'reduceRight', 'sort', 'then', 'catch', 'finally', 'queueMicrotask', 'setTimeout', 'setImmediate', 'nextTick'])

/** A node through `x as T`, `x satisfies T`, `x!`, `(x)` and `await x`. */
const bare = (e: ts.Expression): ts.Expression => {
  let x = e
  while (ts.isAsExpression(x) || ts.isSatisfiesExpression(x) || ts.isNonNullExpression(x) || ts.isParenthesizedExpression(x) || ts.isAwaitExpression(x)) x = x.expression
  return x
}

/**
 * A value whose methods are a global's only: data written out (a string, a number, a boolean, a regex,
 * an array or object of those), or a `new Set/Map(...)` (whatever it holds: no method of a Set or a
 * Map calls what it holds). A module const holding one has no method but a global's; its changing
 * methods are changes all the same.
 */
export const literalValue = (e: ts.Expression | undefined): boolean => {
  if (!e) return false
  const x = bare(e)
  if (ts.isStringLiteral(x) || ts.isNoSubstitutionTemplateLiteral(x) || ts.isNumericLiteral(x) || ts.isRegularExpressionLiteral(x)
    || x.kind === ts.SyntaxKind.TrueKeyword || x.kind === ts.SyntaxKind.FalseKeyword || x.kind === ts.SyntaxKind.NullKeyword) return true
  if (ts.isPrefixUnaryExpression(x)) return literalValue(x.operand)
  if (ts.isArrayLiteralExpression(x)) return x.elements.every((el) => literalValue(el))
  if (ts.isObjectLiteralExpression(x)) return x.properties.every((p) => ts.isPropertyAssignment(p) && !ts.isComputedPropertyName(p.name) && literalValue(p.initializer))
  return ts.isNewExpression(x) && ts.isIdentifier(x.expression) && ['Set', 'Map', 'WeakSet', 'WeakMap'].includes(x.expression.text)
}

/** A const of the module (at the top of its file) holding a literal value (literalValue). */
const moduleLiteral = (b: Binding | null): boolean => b?.kind === 'var' && !b.element && ts.isVariableDeclarationList(b.decl.parent)
  && (b.decl.parent.flags & ts.NodeFlags.Const) !== 0 && ts.isSourceFile(b.decl.parent.parent.parent) && literalValue(b.decl.initializer)

/** Where a name is bound, seen from `at`: the declaration's kind and node, or null (a global, or nowhere). */
type Binding =
  | { kind: 'param'; fn: Fn; index: number; element?: ts.BindingElement }
  | { kind: 'var'; decl: ts.VariableDeclaration; element?: ts.BindingElement }
  | { kind: 'function'; fn: Fn }
  | { kind: 'forOf'; stmt: ts.ForOfStatement | ts.ForInStatement }
  | { kind: 'import'; decl: ts.ImportDeclaration }
  | { kind: 'other'; node: ts.Node }

/** The binding element of `name` in a binding pattern, or the identifier itself. */
function bindsName(name: ts.BindingName, wanted: string): ts.BindingElement | true | null {
  if (ts.isIdentifier(name)) return name.text === wanted ? true : null
  for (const el of name.elements) {
    if (ts.isOmittedExpression(el)) continue
    if (ts.isIdentifier(el.name) && el.name.text === wanted) return el
    const inner = bindsName(el.name, wanted)
    if (inner) return inner === true ? el : inner
  }
  return null
}

export function bindingOf(at: ts.Node, name: string): Binding | null {
  for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
    if (isFn(p)) {
      for (let i = 0; i < p.parameters.length; i++) {
        const hit = bindsName(p.parameters[i]!.name, name)
        if (hit) return { kind: 'param', fn: p, index: i, ...(hit !== true ? { element: hit } : {}) }
      }
      if ((ts.isFunctionExpression(p) || ts.isFunctionDeclaration(p)) && p.name?.text === name) return { kind: 'function', fn: p }
    }
    if ((ts.isForOfStatement(p) || ts.isForInStatement(p)) && ts.isVariableDeclarationList(p.initializer)) {
      for (const d of p.initializer.declarations) if (bindsName(d.name, name)) return { kind: 'forOf', stmt: p }
    }
    if (ts.isForStatement(p) && p.initializer && ts.isVariableDeclarationList(p.initializer)) {
      for (const d of p.initializer.declarations) { const hit = bindsName(d.name, name); if (hit) return { kind: 'var', decl: d, ...(hit !== true ? { element: hit } : {}) } }
    }
    if (ts.isCatchClause(p) && p.variableDeclaration && bindsName(p.variableDeclaration.name, name)) return { kind: 'other', node: p }
    const statements = ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p) ? p.statements : null
    if (!statements) continue
    for (const st of statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body) return { kind: 'function', fn: st }
      if (ts.isClassDeclaration(st) && st.name?.text === name) return { kind: 'other', node: st }
      if (ts.isEnumDeclaration(st) && st.name.text === name) return { kind: 'other', node: st }
      if (ts.isVariableStatement(st)) {
        for (const d of st.declarationList.declarations) {
          const hit = bindsName(d.name, name)
          if (!hit) continue
          if (hit === true && d.initializer && isFn(d.initializer)) return { kind: 'function', fn: d.initializer }
          return { kind: 'var', decl: d, ...(hit !== true ? { element: hit } : {}) }
        }
      }
      if (ts.isImportDeclaration(st) && st.importClause) {
        const c = st.importClause
        const nb = c.namedBindings
        if (c.name?.text === name || (nb && ts.isNamespaceImport(nb) && nb.name.text === name)
          || (nb && ts.isNamedImports(nb) && nb.elements.some((e) => e.name.text === name))) return { kind: 'import', decl: st }
      }
    }
  }
  return null
}

const inside = (n: ts.Node, fn: ts.Node): boolean => n.pos >= fn.pos && n.end <= fn.end

/** A digest of a memo function and the functions of its file it calls by name (MEMO_FUNCTIONS pins it). */
export function memoDigest(fn: Fn): string {
  const seen = new Set<Fn>()
  const texts: string[] = []
  const visit = (f: Fn): void => {
    if (seen.has(f)) return
    seen.add(f)
    texts.push(squash(f))
    walk(f, (n) => {
      if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return
      const b = bindingOf(n, n.expression.text)
      if (b?.kind === 'function') visit(b.fn)
    })
  }
  visit(fn)
  return createHash('sha256').update(texts.join('\n')).digest('hex').slice(0, 16)
}

export interface ScanOptions {
  /** Functions (`file > name`) not read through: their only change outside is a memo of what they answer. */
  memos?: ReadonlyMap<string, unknown>
  /** Values a call answers that are a module of src/: `squash(call)` to the module's file (a port's loader). */
  ports?: ReadonlyMap<string, string>
  /**
   * Callbacks a caller passes that the scan cannot find at a same-file call: `file > function > parameter`
   * to the functions it is passed (the guard's CALLBACKS).
   */
  callbacks?: ReadonlyMap<string, (scan: Scanner) => Fn[]>
}

export type Scanner = ReturnType<typeof scanner>

/**
 * What the functions of the files `read` gives change or call that reaches outside them (writesOutside).
 *
 * A function reached by a call is read through: one of the same file (by name, a hoisted declaration
 * included), a method of the same class (`this.m()`), one imported from a file of src/ (a named import,
 * a namespace or a namespace-style dynamic import, a destructured dynamic import, a re-export, a const
 * alias, a module a port answers: ScanOptions.ports), and a callback a caller passes for a parameter of
 * a function around (each same-file call's argument, or ScanOptions.callbacks), to any depth up to
 * MAX_DEPTH. A function passed by name as an argument is read as if called there.
 *
 * Every name is traced to where its value comes from (Origin): an alias, a destructured name, a loop
 * variable or a callback's parameter takes its source's origin, and an object or array literal the
 * origins of what it holds. A change through a name from outside is reported; one through a parameter of
 * a followed function is its caller's change of what it passed there (nothing when that is the
 * caller's own value or a fresh one).
 *
 * A call it cannot place is reported as `call: <callee>`, never taken as changing nothing: a parameter
 * or a member of one with no caller to read, a member of `this` past its methods, a closure's or a
 * module's value, a package or node built-in import, a method of a value a call answered that is not
 * the function's own (a function read through answers what it returns), an element-access callee, a
 * callee that is itself a call, a name bound nowhere that GLOBALS does not list. Accepted without a
 * report: a name in GLOBALS and its members, a method of the function's own value or of an array
 * written out, a method of a module const holding data or a Set or Map (literalValue; its changing
 * methods are changes all the same), a dynamic import of a module of src/.
 * Left out (N5): a change through a parameter the call leaves out, whose default value is from outside.
 * A call chain longer than MAX_DEPTH is `not known`. Calls that loop back are read once each: a cycle
 * whose functions change nothing is read-only, one that changes anything is `not known`.
 */
export function scanner(read: Read, opts: ScanOptions = {}) {
  const memos = opts.memos ?? new Map()
  const ports = opts.ports ?? new Map<string, string>()
  const callbacks = opts.callbacks ?? new Map()
  const memosMet = new Set<string>()
  const callbacksMet = new Set<string>()
  /** Names read through a port (`<port's call> > <name>`). */
  const portNames = new Set<string>()
  const sources = new Map<string, ts.SourceFile | null>()
  const parseRel = (rel: string): ts.SourceFile | null => {
    if (!sources.has(rel)) {
      const text = read(rel)
      sources.set(rel, text === undefined ? null : ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true))
    }
    return sources.get(rel)!
  }
  const hasExport = (n: ts.Node): boolean => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0

  /** The file of src/ a relative import of `from` names; null for a package or a node built-in. */
  function fileOfImport(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null
    const base = path.posix.join(path.posix.dirname(from), spec).replace(/\.js$/, '')
    for (const rel of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (parseRel(rel)) return rel
    return null
  }

  /** The module and the name an import declaration binds `name` to. */
  function importedAs(decl: ts.ImportDeclaration, name: string): { spec: string; exported: string } | null {
    if (!ts.isStringLiteral(decl.moduleSpecifier) || !decl.importClause) return null
    const spec = decl.moduleSpecifier.text
    const c = decl.importClause
    if (c.name?.text === name) return { spec, exported: 'default' }
    const nb = c.namedBindings
    if (nb && ts.isNamespaceImport(nb) && nb.name.text === name) return { spec, exported: '*' }
    if (nb && ts.isNamedImports(nb)) for (const e of nb.elements) if (e.name.text === name) return { spec, exported: (e.propertyName ?? e.name).text }
    return null
  }

  /** The file of src/ a value is the module of: `await import('<literal>')`, or a port's loader (ports). */
  function moduleOf(e: ts.Expression, from: string): string | null {
    const x = bare(e)
    if (!ts.isCallExpression(x)) return null
    if (x.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const spec = x.arguments[0]
      return spec && ts.isStringLiteral(spec) ? fileOfImport(from, spec.text) : null
    }
    return ports.get(squash(x)) ?? null
  }

  /** The function `rel` exports as `name`: declared, a const holding one or naming one, or re-exported. */
  function exportedFn(rel: string, name: string, depth = 0): Fn | null {
    const sf = parseRel(rel)
    if (!sf || depth > MAX_DEPTH) return null
    const local = (at: ts.Node, localName: string): Fn | null => {
      const b = bindingOf(at, localName)
      if (b?.kind === 'function') return b.fn
      if (b?.kind === 'import') {
        const imp = importedAs(b.decl, localName)
        const to = imp && fileOfImport(rel, imp.spec)
        return to ? exportedFn(to, imp!.exported, depth + 1) : null
      }
      return null
    }
    for (const st of sf.statements) {
      if (ts.isFunctionDeclaration(st) && st.name?.text === name && st.body && hasExport(st)) return st
      if (ts.isVariableStatement(st) && hasExport(st)) {
        for (const d of st.declarationList.declarations) {
          if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) continue
          if (isFn(d.initializer)) return d.initializer
          if (ts.isIdentifier(d.initializer)) return local(d.initializer, d.initializer.text)
        }
      }
      if (!ts.isExportDeclaration(st)) continue
      if (!st.exportClause) {
        if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
          const to = fileOfImport(rel, st.moduleSpecifier.text)
          const fn = to ? exportedFn(to, name, depth + 1) : null
          if (fn) return fn
        }
        continue
      }
      if (!ts.isNamedExports(st.exportClause)) continue
      for (const e of st.exportClause.elements) {
        if (e.name.text !== name) continue
        const inner = (e.propertyName ?? e.name).text
        if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
          const to = fileOfImport(rel, st.moduleSpecifier.text)
          return to ? exportedFn(to, inner, depth + 1) : null
        }
        return local(st, inner)
      }
    }
    return null
  }

  /** The method `name` of the class around `at` (or a property of it holding a function). */
  function classMethod(at: ts.Node, name: string): Fn | null {
    for (let p: ts.Node | undefined = at.parent; p; p = p.parent) {
      if (!ts.isClassDeclaration(p) && !ts.isClassExpression(p)) continue
      for (const m of p.members) {
        if ((ts.isMethodDeclaration(m) || ts.isGetAccessor(m)) && m.name.getText() === name && m.body) return m
        if (ts.isPropertyDeclaration(m) && m.name.getText() === name && m.initializer && isFn(m.initializer)) return m.initializer
      }
      return null
    }
    return null
  }

  const siteKey = (n: ts.Node): string => `${n.getSourceFile().fileName} > ${siteOf(n).site}`

  /** An object literal's property `name` as written (its value, or the shorthand's name). */
  function propertyOf(o: ts.ObjectLiteralExpression, name: string): ts.Expression | 'missing' | 'unknown' {
    let found: ts.Expression | 'missing' | 'unknown' = 'missing'
    for (const p of o.properties) {
      if (ts.isSpreadAssignment(p)) found = 'unknown'
      else if (ts.isShorthandPropertyAssignment(p) && p.name.text === name) found = p.name
      else if (ts.isPropertyAssignment(p) && p.name.getText() === name) found = p.initializer
      else if (ts.isMethodDeclaration(p) && p.name.getText() === name) return 'unknown'
    }
    return found
  }

  /**
   * The functions a caller passes for parameter `index` of `owner` (its `member` when the parameter is an
   * options object): each same-file call's argument, or ScanOptions.callbacks. Null: not known (an
   * exported function, a method, no call to read, or an argument the scan cannot place).
   */
  function passedFor(owner: Fn, index: number, paramName: string, member: string | null): Fn[] | null {
    const sf = owner.getSourceFile()
    const name = fnName(owner)
    const key = `${sf.fileName} > ${name ?? '(a function)'} > ${paramName}${member ? `.${member}` : ''}`
    const listed = callbacks.get(key)
    if (listed) { callbacksMet.add(key); return listed(api) }
    const exported = (ts.isFunctionDeclaration(owner) && hasExport(owner)) || (ts.isVariableDeclaration(owner.parent) && ts.isVariableStatement(owner.parent.parent.parent) && hasExport(owner.parent.parent.parent))
    if (!name || exported || ts.isMethodDeclaration(owner) || ts.isPropertyAssignment(owner.parent)) return null
    const means = (id: ts.Identifier): boolean => { const b = bindingOf(id, name); return b?.kind === 'function' && b.fn === owner }
    const sites: ts.CallExpression[] = []
    let elsewhere = false
    walk(sf, (n) => {
      if (!ts.isIdentifier(n) || n.text !== name || n === owner.name || (ts.isVariableDeclaration(n.parent) && n.parent.name === n)) return
      if (ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) return
      if (!means(n)) return
      if (ts.isCallExpression(n.parent) && n.parent.expression === n) sites.push(n.parent)
      else elsewhere = true // passed on as a value: its callers are not all here
    })
    if (sites.length === 0 || elsewhere) return null
    const out: Fn[] = []
    for (const c of sites) {
      const arg = c.arguments[index]
      // Nothing passed there: nothing to call (the option is called only when given).
      if (!arg) continue
      let value: ts.Expression | 'missing' | 'unknown' = bare(arg)
      if (member) value = ts.isObjectLiteralExpression(value) ? propertyOf(value, member) : 'unknown'
      if (value === 'missing') continue
      if (value === 'unknown') return null
      const fns = functionsOf(value)
      if (!fns) return null
      out.push(...fns)
    }
    return out
  }

  /** The functions an object written out holds as `name` (a method, or a property naming one); null: not placed. */
  function memberFns(o: ts.ObjectLiteralExpression, name: string): Fn[] | null {
    let found: Fn[] | null = null
    for (const p of o.properties) {
      if (ts.isSpreadAssignment(p)) found = null
      else if (p.name?.getText() !== name) continue
      else if (ts.isMethodDeclaration(p) || ts.isGetAccessor(p)) found = p.body ? [p] : null
      else if (ts.isPropertyAssignment(p)) found = functionsOf(p.initializer)
      else if (ts.isShorthandPropertyAssignment(p)) found = functionsOf(p.name)
      else found = null
    }
    return found
  }

  /** The functions a value written as a callee or an argument is: null when the scan cannot place it. */
  function functionsOf(e: ts.Expression): Fn[] | null {
    const x = bare(e)
    if (isFn(x)) return [x]
    const r = calleeOf(x, x)
    return r.kind === 'follow' ? r.fns : null
  }

  const calleeMemo = new Map<ts.Node, Callee>()
  /** What a callee expression is, read where it is called (`call`). */
  function calleeOf(callee: ts.Expression, call: ts.Node, depth = 0): Callee {
    const memoed = calleeMemo.get(callee)
    if (memoed) return memoed
    // Met again while it is read (parameters passed on to each other in a loop): not placed.
    calleeMemo.set(callee, { kind: 'report', text: squash(callee) })
    const r = calleeUncached(bare(callee), call, depth)
    calleeMemo.set(callee, r)
    return r
  }

  function calleeUncached(callee: ts.Expression, call: ts.Node, depth: number): Callee {
    const sf = callee.getSourceFile()
    const text = squash(callee)
    if (depth > MAX_DEPTH) return { kind: 'report', text }
    if (ts.isIdentifier(callee)) {
      const name = callee.text
      const b = bindingOf(callee, name)
      if (!b) return GLOBALS.has(name) ? { kind: 'ok' } : { kind: 'report', text }
      if (b.kind === 'function') return { kind: 'follow', fns: [b.fn], name }
      if (b.kind === 'import') {
        const imp = importedAs(b.decl, name)
        const to = imp && fileOfImport(sf.fileName, imp.spec)
        const fn = to && imp!.exported !== '*' ? exportedFn(to, imp!.exported) : null
        return fn ? { kind: 'follow', fns: [fn], name } : { kind: 'report', text }
      }
      if (b.kind === 'param') {
        if (b.element) return { kind: 'report', text }
        const fns = passedFor(b.fn, b.index, name, null)
        return fns ? { kind: 'follow', fns, name } : { kind: 'report', text }
      }
      if (b.kind === 'var') {
        const init = b.decl.initializer
        if (!init) return { kind: 'report', text }
        // A destructured name: the member of what it was taken from.
        if (b.element) {
          const key = b.element.propertyName ?? b.element.name
          if (!ts.isIdentifier(key) || b.element.parent !== b.decl.name) return { kind: 'report', text }
          const mod = moduleOf(init, sf.fileName)
          if (mod && ports.has(squash(bare(init)))) portNames.add(`${squash(bare(init))} > ${key.text}`)
          if (mod) { const fn = exportedFn(mod, key.text); return fn ? { kind: 'follow', fns: [fn], name } : { kind: 'report', text } }
          return memberOf(bare(init), key.text, call, depth + 1, text)
        }
        const x = bare(init)
        if (ts.isIdentifier(x) || ts.isPropertyAccessExpression(x)) {
          const r = calleeOf(x, call, depth + 1)
          return r.kind === 'report' ? { kind: 'report', text } : r
        }
        return { kind: 'report', text }
      }
      return { kind: 'report', text }
    }
    if (ts.isPropertyAccessExpression(callee)) return memberOf(bare(callee.expression), callee.name.text, call, depth, text)
    return { kind: 'report', text }
  }

  /** The member `name` of `obj`, called: a method of this class, of a module, a caller's option, or a value's. */
  function memberOf(obj: ts.Expression, name: string, call: ts.Node, depth: number, text: string): Callee {
    const sf = obj.getSourceFile()
    if (obj.kind === ts.SyntaxKind.ThisKeyword) {
      const m = classMethod(call, name)
      return m ? { kind: 'follow', fns: [m], name: `this.${name}` } : { kind: 'report', text }
    }
    const mod = moduleOf(obj, sf.fileName)
    if (mod) { const fn = exportedFn(mod, name); return fn ? { kind: 'follow', fns: [fn], name: text } : { kind: 'report', text } }
    if (ts.isIdentifier(obj)) {
      const b = bindingOf(obj, obj.text)
      if (!b) return GLOBALS.has(obj.text) ? { kind: 'ok' } : { kind: 'report', text }
      if (b.kind === 'import') {
        const imp = importedAs(b.decl, obj.text)
        const to = imp && imp.exported === '*' ? fileOfImport(sf.fileName, imp.spec) : null
        const fn = to ? exportedFn(to, name) : null
        return fn ? { kind: 'follow', fns: [fn], name: text } : { kind: 'report', text }
      }
      if (b.kind === 'param' && !b.element) {
        const fns = passedFor(b.fn, b.index, obj.text, name)
        if (fns) return { kind: 'follow', fns, name: text }
      }
      if (b.kind === 'var' && !b.element && b.decl.initializer) {
        const mod2 = moduleOf(b.decl.initializer, sf.fileName)
        if (mod2) { const fn = exportedFn(mod2, name); return fn ? { kind: 'follow', fns: [fn], name: text } : { kind: 'report', text } }
        // An object written out (a module's or a closure's): the function its member holds.
        const init = bare(b.decl.initializer)
        if (ts.isObjectLiteralExpression(init)) {
          const fns = memberFns(init, name)
          return fns ? { kind: 'follow', fns, name: text } : { kind: 'report', text }
        }
      }
    }
    return { kind: 'report', text }
  }

  const memo = new Map<Fn, Change[]>()
  /** Where what a function read through answers comes from (its return values), once it is read whole. */
  const answers = new Map<Fn, Origin[]>()
  /** The cycle heads met (a function on the stack called again) while one function was read. */
  let heads = new Set<Fn>()

  function changes(fn: Fn, top: boolean, stack: Fn[]): Change[] {
    if (!top && memo.has(fn)) return memo.get(fn)!
    const out: Change[] = []
    const originMemo = new Map<ts.Node, Origin[]>()

    /** Where the value bound to `name` at `at` comes from. */
    const nameOrigin = (at: ts.Node, name: string, visiting: Set<string>): Origin[] => {
      const b = bindingOf(at, name)
      if (!b) return GLOBALS.has(name) ? [{ kind: 'own' }] : [{ kind: 'outside' }]
      const declared = b.kind === 'param' ? b.fn : b.kind === 'var' ? b.decl : b.kind === 'function' ? b.fn : b.kind === 'forOf' ? b.stmt : b.kind === 'import' ? b.decl : b.node
      if (!inside(declared, fn)) {
        return [{ kind: 'outside' }]
      }
      const key = `${declared.pos}:${name}`
      if (visiting.has(key)) return [{ kind: 'own' }]
      visiting.add(key)
      try {
        if (b.kind === 'param') {
          if (b.fn === fn) return top ? [{ kind: 'own' }] : [{ kind: 'param', index: b.index }]
          return innerParamOrigin(b.fn, b.index, visiting)
        }
        if (b.kind === 'forOf') return exprOrigin(b.stmt.expression, visiting)
        if (b.kind === 'var') {
          const sources: Origin[] = b.decl.initializer ? exprOrigin(b.decl.initializer, visiting) : []
          // A `let` given another value later takes that value's origin too.
          walk(fn, (n) => {
            if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === name
              && bindingOf(n.left, name)?.kind === 'var') sources.push(...exprOrigin(n.right, visiting))
          })
          return sources.length ? sources : [{ kind: 'own' }]
        }
        return [{ kind: 'own' }]
      } finally { visiting.delete(key) }
    }

    /** A parameter of a function written inside `fn`: what its calls in `fn` pass, or the elements a method calls it back with. */
    const innerParamOrigin = (inner: Fn, index: number, visiting: Set<string>): Origin[] => {
      const parent = inner.parent
      if (ts.isCallExpression(parent) && parent.arguments.includes(inner as ts.Expression)) {
        const callee = bare(parent.expression)
        if (ts.isPropertyAccessExpression(callee) && CALLS_BACK.has(callee.name.text)) return exprOrigin(callee.expression, visiting)
        // Given to any other call: called back with what that call holds, not the function's own.
        return [{ kind: 'outside' }]
      }
      const name = fnName(inner)
      if (!name) return [{ kind: 'own' }]
      const out2: Origin[] = []
      walk(fn, (n) => {
        if (!ts.isCallExpression(n)) return
        if (ts.isIdentifier(n.expression) && n.expression.text === name && n.arguments[index]) out2.push(...exprOrigin(n.arguments[index]!, visiting))
        // Passed by name as a callback: called back with the elements of the method's object.
        if (n.arguments.some((a) => ts.isIdentifier(bare(a)) && (bare(a) as ts.Identifier).text === name)) {
          const callee = bare(n.expression)
          out2.push(...(ts.isPropertyAccessExpression(callee) ? exprOrigin(callee.expression, visiting) : [{ kind: 'outside' } as Origin]))
        }
      })
      return out2.length ? out2 : [{ kind: 'own' }]
    }

    /** Where a value comes from (its root's origin; a literal's, what it holds; a call's, its answer). */
    const exprOrigin = (e: ts.Expression, visiting: Set<string> = new Set()): Origin[] => {
      const x = bare(e)
      const memoed = originMemo.get(x)
      if (memoed) return memoed
      let r: Origin[]
      if (ts.isIdentifier(x)) r = nameOrigin(x, x.text, visiting)
      else if (x.kind === ts.SyntaxKind.ThisKeyword) r = [{ kind: 'outside' }]
      else if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) r = exprOrigin(x.expression, visiting)
      else if (ts.isCallExpression(x)) r = answerOrigin(x, visiting)
      else if (ts.isObjectLiteralExpression(x)) {
        r = []
        for (const p of x.properties) {
          if (ts.isPropertyAssignment(p)) r.push(...exprOrigin(p.initializer, visiting))
          else if (ts.isShorthandPropertyAssignment(p)) r.push(...nameOrigin(p.name, p.name.text, visiting))
          else if (ts.isSpreadAssignment(p)) r.push(...exprOrigin(p.expression, visiting))
        }
      } else if (ts.isArrayLiteralExpression(x)) {
        r = []
        for (const el of x.elements) r.push(...exprOrigin(ts.isSpreadElement(el) ? el.expression : el, visiting))
      } else if (ts.isConditionalExpression(x)) r = [...exprOrigin(x.whenTrue, visiting), ...exprOrigin(x.whenFalse, visiting)]
      else if (ts.isBinaryExpression(x) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(x.operatorToken.kind)) {
        r = [...exprOrigin(x.left, visiting), ...exprOrigin(x.right, visiting)]
      } else r = [{ kind: 'own' }]
      if (r.length === 0) r = [{ kind: 'own' }]
      originMemo.set(x, r)
      return r
    }

    /**
     * Where what a call answers comes from: a global's function or a method of the function's own value
     * answers its own; a function read through answers what it returns, its parameters being this
     * call's arguments; anything else (a call reported, a function in a cycle not yet read whole) is a
     * value a call answered, not the function's own.
     */
    const answerOrigin = (call: ts.CallExpression, visiting: Set<string>): Origin[] => {
      const c = callFact(call)
      if (c.kind === 'ok') return [{ kind: 'own' }]
      const answered: Origin = { kind: 'answer', of: squash(call.expression) }
      if (c.kind === 'report') return [answered]
      const r: Origin[] = []
      for (const target of c.fns) {
        if (inside(target, fn)) { r.push({ kind: 'own' }); continue }
        const key = `${target.getSourceFile().fileName} > ${fnName(target) ?? ''}`
        if (!answers.has(target) && !memos.has(key) && !stack.includes(target) && target !== fn && stack.length < MAX_DEPTH) changes(target, false, [...stack, fn])
        const rets = answers.get(target)
        if (!rets) { r.push(answered); continue }
        for (const o of rets) {
          if (o.kind === 'param') r.push(...(call.arguments[o.index] ? exprOrigin(call.arguments[o.index]!, visiting) : [{ kind: 'own' } as Origin]))
          else r.push(o.kind === 'own' ? o : answered)
        }
      }
      return r.length ? r : [{ kind: 'own' }]
    }

    /**
     * Where the object a change is made to comes from: a fresh object (a literal, a `new`, a local
     * given only one) is the function's own, whatever it holds; else where the value comes from.
     */
    const targetOrigin = (e: ts.Expression): Origin[] => {
      const x = bare(e)
      if (ts.isObjectLiteralExpression(x) || ts.isArrayLiteralExpression(x) || ts.isNewExpression(x)) return [{ kind: 'own' }]
      if (ts.isIdentifier(x)) {
        const b = bindingOf(x, x.text)
        const init = b?.kind === 'var' && !b.element && inside(b.decl, fn) ? b.decl.initializer && bare(b.decl.initializer) : undefined
        const fresh = !!init && (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init) || ts.isNewExpression(init))
        let given = false
        walk(fn, (n) => {
          if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && n.left.text === x.text
            && bindingOf(n.left, x.text) !== null && (bindingOf(n.left, x.text) as { decl?: ts.Node }).decl === (b as { decl?: ts.Node }).decl) given = true
        })
        if (fresh && !given) return [{ kind: 'own' }]
      }
      return exprOrigin(x)
    }

    /** What a call is: a function to read, a call to report (outside the function), or accepted. */
    const callFact = (n: ts.CallExpression): Callee => {
      const callee = bare(n.expression)
      // A dynamic import of a module of src/: its top level runs once, on the first load, whatever pass loads it.
      if (callee.kind === ts.SyntaxKind.ImportKeyword) return moduleOf(n, fn.getSourceFile().fileName) ? { kind: 'ok' } : { kind: 'report', text: 'import' }
      if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
        const obj = bare(callee.expression)
        // A method of an array written out: the array's own (a callback it is given is read where it is).
        if (ts.isArrayLiteralExpression(obj) && ts.isPropertyAccessExpression(callee)) return { kind: 'ok' }
        // A member of a module (a dynamic import's, a port's): its function.
        if (ts.isPropertyAccessExpression(callee) && moduleOf(obj, fn.getSourceFile().fileName)) return calleeOf(callee, n)
        const origins = obj.kind === ts.SyntaxKind.ThisKeyword ? null : exprOrigin(obj)
        // A method of the function's own value: its own.
        if (origins && origins.every((o) => o.kind === 'own')) return { kind: 'ok' }
        if (ts.isElementAccessExpression(callee)) return { kind: 'report', text: squash(callee) }
        // A module const holding a literal: only its changing methods change it (read before this).
        if (ts.isIdentifier(obj) && moduleLiteral(bindingOf(obj, obj.text))) return { kind: 'ok' }
        const param = origins?.find((o) => o.kind === 'param') as { kind: 'param'; index: number } | undefined
        if (param && origins!.every((o) => o.kind === 'param' || o.kind === 'own')) return { kind: 'report', text: squash(callee), param: param.index }
        // A method of a value a call answered that is not the function's own (a function's answer may be
        // anyone's value): reported, the call it came from named.
        if (origins?.some((o) => o.kind === 'answer')) return { kind: 'report', text: squash(callee) }
      }
      if (ts.isIdentifier(callee)) {
        const b = bindingOf(callee, callee.text)
        // A local holding a value of the function's own (not a function the scan can find): not placed.
        if (b && b.kind === 'param' && b.fn === fn && !top && !b.element) return { kind: 'report', text: callee.text, param: b.index }
        if (b && b.kind === 'var' && inside(b.decl, fn) && !b.element) {
          const init = b.decl.initializer && bare(b.decl.initializer)
          if (!init || !(ts.isIdentifier(init) || ts.isPropertyAccessExpression(init))) return { kind: 'report', text: callee.text }
        }
        if (b && (b.kind === 'function') && inside(b.fn, fn)) return { kind: 'ok' } // written inside: read where it is
      }
      if (!ts.isIdentifier(callee) && !ts.isPropertyAccessExpression(callee)) return { kind: 'report', text: squash(callee) }
      return calleeOf(callee, n)
    }

    const change = (text: string, origins: Origin[]): void => {
      for (const o of origins) {
        if (o.kind === 'own') continue
        out.push(o.kind === 'param' ? { text, param: o.index } : { text })
      }
    }
    /** A name bound inside the function (its parameters included). */
    const boundInside = (id: ts.Identifier): boolean => {
      const b = bindingOf(id, id.text)
      const declared = b && (b.kind === 'param' ? b.fn : b.kind === 'var' ? b.decl : b.kind === 'function' ? b.fn : b.kind === 'forOf' ? b.stmt : b.kind === 'import' ? b.decl : b.node)
      return !!declared && inside(declared, fn)
    }
    const outerHeads = heads
    heads = new Set()
    const follow = (callee: string, target: Fn, call: ts.CallExpression | null, back: ts.Expression | null): void => {
      const key = `${target.getSourceFile().fileName} > ${fnName(target) ?? ''}`
      if (memos.has(key)) { memosMet.add(key); return }
      if (stack.includes(target) || target === fn) { heads.add(target); return }
      if (stack.length >= MAX_DEPTH) { out.push({ text: `not known: ${callee} (a chain of calls longer than ${MAX_DEPTH})` }); return }
      for (const w of changes(target, false, [...stack, fn])) {
        const text = `${callee}: ${w.text}`
        if (w.param === undefined) { out.push({ ...w, text }); continue }
        // A change through its parameter: the argument passed there, or for a callback the values it is called back with.
        let origins: Origin[]
        if (call) {
          const arg = call.arguments[w.param]
          // Left out (N5, not read): a default value from outside would be changed here.
          if (!arg) continue
          if (functionsOf(arg)) continue // a function: read itself, where it is written or passed
          origins = exprOrigin(arg)
        } else origins = back ? exprOrigin(back) : [{ kind: 'outside' }]
        for (const o of origins) {
          if (o.kind === 'own') continue
          out.push(o.kind === 'param' ? { ...w, text, param: o.index } : { ...w, text, param: undefined })
        }
      }
    }
    walk(fn, (n) => {
      const target = ts.isDeleteExpression(n) ? n.expression
        : ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left
        : (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ? n.operand
        : null
      if (target) {
        const t = bare(target as ts.Expression)
        if (ts.isIdentifier(t)) {
          // A name given a value: a change only when the name is bound outside the function.
          if (!boundInside(t)) out.push({ text: squash(n) })
        } else if (ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t)) {
          change(squash(n), targetOrigin(t.expression))
        } else if (ts.isObjectLiteralExpression(t) || ts.isArrayLiteralExpression(t)) {
          // A destructuring assignment: each place it assigns is a change of its own.
          const assigns = (e: ts.Expression): void => {
            const x = bare(e)
            if (ts.isArrayLiteralExpression(x)) { for (const el of x.elements) assigns(ts.isSpreadElement(el) ? el.expression : el); return }
            if (ts.isObjectLiteralExpression(x)) {
              for (const p of x.properties) {
                if (ts.isPropertyAssignment(p)) assigns(p.initializer)
                else if (ts.isShorthandPropertyAssignment(p)) assigns(p.name)
                else if (ts.isSpreadAssignment(p)) assigns(p.expression)
                else out.push({ text: squash(n) })
              }
              return
            }
            if (ts.isBinaryExpression(x) && x.operatorToken.kind === ts.SyntaxKind.EqualsToken) { assigns(x.left); return }
            if (ts.isIdentifier(x)) { if (!boundInside(x)) out.push({ text: squash(n) }); return }
            if (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x)) { change(squash(n), targetOrigin(x.expression)); return }
            if (x.kind !== ts.SyntaxKind.OmittedExpression) out.push({ text: squash(n) })
          }
          assigns(t)
        } else out.push({ text: squash(n) })
      }
      if (!ts.isCallExpression(n)) return
      const callee = bare(n.expression)
      const calleeText = squash(callee)
      if (OBJECT_CHANGES.has(calleeText) && n.arguments[0]) { change(squash(n), targetOrigin(n.arguments[0])); return }
      if (ts.isPropertyAccessExpression(callee) && CHANGING_METHODS.has(callee.name.text)) {
        const obj = bare(callee.expression)
        // A method that changes its object; a fresh value (a call's answer, a literal) is the function's own.
        if (!(ts.isCallExpression(obj) && callFact(obj).kind === 'ok') && !ts.isArrayLiteralExpression(obj) && !ts.isObjectLiteralExpression(obj)) change(squash(n), targetOrigin(obj))
      } else {
        const fact = callFact(n)
        if (fact.kind === 'follow') for (const f of fact.fns) follow(fact.name, f, n, null)
        else if (fact.kind === 'report') out.push({ text: `call: ${fact.text}`, at: siteKey(n), ...(fact.param !== undefined ? { param: fact.param } : {}) })
      }
      // A function passed by name: read as if called there (with the elements of a method's object).
      const takes = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      for (const a of n.arguments) {
        const arg = bare(a)
        if (isFn(arg) || !(ts.isIdentifier(arg) || ts.isPropertyAccessExpression(arg))) continue
        const fns = functionsOf(arg)
        const back = ts.isPropertyAccessExpression(callee) && CALLS_BACK.has(takes) ? bare(callee.expression) : null
        if (fns) { for (const f of fns) if (!inside(f, fn)) follow(squash(arg), f, null, back); continue }
        if (!CALLS_BACK.has(takes)) continue
        // Called back, and not a function the scan can find: reported unless it is the function's own value.
        const origins = exprOrigin(arg)
        if (origins.every((o) => o.kind === 'own')) { out.push({ text: `call: ${squash(arg)}`, at: siteKey(n) }); continue }
        const param = origins.find((o) => o.kind === 'param') as { kind: 'param'; index: number } | undefined
        out.push({ text: `call: ${squash(arg)}`, at: siteKey(n), ...(param && origins.every((o) => o.kind !== 'outside' && o.kind !== 'answer') ? { param: param.index } : {}) })
      }
    })
    // A cycle: each of its functions is read once, where it is first reached. One that changes anything
    // is not known (a call that loops back may pass other values); its head says so.
    if (heads.has(fn)) {
      heads.delete(fn)
      if (out.length > 0) out.push({ text: `not known: ${fnName(fn) ?? '(a function)'} (calls that loop back to it, and change something)` })
    }
    const open = heads.size > 0
    for (const h of heads) outerHeads.add(h)
    heads = outerHeads
    // Read inside a cycle not yet closed: its changes are partial, so it is read again where it is met next.
    if (!top && !open) {
      memo.set(fn, out)
      // What it answers: each return's value (an arrow's expression body included), of this function only.
      const rets: Origin[] = []
      if (fn.body && !ts.isBlock(fn.body)) rets.push(...exprOrigin(fn.body as ts.Expression))
      walk(fn, (n) => {
        if (!ts.isReturnStatement(n) || !n.expression) return
        let owner: ts.Node | undefined = n.parent
        while (owner && !isFn(owner)) owner = owner.parent
        if (owner === fn) rets.push(...exprOrigin(n.expression))
      })
      answers.set(fn, rets.length ? rets : [{ kind: 'own' }])
    }
    return out
  }

  const api = {
    parse: parseRel,
    exportedFn,
    memosMet,
    callbacksMet,
    portNames,
    /** What `fn` (a conditional write's updates or predicate) changes or calls outside itself (see scanner). */
    writesOutside: (fn: Fn): string[] => changes(fn, true, []).map((c) => c.text),
    /** The same, each a call's report with where the call is written (`file > site`). */
    findings: (fn: Fn): Array<{ text: string; at?: string }> => changes(fn, true, []).map((c) => ({ text: c.text, ...(c.at ? { at: c.at } : {}) })),
  }
  return api
}
