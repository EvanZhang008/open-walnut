/**
 * The class "a box with a mic whose owner does not hold the dictated words when the write
 * returns", read from the source.
 *
 * useBoxDictation hands the words to the box's owner (`setText`) and places the caret in the
 * commit that shows them (web/src/utils/dictation-landing.ts, R1). That holds for an owner
 * whose `setText` puts the words into React state in its own call. One that stores them later
 * (a timer, a frame, a promise, a transition) shows them in a later commit: the hook waits a
 * few frames for such a box and then gives the caret up, so the caret is where the engine left
 * it, the end of the box.
 *
 * Read here, for every `<BoxMic>`, `<MicField>` and `<MicInput>` of the page and every call of
 * the hook itself: the function handed over as `setText`, followed to where the words go.
 *
 *   a name            its declaration: a `useState` or `useReducer` setter sets at the call; a
 *                     function is read (below); a hook's result is followed into the hook; an
 *                     import is followed into its module
 *   a function        the calls it hands the words to, itself, in the call (not inside a
 *                     callback handed to something that runs it later): it sets at the call
 *                     when one of them does
 *   a prop            of the component the box is written in (a shared box: AnswerBox,
 *                     SearchField): every place of the page that uses that component is read
 *                     the same way, through any number of such components
 *   a parameter       of a hook or function: every call of it is read the same way
 *
 * What it cannot read is listed by the test that holds this (tests/web/box-dictation-guard.test.ts)
 * with the reason each one is right: a store outside React, a box whose owner is a plugin. And
 * what it does not ask: whether the state that is set is the one the box shows, and whether the
 * words are stored as they were written (a setter that cuts them to a length shows less).
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { scannedFiles } from './capture-open-scan'

const ROOT = path.resolve(__dirname, '../..')

/** The components that hand `setText` to useBoxDictation. */
export const MIC_BOXES = ['BoxMic', 'MicField', 'MicInput']
/** A callback handed to one of these does not run in the call that handed it over. */
const LATER = new Set(['requestAnimationFrame', 'setTimeout', 'setInterval', 'queueMicrotask', 'requestIdleCallback', 'then', 'finally', 'catch', 'startTransition', 'debounce', 'throttle'])
/** Their first argument is the function they give back. */
const WRAPPERS = new Set(['useCallback', 'useLeanCallback', 'useEvent', 'useEffectEvent', 'memo', 'forwardRef'])
/** React's own state: the second of the pair sets it at the call. */
const STATE_HOOKS = new Set(['useState', 'useReducer'])

export type Verdict = { ok: true; how: string } | { ok: false; why: string }
const ok = (how: string): Verdict => ({ ok: true, how })
const bad = (why: string): Verdict => ({ ok: false, why })

export interface SetterUse {
  file: string
  line: number
  /** The box: `<MicInput setText>`, or `useBoxDictation(...)`. */
  box: string
  /** The expression handed over, as written. */
  setter: string
  verdict: Verdict
}

type Fn = ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration
const isFn = (n: ts.Node): n is Fn => ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n)

const sources = new Map<string, ts.SourceFile | null>()
function parsed(file: string): ts.SourceFile | null {
  if (!sources.has(file)) {
    const full = path.join(ROOT, file)
    sources.set(file, fs.existsSync(full) ? ts.createSourceFile(file, fs.readFileSync(full, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS) : null)
  }
  return sources.get(file)!
}
const lineOf = (n: ts.Node): number => n.getSourceFile().getLineAndCharacterOfPosition(n.getStart()).line + 1
const at = (n: ts.Node): string => `${n.getSourceFile().fileName}:${lineOf(n)}`

function strip(e: ts.Expression): ts.Expression {
  let x = e
  while (ts.isParenthesizedExpression(x) || ts.isAsExpression(x) || ts.isNonNullExpression(x) || ts.isSatisfiesExpression(x)) x = x.expression
  return x
}

/** The file an import names, among the page's: `@/...` is web/src, a relative one is beside the importer. */
function moduleFile(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? path.posix.join('web/src', spec.slice(2)) : spec.startsWith('.') ? path.posix.join(path.posix.dirname(from), spec) : null
  if (!base) return null
  for (const tail of ['.ts', '.tsx', '/index.ts', '/index.tsx', '']) if (parsed(base + tail) && /\.tsx?$/.test(base + tail)) return base + tail
  return null
}

/** The name a function goes by: its own, or the variable or property it is assigned to, through React's wrappers around it. */
function nameOf(fn: Fn): string | null {
  if (!ts.isArrowFunction(fn) && fn.name) return fn.name.getText()
  let up: ts.Node = fn
  while (ts.isParenthesizedExpression(up.parent) || ts.isAsExpression(up.parent) || (ts.isCallExpression(up.parent) && up.parent.arguments[0] === up)) up = up.parent
  const holder = up.parent
  if (ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) return holder.name.text
  return null
}

/** What a name stands for where it is used. */
type Decl =
  | { kind: 'param'; fn: Fn; index: number; path: string[]; rest: boolean }
  | { kind: 'var'; decl: ts.VariableDeclaration; path: Array<string | number> }
  | { kind: 'fn'; fn: Fn }
  | { kind: 'import'; module: string; name: string }

/** Where `name` is bound inside a binding pattern: the property names (or indexes) that lead to it. */
function pathIn(binding: ts.BindingName, name: string): { path: Array<string | number>; rest: boolean } | null {
  if (ts.isIdentifier(binding)) return binding.text === name ? { path: [], rest: false } : null
  for (let i = 0; i < binding.elements.length; i++) {
    const el = binding.elements[i]!
    if (ts.isOmittedExpression(el)) continue
    const inner = pathIn(el.name, name)
    if (!inner) continue
    if (el.dotDotDotToken) return { path: [], rest: true }
    const step = ts.isArrayBindingPattern(binding) ? i : (el.propertyName ?? el.name).getText()
    return { path: [step, ...inner.path], rest: inner.rest }
  }
  return null
}

function declarationOf(id: ts.Identifier): Decl | null {
  const name = id.text
  for (let scope: ts.Node | undefined = id.parent; scope; scope = scope.parent) {
    if (isFn(scope)) {
      for (let index = 0; index < scope.parameters.length; index++) {
        const found = pathIn(scope.parameters[index]!.name, name)
        if (found) return { kind: 'param', fn: scope, index, path: found.path.map(String), rest: found.rest }
      }
    }
    const statements = ts.isBlock(scope) || ts.isSourceFile(scope) || ts.isModuleBlock(scope) ? scope.statements : null
    if (!statements) continue
    for (const st of statements) {
      if (ts.isVariableStatement(st)) {
        for (const decl of st.declarationList.declarations) {
          const found = pathIn(decl.name, name)
          if (found) return { kind: 'var', decl, path: found.path }
        }
      } else if (ts.isFunctionDeclaration(st) && st.name?.text === name) {
        return { kind: 'fn', fn: st }
      } else if (ts.isImportDeclaration(st) && st.importClause && ts.isStringLiteral(st.moduleSpecifier)) {
        const clause = st.importClause
        if (clause.name?.text === name) return { kind: 'import', module: st.moduleSpecifier.text, name: 'default' }
        if (clause.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) if (el.name.text === name) return { kind: 'import', module: st.moduleSpecifier.text, name: (el.propertyName ?? el.name).text }
        }
      }
    }
  }
  return null
}

/** Every opening tag and every call of the page, by name. */
interface Uses { tags: Map<string, ts.JsxOpeningLikeElement[]>; calls: Map<string, ts.CallExpression[]> }
let usesIndex: Uses | null = null
function uses(): Uses {
  if (usesIndex) return usesIndex
  const index: Uses = { tags: new Map(), calls: new Map() }
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => { if (!map.has(key)) map.set(key, []); map.get(key)!.push(value) }
  for (const file of scannedFiles().page) {
    const sf = parsed(file)
    if (!sf) continue
    const visit = (n: ts.Node): void => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) add(index.tags, n.tagName.getText(), n)
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) add(index.calls, n.expression.text, n)
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  usesIndex = index
  return index
}

const allOf = (verdicts: Verdict[], none: Verdict): Verdict => verdicts.find((v) => !v.ok) ?? verdicts[0] ?? none

const MAX_DEPTH = 60

/**
 * What an expression comes down to, followed through names, members, hooks and imports:
 *   node     a function, an object or a list written out, or a call the scan knows (useState, useRef)
 *   setter   the second of a useState or useReducer pair
 *   outside  handed in from outside: parameter `index` of `fn`, then these members of it
 *   either   one of several, by a condition: `a ? b : c`, `a ?? b`
 */
type Reduced =
  | { kind: 'node'; node: ts.Node }
  | { kind: 'setter'; hook: string }
  | { kind: 'outside'; fn: Fn; index: number; members: string[] }
  | { kind: 'either'; options: Reduced[] }
  | { kind: 'fail'; why: string }
const fail = (why: string): Reduced => ({ kind: 'fail', why })

/** The expressions a function gives back. */
function returned(fn: Fn): ts.Expression[] {
  if (!fn.body) return []
  if (!ts.isBlock(fn.body)) return [fn.body]
  const out: ts.Expression[] = []
  const visit = (n: ts.Node): void => {
    if (isFn(n)) return
    if (ts.isReturnStatement(n) && n.expression) out.push(n.expression)
    ts.forEachChild(n, visit)
  }
  ts.forEachChild(fn.body, visit)
  return out
}

/** What a module exports under `name`: a function, or the value of a constant. */
function exported(from: string, spec: string, name: string, depth: number): Reduced {
  const file = moduleFile(from, spec)
  const sf = file ? parsed(file) : null
  if (!sf) return fail(`"${name}" comes from ${spec}, which the scan does not read`)
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) return { kind: 'node', node: st }
    if (ts.isVariableStatement(st)) for (const decl of st.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) return reduce(decl.initializer, depth + 1)
    }
    // Handed on from another module.
    if (ts.isExportDeclaration(st) && st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier) && st.exportClause && ts.isNamedExports(st.exportClause)) {
      const el = st.exportClause.elements.find((e) => e.name.text === name)
      if (el) return exported(file!, st.moduleSpecifier.text, (el.propertyName ?? el.name).text, depth + 1)
    }
  }
  return fail(`${file}: exports no "${name}" the scan can read`)
}

function reduceName(id: ts.Identifier, depth: number): Reduced {
  if (depth > MAX_DEPTH) return fail(`too many steps (${at(id)})`)
  const decl = declarationOf(id)
  if (!decl) return fail(`${at(id)}: "${id.text}" is declared nowhere the scan reads`)
  if (decl.kind === 'fn') return { kind: 'node', node: decl.fn }
  if (decl.kind === 'import') return exported(id.getSourceFile().fileName, decl.module, decl.name, depth + 1)
  if (decl.kind === 'param') return { kind: 'outside', fn: decl.fn, index: decl.index, members: decl.rest ? [] : decl.path }
  if (!decl.decl.initializer) return fail(`${at(id)}: "${id.text}" has no value where it is declared`)
  let value = reduce(decl.decl.initializer, depth + 1)
  for (const step of decl.path) value = member(value, step, depth + 1)
  return value
}

/** One part of a value: a property of an object, one of a pair. */
function member(of: Reduced, step: string | number, depth: number): Reduced {
  if (of.kind === 'fail') return of
  if (of.kind === 'either') return { kind: 'either', options: of.options.map((o) => member(o, step, depth + 1)) }
  if (of.kind === 'outside') return { ...of, members: [...of.members, String(step)] }
  if (of.kind === 'setter') return fail(`a state setter has no "${String(step)}"`)
  const node = of.node
  if (ts.isObjectLiteralExpression(node)) {
    const property = node.properties.find((p) => p.name?.getText() === String(step))
    if (property && ts.isShorthandPropertyAssignment(property)) return reduceName(property.name, depth + 1)
    if (property && ts.isPropertyAssignment(property)) return reduce(property.initializer, depth + 1)
    if (property && ts.isMethodDeclaration(property)) return { kind: 'node', node: property }
    for (const spread of node.properties.filter(ts.isSpreadAssignment)) {
      const inSpread = member(reduce(spread.expression, depth + 1), step, depth + 1)
      if (inSpread.kind !== 'fail') return inSpread
    }
    return fail(`${at(node)}: the object has no "${String(step)}" the scan can read`)
  }
  if (ts.isArrayLiteralExpression(node) && typeof step === 'number' && node.elements[step]) return reduce(node.elements[step]!, depth + 1)
  if (ts.isCallExpression(node)) {
    const callee = strip(node.expression)
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
    if (STATE_HOOKS.has(name)) return step === 1 ? { kind: 'setter', hook: name } : fail(`${at(node)}: not the setter of ${name}`)
    // A ref that holds a value: `const kept = useRef(value)`, read as `kept.current`.
    if (name === 'useRef' && step === 'current' && node.arguments[0]) return reduce(node.arguments[0], depth + 1)
  }
  return fail(`${at(node)}: "${String(step)}" of this is not something the scan can follow`)
}

function reduce(given: ts.Expression, depth: number): Reduced {
  if (depth > MAX_DEPTH) return fail(`too many steps (${at(given)})`)
  const e = strip(given)
  if (isFn(e) || ts.isObjectLiteralExpression(e) || ts.isArrayLiteralExpression(e)) return { kind: 'node', node: e }
  if (ts.isIdentifier(e)) return reduceName(e, depth + 1)
  if (ts.isPropertyAccessExpression(e)) return member(reduce(e.expression, depth + 1), e.name.text, depth + 1)
  if (ts.isConditionalExpression(e)) return { kind: 'either', options: [reduce(e.whenTrue, depth + 1), reduce(e.whenFalse, depth + 1)] }
  if (ts.isBinaryExpression(e) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(e.operatorToken.kind)) return { kind: 'either', options: [reduce(e.left, depth + 1), reduce(e.right, depth + 1)] }
  if (ts.isCallExpression(e)) {
    const callee = strip(e.expression)
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
    if (STATE_HOOKS.has(name) || name === 'useRef') return { kind: 'node', node: e }
    if (WRAPPERS.has(name) && e.arguments[0]) return reduce(e.arguments[0], depth + 1)
    // What a hook or a maker gives back: `useDraft(key)`, `field('title')`, `useMemo(() => ({ ... }), deps)`.
    const made = name === 'useMemo' && e.arguments[0] ? reduce(e.arguments[0], depth + 1) : reduce(callee, depth + 1)
    if (made.kind !== 'node' || !isFn(made.node)) return made.kind === 'fail' ? made : fail(`${at(e)}: ${callee.getText()}() is not a function the scan can read`)
    const gives = returned(made.node)
    if (gives.length !== 1) return fail(`${at(made.node)}: gives back ${gives.length} things, the scan reads one`)
    return reduce(gives[0]!, depth + 1)
  }
  return fail(`${at(e)}: \`${e.getText().replace(/\s+/g, ' ').slice(0, 80)}\` is not something the scan can follow`)
}

const following = new Set<string>()
const followed = new Map<string, Verdict>()
/** For each thing handed in from outside (`AnswerBox.onChange`), the places of the page read for it. */
const places = new Map<string, Set<string>>()

/** Whether a name, where it is used, stands for this very function (another file's own `change` or `Row` does not). */
const refersTo = (name: ts.Node, fn: Fn): boolean => {
  if (!ts.isIdentifier(name)) return false
  const value = reduceName(name, 0)
  return value.kind === 'node' && value.node === fn
}

/** A verdict reached through another place: a failure says through where. */
const within = (v: Verdict, through: ts.Node): Verdict => (v.ok || v.why.includes(at(through)) ? v : bad(`${v.why} (through ${at(through)})`))

/** What was handed in from outside, read at every place of the page that hands it in. */
function followOutside(fn: Fn, index: number, members: string[], depth: number, wordsAt: number): Verdict {
  const name = nameOf(fn)
  if (!name) return bad(`${at(fn)}: a parameter of a function with no name`)
  const key = `${fn.getSourceFile().fileName}:${name}:${index}:${members.join('.')}:${wordsAt}`
  if (followed.has(key)) return followed.get(key)!
  if (following.has(key)) return ok('itself')
  following.add(key)
  const verdicts: Verdict[] = []
  const read = new Set<string>()
  places.set(`${name}.${members.join('.') || `#${index}`}`, read)
  const take = (from: ts.Expression, steps: string[], through: ts.Node): void => {
    read.add(at(through))
    let value = reduce(from, depth + 1)
    for (const step of steps) value = member(value, step, depth + 1)
    verdicts.push(within(verdictOf(value, depth + 1, wordsAt), through))
  }
  if (/^[A-Z]/.test(name) && index === 0 && members.length > 0) {
    // A component's prop: every tag of that name.
    for (const tag of (uses().tags.get(name) ?? []).filter((t) => refersTo(t.tagName, fn))) {
      const given = tag.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === members[0])
      if (given) {
        const value = given.initializer && ts.isJsxExpression(given.initializer) ? given.initializer.expression : null
        if (value) take(value, members.slice(1), tag)
        else verdicts.push(bad(`${at(tag)}: <${name} ${members[0]}> is not an expression`))
        continue
      }
      // Not named at the tag: it may come in a spread.
      for (const spread of tag.attributes.properties.filter(ts.isJsxSpreadAttribute)) {
        let value = reduce(spread.expression, depth + 1)
        for (const step of members) value = member(value, step, depth + 1)
        if (value.kind !== 'fail') { read.add(at(tag)); verdicts.push(within(verdictOf(value, depth + 1, wordsAt), tag)) }
        else if (members[0] === 'setText') verdicts.push(bad(`${at(tag)}: <${name}> takes its props from a spread the scan does not read (${value.why})`))
      }
    }
    if (verdicts.length === 0) verdicts.push(bad(`${at(fn)}: no place of the page gives <${name} ${members[0]}>: whoever does is not this repository's code`))
  } else {
    for (const call of (uses().calls.get(name) ?? []).filter((c) => refersTo(c.expression, fn))) if (call.arguments[index]) take(call.arguments[index]!, members, call)
    if (verdicts.length === 0) verdicts.push(bad(`${at(fn)}: no place of the page calls ${name}() with it`))
  }
  following.delete(key)
  const verdict = allOf(verdicts, bad('nothing'))
  followed.set(key, verdict)
  return verdict
}

function verdictOf(value: Reduced, depth: number, wordsAt: number): Verdict {
  if (value.kind === 'fail') return bad(value.why)
  if (value.kind === 'either') return allOf(value.options.map((o) => verdictOf(o, depth + 1, wordsAt)), bad('nothing'))
  if (value.kind === 'setter') return ok(value.hook)
  if (value.kind === 'outside') return followOutside(value.fn, value.index, value.members, depth + 1, wordsAt)
  return isFn(value.node) ? resolveFunction(value.node, depth + 1, wordsAt) : bad(`${at(value.node)}: not a function`)
}

/** Whether a call's value is thrown away: it is there for what it does. */
function forItsEffect(call: ts.CallExpression): boolean {
  let n: ts.Node = call
  for (;;) {
    const p = n.parent
    if (ts.isParenthesizedExpression(p) || ts.isVoidExpression(p) || ts.isAwaitExpression(p) || ts.isNonNullExpression(p)) { n = p; continue }
    if (ts.isBinaryExpression(p) && p.right === n && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.CommaToken].includes(p.operatorToken.kind)) { n = p; continue }
    if (ts.isBinaryExpression(p) && p.left === n && p.operatorToken.kind === ts.SyntaxKind.CommaToken) { n = p; continue }
    if (ts.isConditionalExpression(p) && (p.whenTrue === n || p.whenFalse === n)) { n = p; continue }
    return ts.isExpressionStatement(p) || ts.isReturnStatement(p) || (ts.isArrowFunction(p) && p.body === n)
  }
}

/**
 * A function handed the words as its parameter `wordsAt`: it sets at the call when one of the
 * calls it hands them to, itself, does.
 */
function resolveFunction(fn: Fn, depth: number, wordsAt: number): Verdict {
  if (depth > MAX_DEPTH) return bad(`too many steps (${at(fn)})`)
  const first = fn.parameters[wordsAt]?.name
  if (!first || !ts.isIdentifier(first) || !fn.body) return bad(`${at(fn)}: a function that takes no words`)
  // The words, and the names given to what is made of them.
  const words = new Set([first.text])
  const names = (n: ts.Node): boolean => {
    let found = false
    const visit = (x: ts.Node): void => {
      if (found) return
      if (ts.isIdentifier(x) && words.has(x.text)) {
        const p = x.parent
        const isName = (ts.isPropertyAccessExpression(p) && p.name === x) || (ts.isPropertyAssignment(p) && p.name === x) || (ts.isBindingElement(p) && p.propertyName === x)
        if (!isName) { found = true; return }
      }
      ts.forEachChild(x, visit)
    }
    visit(n)
    return found
  }
  const own = (n: ts.Node): boolean => {
    for (let up = n.parent; up && up !== fn; up = up.parent) if (isFn(up)) return false
    return true
  }
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && n.initializer && names(n.initializer)) {
      const add = (b: ts.BindingName): void => { if (ts.isIdentifier(b)) words.add(b.text); else for (const el of b.elements) if (!ts.isOmittedExpression(el)) add(el.name) }
      add(n.name)
    }
    ts.forEachChild(n, collect)
  }
  collect(fn.body)
  const carriers: ts.CallExpression[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && own(n) && forItsEffect(n) && n.arguments.some((a) => names(a))) { carriers.push(n); return }
    ts.forEachChild(n, visit)
  }
  visit(fn.body)
  let later: string | null = null
  let why: string | null = null
  for (const call of carriers) {
    const callee = strip(call.expression)
    const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null
    if (name && LATER.has(name)) { later = later ?? `${at(call)}: the words are stored later (${name})`; continue }
    const v = verdictOf(reduce(callee, depth + 1), depth + 1, call.arguments.findIndex((a) => names(a)))
    if (v.ok) return v
    why = why ?? v.why
  }
  // A store outside React (read with useSyncExternalStore): the words are kept and its listeners told in this call.
  if (!later && tellsListeners(fn)) return ok('a store that tells its listeners')
  return bad(later ?? why ?? `${at(fn)}: the words are handed to no call`)
}

/** Whether a function calls every one of its listeners itself: `for (const tell of listeners) tell()`. */
function tellsListeners(fn: Fn): boolean {
  let tells = false
  const visit = (n: ts.Node): void => {
    if (tells || (n !== fn && isFn(n))) return
    if (ts.isForOfStatement(n) && /listeners/i.test(n.expression.getText()) && ts.isVariableDeclarationList(n.initializer)) {
      const each = n.initializer.declarations[0]?.name
      const called = (x: ts.Node): boolean => (ts.isCallExpression(x) && ts.isIdentifier(x.expression) && ts.isIdentifier(each!) && x.expression.text === each.text) || !!ts.forEachChild(x, (c) => called(c) || undefined)
      if (each && called(n.statement)) { tells = true; return }
    }
    ts.forEachChild(n, visit)
  }
  visit(fn)
  return tells
}

/** What an expression handed over as a setter does with the words. */
const resolve = (given: ts.Expression): Verdict => verdictOf(reduce(given, 1), 1, 0)

/** After micBoxSetters: how many places of the page were read for each thing a shared box is handed (`AnswerBox.onChange`). */
export function placesFollowed(): Record<string, number> {
  return Object.fromEntries([...places].map(([key, read]) => [key, read.size] as [string, number]).sort(([a], [b]) => a.localeCompare(b)))
}

/** Every box with a mic of the page, with what its setter does with the words. */
export function micBoxSetters(): SetterUse[] {
  const found: SetterUse[] = []
  const index = uses()
  for (const name of MIC_BOXES) {
    for (const tag of index.tags.get(name) ?? []) {
      const given = tag.attributes.properties.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText() === 'setText')
      const value = given?.initializer && ts.isJsxExpression(given.initializer) ? given.initializer.expression : null
      const file = tag.getSourceFile().fileName
      if (value) { found.push({ file, line: lineOf(tag), box: `<${name} setText>`, setter: value.getText().replace(/\s+/g, ' '), verdict: resolve(value) }); continue }
      // Given in a spread: the props of the component it is written in (MicField's `{...mic}`), or an object made for it.
      const spreads = tag.attributes.properties.filter(ts.isJsxSpreadAttribute)
      const verdicts = spreads.map((spread) => verdictOf(member(reduce(spread.expression, 1), 'setText', 1), 1, 0)).filter((v, _, all) => v.ok || all.every((other) => !other.ok))
      found.push({ file, line: lineOf(tag), box: `<${name} {...}>`, setter: spreads.map((s) => s.getText()).join(' '), verdict: allOf(verdicts, bad(`${at(tag)}: <${name}> is given no setText`)) })
    }
  }
  for (const call of index.calls.get('useBoxDictation') ?? []) {
    const arg = call.arguments[2]
    if (arg) found.push({ file: call.getSourceFile().fileName, line: lineOf(call), box: 'useBoxDictation()', setter: arg.getText().replace(/\s+/g, ' '), verdict: resolve(arg) })
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
}

/** The same reading of one sample text, for the test that shows the scan sees what it guards against. */
export function sampleSetters(file: string, source: string): SetterUse[] {
  const before = { index: usesIndex, source: sources.get(file) }
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  sources.set(file, sf)
  const index: Uses = { tags: new Map(), calls: new Map() }
  const add = <T>(map: Map<string, T[]>, key: string, value: T) => { if (!map.has(key)) map.set(key, []); map.get(key)!.push(value) }
  const visit = (n: ts.Node): void => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) add(index.tags, n.tagName.getText(), n)
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) add(index.calls, n.expression.text, n)
    ts.forEachChild(n, visit)
  }
  visit(sf)
  usesIndex = index
  followed.clear()
  places.clear()
  try {
    return micBoxSetters()
  } finally {
    usesIndex = before.index
    followed.clear()
    places.clear()
    if (before.source === undefined) sources.delete(file); else sources.set(file, before.source)
  }
}
