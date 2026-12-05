/**
 * Every row the Threads list and its cards draw on a condition, read from the source with the
 * TypeScript parser: a JSX element is conditional when the path from it up to its JSX parent (or its
 * function) passes a `? :`, an `&&` / `||` / `??`, or a call (a `.map` of a list), or when it is what
 * a function returns after an earlier `return` (a section with nothing in it returns null).
 * Its name: its test id (`data-testid`, or a `testId` prop) when it has one written out, else its tag.
 */
import fs from 'node:fs'
import ts from 'typescript'

export interface CondRow { name: string; line: number }

const nameOf = (el: ts.JsxOpeningLikeElement, sf: ts.SourceFile): string => {
  for (const p of el.attributes.properties) {
    if (!ts.isJsxAttribute(p) || !p.initializer) continue
    const key = p.name.getText(sf)
    if (key !== 'data-testid' && key !== 'testId') continue
    const init = p.initializer
    if (ts.isStringLiteral(init)) return init.text
    if (ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression)) return init.expression.text
  }
  const tag = el.tagName.getText(sf)
  // A plain element with no test id: its first class, written out.
  for (const p of el.attributes.properties) {
    if (!/^[a-z]/.test(tag) || !ts.isJsxAttribute(p) || p.name.getText(sf) !== 'className' || !p.initializer || !ts.isStringLiteral(p.initializer)) continue
    return `${tag}.${p.initializer.text.split(/\s+/)[0]}`
  }
  return tag
}

const isJsx = (n: ts.Node): boolean => ts.isJsxElement(n) || ts.isJsxFragment(n) || ts.isJsxSelfClosingElement(n)
const isFn = (n: ts.Node): n is ts.FunctionLikeDeclaration => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n)

/** The element is drawn on a condition: see the file's comment. */
function conditional(el: ts.Node): boolean {
  for (let n = el.parent; n; n = n.parent) {
    if (isJsx(n) || ts.isJsxOpeningElement(n) || ts.isJsxAttribute(n)) return false
    if (ts.isConditionalExpression(n)) return true
    if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) return true
    if (ts.isCallExpression(n)) return true
    if (ts.isReturnStatement(n)) {
      const fn = (() => { let f: ts.Node | undefined = n.parent; while (f && !isFn(f)) f = f.parent; return f as ts.FunctionLikeDeclaration | undefined })()
      if (!fn?.body || !ts.isBlock(fn.body)) return false
      // An earlier return in the same function (a guard that returns null or another look).
      let earlier = false
      const visit = (x: ts.Node): void => {
        if (earlier || x === n || (isFn(x) && x !== fn)) return
        if (ts.isReturnStatement(x) && x.pos < n.pos) { earlier = true; return }
        ts.forEachChild(x, visit)
      }
      ts.forEachChild(fn.body, visit)
      return earlier
    }
    // A callback's element (a `.map` of a list) is drawn once per item: on a condition.
    if (isFn(n)) return !!n.parent && ts.isCallExpression(n.parent)
    if (ts.isVariableDeclaration(n)) return false
  }
  return false
}

export const conditionalRows = (file: string): CondRow[] => conditionalRowsOf(fs.readFileSync(file, 'utf8'), file)

export function conditionalRowsOf(code: string, file = 'x.tsx'): CondRow[] {
  const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const out: CondRow[] = []
  const visit = (n: ts.Node): void => {
    if ((ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) && conditional(n)) {
      const open = ts.isJsxElement(n) ? n.openingElement : n
      out.push({ name: nameOf(open, sf), line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}
