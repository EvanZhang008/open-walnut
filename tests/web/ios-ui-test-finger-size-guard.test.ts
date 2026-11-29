/**
 * A phone UI test checks a size against the 44 pt finger target only through `drawnPoints(_:)`
 * (ios-native/WalnutUITests/FingerSize.swift).
 *
 * An element's frame size is the difference of two screen edges, so a control drawn exactly
 * 44 pt can read 43.99999999999994: the thread card's Follow up mic failed `>= 44` by that much
 * on CI (2026-11-29, run 46249080823, ThreadFollowUpVoiceUITests). The class: a comparison with
 * 44, in an XCTAssert or an operator, whose other side is not `drawnPoints(...)`.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { code } from './ios-timed-hide-scan'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const HELPER = 'FingerSize.swift'

const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

const ROUNDED = /^drawnPoints\(/
const ASSERT = /XCTAssert(?:GreaterThan|LessThan|Equal)(?:OrEqual)?\(\s*([^,]+?)\s*,\s*44(?:\.0)?\b/g
const BEFORE = /(\S+)\s*(?:<=|>=|<|>|==)\s*44(?:\.0)?\b/g
const AFTER = /\b44(?:\.0)?\s*(?:<=|>=|<|>|==)\s*(\S+)/g

/** The raw size checks against 44 pt in one Swift file, as their code text. */
export function rawFingerChecks(raw: string): string[] {
  const src = code(raw)
  const found: string[] = []
  for (const re of [ASSERT, BEFORE, AFTER]) {
    for (const m of src.matchAll(re)) if (!ROUNDED.test(m[1])) found.push(m[0].replace(/\s+/g, ' '))
  }
  return found
}

describe('iOS UI tests: a size is checked against 44 pt as the screen draws it', () => {
  it('finds raw checks in asserts and operators, and leaves rounded ones and other numbers', () => {
    expect(rawFingerChecks('XCTAssertGreaterThanOrEqual(mic.frame.width, 44)')).toHaveLength(1)
    expect(rawFingerChecks('XCTAssertGreaterThanOrEqual(\n    ring.frame.width, 44,\n    "why"\n)')).toHaveLength(1)
    expect(rawFingerChecks('XCTAssertGreaterThanOrEqual(app.buttons["a, b"].frame.width, 44, "x")')).toHaveLength(1)
    expect(rawFingerChecks('if size < 44 {')).toHaveLength(1)
    expect(rawFingerChecks('let top = frame.height < 44 ? frame.minY : 0')).toHaveLength(1)
    expect(rawFingerChecks('if 44 <= filter.frame.width {')).toHaveLength(1)
    expect(rawFingerChecks('XCTAssertGreaterThanOrEqual(drawnPoints(mic.frame.width), 44)')).toEqual([])
    expect(rawFingerChecks('if drawnPoints(size) < 44 {')).toEqual([])
    expect(rawFingerChecks('max(0, (44 - size) / 2)')).toEqual([])
    expect(rawFingerChecks('XCTAssertGreaterThan(picture.frame.width, 100)')).toEqual([])
    expect(rawFingerChecks('XCTAssertGreaterThanOrEqual(x, 440)')).toEqual([])
    expect(rawFingerChecks('// XCTAssertGreaterThanOrEqual(mic.frame.width, 44) in a comment')).toEqual([])
  })

  it('no UI test compares a raw size with 44 pt', () => {
    const found = files.filter((f) => f !== HELPER).flatMap((f) => rawFingerChecks(read(f)).map((c) => `${f}: ${c}`))
    expect(found, 'wrap the size in drawnPoints(...) (WalnutUITests/FingerSize.swift)').toEqual([])
  })

  it('the helper is defined once', () => {
    expect(files.filter((f) => /func drawnPoints\(/.test(read(f)))).toEqual([HELPER])
  })
})
