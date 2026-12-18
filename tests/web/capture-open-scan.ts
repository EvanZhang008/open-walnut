/**
 * The class "a place in the page that opens a microphone or a camera", read from the source: every
 * use under web/src of the page's one opener (openCapture, web/src/utils/capture-open.ts) and of
 * the browser's own getUserMedia and getDisplayMedia, each call with its first argument as written.
 *
 * The opener is known by the module it comes from, not by the name it is called by: an import
 * under another name and a namespace import are read as the calls they are. A way of writing it
 * that hides what is opened (the function kept in a variable or passed on, a re-export, a dynamic
 * import; the browser's call through .call, .apply, .bind, Reflect or a destructured name; the
 * call written inside a string, as code for a frame, a Blob, eval or new Function) is reported
 * as `indirect`, and capture-open.test.ts fails on any: a new opener is always a plain call that
 * the ratchets below can read.
 *
 * A plugin of the store runs in the same page and cannot import the page's module: its whole
 * folder is read the same way (pluginCaptureCalls), and capture-open.test.ts lists the one call
 * of each plugin that may ask the browser and holds it to the same order.
 *
 * Around the calls themselves, also pinned by capture-open.test.ts: the uses of a wrapper (a
 * function that opens a device for its caller: wrapperUses), every dynamic import whose path is
 * computed (computedImports: the scan cannot tell what it loads), and the page's files that are
 * not modules (rawCaptureMentions: web/index.html and web/public).
 *
 * Four ratchets judge the same members by it, so a new opener meets all four at once:
 *   tests/web/capture-open.test.ts                         no device is asked for in a press's own task
 *   tests/web/mic-constraints-ratchet.test.ts              what each asks for
 *   tests/web/capture-ends-with-its-owner-ratchet.test.ts  each ends with its owner
 *   tests/core/stt-media-hold-ratchet.test.ts              each mic holds the music off
 *
 * What it cannot read: a property name built at run time (`devices[name]()`), a call whose text
 * is put together from pieces ('getUser' + 'Media('), a wrapper reached under another name, and
 * code that is not in this repository (a plugin from elsewhere, loaded by its address).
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
/** Every kind of source a page can ship (the ratchets this scan took over read .ts, .tsx, .js, .jsx and .mjs). No name is left out: tests live under tests/. */
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
/** The browser's call written as text: code inside a string runs once it is given to a frame, a Blob, eval or new Function. */
const CALL_IN_TEXT = /\b(getUserMedia|getDisplayMedia)\s*(\?\.)?\s*\(/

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

/** The source files under `dir`. `built` names a folder of build output to leave out (a plugin's dist, made from the sources read here). */
function walk(dir: string, built: string | null = null, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === built) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, built, out)
    else if (SOURCE_FILE.test(entry.name)) out.push(full)
  }
  return out
}

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS

const relative = (full: string): string => path.relative(ROOT, full).split(path.sep).join('/')
/** The page's own sources, and each store plugin's whole folder but its build output. */
const pageFiles = (): string[] => walk(path.join(ROOT, 'web/src'))
const pluginFiles = (): string[] => {
  const store = path.join(ROOT, 'plugin-store')
  return fs.readdirSync(store, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => walk(path.join(store, entry.name), 'dist'))
}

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
    // The browser's call written inside a string, a template or markup text: code for somewhere this scan cannot follow.
    if (ts.isStringLiteralLike(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n) || ts.isJsxText(n)) {
      const written = CALL_IN_TEXT.exec(n.text)
      if (written) indirect(written[1] as CaptureFn, n, 'written inside a string: code built at run time (a frame, a Blob, eval, new Function) is not read')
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
  files.flatMap((full) => captureCallsIn(relative(full), fs.readFileSync(full, 'utf8')))

/** Every capture use under web/src. */
export function captureCalls(): CaptureCall[] {
  return scan(pageFiles())
}

/** Every capture use in the store's plugins (each plugin's whole folder, its build output apart). */
export function pluginCaptureCalls(): CaptureCall[] {
  return scan(pluginFiles())
}

/** The files that open a device through the page's opener, however they write it, sorted. */
export function captureOpeners(calls: CaptureCall[] = captureCalls()): string[] {
  return [...new Set(calls.filter((c) => c.fn === 'openCapture').map((c) => c.file))].sort()
}

/**
 * A wrapper opens a device for its caller: it hands its caller's `wanted` on to the opener, so every
 * place that uses one is a member of the class too, with a press of its own to take back. `home` is
 * the file that defines it (an opener the scan already reads); its uses anywhere else are counted.
 */
export const WRAPPERS: ReadonlyArray<{ name: string; home: string; owner: string; member?: string }> = [
  { name: 'VoiceMic.open', home: 'web/src/voice/voice-mic.ts', owner: 'VoiceMic', member: 'open' },
  { name: 'openBrowserMic', home: 'plugin-store/walnut-drawing/src/narration/recorder.ts', owner: 'openBrowserMic' },
]

export interface WrapperUse {
  wrapper: string
  file: string
  /** Called here, or kept, passed on or reached another way (whoever gets it may call it). */
  how: 'call' | 'passed on'
  line: number
}

const inTypePosition = (n: ts.Node): boolean => {
  for (let at: ts.Node | undefined = n.parent; at && !ts.isStatement(at); at = at.parent) if (ts.isTypeNode(at)) return true
  return false
}

/** The uses of a wrapper in one source text, as values (an import, a type and a comment use nothing). */
export function wrapperUsesIn(file: string, source: string): WrapperUse[] {
  const out: WrapperUse[] = []
  const known = WRAPPERS.filter((w) => w.home !== file && source.includes(w.owner))
  if (!known.length) return out
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const visit = (n: ts.Node) => {
    const w = ts.isIdentifier(n) ? known.find((k) => k.owner === n.text) : undefined
    const p = n.parent
    const named = w && !ts.isImportSpecifier(p) && !ts.isImportClause(p) && !ts.isNamespaceImport(p) && !ts.isExportSpecifier(p)
      && !(ts.isPropertyAccessExpression(p) && p.name === n) && !(ts.isPropertyAssignment(p) && p.name === n) && !inTypePosition(n)
    if (w && named) {
      const subject = w.member && ts.isPropertyAccessExpression(p) && p.expression === n && p.name.text === w.member ? p : w.member ? null : n
      const at = subject ? outer(subject) : null
      const called = !!at && ts.isCallExpression(at.parent) && at.parent.expression === at
      out.push({ wrapper: w.name, file, how: called ? 'call' : 'passed on', line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1 })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** Every use of a wrapper in the page and in the store's plugins, outside the file that defines it. */
export function wrapperUses(): WrapperUse[] {
  return [...pageFiles(), ...pluginFiles()].flatMap((full) => wrapperUsesIn(relative(full), fs.readFileSync(full, 'utf8')))
}

/** The lines of one source text that import a module by a computed path: what they load cannot be read. */
export function computedImportsIn(file: string, source: string): number[] {
  if (!/\bimport\s*\(/.test(source)) return []
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const lines: number[] = []
  const visit = (n: ts.Node) => {
    if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && !(n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]))) {
      lines.push(sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return lines
}

/** Every dynamic import of a computed path in the page and in the store's plugins: its file, once for each import, sorted. */
export function computedImports(): string[] {
  return [...pageFiles(), ...pluginFiles()]
    .flatMap((full) => computedImportsIn(relative(full), fs.readFileSync(full, 'utf8')).map(() => relative(full)))
    .sort()
}

/**
 * The page's files that are not modules of web/src (web/index.html, and what web/public serves as
 * it is) and name the browser's capture calls at all, sorted: read as text, since nothing there is
 * a module this scan could follow.
 */
export function rawCaptureMentions(): string[] {
  const served = (dir: string, out: string[] = []): string[] => {
    if (!fs.existsSync(dir)) return out
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) served(full, out)
      else if (/\.(html?|[cm]?js)$/.test(entry.name)) out.push(full)
    }
    return out
  }
  return [path.join(ROOT, 'web/index.html'), ...served(path.join(ROOT, 'web/public'))]
    .filter((full) => fs.existsSync(full) && /getUserMedia|getDisplayMedia/.test(fs.readFileSync(full, 'utf8')))
    .map(relative)
    .sort()
}
