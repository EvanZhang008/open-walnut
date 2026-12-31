/**
 * The calls of one function in a source text, read by the TypeScript parser: for a guard that says "this
 * handler does X". A character window (`addListener[\s\S]{0,600}releaseIdle`) says it only until someone
 * adds a comment between the two: 2026-12-22, main CI red on a handler that still did its work.
 */
import ts from 'typescript'

const printer = ts.createPrinter({ removeComments: true })

/** Each call whose callee reads `callee` (`ext.alarms.onAlarm.addListener`), whole, without its comments. */
export function callsOf(source: string, callee: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && n.expression.getText(sf) === callee) out.push(printer.printNode(ts.EmitHint.Unspecified, n, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/**
 * Each call of a function whose last name is one of `names`, however it is reached (`write()`, `tm.write()`,
 * `(await import('./tm.js')).write()`), whole, without its comments. An alias under another name is not seen.
 */
export function callsNamed(source: string, names: readonly string[], file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const last = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
      if (names.includes(last)) out.push(printer.printNode(ts.EmitHint.Unspecified, n, sf))
    }
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** What the `catch` of each `try` whose block calls `callee` does, whole, without its comments. */
export function catchesOf(source: string, callee: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const calls = (n: ts.Node): boolean => (ts.isCallExpression(n) && n.expression.getText(sf) === callee) || !!ts.forEachChild(n, calls)
  const walk = (n: ts.Node): void => {
    if (ts.isTryStatement(n) && n.catchClause && calls(n.tryBlock)) out.push(printer.printNode(ts.EmitHint.Unspecified, n.catchClause, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** What each `if` whose condition is a call of `callee` does then, whole, without its comments. */
export function ifsOn(source: string, callee: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isIfStatement(n) && ts.isCallExpression(n.expression) && n.expression.expression.getText(sf) === callee) out.push(printer.printNode(ts.EmitHint.Unspecified, n.thenStatement, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** Each function declared as `name`, whole, without its comments. */
export function functionsOf(source: string, name: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isFunctionDeclaration(n) && n.body && n.name?.getText(sf) === name) out.push(printer.printNode(ts.EmitHint.Unspecified, n, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** What each variable `name` is set to where it is declared, whole, without its comments. */
export function variablesOf(source: string, name: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.initializer && n.name.getText(sf) === name) out.push(printer.printNode(ts.EmitHint.Unspecified, n.initializer, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}

/** What each property `name:` of an object is set to, whole, without its comments. */
export function propertiesOf(source: string, name: string, file = 'source.ts'): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const walk = (n: ts.Node): void => {
    if (ts.isPropertyAssignment(n) && n.name.getText(sf) === name) out.push(printer.printNode(ts.EmitHint.Unspecified, n.initializer, sf))
    ts.forEachChild(n, walk)
  }
  walk(sf)
  return out
}
