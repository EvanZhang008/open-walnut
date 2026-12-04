/**
 * A phone UI test that picks the match of a query a finger can reach waits for one to be reachable
 * (ios-native/WalnutUITests/ElementWaits.swift `waitForReachable`), never choosing at one read.
 *
 * A menu, sheet or list that is still coming in has its rows in the tree before a tap can reach
 * them: `query.firstMatch.waitForExistence(...)` returns as soon as the row is there, and a read of
 * `isHittable` right after it reads false while the menu still opens. CI run 47272060824
 * (2026-12-04): SegmentedSwitchBandUITests opened the New Session sheet's Permission Mode menu,
 * found its Plan row 0.6 s later, read it not hittable at once and failed ("newSession.mode's
 * menu row Plan is not reachable"); the same test passed on the run before.
 *
 * The class: within three lines after a `<query>.firstMatch.waitForExistence(`, a choice among the
 * matches by `isHittable` made in a closure at once (`.first {`, `.last {`, `.filter {`, or their
 * `(where:` spelling). A choice made inside a poll (`pollUntil`, `poll(`) waits already.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

const CHOICE = /\.(?:first|last|filter)\s*(?:\(\s*where:\s*)?\{[^}]*\bisHittable\b/
const EXISTS = /\.firstMatch\.waitForExistence\(/
const POLL = /\b(?:pollUntil|poll)\s*\(/

/** Each line (1-based) that chooses a reachable match at one read right after its query's first match appeared. */
export function choiceAtOnceAfterExistence(src: string): number[] {
  const lines = src.split('\n').map((l) => l.replace(/\/\/.*$/, ''))
  const found: number[] = []
  lines.forEach((line, i) => {
    if (!EXISTS.test(line)) return
    for (let j = i + 1; j <= i + 3 && j < lines.length; j++) {
      if (POLL.test(lines[j])) break
      if (CHOICE.test(lines[j])) found.push(j + 1)
    }
  })
  return found
}

describe('a UI test waits for a reachable match instead of choosing at one read', () => {
  it('the detector finds an instant choice after an existence wait, in each spelling', () => {
    const at = (s: string) => choiceAtOnceAfterExistence(s)
    expect(at('XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))\nlet item = (0..<rows.count).map { rows.element(boundBy: $0) }.last { $0.isHittable }')).toEqual([2])
    expect(at('XCTAssertTrue(undos.firstMatch.waitForExistence(timeout: 10), "no")\nguard let undo = undos.allElementsBoundByIndex.first(where: { $0.isHittable }) else {')).toEqual([2])
    expect(at('XCTAssertTrue(chips.firstMatch.waitForExistence(timeout: 15))\nlet other = try XCTUnwrap(\n    (0..<chips.count).map { chips.element(boundBy: $0) }.first { !$0.isSelected && $0.isHittable },')).toEqual([3])
  })

  it('the shared wait, a poll and a far line are not this mistake', () => {
    const at = (s: string) => choiceAtOnceAfterExistence(s)
    expect(at('XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))\nlet item = waitForReachable(rows)')).toEqual([])
    expect(at('XCTAssertTrue(menus.firstMatch.waitForExistence(timeout: 10))\n_ = poll(5) {\n    if let front = all.last(where: { $0.isHittable }) { return true }')).toEqual([])
    expect(at('XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))\na\nb\nc\nlet x = rows.allElementsBoundByIndex.first { $0.isHittable }')).toEqual([])
    expect(at('XCTAssertTrue(rows.firstMatch.waitForExistence(timeout: 10))\n// .first { $0.isHittable } would read once')).toEqual([])
  })

  it('the UI tests are there to read, and the shared wait is in ElementWaits.swift', () => {
    expect(files.length).toBeGreaterThan(20)
    expect(read('ElementWaits.swift')).toMatch(/func waitForReachable\(/)
  })

  it('no UI test chooses a reachable match at one read after its first match appeared', () => {
    const offenders = files.flatMap((f) => choiceAtOnceAfterExistence(read(f)).map((line) => `${f}:${line}`))
    expect(offenders).toEqual([])
  })
})
