/**
 * The class "a place in the page where script changes the page's selection", read from the source.
 *
 * Why it is a class. In WebKit (the Mac app) the caret of a focused text box is part of the page's
 * one selection: script that removes every range, or sets the selection somewhere else, takes the
 * caret out of the box. The box stays focused, keys still reach it, and nothing typed enters it
 * until it is clicked again (2026-12-18: the mic did this when a recording ended without words,
 * and the words typed into the composer after that were lost).
 *
 * The rule the test holds (tests/web/selection-release.test.ts):
 *   a clear is written in one place, releasePageSelection in web/src/utils/selection-release.ts,
 *   which leaves the selection alone while the focus is in a place the person types in. A clear
 *   is a call that leaves the page with no selection: removeAllRanges, removeRange or empty with
 *   no range put back on the page's selection right after, and collapse or setPosition given
 *   null (or undefined) for its node;
 *   every other change (a selection set somewhere: addRange, setBaseAndExtent, a removeAllRanges
 *   with its addRange right after) is listed there by the function it is written in, with why it
 *   cannot take the caret out of a box being typed in.
 * So a new place that changes the selection fails until it clears through the one door or, when
 * it sets the selection somewhere, is listed with its reason. A clear is never listed.
 *
 * What is read: the page's sources and the plugins this repository holds (the files
 * capture-open-scan.ts reads), as code and as text inside strings; and, as text, the files the
 * page serves as they are (web/index.html, web/public) and the server's sources (src), where
 * script for a framed page is kept as text.
 *
 * What it cannot read:
 *   empty, collapse, extend, modify and setPosition on a selection that was not taken from
 *   getSelection() in the same file nor typed `Selection` there (the names are shared with ranges
 *   and with the notes editor's own objects, so they are read only on a receiver known to be the
 *   page's selection);
 *   a collapse or setPosition whose node is null only when it runs (`sel.collapse(node)` with a
 *   node that may be null): it is read as the selection set somewhere;
 *   a clear whose next two statements set another document's selection (a framed page's): it is
 *   read as a move of this one;
 *   a removeRange of one range of several (only an engine that keeps several ranges has that, and
 *   the app runs in none): it is read as a clear;
 *   a method name built at run time (`sel[name]()`), and a selection method reached through
 *   Reflect or another object that holds it;
 *   other ways to take a caret out of a box: blur(), a focus moved elsewhere, a range of the live
 *   selection changed in place, document.execCommand;
 *   code that is not in this repository.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { insideOf, scannedFiles } from './capture-open-scan'

const ROOT = path.resolve(__dirname, '../..')

/** Where the one clear is written. */
export const RELEASE_MODULE = 'web/src/utils/selection-release.ts'
export const RELEASE = 'releasePageSelection'

/** Methods only a Selection has: read on any receiver. */
const ALWAYS = new Set(['removeAllRanges', 'removeRange', 'addRange', 'setBaseAndExtent', 'selectAllChildren', 'collapseToStart', 'collapseToEnd', 'deleteFromDocument'])
/** Methods a Selection shares its names with: read only on a receiver known to be the page's selection. */
const BY_RECEIVER = new Set(['empty', 'collapse', 'extend', 'modify', 'setPosition'])
/** A clear: every range goes (the engines the app runs in keep one range, so removing it is removing all). */
const CLEARS = new Set(['removeAllRanges', 'removeRange', 'empty'])
/** A clear too when its node is null: the selection collapsed to nothing. */
const TO_NOTHING = new Set(['collapse', 'setPosition'])
/** A range put back, or the selection set somewhere: after a clear, it makes the pair a move. */
const SETS = new Set(['addRange', 'setBaseAndExtent', 'selectAllChildren', 'collapse', 'extend', 'setPosition'])
/** The same names inside text (script kept in a string, a served file). */
const IN_TEXT = /\b(removeAllRanges|removeRange|addRange|setBaseAndExtent|selectAllChildren|collapseToStart|collapseToEnd|deleteFromDocument)\b|getSelection\(\)\s*(\?\.|\.)\s*(empty|collapse|extend|modify|setPosition)\b/g

export interface SelectionChange {
  file: string
  line: number
  /** The function it is written in. */
  inside: string
  method: string
  /**
   * clears: every range is removed and none is put back right after.
   * moves: the selection is set somewhere (a clear with its new range right after counts as one).
   * named: the method is taken and not called there (kept, bound, passed on): what it does cannot be read.
   * text: named inside a string, a template or markup text.
   */
  how: 'clears' | 'moves' | 'named' | 'text'
}

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS

/** The expression itself, inside any parentheses, `!` after it, or cast around it. */
function inner(n: ts.Expression): ts.Expression {
  let at = n
  while (ts.isParenthesizedExpression(at) || ts.isNonNullExpression(at) || ts.isAsExpression(at)) at = at.expression
  return at
}

const isGetSelectionCall = (n: ts.Node): boolean =>
  ts.isCallExpression(n) && ((ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'getSelection')
    || (ts.isIdentifier(n.expression) && n.expression.text === 'getSelection'))

function holdsGetSelection(n: ts.Node | undefined): boolean {
  if (!n) return false
  if (isGetSelectionCall(n)) return true
  return !!ts.forEachChild(n, (child) => holdsGetSelection(child) || undefined)
}

/** The names of this file's variables and parameters that hold the page's selection: given a getSelection() call, or typed Selection. */
function selectionNames(sf: ts.SourceFile): Set<string> {
  const names = new Set<string>()
  const visit = (n: ts.Node): void => {
    if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name)) {
      if (holdsGetSelection(n.initializer) || (n.type && /\bSelection\b/.test(n.type.getText(sf)))) names.add(n.name.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return names
}

/** Every change of the selection written in one file. */
export function selectionChangesIn(file: string, source: string): SelectionChange[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const names = selectionNames(sf)
  const out: SelectionChange[] = []
  const lineOf = (n: ts.Node): number => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const isSelection = (receiver: ts.Expression): boolean => {
    const r = inner(receiver)
    return isGetSelectionCall(r) || (ts.isIdentifier(r) && names.has(r.text))
  }
  /** A method name read as the page's selection's: one only a selection has, or a shared one on a receiver known to be it. */
  const onSelection = (method: string, receiver: ts.Expression): boolean =>
    ALWAYS.has(method) || (BY_RECEIVER.has(method) && isSelection(receiver))
  /** The method this node calls and what it is called on, or null (a call of something else, or no call). */
  const methodCall = (n: ts.Node): { method: string; receiver: ts.Expression; call: ts.CallExpression } | null => {
    if (!ts.isCallExpression(n)) return null
    const callee = inner(n.expression)
    if (ts.isPropertyAccessExpression(callee)) return { method: callee.name.text, receiver: callee.expression, call: n }
    if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) return { method: callee.argumentExpression.text, receiver: callee.expression, call: n }
    return null
  }
  /** `null` or `undefined` written as an argument: the node of a collapse that leaves no selection. */
  const isNothing = (arg: ts.Expression | undefined): boolean => {
    if (!arg) return false
    const a = inner(arg)
    return a.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(a) && a.text === 'undefined')
  }
  /** Does this call leave the page with no selection? */
  const leavesNothing = (method: string, call: ts.CallExpression): boolean =>
    CLEARS.has(method) || (TO_NOTHING.has(method) && isNothing(call.arguments[0]))
  /**
   * Is the page's selection set somewhere in this statement? A shared name counts only on the
   * page's selection: `range.collapse(true)` or `Base.extend({})` after a clear puts nothing back.
   */
  const setsSelection = (n: ts.Node): boolean => {
    const c = methodCall(n)
    if (c && SETS.has(c.method) && onSelection(c.method, c.receiver) && !leavesNothing(c.method, c.call)) return true
    return !!ts.forEachChild(n, (child) => setsSelection(child) || undefined)
  }
  /** After a clear: is a range put back in what is left of its statement list (the next two statements)? */
  const putBackRightAfter = (call: ts.Node): boolean => {
    let statement: ts.Node = call
    while (statement.parent && !ts.isBlock(statement.parent) && !ts.isSourceFile(statement.parent) && !ts.isCaseClause(statement.parent) && !ts.isDefaultClause(statement.parent)) {
      // The whole body of a function with no braces: nothing comes right after it.
      if (ts.isFunctionLike(statement.parent)) return false
      statement = statement.parent
    }
    const list = (statement.parent as ts.Block | ts.SourceFile | ts.CaseClause | ts.DefaultClause | undefined)?.statements
    if (!list) return false
    const at = list.indexOf(statement as ts.Statement)
    return at >= 0 && list.slice(at + 1, at + 3).some((s) => setsSelection(s))
  }
  const visit = (n: ts.Node): void => {
    const access = ts.isPropertyAccessExpression(n) ? { name: n.name.text, receiver: n.expression }
      : ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) ? { name: n.argumentExpression.text, receiver: n.expression }
        : null
    if (access && onSelection(access.name, access.receiver)) {
      let top: ts.Node = n
      while (ts.isParenthesizedExpression(top.parent) || ts.isNonNullExpression(top.parent) || ts.isAsExpression(top.parent)) top = top.parent
      const call = ts.isCallExpression(top.parent) && top.parent.expression === top ? top.parent : null
      // A shared name that is only read (the notes editor's `selection.empty` is a flag) is no change.
      if (call || ALWAYS.has(access.name)) {
        const how: SelectionChange['how'] = !call ? 'named'
          : leavesNothing(access.name, call) && !putBackRightAfter(call) ? 'clears' : 'moves'
        out.push({ file, line: lineOf(n), inside: insideOf(n), method: access.name, how })
      }
    }
    // A method taken out of the selection by name (`const { removeAllRanges } = sel`): kept, not called there.
    if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent)) {
      const taken = n.propertyName ?? n.name
      if ((ts.isIdentifier(taken) || ts.isStringLiteralLike(taken)) && ALWAYS.has(taken.text)) out.push({ file, line: lineOf(n), inside: insideOf(n), method: taken.text, how: 'named' })
    }
    if ((ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n))
      && !ts.isLiteralTypeNode(n.parent) && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent)
      && !(ts.isElementAccessExpression(n.parent) && n.parent.argumentExpression === n)) {
      for (const m of n.getText(sf).matchAll(IN_TEXT)) out.push({ file, line: lineOf(n), inside: insideOf(n), method: m[1] ?? m[3]!, how: 'text' })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out.sort((a, b) => a.line - b.line)
}

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Every change of the selection in the page's sources and the plugins'. */
export function selectionChanges(): SelectionChange[] {
  const { page, plugins } = scannedFiles()
  return [...page, ...plugins].flatMap((file) => selectionChangesIn(file, read(file)))
}

/** How many times each of the page's and the plugins' files calls the door, by file. */
export function releaseCalls(): Record<string, number> {
  const { page, plugins } = scannedFiles()
  const out: Record<string, number> = {}
  for (const file of [...page, ...plugins]) {
    const source = read(file)
    if (!source.includes(RELEASE)) continue
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
    let n = 0
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === RELEASE) n++
      ts.forEachChild(node, visit)
    }
    visit(sf)
    if (n) out[file] = n
  }
  return out
}

/** `file inside: method`, one line for each change, sorted: what the test's lists are written in. */
export const changeLabel = (c: SelectionChange): string => `${c.file} ${c.inside}: ${c.method}`

/**
 * Files that are not read as code and name a change of the selection at all, with how many times:
 * what the page serves as it is (web/index.html, web/public) and the server's sources (script for
 * a framed page is text there).
 */
export function selectionChangeMentions(): Record<string, number> {
  const files: string[] = []
  const walk = (dir: string, keep: RegExp): void => {
    if (!fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules') continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full, keep)
      else if (keep.test(entry.name)) files.push(full)
    }
  }
  walk(path.join(ROOT, 'web/public'), /\.(html?|[cm]?js)$/)
  walk(path.join(ROOT, 'src'), /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/)
  files.push(path.join(ROOT, 'web/index.html'))
  const out: Record<string, number> = {}
  for (const full of files) {
    if (!fs.existsSync(full)) continue
    const n = [...fs.readFileSync(full, 'utf8').matchAll(IN_TEXT)].length
    if (n) out[path.relative(ROOT, full).split(path.sep).join('/')] = n
  }
  return out
}
