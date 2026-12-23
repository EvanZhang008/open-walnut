/**
 * Finds the state setters handed a function that may give back the value it was given:
 *
 *   setOpen((prev) => (prev === next ? prev : next))
 *   setRows((prev) => { if (!changed) return prev; return next })
 *   setRows((prev) => keepEqual(prev, next))
 *
 * React keeps such a call in the hook's queue even when nothing changed, and runs the component
 * once more for it later (web/src/hooks/useSetOnChange.ts tells the rule).
 *
 * A setter is a call of a `setX` name (`setX(…)`, `api.setX(…)`), whoever made it: a store's own
 * `setX` that takes a function counts too. The function gives its value back when a value it
 * returns is its first parameter, through parentheses, a cast, either branch of `a ? b : c`,
 * either side of `a && b` / `a || b` / `a ?? b`, or a helper named keep…, kept… or same… that is
 * handed the parameter. Not seen: an updater made elsewhere and passed by name, and a copy of the
 * parameter in a variable. Over the TypeScript AST, so comments and strings never count.
 * Used by tests/web/handed-back-setter-ratchet.test.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { webSources } from './render-closure-scan'

const EITHER_SIDE = new Set([ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken])

const nameOf = (callee: ts.Expression): string => (ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '')

/** Whether this returned value may be the parameter `name` itself. */
function givesBack(e: ts.Expression, name: string): boolean {
  if (ts.isIdentifier(e)) return e.text === name
  if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isNonNullExpression(e)) return givesBack(e.expression, name)
  if (ts.isConditionalExpression(e)) return givesBack(e.whenTrue, name) || givesBack(e.whenFalse, name)
  if (ts.isBinaryExpression(e) && EITHER_SIDE.has(e.operatorToken.kind)) return givesBack(e.left, name) || givesBack(e.right, name)
  if (ts.isCallExpression(e)) return /^(?:keep|kept|same)(?:[A-Z]|$)/.test(nameOf(e.expression)) && e.arguments.some((arg) => givesBack(arg, name))
  return false
}

/** The values a function returns: its concise body, or its own return statements. */
function returned(fn: ts.ArrowFunction | ts.FunctionExpression): ts.Expression[] {
  if (!ts.isBlock(fn.body)) return [fn.body]
  const out: ts.Expression[] = []
  const visit = (n: ts.Node) => {
    if (ts.isFunctionLike(n) || ts.isClassLike(n)) return
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression)
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(fn.body, visit)
  return out
}

/** The lines of the setter calls that may hand their value back. */
export function handedBackSetters(fileName: string, text: string): number[] {
  if (!/\bset[A-Z]\w*\(/.test(text)) return []
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const lines: number[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && /^set[A-Z]/.test(nameOf(n.expression))) {
      const fn = n.arguments[0]
      const param = fn && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? fn.parameters[0]?.name : undefined
      if (fn && param && ts.isIdentifier(param) && returned(fn as ts.ArrowFunction | ts.FunctionExpression).some((e) => givesBack(e, param.text))) {
        lines.push(sf.getLineAndCharacterOfPosition(n.getStart()).line + 1)
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return lines
}

/** `file -> lines` for every source of web/src with such a call. */
export function handedBackRows(root: string): Record<string, number[]> {
  const rows: Record<string, number[]> = {}
  for (const rel of webSources(root)) {
    const lines = handedBackSetters(rel, fs.readFileSync(path.join(root, rel), 'utf8'))
    if (lines.length) rows[rel] = lines
  }
  return rows
}
