/**
 * The scan of the conditional-write guard (tests/providers/turn-end-status-judged-guard.test.ts): what a
 * conditional write's updates and predicate change or call outside themselves (scanner), and the AST
 * helpers it and the guard share. Its rules and lists are in the guard's header.
 */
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

/** Every name a function declares: its parameters, locals, inner functions, destructured names, catch variables. */
export function declaredIn(fn: Fn): Set<string> {
  const own = new Set<string>()
  const bind = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) own.add(name.text)
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bind(el.name)
  }
  walk(fn, (n) => {
    if (ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n)) bind(n.name)
    else if (ts.isFunctionDeclaration(n) && n.name) own.add(n.name.text)
    else if (ts.isCatchClause(n) && n.variableDeclaration) bind(n.variableDeclaration.name)
  })
  return own
}

/** Methods that change the object they are called on (a list, a set, a map). */
export const CHANGING_METHODS = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin', 'add', 'set', 'delete', 'clear'])

/** The name a value's path starts at: an identifier, 'this', or null for a fresh value (a call's answer, a literal). */
export const rootOf = (e: ts.Expression): string | null => {
  let x: ts.Expression = e
  while (ts.isPropertyAccessExpression(x) || ts.isElementAccessExpression(x) || ts.isParenthesizedExpression(x) || ts.isNonNullExpression(x) || ts.isAsExpression(x)) x = x.expression
  return ts.isIdentifier(x) ? x.text : x.kind === ts.SyntaxKind.ThisKeyword ? 'this' : null
}

/** The longest chain of calls the scan reads through; a callee past it is not known, and fails the guard. */
export const MAX_DEPTH = 24

/** One change: its text, and for a change through a parameter of the function that makes it, that parameter's index. */
interface Change { text: string; param?: number }

/**
 * What the functions of the files `read` gives change or call that reaches outside them (writesOutside).
 * A function reached by a call is read through: one of the same file (by name, a hoisted declaration
 * included), a method of the same class (`this.m()`), and one imported from a file of src/ (a named
 * import, a namespace's member, a dynamic import's destructured name, a re-export, a const alias), to
 * any depth up to MAX_DEPTH. A change it makes through one of its parameters is the caller's change of
 * what it passed there (nothing when the caller passed its own value, or a fresh one).
 * A call it cannot read through is reported as `call: <callee>`: a parameter of a function around it or
 * a member of one, a member of `this` past its methods, a name bound to no function the scan can read
 * (a value from the session port, a package or node built-in import). The guard keeps those that only
 * read on READ_ONLY_CALLS.
 * A call chain longer than MAX_DEPTH is `not known`. Calls that loop back are read once each: a cycle
 * whose functions change nothing is read-only, one that changes anything is `not known`.
 * `memos`: functions (`file > name`) not read through, whose only changes outside are a memo of what
 * they answer (MEMO_FUNCTIONS); `memosMet` says which were met.
 */
export function scanner(read: Read, memos: ReadonlyMap<string, string> = new Map()) {
  const memosMet = new Set<string>()
  const sources = new Map<string, ts.SourceFile | null>()
  const parseRel = (rel: string): ts.SourceFile | null => {
    if (!sources.has(rel)) {
      const text = read(rel)
      sources.set(rel, text === undefined ? null : ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true))
    }
    return sources.get(rel)!
  }
  const hasExport = (n: ts.Node): boolean => (ts.getCombinedModifierFlags(n as ts.Declaration) & ts.ModifierFlags.Export) !== 0

  /** The module and the name a binding of `sf` is imported under (static, or a dynamic import destructured anywhere in it). */
  function importOf(sf: ts.SourceFile, name: string): { spec: string; exported: string } | null {
    for (const st of sf.statements) {
      if (!ts.isImportDeclaration(st) || !st.importClause || !ts.isStringLiteral(st.moduleSpecifier)) continue
      const spec = st.moduleSpecifier.text
      const clause = st.importClause
      if (clause.name?.text === name) return { spec, exported: 'default' }
      const bound = clause.namedBindings
      if (bound && ts.isNamespaceImport(bound) && bound.name.text === name) return { spec, exported: '*' }
      if (bound && ts.isNamedImports(bound)) for (const e of bound.elements) if (e.name.text === name) return { spec, exported: (e.propertyName ?? e.name).text }
    }
    let found: { spec: string; exported: string } | null = null
    walk(sf, (n) => {
      if (found || !ts.isVariableDeclaration(n) || !n.initializer || !ts.isObjectBindingPattern(n.name)) return
      const init = ts.isAwaitExpression(n.initializer) ? n.initializer.expression : n.initializer
      if (!ts.isCallExpression(init) || init.expression.kind !== ts.SyntaxKind.ImportKeyword || !init.arguments[0] || !ts.isStringLiteral(init.arguments[0])) return
      for (const el of n.name.elements) {
        if (ts.isIdentifier(el.name) && el.name.text === name) found = { spec: (init.arguments[0] as ts.StringLiteral).text, exported: (el.propertyName ?? el.name).getText() }
      }
    })
    return found
  }

  /** The file of src/ a relative import of `from` names; null for a package or a node built-in. */
  function fileOfImport(from: string, spec: string): string | null {
    if (!spec.startsWith('.')) return null
    const base = path.posix.join(path.posix.dirname(from), spec).replace(/\.js$/, '')
    for (const rel of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) if (parseRel(rel)) return rel
    return null
  }

  /** The function `rel` exports as `name`: declared, a const holding one or naming one, or re-exported. */
  function exportedFn(rel: string, name: string, depth = 0): Fn | null {
    const sf = parseRel(rel)
    if (!sf || depth > MAX_DEPTH) return null
    const local = (at: ts.Node, local: string): Fn | null => {
      const fn = resolveFn(at, local)
      if (fn && fn !== 'param') return fn
      const imp = importOf(sf, local)
      const to = imp && fileOfImport(rel, imp.spec)
      return to ? exportedFn(to, imp!.exported, depth + 1) : null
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
      if (!ts.isExportDeclaration(st) || !st.exportClause || !ts.isNamedExports(st.exportClause)) {
        if (ts.isExportDeclaration(st) && !st.exportClause && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
          const to = fileOfImport(rel, st.moduleSpecifier.text)
          const fn = to ? exportedFn(to, name, depth + 1) : null
          if (fn) return fn
        }
        continue
      }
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

  const memo = new Map<Fn, Change[]>()
  /** The cycle heads met (a function on the stack called again) while one function was read. */
  let heads = new Set<Fn>()

  function changes(fn: Fn, top: boolean, stack: Fn[]): Change[] {
    if (!top && memo.has(fn)) return memo.get(fn)!
    const sf = fn.getSourceFile()
    const own = declaredIn(fn)
    // A followed function's parameters hold its caller's values; the conditional write's own are the row's.
    const params = top ? [] : fn.parameters.map((q) => ts.isIdentifier(q.name) ? q.name.text : '')
    for (const p of params) own.delete(p)
    const via = (root: string): number | undefined => { const i = params.indexOf(root); return i >= 0 && root !== '' ? i : undefined }
    const out: Change[] = []
    const change = (text: string, root: string | null): void => {
      if (root === null) { out.push({ text }); return }
      if (own.has(root)) return
      const i = via(root)
      out.push(i === undefined ? { text } : { text, param: i })
    }
    const outerHeads = heads
    heads = new Set()
    const follow = (callee: string, target: Fn, call: ts.CallExpression): void => {
      const key = `${target.getSourceFile().fileName} > ${fnName(target) ?? ''}`
      if (memos.has(key)) { memosMet.add(key); return }
      if (stack.includes(target) || target === fn) { heads.add(target); return }
      if (stack.length >= MAX_DEPTH) { out.push({ text: `not known: ${callee} (a chain of calls longer than ${MAX_DEPTH})` }); return }
      for (const w of changes(target, false, [...stack, fn])) {
        const text = `${callee}: ${w.text}`
        if (w.param === undefined) { out.push({ text }); continue }
        const arg = call.arguments[w.param]
        if (!arg || isFn(arg)) continue
        const root = rootOf(arg)
        if (root === null || (own.has(root) && via(root) === undefined)) continue
        const i = via(root)
        out.push(i === undefined ? { text } : { text, param: i })
      }
    }
    walk(fn, (n) => {
      const target = ts.isDeleteExpression(n) ? n.expression
        : ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment ? n.left
        : (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) ? n.operand
        : null
      if (target) change(squash(n), rootOf(target))
      if (!ts.isCallExpression(n)) return
      const callee = n.expression
      if (squash(callee) === 'Object.assign' && n.arguments[0]) { const root = rootOf(n.arguments[0]); if (root !== null) change(squash(n), root) }
      if (ts.isIdentifier(callee)) {
        const name = callee.text
        if (own.has(name)) return
        if (via(name) !== undefined) { out.push({ text: `call: ${name}`, param: via(name) }); return }
        const helper = resolveFn(n, name)
        if (helper === 'param') { out.push({ text: `call: ${name}` }); return }
        if (helper) { follow(name, helper, n); return }
        const imp = importOf(sf, name)
        const to = imp && fileOfImport(sf.fileName, imp.spec)
        const fnThere = to ? exportedFn(to, imp!.exported) : null
        if (fnThere) follow(name, fnThere, n)
        else if (imp || !(name in globalThis)) out.push({ text: `call: ${name}` })
        return
      }
      if (!ts.isPropertyAccessExpression(callee)) return
      const obj = callee.expression
      // A method that changes its object; a fresh value (a call's answer, a literal) is the function's own.
      if (CHANGING_METHODS.has(callee.name.text)) { const root = rootOf(obj); if (root !== null) change(squash(n), root); return }
      if (obj.kind === ts.SyntaxKind.ThisKeyword) {
        const m = classMethod(n, callee.name.text)
        if (m) follow(`this.${callee.name.text}`, m, n)
        else out.push({ text: `call: ${squash(callee)}` })
        return
      }
      const root = rootOf(obj)
      if (root === null) return
      if (root === 'this') { out.push({ text: `call: ${squash(callee)}` }); return }
      if (own.has(root)) return
      if (via(root) !== undefined) { out.push({ text: `call: ${squash(callee)}`, param: via(root) }); return }
      if (resolveFn(n, root) === 'param') { out.push({ text: `call: ${squash(callee)}` }); return }
      const imp = importOf(sf, root)
      if (!imp) return
      const to = imp.exported === '*' && ts.isIdentifier(obj) ? fileOfImport(sf.fileName, imp.spec) : null
      const fnThere = to ? exportedFn(to, callee.name.text) : null
      if (fnThere) follow(squash(callee), fnThere, n)
      else out.push({ text: `call: ${squash(callee)}` })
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
    if (!top && !open) memo.set(fn, out)
    return out
  }

  return {
    parse: parseRel,
    memosMet,
    /** What `fn` (a conditional write's updates or predicate) changes or calls outside itself (see scanner). */
    writesOutside: (fn: Fn): string[] => changes(fn, true, []).map((c) => c.text),
  }
}

