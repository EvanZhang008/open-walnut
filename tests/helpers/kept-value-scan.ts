/**
 * Finds the effects that a dropped draw can leave behind (web/src/hooks/useCommittedEffect.ts): a plain effect whose deps name a
 * value the component or hook kept while drawing.
 *
 * Kept while drawing: a ref written in the function's own body under a condition (`if (last.current.key !== key) last.current = …`),
 * or the value of a hook that does so and returns it (useSameByKey, useSameSet, any of ours: `keepers`). A value made from one, a
 * useMemo's or a callback keyed on it too, is one. Not counted: a ref made once (`if (!box.current) box.current = new Box()`), whose value never changes, and a
 * function that reads the ref when it is called.
 *
 * Over the TypeScript AST, so comments and strings never count. Used by tests/web/kept-value-effect-guard.test.ts.
 */
import ts from 'typescript'

/** One kept value that reaches a plain effect: the component or hook, what keeps it (`last.current`, `ids = useSameByKey`), and the lines of the effects. */
export interface KeptEffect { fn: string; keeps: string; lines: number[] }

const EFFECT = /^(React\.)?use(Layout|Insertion|IsomorphicLayout)?Effect$/
const MEMO = /^(React\.)?useMemo$/
const CALLBACK = /^(React\.)?use\w*Callback$/
const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionLike(n) && 'body' in n

function nameOf(f: ts.FunctionLikeDeclaration): string {
  if (f.name) return f.name.getText()
  let p: ts.Node = f.parent
  while (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p)) p = p.parent
  return ts.isVariableDeclaration(p) ? p.name.getText() : ''
}
const isHookOrComponent = (f: ts.FunctionLikeDeclaration): boolean => /^(use[A-Z]|[A-Z])/.test(nameOf(f))

/** What runs while `f` draws: its body, and a useMemo's function in it, never another function of it. */
function whileDrawing(f: ts.FunctionLikeDeclaration, visit: (n: ts.Node) => void): void {
  const go = (n: ts.Node): void => {
    if (isFn(n) && !(ts.isCallExpression(n.parent) && MEMO.test(n.parent.expression.getText()))) return
    visit(n)
    ts.forEachChild(n, go)
  }
  if (f.body) go(f.body)
}

const refWritten = (n: ts.Node): string | null =>
  ts.isBinaryExpression(n) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken, ts.SyntaxKind.BarBarEqualsToken].includes(n.operatorToken.kind)
  && ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'current' ? n.left.expression.getText() : null

/** The condition `n` is written under inside `f`, as text; null when it is written at every draw. */
function under(n: ts.Node, f: ts.Node): string | null {
  for (let p = n.parent, from = n; p && p !== f; from = p, p = p.parent) {
    if (ts.isIfStatement(p) && from !== p.expression) return p.expression.getText()
    if (ts.isConditionalExpression(p) && from !== p.condition) return p.condition.getText()
    if (ts.isBinaryExpression(p) && from === p.right && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(p.operatorToken.kind)) return p.left.getText()
  }
  return null
}
const escaped = (s: string): string => s.replace(/[.$()[\]?*+^{}|\\]/g, '\\$&')

/** The refs `f` keeps a changing value in: written while drawing under a condition other than "there is none yet". */
function keptRefs(f: ts.FunctionLikeDeclaration): Set<string> {
  const refs = new Set<string>()
  whileDrawing(f, (n) => {
    const ref = refWritten(n), when = ref && under(n, f)
    if (!ref || !when) return
    const once = new RegExp(`^(!\\s*${escaped(ref)}\\.current|${escaped(ref)}\\.current\\s*={2,3}\\s*(null|undefined))$`).test(when.trim())
    if (!once) refs.add(ref)
  })
  return refs
}

/** Every name read in `n` while drawing: identifiers, and `x.current` whole. */
function reads(n: ts.Node, hit: (text: string) => boolean): boolean {
  let found = false
  const go = (x: ts.Node): void => {
    if (found || (isFn(x) && !(ts.isCallExpression(x.parent) && MEMO.test(x.parent.expression.getText())))) return
    // Written there, not read.
    if (refWritten(x)) { go((x as ts.BinaryExpression).right); return }
    if (ts.isPropertyAccessExpression(x)) {
      if (x.name.text === 'current' && hit(x.getText())) { found = true; return }
      go(x.expression)
      return
    }
    if (ts.isPropertyAssignment(x)) { go(x.initializer); return }
    if (ts.isIdentifier(x) && hit(x.text)) { found = true; return }
    ts.forEachChild(x, go)
  }
  go(n)
  return found
}

const callee = (e: ts.Expression): string => (ts.isCallExpression(e) ? e.expression.getText() : '')

const namesOf = (n: ts.VariableDeclaration): string[] => (ts.isIdentifier(n.name) ? [n.name.text] : n.name.elements.flatMap((e) => (ts.isBindingElement(e) && ts.isIdentifier(e.name) ? [e.name.text] : [])))

/** What `f` keeps while drawing: each ref it keeps a changing value in, and each name it has from a hook that hands one back (`name = useSameSet`). */
function roots(f: ts.FunctionLikeDeclaration, keepers: ReadonlySet<string>): Map<string, string[]> {
  const out = new Map([...keptRefs(f)].map((r) => [`${r}.current`, [`${r}.current`]]))
  whileDrawing(f, (n) => {
    if (ts.isVariableDeclaration(n) && n.initializer && keepers.has(callee(n.initializer))) out.set(`${n.name.getText().replace(/\s+/g, ' ')} = ${callee(n.initializer)}`, namesOf(n))
  })
  return out
}

/** The names of `f` made of the kept ones in `from`, those among them. */
function madeOf(f: ts.FunctionLikeDeclaration, from: readonly string[]): Set<string> {
  const kept = new Set(from)
  for (let more = true; more;) {
    more = false
    whileDrawing(f, (n) => {
      if (!ts.isVariableDeclaration(n) || !n.initializer) return
      const names = namesOf(n)
      // What useState and useRef are given is not what they hand back; a callback is another one when its own deps are.
      if (!names.length || names.every((x) => kept.has(x)) || /^(React\.)?use(State|Ref|Reducer)$/.test(callee(n.initializer))) return
      const from = CALLBACK.test(callee(n.initializer)) ? (n.initializer as ts.CallExpression).arguments[1] : n.initializer
      if (from && reads(from, (x) => kept.has(x))) for (const x of names) { kept.add(x); more = true }
    })
  }
  return kept
}

const functionsOf = (sf: ts.SourceFile): ts.FunctionLikeDeclaration[] => {
  const out: ts.FunctionLikeDeclaration[] = []
  const go = (n: ts.Node): void => { if (isFn(n) && isHookOrComponent(n)) out.push(n); ts.forEachChild(n, go) }
  go(sf)
  return out
}
const parsed = new Map<string, ts.FunctionLikeDeclaration[]>()
/** The hooks and components of a file, parsed once. */
function parse(file: string, text: string): ts.FunctionLikeDeclaration[] {
  let fns = parsed.get(text)
  if (!fns) parsed.set(text, fns = functionsOf(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)))
  return fns
}

/** The hooks of these files that hand back a value they kept (`return kept.current`, or a name made of it). */
export function keepersIn(files: ReadonlyMap<string, string>): Set<string> {
  const hooks = [...files].flatMap(([file, text]) => parse(file, text).filter((f) => /^use[A-Z]/.test(nameOf(f))))
  const keepers = new Set<string>()
  for (let more = true; more;) {
    more = false
    for (const f of hooks) {
      if (keepers.has(nameOf(f))) continue
      const kept = madeOf(f, [...roots(f, keepers).values()].flat())
      let back = false
      whileDrawing(f, (n) => { if (ts.isReturnStatement(n) && n.expression && !ts.isObjectLiteralExpression(n.expression) && (keepers.has(callee(n.expression)) || reads(n.expression, (x) => kept.has(x)))) back = true })
      if (back) { keepers.add(nameOf(f)); more = true }
    }
  }
  return keepers
}

/** The kept values of `text` that reach the deps of a plain effect, by what keeps them. */
export function keptEffects(file: string, text: string, keepers: ReadonlySet<string>): KeptEffect[] {
  return parse(file, text).flatMap((f) => [...roots(f, keepers)].flatMap(([keeps, names]) => {
    const kept = madeOf(f, names), lines: number[] = []
    whileDrawing(f, (n) => {
      if (!ts.isCallExpression(n) || !EFFECT.test(n.expression.getText()) || !n.arguments[1] || !ts.isArrayLiteralExpression(n.arguments[1])) return
      if (n.arguments[1].elements.some((e) => reads(e, (x) => kept.has(x)))) lines.push(n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1)
    })
    return lines.length ? [{ fn: nameOf(f), keeps, lines }] : []
  }))
}
