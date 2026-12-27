/**
 * A time limit judged from an input's start goes through event-start.ts's verdict.
 *
 * 2026-12-22: tests/e2e/browser/event-start.ts gives a browser spec an input's start; where the
 * event's own stamp is on another clock (macOS WebKit under automation) that start is the
 * listener's, and every time read from it leaves out the wait before the handler ran. Four specs
 * judged such times by its rule (over on the lower bound: red; inside on both bounds: passed;
 * otherwise NO CONCLUSION); seven places in four other files still passed on the lower bound
 * alone, among them "the copy within about 100 ms of his press" (under 200): a click that waited
 * 150 ms and drew 60 ms later is 210 ms, and it read 60.
 *
 * The scan, by syntax, over event-start.ts's importers (through any number of files). It follows
 * the start (`.t0` of the guard, and what it is assigned to) to the times taken from it (`x - t0`,
 * what holds one, a function that returns one), across the files a file imports, and lists each
 * place that judges such a time:
 *   limit        expect(<time>).toBeLessThan[OrEqual](<not a time>), or toBeGreaterThan[OrEqual]
 *                turned round, and the same as a comparison inside expect(...) or in the value of a
 *                name expect(...) judges (a count of the readings within a budget);
 *   first frame  the frames "after the start", picked by nothing else (find, findIndex or filter),
 *                and judged: what was drawn between the input and its handler is not in them.
 * A place passes when the function it is in gives what it judges to `unconcluded` (with two
 * different ends) or `judgeUnder`; and the reasons those fill end the test (endWithoutConclusion)
 * or are handed to the caller. Anything else is red, unless ALLOWED says why.
 *
 * A second scan, over every file of tests/e2e/browser, whether it imports event-start.ts or not: a
 * clock read (`performance.now()`, `Date.now()`) in the listener of an input event is a start of the
 * listener's own, in every engine, and nothing above sees it. Three specs judged 300 ms and 1 s limits
 * from one until review r3 (2026-12-23). Each such read is red unless CLOCK_IN_LISTENER names it, one
 * place each, with what it is for. A read later than the listener's own run (in a frame or a timer it
 * asks for) is a time, not a start. `.timeStamp` is browser-event-start-ratchet.test.ts's.
 *
 * What they do not see: a limit inside a function that gets the times as a parameter
 * (typing-round-judge.ts; the counts it returns go to `unconcluded` in typing-holds-list.spec.ts), a
 * limit under expect.poll, in an `if (...) throw` or in a helper that returns whether it held (none
 * on an input's time as of 2026-12-23, by review), frames picked by the start and something else too,
 * two ends that are different words for the same reading, and a listener imported from another file.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const REPO = path.resolve(import.meta.dirname, '../..')
const BROWSER = path.join(REPO, 'tests/e2e/browser')
const GUARD = 'tests/e2e/browser/event-start.ts'

/** Places that judge a time from an input outside the verdict, and why its wait cannot hide there. `file: text of the place`. */
const ALLOWED: Record<string, string> = {
  'tests/e2e/browser/thread-close-motion.spec.ts: r.frames.filter((f) => since(r, f) > 20)': 'only its last frame is judged, the end state, long after the handler ran',
}

/** The clock reads in an input event's listener that start nothing a limit is judged from: one place each, `file: text of the read`. */
const CLOCK_IN_LISTENER: Record<string, string> = {
  'tests/e2e/browser/chat-send-click-focus.spec.ts: cf.pressedAt = performance.now()': 'from when the frames after the click are numbered, printed; what is judged is the count of frames and keys off the field',
  'tests/e2e/browser/chat-send-click-focus.spec.ts: ms: since()': 'when each key after the click arrived, printed; what is judged is which element held the focus at each key',
  'tests/e2e/browser/click-draws-page.ts: at: performance.now()': 'which draws came after the click; the click\'s times start at the guard\'s t0, read above it',
  'tests/e2e/browser/forced-layout-count.ts: start()': 'from which moment layouts are counted; the times from it are printed',
  'tests/e2e/browser/fullscreen-reading-place.ts: t0 = performance.now()': 'when each card was seen, printed; what is judged is the count of frames',
  'tests/e2e/browser/home-task-push-reads.ts: [performance.now(), type, what(e.target)]': 'puts the folds in order beside other events; no limit',
  'tests/e2e/browser/keyboard-triage.spec.ts: w.__keysAt.push(Date.now())': 'the limit is the time a toast had left at that key: read late it is lower, so the check is stricter',
  'tests/e2e/browser/notes-cc-session.spec.ts: clickedAt = performance.now()': 'attached to the report; only that the click was a real one is judged',
  'tests/e2e/browser/page-switch-working-draws.ts: at: performance.now()': 'which draws came between the click and the mount; the click\'s times are click-draws-page.ts\'s',
  'tests/e2e/browser/session-usage-limit.spec.ts: start = performance.now()': 'how long the frames are watched, at most',
  'tests/e2e/browser/thread-cards-tree-press.spec.ts: rec.t0 = performance.now()': 'when each frame was read, printed; what is judged is what each frame shows and their order',
  'tests/e2e/browser/thread-close-motion.spec.ts: rec.t0 = performance.now()': 'only which of two later times came first is judged, both from this one start',
  'tests/e2e/browser/thread-jump-one-on-screen.spec.ts: performance.now() - since': 'how long the page is kept busy with the press; what is judged is where the chat stands',
  'tests/e2e/browser/thread-jump-one-on-screen.spec.ts: since = performance.now()': 'from when the page is kept busy with the press; what is judged is where the chat stands',
  'tests/e2e/browser/thread-leaves-at-once.spec.ts: rec.handler = performance.now()': 'how long the event waited, printed; the times start at the guard\'s t0, read above it',
  'tests/e2e/browser/thread-send-click-focus.spec.ts: performance.now() - sf.pressedAt': 'when each key after the click arrived, printed; what is judged is which element held the focus at each key',
  'tests/e2e/browser/thread-send-click-focus.spec.ts: sf.pressedAt = performance.now()': 'from when the frames after the click are numbered, printed; what is judged is the count of frames and keys off the field',
}

type Sources = Map<string, string>
/** What is known of one file: variables by their declaration (two functions' `t` are two), properties and functions by name. */
interface Facts { sf: ts.SourceFile; deps: string[]; startVars: Set<ts.Node>; timeVars: Set<ts.Node>; startProps: Set<string>; timeProps: Set<string>; startFns: Set<string>; timeFns: Set<string>; pickFns: Set<string> }

const strip = (n: ts.Expression): ts.Expression => {
  let e = n
  while (ts.isParenthesizedExpression(e) || ts.isNonNullExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isAwaitExpression(e)) e = e.expression
  return e
}
const parsed = new Map<string, ts.SourceFile>()
/** A file's syntax, parsed once for the tree's text (a scan of one changed file parses that one again). */
function parse(file: string, src: string): ts.SourceFile {
  const known = parsed.get(file)
  if (known?.text === src) return known
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true)
  if (!known) parsed.set(file, sf)
  return sf
}
/** What a name can learn from in a file (factsOf goes over it until nothing new is learnt), listed once. */
const listed = new WeakMap<ts.SourceFile, ts.Node[]>()
function learnable(sf: ts.SourceFile): ts.Node[] {
  const known = listed.get(sf)
  if (known) return known
  const out: ts.Node[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) || ts.isBindingElement(n) || ts.isFunctionDeclaration(n) || ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n) || ts.isBinaryExpression(n) || ts.isCallExpression(n)) out.push(n)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  listed.set(sf, out)
  return out
}
const says = (n: ts.Node) => n.getText().replace(/\s+/g, ' ')
/** The same without what changes no value (`!`), to compare what expect judges with what the verdict is given. */
const plain = (n: ts.Node) => says(n).replace(/!(?!=)/g, '')

/** The files that import event-start.ts, through others too, and it: each with the relative imports it has among them. */
function importers(sources: Sources): Map<string, string[]> {
  const deps = new Map<string, string[]>()
  for (const [file, src] of sources) {
    const out: string[] = []
    for (const m of src.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)) {
      const base = path.posix.join(path.posix.dirname(file), m[1]!).replace(/\.(ts|js)$/, '')
      if (sources.has(`${base}.ts`)) out.push(`${base}.ts`)
    }
    deps.set(file, out)
  }
  const on = new Set([GUARD])
  for (let grew = true; grew;) {
    grew = false
    for (const [file, d] of deps) if (!on.has(file) && d.some((x) => on.has(x))) { on.add(file); grew = true }
  }
  return new Map([...on].map((f) => [f, deps.get(f)!.filter((d) => on.has(d))]))
}

function has(f: Facts, all: Map<string, Facts>, set: 'startProps' | 'timeProps' | 'startFns' | 'timeFns' | 'pickFns', name: string): boolean {
  const seen = new Set<Facts>()
  const look = (x: Facts): boolean => {
    if (seen.has(x)) return false
    seen.add(x)
    return x[set].has(name) || x.deps.some((d) => look(all.get(d)!))
  }
  return look(f)
}

/** Where the name an identifier reads is declared: the nearest declaration around it (the node of its name), or null for one the file does not declare. */
function declared(id: ts.Identifier): ts.Node | null {
  for (let scope: ts.Node | undefined = id; scope; scope = scope.parent) {
    if (!(ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isFunctionLike(scope) || ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope))) continue
    const found = namesOf(scope).get(id.text)
    if (found) return found
  }
  return null
}
const scopes = new WeakMap<ts.Node, Map<string, ts.Node>>()
function namesOf(scope: ts.Node): Map<string, ts.Node> {
  const known = scopes.get(scope)
  if (known) return known
  const names = new Map<string, ts.Node>()
  const bind = (n: ts.BindingName): void => {
    if (ts.isIdentifier(n)) names.set(n.text, n)
    else for (const el of n.elements) if (ts.isBindingElement(el)) bind(el.name)
  }
  const list = (l: ts.VariableDeclarationList) => l.declarations.forEach((d) => bind(d.name))
  if (ts.isFunctionLike(scope)) scope.parameters.forEach((p) => bind(p.name))
  if (ts.isSourceFile(scope) || ts.isBlock(scope)) for (const st of scope.statements) {
    if (ts.isVariableStatement(st)) list(st.declarationList)
    if (ts.isFunctionDeclaration(st) && st.name) names.set(st.name.text, st.name)
  }
  if ((ts.isForStatement(scope) || ts.isForOfStatement(scope) || ts.isForInStatement(scope)) && scope.initializer && ts.isVariableDeclarationList(scope.initializer)) list(scope.initializer)
  scopes.set(scope, names)
  return names
}

const ARITHMETIC = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken])
const EITHER = new Set([ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken])
const LIST_KEEPS = new Set(['filter', 'sort', 'slice', 'concat', 'reverse', 'at', 'flat', 'find', 'values', 'toSorted'])

function reader(f: Facts, all: Map<string, Facts>) {
  const isStart = (n: ts.Expression): boolean => {
    const e = strip(n)
    if (ts.isIdentifier(e)) return f.startVars.has(declared(e)!)
    if (ts.isCallExpression(e)) return ts.isIdentifier(e.expression) && has(f, all, 'startFns', e.expression.text)
    if (ts.isPropertyAccessExpression(e)) return e.name.text === 't0' || has(f, all, 'startProps', e.name.text)
    if (ts.isBinaryExpression(e) && EITHER.has(e.operatorToken.kind)) return isStart(e.left) || isStart(e.right)
    return false
  }
  const returned = (fn: ts.Node): ts.Expression[] => {
    if (ts.isArrowFunction(fn) && !ts.isBlock(fn.body)) return [fn.body]
    const out: ts.Expression[] = []
    const visit = (n: ts.Node): void => {
      if (n !== fn && ts.isFunctionLike(n)) return
      if (ts.isReturnStatement(n) && n.expression) out.push(n.expression)
      ts.forEachChild(n, visit)
    }
    visit(fn)
    return out
  }
  const isTime = (n: ts.Expression): boolean => {
    const e = strip(n)
    if (ts.isIdentifier(e)) return f.timeVars.has(declared(e)!)
    if (ts.isSpreadElement(e)) return isTime(e.expression)
    // A property of an object that holds times (`out[key] = t.frame`, then `out.ack`).
    if (ts.isPropertyAccessExpression(e)) return e.name.text !== 'length' && (has(f, all, 'timeProps', e.name.text) || isTime(e.expression))
    if (ts.isElementAccessExpression(e)) return isTime(e.expression)
    if (ts.isArrayLiteralExpression(e)) return e.elements.some(isTime)
    if (ts.isPrefixUnaryExpression(e)) return isTime(e.operand)
    if (ts.isConditionalExpression(e)) return isTime(e.whenTrue) || isTime(e.whenFalse)
    if (ts.isBinaryExpression(e)) {
      const op = e.operatorToken.kind
      // Two of one input's times apart, or two inputs' starts: the start is out of it.
      if (op === ts.SyntaxKind.MinusToken) return isStart(e.right) ? !isStart(e.left) : isTime(e.left) !== isTime(e.right)
      if (ARITHMETIC.has(op) || EITHER.has(op)) return isTime(e.left) || isTime(e.right)
      return false
    }
    if (ts.isCallExpression(e)) {
      const c = strip(e.expression)
      if (ts.isIdentifier(c)) return has(f, all, 'timeFns', c.text)
      if (!ts.isPropertyAccessExpression(c)) return false
      if (ts.isIdentifier(c.expression) && c.expression.text === 'Math') return e.arguments.some(isTime)
      const fn = e.arguments[0]
      if ((c.name.text === 'map' || c.name.text === 'flatMap') && fn && ts.isFunctionLike(strip(fn))) return returned(strip(fn)).some(isTime)
      return LIST_KEEPS.has(c.name.text) && isTime(c.expression)
    }
    return false
  }
  return { isStart, isTime, returned }
}

function factsOf(sources: Sources): Map<string, Facts> {
  const all = new Map<string, Facts>()
  for (const [file, deps] of importers(sources)) {
    all.set(file, { sf: parse(file, sources.get(file)!), deps, startVars: new Set(), timeVars: new Set(), startProps: new Set(), timeProps: new Set(), startFns: new Set(), timeFns: new Set(), pickFns: new Set() })
  }
  for (let grew = true; grew;) {
    grew = false
    for (const f of all.values()) {
      const r = reader(f, all)
      const add = <T,>(set: Set<T>, name: T) => { if (!set.has(name)) { set.add(name); grew = true } }
      const named = (target: ts.Node, value: ts.Expression): void => {
        const start = r.isStart(value), time = r.isTime(value)
        if (!start && !time) return
        // `out[key] = value`: the object holds it.
        const t = ts.isElementAccessExpression(target) ? strip(target.expression) : target
        if (ts.isPropertyAccessExpression(t)) {
          if (start && t.name.text !== 't0') add(f.startProps, t.name.text)
          if (time) add(f.timeProps, t.name.text)
        } else if (ts.isIdentifier(t)) {
          const d = declared(t)
          if (d && start) add(f.startVars, d)
          if (d && time) add(f.timeVars, d)
        }
      }
      const learn = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && n.initializer) {
          const init = strip(n.initializer)
          if (ts.isIdentifier(n.name)) {
            named(n.name, n.initializer)
            if (ts.isFunctionLike(init) && r.returned(init).some(r.isTime)) add(f.timeFns, n.name.text)
            if (ts.isFunctionLike(init) && r.returned(init).some(r.isStart)) add(f.startFns, n.name.text)
          }
        }
        if (ts.isBindingElement(n) && ts.isObjectBindingPattern(n.parent) && ts.isIdentifier(n.name)) {
          const key = n.propertyName && ts.isIdentifier(n.propertyName) ? n.propertyName.text : n.name.text
          if (key === 't0' || has(f, all, 'startProps', key)) add(f.startVars, n.name)
          if (has(f, all, 'timeProps', key)) add(f.timeVars, n.name)
        }
        if (ts.isFunctionDeclaration(n) && n.name && r.returned(n).some(r.isTime)) add(f.timeFns, n.name.text)
        if (ts.isPropertyAssignment(n) && (ts.isIdentifier(n.name) || ts.isStringLiteralLike(n.name))) {
          if (n.name.text !== 't0' && r.isStart(n.initializer)) add(f.startProps, n.name.text)
          if (r.isTime(n.initializer)) add(f.timeProps, n.name.text)
        }
        if (ts.isShorthandPropertyAssignment(n)) {
          if (f.startVars.has(declared(n.name)!) && n.name.text !== 't0') add(f.startProps, n.name.text)
          if (f.timeVars.has(declared(n.name)!)) add(f.timeProps, n.name.text)
        }
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken) named(n.left, n.right)
        if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'push' && n.arguments.some((a) => r.isTime(a))) named(n.expression.expression, n.arguments.find((a) => r.isTime(a))!)
      }
      learnable(f.sf).forEach(learn)
    }
  }
  return all
}

const LESS = new Set([ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken])
const MORE = new Set([ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken])
const LISTS = new Set(['map', 'filter', 'find', 'findIndex', 'every', 'some', 'forEach', 'flatMap', 'sort', 'reduce'])

interface Place { file: string; line: number; kind: 'limit' | 'first frame'; text: string; judged: string[]; ok: boolean }

/** `frames.filter((f) => f.at > r.t0)`: picked by the start and nothing else. */
function isPick(n: ts.Node, r: ReturnType<typeof reader>): boolean {
  if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression) || !/^(find|findIndex|filter)$/.test(n.expression.name.text)) return false
  const by = n.arguments[0] && strip(n.arguments[0])
  if (!by || !ts.isArrowFunction(by) || ts.isBlock(by.body)) return false
  const b = strip(by.body)
  return ts.isBinaryExpression(b) && MORE.has(b.operatorToken.kind) && (r.isStart(b.right) || (r.isTime(b.left) && ts.isNumericLiteral(strip(b.right))))
}

/** Functions that return such a pick (or a name that holds one): their callers pick by calling them. */
function findPickFns(all: Map<string, Facts>): void {
  for (const f of all.values()) {
    const r = reader(f, all)
    const holds = (n: ts.Node, names: ReadonlySet<string>): boolean => isPick(n, r) || (ts.isIdentifier(n) && names.has(n.text)) || !!ts.forEachChild(n, (c) => holds(c, names) || undefined)
    const visit = (n: ts.Node): void => {
      const named = ts.isFunctionDeclaration(n) ? n.name : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && ts.isFunctionLike(strip(n.initializer)) ? n.name : undefined
      if (named) {
        const fn = ts.isVariableDeclaration(n) ? strip(n.initializer!) : n
        const names = new Set<string>()
        const bind = (x: ts.Node): void => { if (ts.isVariableDeclaration(x) && ts.isIdentifier(x.name) && x.initializer && isPick(strip(x.initializer), r)) names.add(x.name.text); ts.forEachChild(x, bind) }
        bind(fn)
        if (r.returned(fn).some((e) => holds(e, names))) f.pickFns.add(named.text)
      }
      ts.forEachChild(n, visit)
    }
    visit(f.sf)
  }
}

/** Each place that judges a time from an input's start, and whether the verdict is given it. */
function places(sources: Sources): Place[] {
  const all = factsOf(sources)
  findPickFns(all)
  const out: Place[] = []
  for (const [file, f] of all) {
    if (file === GUARD) continue
    const r = reader(f, all)
    const isCeiling = (n: ts.Node): boolean => ts.isBinaryExpression(n)
      && ((LESS.has(n.operatorToken.kind) && r.isTime(n.left) && !r.isTime(n.right)) || (MORE.has(n.operatorToken.kind) && r.isTime(n.right) && !r.isTime(n.left)))
    const holdsCeiling = (n: ts.Node): boolean => isCeiling(n) || !!ts.forEachChild(n, (c) => holdsCeiling(c) || undefined)
    // Names whose value is a comparison of a time with a limit (a count of the readings within a budget).
    const counts = new Set<string>()
    const isCount = (n: ts.Expression): boolean => {
      const e = strip(n)
      if (isCeiling(e)) return true
      if (ts.isPropertyAccessExpression(e)) return e.name.text === 'length' && holdsCeiling(e.expression)
      return ts.isCallExpression(e) && ts.isPropertyAccessExpression(e.expression) && (e.expression.name.text === 'every' || e.expression.name.text === 'some') && e.arguments.some(holdsCeiling)
    }
    const findCounts = (n: ts.Node): void => {
      if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && isCount(n.initializer)) counts.add(n.name.text)
      ts.forEachChild(n, findCounts)
    }
    findCounts(f.sf)
    const picks = (n: ts.Node): boolean => isPick(n, r) || (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && has(f, all, 'pickFns', n.expression.text))
    /** The function the place is in, past the callbacks of lists. */
    const around = (n: ts.Node): ts.Node => {
      let p = n.parent
      for (; p && !ts.isSourceFile(p); p = p.parent) {
        if (!ts.isFunctionLike(p)) continue
        const call = p.parent
        if (ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && LISTS.has(call.expression.name.text)) continue
        return p
      }
      return p ?? f.sf
    }
    const verdicts = (fn: ts.Node): string => {
      const text: string[] = []
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
          const [, , a, b] = n.arguments
          if (n.expression.text === 'judgeUnder' && a) text.push(b ? `${plain(a)} < ${plain(b)}` : plain(a))
          // The same at both ends is no second end.
          if (n.expression.text === 'unconcluded' && a && b && plain(a) !== plain(b)) text.push(plain(a), plain(b))
        }
        ts.forEachChild(n, visit)
      }
      visit(fn)
      return text.join('\n')
    }
    /** `limit`: a raw limit's own; a verdict on the same reading under another limit is not this one's. */
    const push = (n: ts.Node, kind: Place['kind'], judged: string[], limit = '') => {
      const given = verdicts(around(n)).split('\n').filter((line) => line.includes(limit)).join('\n')
      out.push({ file, line: f.sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, kind, text: says(n).slice(0, 160), judged, ok: judged.some((j) => new RegExp(`(?<![\\w$])${j.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(given)) })
    }
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression)) {
        const name = n.expression.name.text
        const matcher = /^toBe(Less|Greater)Than(OrEqual)?$/.exec(name)
        // expect(X, message).[not.]matcher(...)
        let e = n.expression.expression
        while (ts.isPropertyAccessExpression(e)) e = e.expression
        const callee = ts.isCallExpression(e) ? says(e.expression) : ''
        if (ts.isCallExpression(e) && (callee === 'expect' || callee === 'expect.soft') && e.arguments[0]) {
          const x = e.arguments[0], limit = n.arguments[0]
          const raw = matcher && limit && (matcher[1] === 'Less' ? r.isTime(x) && !r.isTime(limit) : r.isTime(limit) && !r.isTime(x))
          const counted = [...counts].filter((c) => new RegExp(`\\b${c}\\b`).test(says(x)))
          if (raw) push(n, 'limit', [plain(matcher[1] === 'Less' ? x : limit!)], plain(matcher[1] === 'Less' ? limit! : x))
          else if (holdsCeiling(x)) push(n, 'limit', [plain(x)])
          else if (counted.length) push(n, 'limit', counted, limit ? plain(limit) : '')
        }
      }
      if (picks(n)) {
        // The names it goes to, and theirs, as far as an expect that judges one of them.
        let d: ts.Node = n
        while (d.parent && !ts.isVariableDeclaration(d) && !ts.isStatement(d)) d = d.parent
        const names = new Set<string>()
        const bind = (b: ts.BindingName): void => { if (ts.isIdentifier(b)) names.add(b.text); else for (const el of b.elements) if (ts.isBindingElement(el)) bind(el.name) }
        if (ts.isVariableDeclaration(d)) bind(d.name)
        const inside = around(n)
        const mentions = (x: ts.Node) => [...names].some((name) => new RegExp(`(?<![\\w.'"])${name}\\b`).test(says(x)))
        const follow = (x: ts.Node): void => { if (ts.isVariableDeclaration(x) && x !== d && x.initializer && !ts.isFunctionLike(strip(x.initializer)) && mentions(x.initializer)) bind(x.name); ts.forEachChild(x, follow) }
        follow(inside)
        let judged = !ts.isVariableDeclaration(d) && ts.isExpressionStatement(d) && /^expect\b/.test(says(d))
        const look = (x: ts.Node): void => { if (ts.isCallExpression(x) && /^expect(\.soft)?$/.test(says(x.expression)) && x.arguments[0] && mentions(x.arguments[0])) judged = true; ts.forEachChild(x, look) }
        look(inside)
        if (judged) push(n, 'first frame', names.size ? [...names] : [plain(n)])
      }
      ts.forEachChild(n, visit)
    }
    visit(f.sf)
  }
  return out
}

/** Each list of reasons a file fills (the first argument of `unconcluded` or `judgeUnder`) and neither ends its test with nor hands on. */
function openReasons(file: string, src: string): string[] {
  if (!/\breasons\b|\b(unconcluded|judgeUnder)\(/.test(src)) return []
  const sf = parse(file, src)
  const filled = new Map<ts.Node, string>()
  const ended = new Set<ts.Node>()
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
      const at = n.expression.text === 'endWithoutConclusion' ? 1 : n.expression.text === 'unconcluded' || n.expression.text === 'judgeUnder' ? 0 : -1
      const list = n.arguments[at]
      const d = list && ts.isIdentifier(list) ? declared(list) : null
      if (at === 1 && d) ended.add(d)
      if (at === 0) filled.set(d ?? n, `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`)
      // A list a test hands to a helper (expectClose) is the test's to end.
      if (at === -1) for (const a of n.arguments) { const h = ts.isIdentifier(a) && a.text === 'reasons' ? declared(a) : null; if (h && !filled.has(h)) filled.set(h, `${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1}`) }
    }
    if (ts.isReturnStatement(n) && n.expression && ts.isIdentifier(n.expression)) { const d = declared(n.expression); if (d) ended.add(d) }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...filled].filter(([d]) => !ended.has(d) && !ts.isParameter(d.parent)).map(([, at]) => at)
}

/** The events that carry an input: a time read in their listener stands for when he pressed, typed or moved. */
const INPUT_EVENT = /^(click|dblclick|auxclick|contextmenu|key\w+|pointer\w+|mouse\w+|touch\w+|(before)?input|change|submit|wheel|paste|copy|cut|drag\w*|drop|composition\w+)$/
const CLOCK = /^(?:(?:window|globalThis|self)\.)?(?:performance|Date)\.now$/

interface ClockRead { file: string; line: number; text: string }

/** Each clock read made while the listener of an input event runs, in a file's own code or in page code it holds as text. */
function clockReads(file: string, src: string): ClockRead[] {
  if (!/\.now\b/.test(src) || !/addEventListener|\.on[a-z]+\s*=/.test(src)) return []
  const sf = parse(file, src)
  const at = new Map<ts.Node, ClockRead>()
  const add = (n: ts.Node, text: ts.Node) => at.set(n, { file, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1, text: says(text).slice(0, 160) })
  /** The functions a name can hold: its declaration's, and what is assigned to it. */
  const functionsOf = (e: ts.Expression): ts.Node[] => {
    const x = strip(e)
    if (ts.isFunctionLike(x)) return [x]
    if (!ts.isIdentifier(x)) return []
    const d = declared(x)
    if (!d) return []
    if (ts.isFunctionDeclaration(d.parent)) return [d.parent]
    const out: ts.Node[] = []
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) && declared(n.left) === d && ts.isFunctionLike(strip(n.right))) out.push(strip(n.right))
      ts.forEachChild(n, visit)
    }
    if (ts.isVariableDeclaration(d.parent) && d.parent.initializer && ts.isFunctionLike(strip(d.parent.initializer))) out.push(strip(d.parent.initializer))
    visit(sf)
    return out
  }
  /** The reads as `fn` itself runs (not what it hands to a frame, a timer or a promise), its own helpers' with them. */
  const during = (fn: ts.Node, via: ts.Node | null, seen: ReadonlySet<ts.Node>): void => {
    const visit = (n: ts.Node): void => {
      if (n !== fn && ts.isFunctionLike(n)) return
      if (ts.isCallExpression(n)) {
        // The read with what it is given to: `at: performance.now()`, `x.start = performance.now()`.
        if (CLOCK.test(says(n.expression))) add(via ?? n, (via ?? n).parent)
        else for (const f of functionsOf(n.expression)) if (!seen.has(f)) during(f, via ?? n, new Set([...seen, f]))
      }
      ts.forEachChild(n, visit)
    }
    visit(fn)
  }
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && /(^|\.)addEventListener$/.test(says(n.expression)) && n.arguments[1]) {
      const type = strip(n.arguments[0]!)
      // A type held in a name can be any event: read as an input's.
      if (!ts.isStringLiteralLike(type) || INPUT_EVENT.test(type.text)) for (const f of functionsOf(n.arguments[1])) during(f, null, new Set([f]))
    }
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left) && /^on[a-z]/.test(n.left.name.text) && INPUT_EVENT.test(n.left.name.text.slice(2))) for (const f of functionsOf(n.right)) during(f, null, new Set([f]))
    // Page code given as text (a page's own scripts too), read the same way.
    if (ts.isStringLiteralLike(n) || ts.isTemplateExpression(n)) {
      const text = ts.isTemplateExpression(n) ? n.head.text + n.templateSpans.map((t) => `0${t.literal.text}`).join('') : n.text
      const scripts = [...text.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]!)
      const line = sf.getLineAndCharacterOfPosition(n.getStart()).line + 1
      for (const code of /<script/i.test(text) ? scripts : [text]) for (const x of clockReads(`${file}#text`, code)) at.set(n, { file, line, text: x.text })
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...at.values()]
}

const sources: Sources = new Map(fs.readdirSync(BROWSER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => [`tests/e2e/browser/${f.split(path.sep).join('/')}`, fs.readFileSync(path.join(BROWSER, f), 'utf8')]))
const inTree = places(sources)
const raw = (from: Sources) => places(from).filter((p) => !p.ok)
/** A file with all it imports, through others too: what the scan of that file reads. */
function withImports(file: string): Sources {
  const out: Sources = new Map([[GUARD, sources.get(GUARD)!]])
  const take = (f: string): void => {
    const src = sources.get(f)
    if (src === undefined || out.has(f)) return
    out.set(f, src)
    for (const m of src.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g)) take(`${path.posix.join(path.posix.dirname(f), m[1]!).replace(/\.(ts|js)$/, '')}.ts`)
  }
  take(file)
  return out
}
const key = (p: Place) => `${p.file}: ${p.text}`

/** One spec and its helper, as small as the shapes go. */
const small = (spec: string): Sources => new Map([
  [GUARD, ''],
  ['tests/e2e/browser/h.ts', "import { installEventStart } from './event-start'\nexport const since = (r, f) => f.at - r.t0\nexport function goneAt(r) { const i = 1; return i < 0 ? Infinity : since(r, r.frames[i]) }\nexport function afterPress(r) { const lower = r.frames.filter((f) => since(r, f) > 0); return { lower, upper: r.frames } }"],
  ['tests/e2e/browser/a.spec.ts', `import { since, goneAt, afterPress } from './h'\ntest('t', () => {\n${spec}\n})`],
])
const found = (spec: string) => raw(small(spec)).map((p) => p.kind)

describe('a time limit from an input\'s start is judged by event-start.ts\'s verdict', () => {
  it('the scan finds a limit on a time from the start, however the time is carried', () => {
    expect(found('expect(f.at - r.t0).toBeLessThan(200)')).toEqual(['limit']) // wall-clock-ok: text the scan is given, no clock is read
    expect(found('expect(since(r, f), "soon").toBeLessThanOrEqual(200)')).toEqual(['limit'])
    expect(found('const gone = Math.round(goneAt(r)); expect.soft(gone).toBeLessThan(LIMIT + 250)')).toEqual(['limit'])
    expect(found('expect(200).toBeGreaterThan(goneAt(r))')).toEqual(['limit'])
    expect(found('expect(goneAt(r) < 200).toBe(true)')).toEqual(['limit'])
    expect(found('const s = { shown: f.at - r.t0 }; const within = v.filter((x) => x.shown <= x.budget).length; expect(within * 2).toBeGreaterThan(v.length)')).toEqual(['limit'])
    expect(found('const out = {}; out[key] = since(r, f); expect(out.ack).toBeLessThan(DELAY)')).toEqual(['limit'])
    expect(found('let pressed = 0; pressed = r.t0; const t0 = () => pressed || armed; expect(now - t0()).toBeLessThan(200)')).toEqual(['limit']) // wall-clock-ok: text the scan is given, no clock is read
  })

  it('the scan finds the first frame after the start, picked here or by a function', () => {
    expect(found('const first = r.frames.find((f) => since(r, f) > 0); expect(first.card).toBeNull()')).toEqual(['first frame'])
    expect(found('const after = r.frames.filter((f) => f.at > r.t0); const n = after.findIndex((f) => f.copy); expect(n).toBeLessThanOrEqual(2)')).toEqual(['first frame'])
    expect(found('const after = afterPress(r); expect(after.lower[0].card).toBeNull()')).toEqual(['first frame'])
  })

  it('it leaves alone what is no limit on the wait: a lower limit, a place in px, two times of one input, frames only printed, and another function\'s name', () => {
    expect(found('expect(goneAt(r)).toBeGreaterThan(20)')).toEqual([])
    expect(found('expect(Math.abs(f.top - top0), `at ${since(r, f)} ms`).toBeLessThanOrEqual(1)')).toEqual([])
    expect(found('const gap = at2 - r.t0; expect(since(r, f)).toBeLessThan(gap)')).toEqual([])
    expect(found('const after = r.frames.filter((f) => f.at > r.t0); console.log(after.length)')).toEqual([])
    expect(found('const a = () => { const t = f.at - r.t0; return [t] }; const b = (t) => { expect(t).toBeLessThan(2) }')).toEqual([])
  })

  it('the verdict given what is judged is enough, and nothing less: another reading, one end twice, or another function\'s verdict is not', () => {
    expect(found('judgeUnder(reasons, "gone", goneBounds(r), 200)')).toEqual([])
    expect(found('const gone = goneAt(r); expect(gone).toBeLessThan(200); unconcluded(reasons, "gone", gone < 200, upper < 200, "")')).toEqual([])
    expect(found('const gone = goneAt(r); expect(gone).toBeLessThan(200); unconcluded(reasons, "gone", gone < 200, gone < 200, "")')).toEqual(['limit'])
    expect(found('const gone = goneAt(r); expect(gone).toBeLessThan(200); judgeUnder(reasons, "other", bounds, 200)')).toEqual(['limit'])
    // `gone` is not `goneBounds`: its own raw limit stands beside another one's verdict.
    expect(found('const gone = goneAt(r); expect(gone).toBeLessThan(200); judgeUnder(reasons, "rest", goneBounds(r), 900)')).toEqual(['limit'])
    // The same reading under another limit is another verdict.
    expect(found('const gone = goneAt(r); expect(gone).toBeLessThan(200); unconcluded(reasons, "gone", gone < 900, upper < 900, "")')).toEqual(['limit'])
    expect(found('const one = () => { expect(goneAt(r)).toBeLessThan(200) }; const two = () => { judgeUnder(reasons, "gone", { lower: goneAt(r), upper }, 200) }')).toEqual(['limit'])
  })

  it('no browser spec judges a time from an input outside the verdict', () => {
    // The places judged by it on 2026-12-22 that keep a raw expect beside it: fewer is the scan going blind.
    expect(inTree.filter((p) => p.ok).length, 'places the scan found and the verdict judges').toBeGreaterThanOrEqual(8)
    const open = inTree.filter((p) => !p.ok)
    expect(open.filter((p) => !(key(p) in ALLOWED)).map((p) => `${p.file}:${p.line} ${p.kind}: ${p.text}`), 'a time read from an input\'s start judged on its lower bound alone: from the listener (macOS WebKit) the wait before the handler is not in it, so it passes whatever the wait was. Judge it with judgeUnder, or unconcluded with both ends (tests/e2e/browser/event-start.ts), and end the test with endWithoutConclusion').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !open.some((p) => key(p) === k)), 'ALLOWED names a place that is no longer there').toEqual([])
  })

  it('a limit put back raw in a real spec is found, whichever of them it is and in either form it had', () => {
    let tried = 0
    for (const [file, src] of sources) {
      if (file === GUARD || !src.includes('judgeUnder(')) continue
      const calls: ts.CallExpression[] = []
      const visit = (n: ts.Node): void => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'judgeUnder') calls.push(n); ts.forEachChild(n, visit) }
      visit(parse(file, src))
      for (const c of calls) {
        const bounds = c.arguments[2]!, limit = c.arguments[3]!.getText()
        // A count of frames: its place is the pick of the frames, judged in the same function.
        if (ts.isObjectLiteralExpression(bounds)) continue
        // Its lower bound as the spec has it, through the real helpers; and the start taken off by hand.
        for (const reading of [`${bounds.getText()}.lower`, 'at - r.t0']) {
          const mutant = `${src.slice(0, c.getStart())}expect(${reading}, ${c.arguments[1]!.getText()}).toBeLessThan(${limit})${src.slice(c.getEnd())}`
          const open = raw(new Map([...withImports(file), [file, mutant]])).filter((p) => p.file === file && p.kind === 'limit')
          expect(open.map((p) => p.judged[0]), `${file}: ${c.getText().slice(0, 80)}`).toEqual([reading.replace(/\s+/g, ' ').replace(/!(?!=)/g, '')])
          tried++
        }
      }
    }
    expect(tried, 'limits put back raw').toBeGreaterThanOrEqual(18)
  })

  it('a clock read in an input\'s listener is found, inline, by a name or through a helper; one in a frame, or in another event\'s listener, is not', () => {
    const reads = (src: string) => clockReads('x.spec.ts', src).map((r) => r.text)
    // The easiest way to write a start, and what review r3 found in three specs.
    expect(reads("document.addEventListener('click', () => { w.sentAt = performance.now() }, true)")).toEqual(['w.sentAt = performance.now()'])
    expect(reads("const onKey = (e) => { if (e.key === 'Enter') r.sent ??= Date.now() }; el.addEventListener('keydown', onKey)")).toEqual(['r.sent ??= Date.now()'])
    expect(reads("function down() { t = window.performance.now() }; el.addEventListener('pointerdown', down)")).toEqual(['t = window.performance.now()'])
    expect(reads("let h; h = () => { t = performance.now() }; el.addEventListener('touchstart', h)")).toEqual(['t = performance.now()'])
    expect(reads("const now = () => performance.now(); el.addEventListener('input', () => { t = now() })")).toEqual(['t = now()'])
    expect(reads("for (const type of ['click', 'keydown']) el.addEventListener(type, () => { t = performance.now() })")).toEqual(['t = performance.now()'])
    expect(reads('button.onclick = () => { t = performance.now() }')).toEqual(['t = performance.now()'])
    expect(reads('page.addInitScript("document.addEventListener(\'click\', () => { t = performance.now() })")')).toHaveLength(1)
    expect(reads("el.addEventListener('click', () => { requestAnimationFrame(() => { t = performance.now() }) })")).toEqual([])
    expect(reads("ws.addEventListener('message', () => { t = performance.now() })")).toEqual([])
    expect(reads("const t0 = performance.now(); el.addEventListener('click', () => { n++ })")).toEqual([])
  })

  it('no input\'s listener under tests/e2e/browser reads a clock, but for the listed ones', () => {
    const all = [...sources].filter(([file]) => file !== GUARD).flatMap(([file, src]) => clockReads(file, src))
    const name = (x: ClockRead) => `${x.file}: ${x.text}`
    expect(all.filter((x) => !(name(x) in CLOCK_IN_LISTENER)).map((x) => `${x.file}:${x.line}: ${x.text}`), 'a start read off the clock in the listener leaves out the wait before the handler, in every engine: a limit judged from it passes whatever the wait was. Read it with the page\'s __walnutEventStart(e) and judge it with judgeUnder (tests/e2e/browser/event-start.ts); a read that starts nothing a limit is judged from goes in CLOCK_IN_LISTENER with what it is for').toEqual([])
    // One place for each entry: a second read written the same way in the file is a new one.
    for (const entry of Object.keys(CLOCK_IN_LISTENER)) expect(all.filter((x) => name(x) === entry).map((x) => x.line), `${entry}: the one place it names`).toHaveLength(1)
  })

  it('a new start of that kind is found in a real spec that has none, and in one that judges by the guard', () => {
    const start = "\nasync function watch(page: Page) { await page.evaluate(() => { document.addEventListener('click', () => { (window as unknown as { __at: number }).__at = performance.now() }, true) }) }\n"
    for (const file of ['tests/e2e/browser/phone-session.spec.ts', 'tests/e2e/browser/thread-box-input.spec.ts', 'tests/e2e/browser/chat-thread-card-grey-now.spec.ts', 'tests/e2e/browser/page-switch-budget.spec.ts']) {
      expect(clockReads(file, sources.get(file)!), file).toEqual([])
      expect(clockReads(file, sources.get(file)! + start).map((x) => x.text), file).toEqual(['(window as unknown as { __at: number }).__at = performance.now()'])
    }
  })

  it('the reasons a test gathers end it', () => {
    const open = (body: string) => openReasons('a.spec.ts', `test('t', () => { ${body} })`)
    expect(open('const reasons = []; judgeUnder(reasons, "x", b, 200)')).toHaveLength(1)
    expect(open('const reasons = []; expectClose(r, reasons)')).toHaveLength(1)
    expect(open('const reasons = []; judgeUnder(reasons, "x", b, 200); endWithoutConclusion(test, reasons)')).toEqual([])
    expect(open('const f = (reasons) => { judgeUnder(reasons, "x", b, 200) }')).toEqual([])
    expect(open('const f = () => { const reasons = []; unconcluded(reasons, "x", a, b, ""); return reasons }')).toEqual([])
    const left = [...importers(sources).keys()].filter((file) => file !== GUARD).flatMap((file) => openReasons(file, sources.get(file)!))
    expect(left, 'reasons gathered and never ended with: the test passes with no conclusion. Call endWithoutConclusion(test, reasons) after its last assertion').toEqual([])
  })
})
