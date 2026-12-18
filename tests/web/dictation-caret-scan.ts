/**
 * The class "a caret worked out at a dictation's write and placed later", read from the source.
 *
 * 2026-12-18: the composer and useBoxDictation worked out where the caret belongs when a take's
 * words were written and placed it in a later frame. A letter typed in between went in behind
 * the words, the frame then put the caret back in front of that letter, and the rest of the word
 * was typed in front of its own first letter. The rule now (web/src/utils/dictation-landing.ts,
 * R1): the caret is placed in the same task as the write, or in the commit that shows the text.
 *
 * Two things are read, and tests/web/dictation-landing.test.ts holds them:
 *   who is handed dictated words: every file of the page that names `onTranscribe`. A new one
 *   fails until it is listed as a writer (with how it places its caret) or as plumbing;
 *   in the code that writes them, a call that places a caret (setSelectionRange, setSelection,
 *   setTextSelection) inside a callback handed to something that runs it later
 *   (requestAnimationFrame, a timer, a microtask, a promise).
 *
 * Three more readings of the composer are here, with their reasons: who assigns the dictation's
 * state (assignersOf), who writes a box's text by script (valueWritersOf), and who calls a
 * function (callersOf: the ways the box's words leave it).
 *
 * What it cannot read:
 *   a caret placed by a function that is handed over by name (`requestAnimationFrame(place)`)
 *   or reached through another call. useBoxDictation had that shape before the fix and its
 *   wait for a box written outside its commit still has it, so that hook is run instead:
 *   tests/web/box-dictation-caret.test.ts;
 *   a caret moved by other means: focus(), a value written again, select();
 *   whether a caret placed at once is the right one: the tables and the browser scenarios
 *   (tests/e2e/browser/dictation-typing*.spec.ts) hold that.
 */
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { insideOf, scannedFiles } from './capture-open-scan'

const ROOT = path.resolve(__dirname, '../..')

/** A callback handed to one of these runs after the code that handed it over. */
const LATER = new Set(['requestAnimationFrame', 'setTimeout', 'setInterval', 'queueMicrotask', 'requestIdleCallback', 'then', 'finally', 'catch'])
/** Calls that place a caret. */
const CARET = new Set(['setSelectionRange', 'setSelection', 'setTextSelection'])

export interface LaterCaret {
  file: string
  /** The function it is written in. */
  inside: string
  method: string
  /** What runs it later. */
  later: string
  line: number
}

const calleeName = (call: ts.CallExpression): string | null => {
  const callee = call.expression
  if (ts.isIdentifier(callee)) return callee.text
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text
  return null
}

/** The call a function is handed to as an argument, through any parentheses or cast around it. */
function handedTo(fn: ts.Node): ts.CallExpression | null {
  let at = fn
  while (ts.isParenthesizedExpression(at.parent) || ts.isAsExpression(at.parent)) at = at.parent
  const call = at.parent
  return ts.isCallExpression(call) && call.arguments.some((a) => a === at) ? call : null
}

/** Every caret placed inside a callback that runs later, in one source. */
export function laterCaretsIn(file: string, source: string): LaterCaret[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const found: LaterCaret[] = []
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const method = calleeName(n)
      if (method && CARET.has(method)) {
        for (let at: ts.Node | undefined = n.parent; at; at = at.parent) {
          if (!ts.isArrowFunction(at) && !ts.isFunctionExpression(at)) continue
          const call = handedTo(at)
          const later = call ? calleeName(call) : null
          if (later && LATER.has(later)) {
            found.push({ file, inside: insideOf(call!), method, later, line: sf.getLineAndCharacterOfPosition(n.getStart()).line + 1 })
            break
          }
        }
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return found
}

const read = (file: string): string => fs.readFileSync(path.join(ROOT, file), 'utf8')

const parse = (file: string, source: string): ts.SourceFile =>
  ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)

const isAssignment = (n: ts.Node): n is ts.BinaryExpression =>
  ts.isBinaryExpression(n) && n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && n.operatorToken.kind <= ts.SyntaxKind.LastAssignment

/**
 * The class "the dictation's places moved by hand". The composer holds what a dictation owns of
 * the box in one ref, and one function (followBox) moves it with every change of the text. A
 * second mover moves it twice (2026-12-18, the Schedule prompt during a live draft). Read here:
 * the functions that assign the ref (`name.current = ...`, or a member of it).
 */
export function assignersOf(file: string, source: string, ref: string): string[] {
  const sf = parse(file, source)
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (isAssignment(n) && (n.left.getText() === `${ref}.current` || n.left.getText().startsWith(`${ref}.current.`))) found.add(insideOf(n))
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...found].sort()
}

/**
 * The functions that write a box's text by script: `x.value = ...` or `x.setRangeText(...)`.
 * Each is a way the text changes without a key, so each has to reach followBox (through
 * applyText, or the input event it sends) or be a dictation's own write.
 */
export function valueWritersOf(file: string, source: string): string[] {
  const sf = parse(file, source)
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (isAssignment(n) && ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'value') found.add(insideOf(n))
    if (ts.isCallExpression(n) && calleeName(n) === 'setRangeText') found.add(insideOf(n))
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...found].sort()
}

/**
 * The functions that call `name`. For the class "a way the box's words leave it that does not
 * ask first" (2026-12-18: Interrupt & send and Save for later went without the words that
 * waited for an input method): the callers of the function every such way ends in are a list,
 * and each of them asks wordsLeaveBox before anything else.
 */
export function callersOf(file: string, source: string, name: string): string[] {
  const sf = parse(file, source)
  const found = new Set<string>()
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n) && calleeName(n) === name) found.add(insideOf(n))
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return [...found].sort()
}

/** The text of one function of a file, by the name insideOf gives what is written in it. */
export function bodyOf(file: string, source: string, name: string): string {
  const sf = parse(file, source)
  let body = ''
  const visit = (n: ts.Node): void => {
    if (!body && (ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n)) && n.body && insideOf(n.body) === name) body = n.body.getText()
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return body
}

export const sourceOf = read

/** Every caret placed later in one file of the repository, or only those written in the named functions. */
export function laterCarets(file: string, inside?: string[]): LaterCaret[] {
  const all = laterCaretsIn(file, read(file))
  return inside ? all.filter((c) => inside.includes(c.inside)) : all
}

/** The files of the page that name `onTranscribe`: the ones handed dictated words, and the ones that hand them on. */
export function dictationFiles(): string[] {
  return scannedFiles().page.filter((file) => /\bonTranscribe\b/.test(read(file))).sort()
}
