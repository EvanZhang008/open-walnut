/**
 * A phone UI test that types and then taps waits until the field shows what it typed: `typeWhole`
 * (ios-native/WalnutUITests/ElementWaits.swift), not a bare `typeText`. `typeText` returns once its
 * key events are sent, and on a slow machine the tap after it reached a field that held only "F" of
 * "Fetch the docs page instead", which is what was sent (2026-12-27, CI run 52064224695).
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
/** Words typed, not Return alone nor delete keys. */
const TYPES = /\.typeText\((?!"\\n"|.*XCUIKeyboardKey)/

/** The lines that type with a bare typeText and tap in the same line or the next four, with no read of the field's value between. */
export function tapsOnHalfTyped(src: string): number[] {
  const lines = src.split('\n')
  return lines.flatMap((line, i) => {
    const at = /^\s*\/\//.test(line) ? -1 : line.search(TYPES)
    if (at < 0) return []
    const rest = line.slice(at).replace(/^\.typeText\((?:[^()]|\([^()]*\))*\)/, '')
    for (const next of [rest, ...lines.slice(i + 1).filter((l) => l.trim() && !/^\s*\/\//.test(l)).slice(0, 4)]) {
      if (/\.value\b|waitForValue|\.typeText\(|\.typeWhole\(|^\s*(?:private |@MainActor )*func |^ {4}\}\s*$/.test(next)) return []
      if (/\.tap\(\)/.test(next)) return [i + 1]
    }
    return []
  })
}

describe('iOS UI tests: a tap after typing waits for the words', () => {
  it('finds a tap right after a bare typeText, and leaves the rest', () => {
    expect(tapsOnHalfTyped('field.typeText("Plan it")\nsend.tap()')).toEqual([1])
    expect(tapsOnHalfTyped('if field.exists { field.tap(); field.typeText(token); connect.tap() }')).toEqual([1])
    expect(tapsOnHalfTyped('note.typeText("Fetch it")\nlet deny = id("deny", in: app)\nXCTAssertTrue(waitToMatch(deny, "isEnabled == true"))\ndeny.tap()')).toEqual([1])
    expect(tapsOnHalfTyped('field.typeWhole("Plan it")\nsend.tap()')).toEqual([])
    expect(tapsOnHalfTyped('field.typeText("Plan it")\nXCTAssertTrue(waitForValue(field, "Plan it"))\nsend.tap()')).toEqual([])
    expect(tapsOnHalfTyped('field.typeText("\\n")\nsend.tap()')).toEqual([])
  })

  it('no UI test taps right after a bare typeText', () => {
    const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
    const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')
    expect(files.filter((f) => read(f).includes('.typeWhole(')).length).toBeGreaterThan(20)
    expect(files.flatMap((f) => tapsOnHalfTyped(read(f)).map((n) => `${f}:${n}`)), 'type with field.typeWhole("...") before a tap').toEqual([])
  })

  it('typeWhole reads the field until it shows the words', () => {
    const body = /func typeWhole\([\s\S]*?\n {4}\}\n/.exec(fs.readFileSync(path.join(UI_TESTS, 'ElementWaits.swift'), 'utf8'))?.[0] ?? ''
    expect(body).toMatch(/typeText\(text\)[\s\S]*pollUntil\([\s\S]*readOnce\(self\)\?\.value[\s\S]*shown\.contains\(text\)/)
  })
})
