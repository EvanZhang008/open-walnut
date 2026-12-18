/**
 * The class "a place in the page that opens a microphone or a camera", read from the source: every
 * use under web/src of the page's one opener (openCapture, web/src/utils/capture-open.ts) and of
 * the browser's own getUserMedia and getDisplayMedia, each call with its first argument as written.
 *
 * The opener is known by the module it comes from, not by the name it is called by: an import
 * under another name and a namespace import are read as the calls they are. A way of writing it
 * that hides what is opened (the function kept in a variable or passed on, a re-export, a dynamic
 * import; the browser's call through .call, .apply, .bind, Reflect or a destructured name) is
 * reported as `indirect`, and capture-open.test.ts fails on any: a new opener is always a plain
 * call that the ratchets below can read.
 *
 * A plugin of the store runs in the same page and cannot import the page's module: its sources
 * are read the same way (pluginCaptureCalls), and capture-open.test.ts lists the one file of each
 * plugin that may ask the browser and holds it to the same order.
 *
 * Four ratchets judge the same members by it, so a new opener meets all four at once:
 *   tests/web/capture-open.test.ts                         no device is asked for in a press's own task
 *   tests/web/mic-constraints-ratchet.test.ts              what each asks for
 *   tests/web/capture-ends-with-its-owner-ratchet.test.ts  each ends with its owner
 *   tests/core/stt-media-hold-ratchet.test.ts              each mic holds the music off
 *
 * What it cannot read: a property name built at run time (`devices[name]()`).
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOT = path.resolve(__dirname, '../..')

/** The module that asks the browser; every other file opens a device through its openCapture. */
export const CAPTURE_OPEN_MODULE = 'web/src/utils/capture-open.ts'
/** An import of that module, however the path is written ('@/utils/capture-open', './capture-open', with or without an extension). */
const CAPTURE_OPEN_SPECIFIER = /(^|\/)capture-open(\.[cm]?[jt]sx?)?$/
/** The opener's name in that module. */
const OPENER = 'openCapture'
const BROWSER_FNS: ReadonlySet<string> = new Set(['getUserMedia', 'getDisplayMedia'])
/** Every kind of source a page can ship (the ratchets this scan took over read the same set). */
const SOURCE_FILE = /\.(ts|tsx|js|jsx|mjs)$/

export type CaptureFn = 'openCapture' | 'getUserMedia' | 'getDisplayMedia'

export interface CaptureCall {
  /** Path from the repository root, with forward slashes. */
  file: string
  fn: CaptureFn
  /** A plain call, or a use the ratchets cannot read (`note` says which). */
  how: 'call' | 'indirect'
  note?: string
  /** A call's first argument as written ('' when it has none, and for an indirect use). */
  firstArg: string
  /** How many arguments a call passes (0 for an indirect use): the opener's second says whether the press still stands. */
  argCount: number
  line: number
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (SOURCE_FILE.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full)
  }
  return out
}

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS

/** The expression itself, outside any parentheses, `!` after it, or cast around it. */
function outer(n: ts.Node): ts.Node {
  let at = n
  while (ts.isParenthesizedExpression(at.parent) || ts.isNonNullExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent
  return at
}

/** Whether `n` is only asked "is it there?": `!x`, `typeof x`, a comparison, the tested side of `&&`, `||`, `?:`, `if`, or the name in `'name' in x`. */
function onlyTested(n: ts.Node): boolean {
  const at = outer(n)
  const p = at.parent
  if (ts.isPrefixUnaryExpression(p) && p.operator === ts.SyntaxKind.ExclamationToken) return true
  if (ts.isTypeOfExpression(p)) return true
  if (ts.isConditionalExpression(p)) return p.condition === at
  if (ts.isIfStatement(p)) return p.expression === at
  if (ts.isBinaryExpression(p)) {
    const op = p.operatorToken.kind
    if (op === ts.SyntaxKind.EqualsEqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsEqualsToken
      || op === ts.SyntaxKind.EqualsEqualsToken || op === ts.SyntaxKind.ExclamationEqualsToken) return true
    if (op === ts.SyntaxKind.InKeyword) return p.left === at
    // The left side of `a && b` is only tested (what comes out is `b`, or a falsy `a`). Its right side, and
    // either side of `a || b` and `a ?? b`, is the value that comes out: tested only when the whole is.
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return p.left === at || onlyTested(p)
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) return onlyTested(p)
  }
  return false
}

/** The capture uses of one source text (a use, never a mention in a comment or in other words). */
export function captureCallsIn(file: string, source: string): CaptureCall[] {
  const out: CaptureCall[] = []
  if (!/capture-open|getUserMedia|getDisplayMedia/.test(source)) return out
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const call = (fn: CaptureFn, c: ts.CallExpression) => out.push({ file, fn, how: 'call', firstArg: c.arguments[0]?.getText(sf) ?? '', argCount: c.arguments.length, line: lineOf(c) })
  const indirect = (fn: CaptureFn, n: ts.Node, note: string) => out.push({ file, fn, how: 'indirect', note, firstArg: '', argCount: 0, line: lineOf(n) })
  /** `expr` is what a call calls: `expr(...)` or `expr?.(...)`. */
  const calledBy = (expr: ts.Node): ts.CallExpression | null => {
    const at = outer(expr)
    return ts.isCallExpression(at.parent) && at.parent.expression === at ? at.parent : null
  }

  // The page's opener, by the module it comes from: the names it has in this file.
  const openers = new Set<string>()
  const namespaces = new Set<string>()
  const importNames = new Set<ts.Node>()
  const fromOpener = (spec: ts.Expression | undefined): boolean => !!spec && ts.isStringLiteralLike(spec) && CAPTURE_OPEN_SPECIFIER.test(spec.text)
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && fromOpener(st.moduleSpecifier) && !st.importClause?.isTypeOnly) {
      const clause = st.importClause
      if (clause?.name) { importNames.add(clause.name); indirect('openCapture', clause.name, 'a default import: the module has none') }
      const named = clause?.namedBindings
      if (named && ts.isNamespaceImport(named)) { namespaces.add(named.name.text); importNames.add(named.name) }
      if (named && ts.isNamedImports(named)) {
        for (const el of named.elements) {
          importNames.add(el.name)
          if (el.propertyName) importNames.add(el.propertyName)
          if (!el.isTypeOnly && (el.propertyName ?? el.name).text === OPENER) openers.add(el.name.text)
        }
      }
    }
    if (ts.isExportDeclaration(st) && fromOpener(st.moduleSpecifier)) indirect('openCapture', st, 're-exported: import it where it opens a device')
  }

  const visit = (n: ts.Node) => {
    // A dynamic import or a require of the opener's module.
    if (ts.isCallExpression(n) && fromOpener(n.arguments[0])
      && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      indirect('openCapture', n, 'a dynamic import: import it at the top of the file')
    }
    // The opener under the name it has here.
    if (ts.isIdentifier(n) && !importNames.has(n) && openers.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      const by = calledBy(n)
      if (by) call('openCapture', by)
      else indirect('openCapture', n, 'kept or passed on instead of called')
    }
    // Through a namespace import: ns.openCapture(...), ns['openCapture'](...); the namespace handed on hides the rest.
    if (ts.isIdentifier(n) && !importNames.has(n) && namespaces.has(n.text) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) {
      const access = n.parent
      const member = ts.isPropertyAccessExpression(access) && access.expression === n ? access.name.text
        : ts.isElementAccessExpression(access) && access.expression === n && ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text
        : null
      if (member === null) indirect('openCapture', n, 'the module kept or passed on as a whole')
      else if (member === OPENER) {
        const by = calledBy(access)
        if (by) call('openCapture', by)
        else indirect('openCapture', access, 'kept or passed on instead of called')
      }
    }
    // The browser's own calls, under their own names.
    if ((ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && BROWSER_FNS.has(n.text)) {
      const fn = n.text as CaptureFn
      const p = n.parent
      const access = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isElementAccessExpression(p) && p.argumentExpression === n) ? p : null
      const subject = access ?? n
      const by = calledBy(subject)
      if (by) call(fn, by)
      else if (!onlyTested(subject)) indirect(fn, n, access ? 'read without being called (.call, .apply, .bind, Reflect, a variable)' : 'named without being called (a destructured or renamed function)')
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out.sort((a, b) => a.line - b.line)
}

const scan = (files: string[]): CaptureCall[] =>
  files.flatMap((full) => captureCallsIn(path.relative(ROOT, full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')))

/** Every capture use under web/src. */
export function captureCalls(): CaptureCall[] {
  return scan(walk(path.join(ROOT, 'web/src')))
}

/** Every capture use in the sources of the store's plugins (plugin-store/<plugin>/src). */
export function pluginCaptureCalls(): CaptureCall[] {
  const store = path.join(ROOT, 'plugin-store')
  return scan(fs.readdirSync(store, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(store, entry.name, 'src')))
    .flatMap((entry) => walk(path.join(store, entry.name, 'src'))))
}

/** The opener's word for "asked at once, the look was drawn long ago" (CaptureWhen in capture-open.ts). */
export const ASKED_AT_ONCE = 'already-drawn'

/** Whether a source text says that word as a value (an argument, a constant), not as a type. */
export function saysAskedAtOnce(file: string, source: string): boolean {
  if (!source.includes(ASKED_AT_ONCE)) return false
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  let said = false
  const visit = (n: ts.Node) => {
    if (ts.isStringLiteralLike(n) && n.text === ASKED_AT_ONCE && !ts.isLiteralTypeNode(n.parent)) said = true
    if (!said) ts.forEachChild(n, visit)
  }
  visit(sf)
  return said
}

/** The files under web/src that ask for a device at once, with no frame to wait for, sorted. */
export function askedAtOnceFiles(): string[] {
  return walk(path.join(ROOT, 'web/src'))
    .filter((full) => saysAskedAtOnce(full, fs.readFileSync(full, 'utf8')))
    .map((full) => path.relative(ROOT, full).split(path.sep).join('/'))
    .sort()
}

/** The files that open a device through the page's opener, however they write it, sorted. */
export function captureOpeners(calls: CaptureCall[] = captureCalls()): string[] {
  return [...new Set(calls.filter((c) => c.fn === 'openCapture').map((c) => c.file))].sort()
}
