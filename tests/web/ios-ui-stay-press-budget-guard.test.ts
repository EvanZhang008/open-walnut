/**
 * Guard, the class "a stay UI test spends its stay on a picture before a press that needs the held
 * card" (2026-12-10, main CI run 48471761909, ThreadsChoiceStaysUITests): the iOS UI tests that
 * shorten the greyed-card stay (`-walnut.debugAckStaySeconds`) press, then press again on the card
 * the first press holds. Between the two, the test scrolled the card's head into sight for a picture
 * (7 s on a loaded CI simulator), so the second press came after the 15 s stay had ended and the
 * card had left, as the app should: the failure read "not in sight". Read from the Swift source:
 *
 *  1. In every test function of such a file, no step that moves the list for a picture (`showCard`,
 *     or a scroll whose only use is a `shot`) sits between its first and its last `.tap()`: a
 *     picture there moves the list and spends the stay; it goes after the last press.
 *  2. The choice test states its budget before its second press (`Self.hold` against the time
 *     since his choice), so a slower step reads as the stay running out, never as a missing control.
 *
 * Fails on a new file or test that scrolls for a picture between two presses of a held card.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const root = path.resolve(import.meta.dirname, '../..')
const DIR = 'ios-native/WalnutUITests'
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')
/** Swift with its comments blanked (a `//` after a space or at a line's start; a URL's `://` stays). */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/gm, '$1')

/** The UI tests that shorten the stay. */
const stayFiles = () =>
  fs.readdirSync(path.join(root, DIR)).filter((f) => f.endsWith('.swift')).map((f) => `${DIR}/${f}`)
    .filter((f) => read(f).includes('-walnut.debugAckStaySeconds'))

/** Each `func test...` body, by name. */
function testBodies(src: string): Array<{ name: string; body: string }> {
  const out: Array<{ name: string; body: string }> = []
  const re = /func (test\w+)\s*\(\)[^{]*\{/g
  const starts = [...src.matchAll(re)]
  starts.forEach((m, i) => {
    const end = i + 1 < starts.length ? starts[i + 1]!.index! : src.length
    out.push({ name: m[1]!, body: src.slice(m.index! + m[0].length, end) })
  })
  return out
}

/** A step that moves the list only for a picture. */
const PICTURE_SCROLL = /\bshowCard\s*\(|\bif\s+(?:bringIntoSight|revealInList|scrollList)\s*\([^{}]*\)\s*\{\s*shot\s*\(/g

/** The pictures that move the list between a test's first and last press. */
export function picturesBetweenPresses(swift: string): string[] {
  const bad: string[] = []
  for (const t of testBodies(code(swift))) {
    const taps = [...t.body.matchAll(/\.tap\(\)/g)].map((m) => m.index!)
    if (taps.length < 2) continue
    const first = taps[0]!, last = taps[taps.length - 1]!
    for (const m of t.body.matchAll(PICTURE_SCROLL)) {
      if (m.index! > first && m.index! < last) bad.push(`${t.name}: ${m[0].trim()}`)
    }
  }
  return bad
}

describe('a stay UI test never spends its stay on a picture between two presses', () => {
  it('reads the stay tests', () => {
    expect(stayFiles().length).toBeGreaterThanOrEqual(4)
  })

  for (const f of stayFiles()) {
    it(path.basename(f), () => {
      expect(picturesBetweenPresses(read(f))).toEqual([])
    })
  }

  it('catches the form that failed on CI', () => {
    const failed = `
      func testTwoPresses() throws {
          option.tap()
          showCard(app, card)
          shot(app, "x")
          ack.tap()
      }`
    expect(picturesBetweenPresses(failed)).toEqual(['testTwoPresses: showCard('])
    const scrolled = `
      func testTwo() throws {
          a.tap()
          if bringIntoSight(app, head) { shot(app, "y") }
          b.tap()
      }`
    expect(picturesBetweenPresses(scrolled)).toHaveLength(1)
    const after = `
      func testAfter() throws {
          a.tap()
          b.tap()
          showCard(app, card)
      }`
    expect(picturesBetweenPresses(after)).toEqual([])
  })

  it('the choice test states its budget before its second press', () => {
    const body = testBodies(code(read(`${DIR}/ThreadsChoiceStaysUITests.swift`)))
      .find((t) => t.name === 'testWithAnotherBoxWaitingOnlyTheDecisionBoxGreysAndTheOtherKeepsItsAcknowledge')!.body
    const budget = body.search(/XCTAssertLessThan\(spent, Self\.hold/)
    const press = body.search(/\back\.tap\(\)/)
    expect(budget).toBeGreaterThan(0)
    expect(budget).toBeLessThan(press)
  })
})
