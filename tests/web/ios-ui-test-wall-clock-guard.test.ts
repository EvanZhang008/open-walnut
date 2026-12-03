/**
 * A phone UI test never proves "it happened before the write answered" with a wall-clock bound.
 * XCUITest's own snapshot and tap time count against such a bound, and on a slower runner it is
 * longer than the delay the fixture adds: CI run 47130483839 (2026-12-03) measured 3.17 s against
 * a 2.5 s fixture write in ThreadsModesUITests, though the card had left in the next frame. The
 * order is checked instead: the fixture holds the write unanswered until the test lets it go
 * (`holdWrites` / `releaseWrites`), and the test asserts nothing was answered yet.
 *
 * Members of the class, read from ios-native/WalnutUITests: an XCTAssertLessThan(OrEqual) whose
 * left side is a `timeIntervalSince` and whose bound is anything but a plain number of at least
 * MIN_SECONDS (a generous "it did not hang" limit, which no runner's overhead reaches).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const UI = path.resolve(import.meta.dirname, '../../ios-native/WalnutUITests')
const MIN_SECONDS = 10

const swiftUnder = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? swiftUnder(path.join(dir, e.name)) : e.name.endsWith('.swift') ? [path.join(dir, e.name)] : [])

/** The bounds that break the rule in one source, as `line: text`. */
export function wallClockBounds(src: string): string[] {
  const out: string[] = []
  src.split('\n').forEach((line, i) => {
    const m = /XCTAssertLessThan(?:OrEqual)?\(\s*[^,]*timeIntervalSince\([^)]*\)[^,]*,\s*([^,)]+)/.exec(line)
    if (!m) return
    const bound = m[1]!.trim()
    if (/^\d+(\.\d+)?$/.test(bound) && Number(bound) >= MIN_SECONDS) return
    out.push(`${i + 1}: ${line.trim()}`)
  })
  return out
}

describe('phone UI tests check order, not a wall-clock bound', () => {
  it('no XCTAssertLessThan bounds a timeIntervalSince by a fixture delay or a short literal', () => {
    const bad: string[] = []
    for (const f of swiftUnder(UI)) for (const b of wallClockBounds(fs.readFileSync(f, 'utf8'))) bad.push(`${path.basename(f)}:${b}`)
    expect(bad, 'hold the write in the fixture and assert it was not answered yet (ThreadsModesUITests holdWrites)').toEqual([])
  })

  it('the scan catches the old form (self-check)', () => {
    expect(wallClockBounds('XCTAssertLessThan(Date().timeIntervalSince(tapped), state.slowWrites, "x")')).toHaveLength(1)
    expect(wallClockBounds('XCTAssertLessThan(Date().timeIntervalSince(t), 2.5, "x")')).toHaveLength(1)
    expect(wallClockBounds('XCTAssertLessThan(Date().timeIntervalSince(tappedAt), 10, "x")')).toEqual([])
  })
})
