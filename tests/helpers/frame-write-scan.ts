/**
 * Finds a write to the server that waits for a drawn frame, in one file's source: what runs in a
 * callback of `requestAnimationFrame`, `afterPaint` or `afterPaintOrSoon`, and what follows an `await`
 * of one, with the file's own functions it calls followed. For tests/web/write-after-paint-guard.test.ts.
 * A callback that runs what it was handed (`for (const fn of due) fn()`) says nothing of what it does:
 * the guard's list of the files that use after-paint.ts covers those.
 */
import ts from 'typescript'

const WAITS = /^(?:requestAnimationFrame|afterPaint|afterPaintOrSoon)$/
/** The api client's own writes. */
const CLIENT_WRITE = /^api(?:Post|Put|Patch|Delete)$/
/** How a list's state, a store or a card names its write, where no import says it: `given.update(`, `state.leave(`, `send(`. */
const HANDED_WRITE = /^(?:send|update|patch|patchTask|updateTask)$/

const parse = (source: string, file: string): ts.SourceFile => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
const isFn = (n: ts.Node): boolean => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n)
const lastName = (e: ts.Expression): string => (ts.isIdentifier(e) ? e.text : ts.isPropertyAccessExpression(e) ? e.name.text : ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e) ? lastName(e.expression) : '')
const each = (n: ts.Node, f: (n: ts.Node) => void): void => { f(n); ts.forEachChild(n, (c) => each(c, f)) }

/** The names a module of web/src/api exports whose own text calls one of the client's writes (or another such name of the file). */
export function writesOf(source: string, file = 'api.ts'): Set<string> {
  const sf = parse(source, file)
  const bodies = new Map<string, ts.Node>()
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) bodies.set(s.name.text, s)
    if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) bodies.set(d.name.text, d.initializer)
  }
  const writes = new Set<string>()
  for (let grew = true; grew;) {
    grew = false
    for (const [name, body] of bodies) {
      if (writes.has(name)) continue
      each(body, (n) => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && (CLIENT_WRITE.test(n.expression.text) || writes.has(n.expression.text))) { writes.add(name); grew = true } })
    }
  }
  return writes
}

/** The nodes that run once a frame `call` asks for has come. */
function laterThan(call: ts.CallExpression): ts.Node[] {
  const out: ts.Node[] = [...call.arguments]
  // `afterPaint().then(cb)`, and what follows `await afterPaint()` (or `await new Promise((r) => requestAnimationFrame(r))`).
  for (let n: ts.Node = call; n.parent; n = n.parent) {
    const p = n.parent
    if (ts.isPropertyAccessExpression(p) && ts.isCallExpression(p.parent) && p.parent.expression === p && p.expression === n) out.push(...p.parent.arguments)
    if (ts.isAwaitExpression(p)) {
      for (let at: ts.Node = p; at.parent && !isFn(at); at = at.parent) {
        if (ts.isBlock(at.parent)) out.push(...at.parent.statements.slice(at.parent.statements.indexOf(at as ts.Statement) + 1))
      }
      break
    }
    // Out of the call's own function: only a promise made around it is still this wait.
    if (isFn(p) && !(ts.isNewExpression(p.parent) || (ts.isCallExpression(p.parent) && WAITS.test(lastName(p.parent.expression))))) break
  }
  return out
}

export interface FrameWrite { line: number; write: string }

/** Each write in `source` that waits for a frame. `apiWrites`: the names writesOf found, read only where the file imports them. */
export function frameWrites(source: string, apiWrites: ReadonlySet<string>, file = 'a.tsx'): FrameWrite[] {
  if (!/requestAnimationFrame|afterPaint/.test(source)) return []
  const sf = parse(source, file)
  const imported = new Set<string>()
  const own = new Map<string, ts.Node>()
  each(sf, (n) => {
    if (ts.isImportDeclaration(n) && /(?:^@\/|\/)api\//.test((n.moduleSpecifier as ts.StringLiteral).text)) {
      const names = n.importClause?.namedBindings
      if (names && ts.isNamedImports(names)) for (const e of names.elements) if (apiWrites.has((e.propertyName ?? e.name).text) || CLIENT_WRITE.test((e.propertyName ?? e.name).text)) imported.add(e.name.text)
    }
    if (ts.isFunctionDeclaration(n) && n.name) own.set(n.name.text, n)
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && (isFn(n.initializer) || (ts.isCallExpression(n.initializer) && n.initializer.arguments.some(isFn)))) own.set(n.name.text, n.initializer)
  })
  const writeIn = (node: ts.Node, seen: Set<string>): string | null => {
    let hit: string | null = null
    each(node, (n) => {
      if (hit) return
      const name = ts.isCallExpression(n) ? lastName(n.expression) : ts.isIdentifier(n) && n === node ? n.text : ''
      if (!name || WAITS.test(name)) return
      const bare = !ts.isCallExpression(n) || ts.isIdentifier(n.expression)
      if ((bare && imported.has(name)) || (HANDED_WRITE.test(name) && !(bare && own.has(name)))) { hit = name; return }
      const body = bare ? own.get(name) : undefined
      if (body && !seen.has(name)) { seen.add(name); const at = writeIn(body, seen); if (at) hit = `${name} > ${at}` }
    })
    return hit
  }
  const out: FrameWrite[] = []
  each(sf, (n) => {
    if (!ts.isCallExpression(n) || !WAITS.test(lastName(n.expression))) return
    for (const later of laterThan(n)) {
      const write = writeIn(later, new Set())
      if (write) { out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, write }); return }
    }
  })
  return out
}
