/**
 * Finds the reads of the notes index (src/core/notes-index.ts) that do not ask first whether it is whole, over the
 * TypeScript AST. Used by tests/web/routes/notes-index-not-ready.test.ts.
 *
 * A read is any use of one of the index's read functions: a call, or the function handed on as a
 * value, under its own name, under the name an import gives it, or as a member (`index.tagCounts`).
 * A function of the module itself that reads the index for its caller counts as one when it is named
 * in `helpers`; others are not followed.
 * It asks first when `await notesIndexReady()` stands before it as a statement of its own in a function it
 * is written in, in no branch or loop; one in a `try` holds for that block alone. A read is named by the nearest named
 * function or route handler around it (`get /tags: tagCounts`).
 */
import ts from 'typescript'

const ROUTE_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'all', 'use'])

const parse = (source: string) => ts.createSourceFile('scan.ts', source, ts.ScriptTarget.Latest, true)

/** The names of the functions a module exports. */
export function exportedFunctions(source: string): string[] {
  return parse(source).statements
    .filter((s): s is ts.FunctionDeclaration => ts.isFunctionDeclaration(s) && !!s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
    .flatMap((s) => (s.name ? [s.name.text] : []))
}

/** The nodes around a node, the nearest first. */
function around(node: ts.Node): ts.Node[] {
  const out: ts.Node[] = []
  for (let n = node.parent; n; n = n.parent) out.push(n)
  return out
}

function nameOf(fn: ts.Node): string | null {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return fn.name.getText()
  const at = fn.parent
  if (ts.isVariableDeclaration(at) || ts.isPropertyAssignment(at)) return at.name.getText()
  if (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression) && ROUTE_METHODS.has(at.expression.name.text)) {
    const route = at.arguments[0]
    if (route && ts.isStringLiteralLike(route)) return `${at.expression.name.text} ${route.text}`
  }
  return null
}

/** What an `await notesIndexReady()` holds from there on (its function, or the `try` it is in), or null in a branch. */
function heldBy(wait: ts.AwaitExpression): ts.Node | null {
  if (!ts.isExpressionStatement(wait.parent)) return null
  for (let n: ts.Node = wait.parent.parent; n; n = n.parent) {
    if (ts.isFunctionLike(n)) return n
    if (!ts.isBlock(n)) return null
    if (ts.isTryStatement(n.parent)) return n
  }
  return null
}

/** Each read of `reads` in `source` with no such question before it, as `function: read`, in source order. */
export function readsWithoutAsking(source: string, reads: ReadonlySet<string>, helpers: ReadonlySet<string> = new Set()): string[] {
  const file = parse(source)
  const local = new Map<string, string>()
  const waits: Array<{ held: ts.Node; at: number }> = []
  const collect = (n: ts.Node): void => {
    if ((ts.isImportSpecifier(n) || ts.isBindingElement(n)) && ts.isIdentifier(n.name)) {
      const from = (n.propertyName ?? n.name).getText()
      if (reads.has(from)) local.set(n.name.text, from)
    }
    if (ts.isFunctionDeclaration(n) && n.name && helpers.has(n.name.text)) local.set(n.name.text, n.name.text)
    if (ts.isAwaitExpression(n) && ts.isCallExpression(n.expression) && /(?:^|\.)notesIndexReady$/.test(n.expression.expression.getText())) {
      const held = heldBy(n)
      if (held) waits.push({ held, at: n.getStart() })
    }
    ts.forEachChild(n, collect)
  }
  collect(file)

  const out: string[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && !ts.isImportSpecifier(n.parent) && !ts.isBindingElement(n.parent)
      && !(ts.isFunctionDeclaration(n.parent) && n.parent.name === n)) {
      const member = ts.isPropertyAccessExpression(n.parent) && n.parent.name === n
      const read = member ? (reads.has(n.text) ? n.text : undefined) : local.get(n.text)
      if (read) {
        const outer = around(n)
        if (!waits.some((w) => w.at < n.getStart() && outer.includes(w.held))) {
          out.push(`${outer.filter(ts.isFunctionLike).map(nameOf).find((name) => name) ?? 'the module'}: ${read}`)
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(file)
  return out
}
