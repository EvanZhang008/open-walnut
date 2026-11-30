/**
 * A phone UI test never scrolls toward a text input: it scrolls toward the box or row around it.
 *
 * A text view scrolled above the top of the screen reports no frame to XCUITest ({inf, inf, 0, 0}),
 * while every other element of its card reports where it is; below the screen it does report one.
 * So a scroll helper that measured a Follow up input read "not built yet" and searched downward,
 * away from it: 30 drags carried the thread list 6,000 pt and the box read y inf (2026-11-29, CI run
 * 46308803481, ThreadFollowUpVoiceUITests.testLateWordsStayWithTheThreadTheyWereSpokenInto), and
 * `bringIntoView` reads such an input's missing frame as "below" and drags it further off. The
 * class: a scroll helper (`scrollList`, `revealInList`, `bringIntoView`) given a text input, directly
 * or through a name bound to one. The box is `ThreadFollowUpID.box` (ThreadPushUITestCase.swift).
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

/** Comments blanked; strings kept (the "input" part name is a string). */
const withoutComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:"])\/\/.*$/gm, '$1')

/** An expression that names a text input. */
const INPUT =
  /\bfollowUpInput\(|\bThreadFollowUpID\.of\([^)\n]*"input"\)|\bfollowUp\([^)\n]*"input"\)|\.(?:textViews|textFields|secureTextFields|searchFields)\b/

const SCROLL = /\b(?:scrollList|revealInList|bringIntoView)\(\s*(?:app\s*,\s*)?([^,)\n]+)/g

/** Line numbers of scroll helper calls aimed at a text input in one Swift file. */
export function inputScrolls(raw: string): number[] {
  const src = withoutComments(raw)
  const names = [...src.matchAll(/\b(?:let|var)\s+(\w+)\s*=\s*([^\n]+)/g)]
    .filter((m) => INPUT.test(m[2]))
    .map((m) => m[1])
  const bound = names.length ? new RegExp(`^(?:${names.join('|')})$`) : null
  const found: number[] = []
  src.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(SCROLL)) {
      const target = m[1].trim()
      if (INPUT.test(target) || (bound && bound.test(target))) found.push(i + 1)
    }
  })
  return found
}

describe('iOS UI tests: a scroll aims at a framed element, never a text input', () => {
  it('finds direct and bound inputs, and leaves boxes, rows and comments', () => {
    expect(inputScrolls('bringIntoView(followUpInput(thread))')).toEqual([1])
    expect(inputScrolls('let input = followUpInput(ids[0])\nbringIntoView(input)')).toEqual([2])
    expect(inputScrolls('let f = box(ThreadFollowUpID.of(ids[current], "input"))\nscrollList(app, f, tries: 24) { _ in 0 }')).toEqual([2])
    expect(inputScrolls('revealInList(app, app.textFields["name"], up: true)')).toEqual([1])
    expect(inputScrolls('let field = app.textViews.firstMatch\nrevealInList(app, field)')).toEqual([2])
    expect(inputScrolls('bringIntoView(followUpBox(thread))')).toEqual([])
    expect(inputScrolls('let input = followUpInput(t)\nlet box = followUpBox(t)\nscrollList(app, box, tries: 24) { _ in 0 }')).toEqual([])
    expect(inputScrolls('revealInList(app, row)')).toEqual([])
    expect(inputScrolls('// bringIntoView(followUpInput(thread)) in a comment')).toEqual([])
  })

  it('no UI test scrolls toward a text input', () => {
    const found = files.flatMap((f) => inputScrolls(read(f)).map((n) => `${f}:${n}`))
    expect(found, 'scroll toward the box around the input (ThreadFollowUpID.box)').toEqual([])
  })

  it('the Follow up reach scrolls the box and still checks the input', () => {
    const src = read('ThreadPushUITestCase.swift')
    expect(src).toMatch(/static func box\(_ threadId: String\) -> String \{ "org\.thread\.followUp\.\\\(threadId\)" \}/)
    const reach = src.slice(src.indexOf('func reachFollowUp('), src.indexOf('\n    }\n', src.indexOf('func reachFollowUp(')))
    expect(reach).toMatch(/scrollList\(app, box,/)
    expect(reach).toMatch(/XCTAssertLessThanOrEqual\(follow\.frame\.maxY/)
    expect(reach).toMatch(/XCTAssertGreaterThanOrEqual\(follow\.frame\.minY/)
  })
})
