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
 * What it does not see: a limit inside a function that gets the times as a parameter
 * (typing-round-judge.ts; the counts it returns go to `unconcluded` in typing-holds-list.spec.ts),
 * frames picked by the start and something else too, two ends that are different words for the
 * same reading, and page code given as text.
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

/** The files that import event-start.ts, through others too, each with the relative imports it has among them. */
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
  on.delete(GUARD)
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
          if (n.expression.text === 'judgeUnder' && a) text.push(plain(a))
          // The same at both ends is no second end.
          if (n.expression.text === 'unconcluded' && a && b && plain(a) !== plain(b)) text.push(plain(a), plain(b))
        }
        ts.forEachChild(n, visit)
      }
      visit(fn)
      return text.join('\n')
    }
    const push = (n: ts.Node, kind: Place['kind'], judged: string[]) => {
      const given = verdicts(around(n))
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
          if (raw) push(n, 'limit', [plain(matcher[1] === 'Less' ? x : limit!)])
          else if (holdsCeiling(x)) push(n, 'limit', [plain(x)])
          else if (counted.length) push(n, 'limit', counted)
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

const sources: Sources = new Map(fs.readdirSync(BROWSER, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => [`tests/e2e/browser/${f.split(path.sep).join('/')}`, fs.readFileSync(path.join(BROWSER, f), 'utf8')]))
const inTree = places(sources)
const raw = (from: Sources) => places(from).filter((p) => !p.ok)
/** A file with all it imports, through others too: what the scan of that file reads. */
function withImports(file: string): Sources {
  const out: Sources = new Map([[GUARD, '']])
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
    expect(found('expect(f.at - r.t0).toBeLessThan(200)')).toEqual(['limit'])
    expect(found('expect(since(r, f), "soon").toBeLessThanOrEqual(200)')).toEqual(['limit'])
    expect(found('const gone = Math.round(goneAt(r)); expect.soft(gone).toBeLessThan(LIMIT + 250)')).toEqual(['limit'])
    expect(found('expect(200).toBeGreaterThan(goneAt(r))')).toEqual(['limit'])
    expect(found('expect(goneAt(r) < 200).toBe(true)')).toEqual(['limit'])
    expect(found('const s = { shown: f.at - r.t0 }; const within = v.filter((x) => x.shown <= x.budget).length; expect(within * 2).toBeGreaterThan(v.length)')).toEqual(['limit'])
    expect(found('const out = {}; out[key] = since(r, f); expect(out.ack).toBeLessThan(DELAY)')).toEqual(['limit'])
    expect(found('let pressed = 0; pressed = r.t0; const t0 = () => pressed || armed; expect(now - t0()).toBeLessThan(200)')).toEqual(['limit'])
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
    expect(found('const one = () => { expect(goneAt(r)).toBeLessThan(200) }; const two = () => { judgeUnder(reasons, "gone", { lower: goneAt(r), upper }, 200) }')).toEqual(['limit'])
  })

  it('no browser spec judges a time from an input outside the verdict', () => {
    // The places judged by it on 2026-12-22 that keep a raw expect beside it: fewer is the scan going blind.
    expect(inTree.filter((p) => p.ok).length, 'places the scan found and the verdict judges').toBeGreaterThanOrEqual(8)
    const open = inTree.filter((p) => !p.ok)
    expect(open.filter((p) => !(key(p) in ALLOWED)).map((p) => `${p.file}:${p.line} ${p.kind}: ${p.text}`), 'a time read from an input\'s start judged on its lower bound alone: from the listener (macOS WebKit) the wait before the handler is not in it, so it passes whatever the wait was. Judge it with judgeUnder, or unconcluded with both ends (tests/e2e/browser/event-start.ts), and end the test with endWithoutConclusion').toEqual([])
    expect(Object.keys(ALLOWED).filter((k) => !open.some((p) => key(p) === k)), 'ALLOWED names a place that is no longer there').toEqual([])
  })

  it('a limit put back raw in a real spec is found, whichever of them it is', () => {
    let tried = 0
    for (const [file, src] of sources) {
      if (file === GUARD) continue
      // Each judgeUnder(reasons, what, bounds, limit...) of the specs, turned into expect(<its lower bound>).toBeLessThan(limit).
      const calls: ts.CallExpression[] = []
      const visit = (n: ts.Node): void => { if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'judgeUnder') calls.push(n); ts.forEachChild(n, visit) }
      if (!src.includes('judgeUnder(')) continue
      visit(parse(file, src))
      for (const c of calls) {
        const bounds = c.arguments[2]!, limit = c.arguments[3]!
        // A count of frames: its place is the pick of the frames, judged in the same function.
        if (ts.isObjectLiteralExpression(bounds)) continue
        const mutant = `${src.slice(0, c.getStart())}expect(at - r.t0, ${c.arguments[1]!.getText()}).toBeLessThan(${limit.getText()})${src.slice(c.getEnd())}`
        const open = raw(new Map([...withImports(file), [file, mutant]])).filter((p) => p.file === file && p.kind === 'limit')
        expect(open.map((p) => p.judged[0]), `${file}: ${c.getText().slice(0, 80)}`).toEqual(['at - r.t0'])
        tried++
      }
    }
    expect(tried, 'limits put back raw').toBeGreaterThanOrEqual(5)
  })

  it('the reasons a test gathers end it', () => {
    const open = (body: string) => openReasons('a.spec.ts', `test('t', () => { ${body} })`)
    expect(open('const reasons = []; judgeUnder(reasons, "x", b, 200)')).toHaveLength(1)
    expect(open('const reasons = []; expectClose(r, reasons)')).toHaveLength(1)
    expect(open('const reasons = []; judgeUnder(reasons, "x", b, 200); endWithoutConclusion(test, reasons)')).toEqual([])
    expect(open('const f = (reasons) => { judgeUnder(reasons, "x", b, 200) }')).toEqual([])
    expect(open('const f = () => { const reasons = []; unconcluded(reasons, "x", a, b, ""); return reasons }')).toEqual([])
    const left = [...importers(sources).keys()].flatMap((file) => openReasons(file, sources.get(file)!))
    expect(left, 'reasons gathered and never ended with: the test passes with no conclusion. Call endWithoutConclusion(test, reasons) after its last assertion').toEqual([])
  })
})
