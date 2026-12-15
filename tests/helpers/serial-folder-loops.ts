/**
 * The detector of tests/providers/project-folder-lookups-ratchet.test.ts: the loops in one file's
 * source that await an fs call once per project folder, in series. What it sees and what it
 * cannot see is in that test's header.
 */
import ts from 'typescript'

/** A file that names a projects root: only its loops are looked at. */
export const PROJECTS_ROOT = /CLAUDE_PROJECTS|\b[A-Z_]*PROJECTS[A-Z_]*\b|localClaudeProjectsDir|claudeProjectsDir|claudeProjectsSearchRoots|\bprojectsDirs?\b|\bprojectDirs?\b|\bprojectsRoots?\b|[`'"/]projects(?=[`'"/])|\.claude\/projects/
/** Methods whose result carries the list they are called on. */
const CARRY = new Set(['filter', 'map', 'sort', 'slice', 'concat', 'flat', 'flatMap', 'reverse', 'toSorted', 'toReversed', 'values', 'keys', 'entries', 'catch', 'splice'])
const LISTING_CALLS = new Set(['readdir', 'readdirPlain', 'readdirSync', 'opendir', 'opendirSync', 'listDirs', 'sortedNames', 'list'])
/** The names of a project folder listing's root, its folders or their names. */
const FOLDERS = /project|slug|claudeHome|root|folders|dirs\b/i
const AWAITED_FS = new Set(['readdir', 'stat', 'lstat', 'access', 'opendir', 'readFile', 'open', 'realpath', 'exists', 'fileExists', 'isFile', 'statFile', 'restoreArchivedAt', 'statForRead', 'openForRead'])
const SYNC_FS = new Set(['readdirSync', 'statSync', 'lstatSync', 'existsSync', 'accessSync', 'opendirSync', 'readFileSync', 'realpathSync', 'openSync'])

type FnNode = ts.FunctionLikeDeclaration & { body: ts.Node }

/** The serial per-folder loops in one file's source: `file::function` to how many loops. */
export function serialFolderLoops(file: string, text: string, onHit?: (key: string, loop: string, source: string) => void): Record<string, number> {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true)
  const out: Record<string, number> = {}
  const calleeName = (e: ts.Node): string | undefined => {
    while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e)) e = e.expression
    if (!ts.isCallExpression(e)) return undefined
    const c = e.expression
    // x.then(..) / x.catch(..) / x.finally(..): the call they hang on.
    if (ts.isPropertyAccessExpression(c) && ['then', 'catch', 'finally'].includes(c.name.text)) return calleeName(c.expression)
    if (ts.isPropertyAccessExpression(c)) return c.name.text
    if (ts.isIdentifier(c)) return c.text
    return undefined
  }
  /** The name a function is known by in this file, if any. */
  const fnName = (f: ts.Node): string | undefined => {
    if ((ts.isFunctionDeclaration(f) || ts.isMethodDeclaration(f)) && f.name) return f.name.getText()
    if (ts.isArrowFunction(f) || ts.isFunctionExpression(f)) {
      const p = f.parent
      if ((ts.isVariableDeclaration(p) || ts.isPropertyDeclaration(p) || ts.isPropertyAssignment(p)) && p.name) return p.name.getText()
    }
    return undefined
  }
  const boundNames = (n: ts.Node, into: Set<string>) => { if (ts.isIdentifier(n)) into.add(n.text); else ts.forEachChild(n, (m) => boundNames(m, into)) }

  // One pass over the file: its functions by name, what each name is set to, the calls by callee.
  const helpers = new Map<string, FnNode[]>()
  const setTo = new Map<string, ts.Node[]>()
  const callsOf = new Map<string, ts.CallExpression[]>()
  const push = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]) }
  const index = (n: ts.Node) => {
    if (ts.isFunctionLike(n) && 'body' in n && n.body) { const name = fnName(n); if (name) push(helpers, name, n as FnNode) }
    if (ts.isVariableDeclaration(n) && n.initializer) { const b = new Set<string>(); boundNames(n.name, b); for (const name of b) push(setTo, name, n.initializer) }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left)) push(setTo, n.left.text, n.right)
    if (ts.isCallExpression(n)) { const c = calleeName(n); if (c) push(callsOf, c, n) }
    ts.forEachChild(n, index)
  }
  index(sf)

  const callees = (n: ts.Node, into: Set<string>, intoFns = false) => {
    const walk = (m: ts.Node) => {
      if (!intoFns && m !== n && ts.isFunctionLike(m)) return
      if (ts.isCallExpression(m)) { const c = calleeName(m); if (c) into.add(c) }
      ts.forEachChild(m, walk)
    }
    walk(n)
  }
  const bodyCalls = new Map<string, Set<string>>()
  /** The calls a function of this file makes, nested callbacks included (one level of helpers). */
  const callsIn = (name: string): Set<string> => {
    let s = bodyCalls.get(name)
    if (!s) { s = new Set(); for (const f of helpers.get(name) ?? []) callees(f.body, s, true); bodyCalls.set(name, s) }
    return s
  }
  const has = (set: Set<string>, names: Set<string>) => { for (const x of set) if (names.has(x)) return true; return false }
  const lists = (name: string) => has(callsIn(name), LISTING_CALLS)
  const probesAsync = (name: string) => has(callsIn(name), AWAITED_FS) || has(callsIn(name), SYNC_FS)
  const probesSync = (name: string) => has(callsIn(name), SYNC_FS)

  const enclosingFns = (n: ts.Node): FnNode[] => { const fns: FnNode[] = []; for (let p = n.parent; p; p = p.parent) if (ts.isFunctionLike(p)) fns.push(p as FnNode); return fns }
  const nameOf = (n: ts.Node): string => { for (const f of enclosingFns(n)) { const name = fnName(f); if (name) return name } return '<top>' }
  /** The value names an expression reads (not property names, not inside a callback in it). */
  const namesIn = (e: ts.Node, into: Set<string>) => {
    const walk = (m: ts.Node) => {
      if (ts.isIdentifier(m)) { into.add(m.text); return }
      if (ts.isPropertyAccessExpression(m)) { walk(m.expression); return }
      if (m !== e && ts.isFunctionLike(m)) return
      ts.forEachChild(m, walk)
    }
    walk(e)
  }
  const within = (n: ts.Node, scope: ts.Node) => n.pos >= scope.pos && n.end <= scope.end
  const topLevel = (n: ts.Node) => enclosingFns(n).length === 0

  /**
   * The calls whose result a value is, through the methods that carry a list (filter, map, sort,
   * slice and the like), `??`, `||`, a conditional, an array spread and the names it was set to.
   */
  const headCalls = (start: ts.Node, scope: ts.Node, into: ts.CallExpression[], seen: Set<string>) => {
    const walk = (e: ts.Node): void => {
      while (ts.isParenthesizedExpression(e) || ts.isAwaitExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e)) e = e.expression
      if (ts.isBinaryExpression(e)) {
        const op = e.operatorToken.kind
        if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) { walk(e.left); walk(e.right) }
        return
      }
      if (ts.isConditionalExpression(e)) { walk(e.whenTrue); walk(e.whenFalse); return }
      if (ts.isArrayLiteralExpression(e)) { for (const x of e.elements) if (ts.isSpreadElement(x)) walk(x.expression); return }
      if (ts.isPropertyAccessExpression(e) && e.name.text === 'length') { walk(e.expression); return }
      if (ts.isCallExpression(e)) {
        const c = e.expression
        if (ts.isPropertyAccessExpression(c) && CARRY.has(c.name.text)) { walk(c.expression); return }
        into.push(e)
        return
      }
      if (ts.isIdentifier(e)) {
        if (seen.has(e.text) || seen.size > 100) return
        seen.add(e.text)
        for (const v of setTo.get(e.text) ?? []) if (within(v, scope) || topLevel(v)) walk(v)
      }
    }
    walk(start)
  }
  /** The text that names where a call reads: its own, and its arguments' names followed back. */
  const rootText = (call: ts.CallExpression, fns: FnNode[], scope: ts.Node): string => {
    const parts = [call.getText()]
    const todo = new Set<string>()
    for (const a of call.arguments) namesIn(a, todo)
    const done = new Set<string>()
    while (todo.size > 0 && done.size < 100) {
      const name = todo.values().next().value as string
      todo.delete(name); done.add(name)
      for (const v of setTo.get(name) ?? []) {
        if (!within(v, scope) && !topLevel(v)) continue
        parts.push(v.getText())
        const more = new Set<string>(); namesIn(v, more)
        for (const m of more) if (!done.has(m)) todo.add(m)
      }
      // A parameter of a function of this file: what its callers here pass in its place.
      for (const f of fns) {
        const at = f.parameters.findIndex((p) => p.name.getText() === name)
        const fname = fnName(f)
        if (at < 0 || !fname) continue
        for (const c of callsOf.get(fname) ?? []) if (c.arguments[at]) parts.push(c.arguments[at]!.getText())
      }
    }
    return parts.join(' ')
  }
  /** The listings a loop's items come from, each with the text that names what it lists. */
  const listingsOf = (loop: ts.IterationStatement): string[] => {
    const starts: ts.Node[] = []
    if (ts.isForOfStatement(loop) || ts.isForInStatement(loop)) starts.push(loop.expression)
    else {
      // An indexed or while loop: the arrays its condition names and its body indexes.
      const cond = ts.isForStatement(loop) ? loop.condition : (loop as ts.WhileStatement | ts.DoStatement).expression
      if (cond) { const names = new Set<string>(); namesIn(cond, names); for (const x of names) starts.push(ts.factory.createIdentifier(x)) }
      const indexed = (m: ts.Node) => { if (ts.isElementAccessExpression(m)) starts.push(m.expression); if (!ts.isFunctionLike(m)) ts.forEachChild(m, indexed) }
      indexed(loop.statement)
      // A while over an opened directory: its read() calls.
      if (cond) { const reads: ts.CallExpression[] = []; const r = (m: ts.Node) => { if (ts.isCallExpression(m) && ts.isPropertyAccessExpression(m.expression) && m.expression.name.text === 'read') reads.push(m); ts.forEachChild(m, r) }; r(cond); for (const x of reads) starts.push((x.expression as ts.PropertyAccessExpression).expression) }
    }
    const fns = enclosingFns(loop)
    const scope: ts.Node = fns.at(-1) ?? sf
    const calls: ts.CallExpression[] = []
    const seen = new Set<string>()
    for (const st of starts) headCalls(st, scope, calls, seen)
    // What names the folders: the loop's own words, the names its items went through, and what
    // each listing reads.
    const carried = [...starts.map((x) => (x.pos >= 0 ? x.getText() : (x as ts.Identifier).text)), ...seen].join(' ')
    return calls.filter((c) => { const n = calleeName(c) ?? ''; return LISTING_CALLS.has(n) || (helpers.has(n) && lists(n)) }).map((c) => `${carried} ${rootText(c, fns, scope)}`)
  }
  const visit = (n: ts.Node) => {
    if (ts.isIterationStatement(n, false)) {
      const src = listingsOf(n).filter((t) => FOLDERS.test(t)).join(' ')
      if (src) {
        let hit = false
        const walk = (m: ts.Node) => {
          if (hit || ts.isFunctionLike(m)) return
          if (ts.isAwaitExpression(m)) {
            const c = calleeName(m.expression) ?? ''
            if (AWAITED_FS.has(c) || (helpers.has(c) && probesAsync(c))) hit = true
          }
          if (ts.isCallExpression(m)) {
            const c = calleeName(m) ?? ''
            if (SYNC_FS.has(c) || (helpers.has(c) && probesSync(c))) hit = true
          }
          ts.forEachChild(m, walk)
        }
        walk(n.statement)
        if (hit) { const key = `${file}::${nameOf(n)}`; out[key] = (out[key] ?? 0) + 1; onHit?.(key, n.getText(), src) }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}
