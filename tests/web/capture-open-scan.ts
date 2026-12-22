/**
 * The class "a place in the page that opens a microphone or a camera", read from the source: every
 * use of the page's one opener (openCapture, web/src/utils/capture-open.ts) and of the browser's
 * own getUserMedia and getDisplayMedia, each call with its first argument as written and the
 * function it is written in.
 *
 * What is read. The page: web/src, and the build's own files beside it (web/*.ts, Vite plugins
 * that write script into index.html as the page is built). The plugins this repository holds
 * (plugin-store, examples/plugins), which run in the same page and cannot import the page's
 * module: each plugin's whole folder but its build output and its own tests.
 *
 * The opener is known by the module it comes from, not by the name it is called by: an import
 * under another name and a namespace import are read as the calls they are. A way of writing it
 * that hides what is opened is reported as `indirect`, and capture-open.test.ts fails on any, so
 * a new opener is always a plain call the ratchets below can read:
 *   the opener kept in a variable or passed on, a re-export, a dynamic import;
 *   the browser's call through .call, .apply, .bind, Reflect or a destructured name;
 *   the browser's call written out inside a string, a template or markup text (code for a frame,
 *   a Blob, eval or new Function): the name followed by `(`, `?.(`, a closing bracket and `(`,
 *   or .call, .apply, .bind.
 *
 * Around the calls themselves, also pinned by capture-open.test.ts:
 *   the uses of a wrapper, a function that opens a device for its caller (wrapperUses): under its
 *   own name or the name an import gives it, through a namespace import, re-exported by name or
 *   by `export *`, exported again, imported at run time, or as the parent of a class;
 *   every dynamic import whose path is computed (computedImports: what it loads cannot be read);
 *   the page's files that are not modules (rawCaptureMentions: web/index.html and web/public);
 *   a plugin's shipped file that imports one of its tests (pluginTestImports).
 *
 * pressSites() puts the two together: every place a press reaches a device from, by the function
 * it is written in. tests/web/capture-press-taken-back.test.ts has one case for each, and the
 * device's stand-in there says which place asked (siteAskedFrom).
 *
 * Four ratchets judge the same members by it, so a new opener meets all four at once:
 *   tests/web/capture-open.test.ts                         no device is asked for in a press's own task
 *   tests/web/mic-constraints-ratchet.test.ts              what each asks for
 *   tests/web/capture-ends-with-its-owner-ratchet.test.ts  each ends with its owner
 *   tests/core/stt-media-hold-ratchet.test.ts              each mic holds the music off
 *
 * What it cannot read, and no ratchet holds:
 *   a property name built at run time (`devices[name]()`);
 *   inside a string: a call whose text is put together from pieces ('getUser' + 'Media('), and
 *   the name handed to something else (Reflect.apply, a destructuring) and not called there;
 *   a wrapper that is not in WRAPPERS (the list is kept by hand: a new function that opens a
 *   device for its caller is found as an opener, and is a wrapper only once it is listed), and a
 *   wrapper reached through a file that re-exports it (the re-export itself is reported; the
 *   files that import from it are not followed);
 *   who calls a wrapper that was handed on (the plugin's openBrowserMic is given to its recorder
 *   as `openMic`): the handing on is listed, the call is not;
 *   code that is not in this repository (a plugin from elsewhere, loaded by its address).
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
/** Every kind of source a page can ship (the ratchets this scan took over read .ts, .tsx, .js, .jsx and .mjs). Under web/ no name is left out: its tests live under tests/. */
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/
/**
 * The browser's call written out as text: code inside a string runs once it is given to a frame, a
 * Blob, eval or new Function. The name, then `(` or `?.(`, also after the bracket that closes
 * `['getUserMedia']`, or .call, .apply, .bind.
 */
const CALL_IN_TEXT = /\b(getUserMedia|getDisplayMedia)\b\s*(['"`]\s*\])?\s*(\?\.)?\s*(\(|\.\s*(call|apply|bind)\b)/
/** A plugin's own tests, as a path or as an import: a folder named tests, or a file named *.test.*. */
const PLUGIN_TEST = /(^|\/)tests\/|\.test(\.[cm]?[jt]sx?)?$/
/** The folders that hold this repository's plugins, one folder for each plugin. */
const PLUGIN_ROOTS = ['plugin-store', 'examples/plugins']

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
  /** The lines the use is written on, first and last. */
  line: number
  endLine: number
  /** The function it is written in (insideOf). */
  inside: string
}

/** The source files under `dir`, node_modules apart. `skip` says which entries are left out. */
function walk(dir: string, skip: (full: string, entry: fs.Dirent) => boolean = () => false, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.name === 'node_modules' || skip(full, entry)) continue
    if (entry.isDirectory()) walk(full, skip, out)
    else if (SOURCE_FILE.test(entry.name)) out.push(full)
  }
  return out
}

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith('.tsx') ? ts.ScriptKind.TSX : file.endsWith('.jsx') ? ts.ScriptKind.JSX : /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS

const relative = (full: string): string => path.relative(ROOT, full).split(path.sep).join('/')
const read = (full: string): string => fs.readFileSync(full, 'utf8')

/** The page's own sources: web/src, and the build's own files beside it. */
const pageFiles = (): string[] => {
  const web = path.join(ROOT, 'web')
  const build = fs.readdirSync(web, { withFileTypes: true })
    .filter((entry) => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map((entry) => path.join(web, entry.name))
  return [...walk(path.join(web, 'src')), ...build]
}

/** Whether a path inside a plugin's folder is one of its own tests (left out; pluginTestImports holds that nothing shipped imports one). */
export const isPluginTest = (pathInPlugin: string): boolean => PLUGIN_TEST.test(pathInPlugin)

/** Each plugin's whole folder but its build output (its own dist, made from the sources read here) and its tests. */
const pluginFiles = (): string[] => PLUGIN_ROOTS.flatMap((root) => {
  const dir = path.join(ROOT, root)
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).flatMap((entry) => {
    const folder = path.join(dir, entry.name)
    return walk(folder, (full, e) => (e.isDirectory() && full === path.join(folder, 'dist'))
      || isPluginTest(path.relative(folder, full).split(path.sep).join('/') + (e.isDirectory() ? '/' : '')))
  })
})

/**
 * The name of the function a node is written in: its own, or for an unnamed one the variable or
 * property it is given to, also through a call that wraps it (useCallback). A callback given to
 * nothing with a name is named by the function around it.
 */
export function insideOf(n: ts.Node): string {
  for (let at: ts.Node | undefined = n.parent; at; at = at.parent) {
    if (ts.isConstructorDeclaration(at)) return 'constructor'
    if (!ts.isFunctionDeclaration(at) && !ts.isFunctionExpression(at) && !ts.isArrowFunction(at) && !ts.isMethodDeclaration(at) && !ts.isGetAccessor(at) && !ts.isSetAccessor(at)) continue
    if (!ts.isArrowFunction(at) && at.name) return at.name.getText()
    let up: ts.Node = at
    while (ts.isParenthesizedExpression(up.parent) || ts.isCallExpression(up.parent) || ts.isAwaitExpression(up.parent) || ts.isVoidExpression(up.parent) || ts.isAsExpression(up.parent)) up = up.parent
    const holder = up.parent
    if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name.text
    if ((ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) && (ts.isIdentifier(holder.name) || ts.isStringLiteralLike(holder.name))) return holder.name.text
  }
  return '(top level)'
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

/** The lines a node is written on, first and last, counted from 1. */
const linesOf = (sf: ts.SourceFile, n: ts.Node): { line: number; endLine: number } => ({
  line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
  endLine: sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1,
})

/** The capture uses of one source text (a use, never a mention in a comment or in other words). */
export function captureCallsIn(file: string, source: string): CaptureCall[] {
  const out: CaptureCall[] = []
  if (!/capture-open|getUserMedia|getDisplayMedia/.test(source)) return out
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const where = (n: ts.Node) => ({ ...linesOf(sf, n), inside: insideOf(n) })
  const call = (fn: CaptureFn, c: ts.CallExpression) => out.push({ file, fn, how: 'call', firstArg: c.arguments[0]?.getText(sf) ?? '', argCount: c.arguments.length, ...where(c) })
  const indirect = (fn: CaptureFn, n: ts.Node, note: string) => out.push({ file, fn, how: 'indirect', note, firstArg: '', argCount: 0, ...where(n) })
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
      if (written) indirect(written[1] as CaptureFn, n, 'written inside a string: code built at run time (a frame, a Blob, eval, new Function) is not read. Words about the call, not code: leave out the parentheses')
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
  files.flatMap((full) => captureCallsIn(relative(full), read(full)))

/** The files that are read, from the repository root: the page's and the plugins'. */
export function scannedFiles(): { page: string[]; plugins: string[] } {
  return { page: pageFiles().map(relative), plugins: pluginFiles().map(relative) }
}

/** Every capture use in the page's own sources. */
export function captureCalls(): CaptureCall[] {
  return scan(pageFiles())
}

/** Every capture use in the plugins this repository holds (each plugin's whole folder, its build output and its tests apart). */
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
 * Kept by hand: a function becomes a wrapper when it is listed here.
 */
export const WRAPPERS: ReadonlyArray<Wrapper> = [
  { name: 'VoiceMic.open', home: 'web/src/voice/voice-mic.ts', owner: 'VoiceMic', member: 'open' },
  { name: 'openBrowserMic', home: 'plugin-store/walnut-drawing/src/narration/recorder.ts', owner: 'openBrowserMic' },
]
interface Wrapper { name: string; home: string; owner: string; member?: string }

export interface WrapperUse {
  wrapper: string
  file: string
  /** Called here, or kept, passed on, exported again, made the parent of a class, or reached another way (whoever gets it may call it). */
  how: 'call' | 'passed on'
  line: number
  endLine: number
  inside: string
}

/** Inside a type, where nothing is used as a value. A class's `extends` is a value: the class gets what its parent has. */
const inTypePosition = (n: ts.Node): boolean => {
  for (let at: ts.Node | undefined = n.parent; at && !ts.isStatement(at); at = at.parent) {
    if (ts.isExpressionWithTypeArguments(at) && ts.isHeritageClause(at.parent) && at.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(at.parent.parent)) return false
    if (ts.isTypeNode(at)) return true
  }
  return false
}

const withoutExtension = (p: string): string => p.replace(/\.[cm]?[jt]sx?$/, '')
/** Whether an import written `spec` in `file` names the module `home` (a relative path, or the page's `@/` for web/src). */
function importsModule(file: string, spec: string, home: string): boolean {
  const target = spec.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(file), spec))
    : spec.startsWith('@/') ? `web/src/${spec.slice(2)}` : null
  return target !== null && withoutExtension(target) === withoutExtension(home)
}

/** A cheap first look: the wrapper's home written as the end of an import path. */
const importHint = (w: Wrapper): RegExp => new RegExp(`['"\`/]${path.posix.basename(withoutExtension(w.home)).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\.[cm]?[jt]sx?)?['"\`]`)

/** The uses of a wrapper in one source text, as values (a plain import, a type and a comment use nothing). */
export function wrapperUsesIn(file: string, source: string): WrapperUse[] {
  const out: WrapperUse[] = []
  const others = WRAPPERS.filter((w) => w.home !== file)
  if (!others.some((w) => source.includes(w.owner) || importHint(w).test(source))) return out
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const use = (w: Wrapper, how: WrapperUse['how'], n: ts.Node) => out.push({ wrapper: w.name, file, how, ...linesOf(sf, n), inside: insideOf(n) })
  const homeOf = (spec: ts.Node | undefined): Wrapper | undefined =>
    spec && ts.isStringLiteralLike(spec) ? others.find((w) => importsModule(file, spec.text, w.home)) : undefined

  // The names a wrapper's owner has in this file: its own, the one an import from its home gives it,
  // and behind a namespace import of its home.
  const names = new Map<string, Wrapper>(others.map((w) => [w.owner, w]))
  const namespaces = new Map<string, Wrapper>()
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && !st.importClause?.isTypeOnly) {
      const w = homeOf(st.moduleSpecifier)
      const named = st.importClause?.namedBindings
      if (w && named && ts.isNamespaceImport(named)) namespaces.set(named.name.text, w)
      if (w && named && ts.isNamedImports(named)) {
        for (const el of named.elements) if (!el.isTypeOnly && (el.propertyName ?? el.name).text === w.owner) names.set(el.name.text, w)
      }
    }
    // Exported again from its home, by name or with everything else: whoever imports this file reaches the wrapper.
    if (ts.isExportDeclaration(st) && !st.isTypeOnly) {
      const w = homeOf(st.moduleSpecifier)
      const clause = st.exportClause
      if (w && (!clause || ts.isNamespaceExport(clause) || clause.elements.some((el) => !el.isTypeOnly && (el.propertyName ?? el.name).text === w.owner))) use(w, 'passed on', st)
    }
  }

  /** `owner` is the wrapper's owner as written here: called through its member (or itself), or anything else. */
  const record = (w: Wrapper, owner: ts.Node) => {
    let subject: ts.Node | null = owner
    if (w.member) {
      const at = outer(owner)
      const p = at.parent
      subject = ts.isPropertyAccessExpression(p) && p.expression === at && p.name.text === w.member ? p
        : ts.isElementAccessExpression(p) && p.expression === at && ts.isStringLiteralLike(p.argumentExpression) && p.argumentExpression.text === w.member ? p
        : null
    }
    const at = subject ? outer(subject) : null
    const called = at && ts.isCallExpression(at.parent) && at.parent.expression === at ? at.parent : null
    use(w, called ? 'call' : 'passed on', called ?? owner)
  }

  const visit = (n: ts.Node) => {
    // Its home imported at run time.
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))) {
      const w = homeOf(n.arguments[0])
      if (w) use(w, 'passed on', n)
    }
    if (ts.isIdentifier(n)) {
      const p = n.parent
      const declared = ts.isImportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)
        || (ts.isExportSpecifier(p) && !!p.parent.parent.moduleSpecifier)
        || (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n)
      if (!declared && !inTypePosition(n)) {
        const w = names.get(n.text)
        if (w) record(w, n)
        const behind = namespaces.get(n.text)
        if (behind) {
          // ns.Owner is the owner; the namespace kept or handed on as a whole hides what is done with it.
          const member = ts.isPropertyAccessExpression(p) && p.expression === n ? p.name.text
            : ts.isElementAccessExpression(p) && p.expression === n && ts.isStringLiteralLike(p.argumentExpression) ? p.argumentExpression.text
            : null
          if (member === null) use(behind, 'passed on', n)
          else if (member === behind.owner) record(behind, p)
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out.sort((a, b) => a.line - b.line)
}

/** Every use of a wrapper in the page and in the plugins, outside the file that defines it. */
export function wrapperUses(): WrapperUse[] {
  return [...pageFiles(), ...pluginFiles()].flatMap((full) => wrapperUsesIn(relative(full), read(full)))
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

/** Every dynamic import of a computed path in the page and in the plugins: its file, once for each import, sorted. */
export function computedImports(): string[] {
  return [...pageFiles(), ...pluginFiles()]
    .flatMap((full) => computedImportsIn(relative(full), read(full)).map(() => relative(full)))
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

/** The modules one source text imports by a written path: import, export from, import() and require. */
function importedPathsIn(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file))
  const out: string[] = []
  const visit = (n: ts.Node) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteralLike(n.moduleSpecifier)) out.push(n.moduleSpecifier.text)
    if (ts.isCallExpression(n) && (n.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(n.expression) && n.expression.text === 'require'))
      && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])) out.push(n.arguments[0].text)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return out
}

/** The tests of a plugin that one source text imports (a plugin's tests are not read: nothing shipped may import one). */
export function pluginTestImportsIn(file: string, source: string): string[] {
  return /\btests\/|\.test\b/.test(source) ? importedPathsIn(file, source).filter(isPluginTest) : []
}

/** The shipped files of the plugins that import one of a plugin's tests, sorted. */
export function pluginTestImports(): string[] {
  return pluginFiles().filter((full) => pluginTestImportsIn(relative(full), read(full)).length > 0).map(relative).sort()
}

/** A place a press reaches a device from. */
export interface PressSite {
  /** The call that asks, by its file and the function it is written in; for a wrapper, ` < ` and the place that uses the wrapper. */
  label: string
  /** The call of the page's opener, or for a plugin of the browser itself. */
  call: { file: string; line: number; endLine: number }
  /** The call of the wrapper that reaches it. */
  use?: { file: string; line: number; endLine: number }
  /** Reached through a wrapper that was handed on: who calls it then is not read. */
  handedOn?: boolean
}

/** `file function` for each, with ` #2`, ` #3` for the next ones in the same function. */
function labelled<T extends { file: string; inside: string; line: number }>(items: T[]): Array<T & { label: string }> {
  const seen = new Map<string, number>()
  return [...items].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line).map((item) => {
    const base = `${item.file} ${item.inside}`
    const nth = (seen.get(base) ?? 0) + 1
    seen.set(base, nth)
    return { ...item, label: nth === 1 ? base : `${base} #${nth}` }
  })
}

/**
 * Every place a press reaches a device from: each plain call of the page's opener, and each plain
 * call of the browser by a plugin. The call inside a wrapper is reached through the wrapper, so
 * it is one place for each call of the wrapper, and one more ("handed on") when the wrapper is
 * also kept or passed on anywhere, however often (those are listed in capture-open.test.ts).
 */
export function pressSites(page: CaptureCall[] = captureCalls(), plugins: CaptureCall[] = pluginCaptureCalls(), uses: WrapperUse[] = wrapperUses()): PressSite[] {
  const asks = labelled([
    ...page.filter((c) => c.fn === 'openCapture' && c.how === 'call'),
    ...plugins.filter((c) => c.fn !== 'openCapture' && c.how === 'call'),
  ])
  const sites: PressSite[] = []
  for (const call of asks) {
    // Only the call inside the wrapper itself: another call in its file is a place of its own.
    const wrapper = WRAPPERS.find((w) => w.home === call.file && (w.member ?? w.owner) === call.inside)
    const through = wrapper ? uses.filter((u) => u.wrapper === wrapper.name) : []
    if (through.length === 0) { sites.push({ label: call.label, call }); continue }
    for (const use of labelled(through.filter((u) => u.how === 'call'))) sites.push({ label: `${call.label} < ${use.label}`, call, use })
    if (through.some((u) => u.how === 'passed on')) sites.push({ label: `${call.label} < handed on`, call, handedOn: true })
  }
  return sites
}

/** The frames of a stack that are in the page's or a plugin's own source, nearest first. */
export function productFrames(stack: string | undefined): Array<{ file: string; line: number }> {
  const out: Array<{ file: string; line: number }> = []
  for (const row of (stack ?? '').split('\n')) {
    const at = /\(?(\/[^():]+):(\d+):\d+\)?\s*$/.exec(row)
    if (!at) continue
    const file = relative(at[1])
    if (/^(web\/src|plugin-store|examples\/plugins)\//.test(file) && !file.includes('node_modules')) out.push({ file, line: Number(at[2]) })
  }
  return out
}

/**
 * The place a device was asked from: `frames` are the product frames of the stack where the
 * opener was called (for a plugin, where the browser was), nearest first. A place the scan does
 * not know is said in words, so it equals no label.
 */
export function siteAskedFrom(frames: Array<{ file: string; line: number }>, sites: PressSite[] = pressSites()): string {
  const within = (f: { file: string; line: number }, r: { file: string; line: number; endLine: number }) => f.file === r.file && f.line >= r.line && f.line <= r.endLine
  const [first, ...callers] = frames
  if (!first) return 'asked from no source of the page or a plugin'
  const here = sites.filter((s) => within(first, s.call))
  if (here.length === 0) return `asked from ${first.file}:${first.line}, which is no call the scan found`
  const plain = here.find((s) => !s.use && !s.handedOn)
  if (plain) return plain.label
  for (const f of callers) {
    const through = here.find((s) => s.use && within(f, s.use))
    if (through) return through.label
  }
  const handedOn = here.find((s) => s.handedOn)
  if (handedOn) return handedOn.label
  return `${here[0].label.split(' < ')[0]} < a caller the scan does not list (${callers[0] ? `${callers[0].file}:${callers[0].line}` : 'none'})`
}
