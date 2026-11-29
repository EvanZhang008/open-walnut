/**
 * A phone UI test reads where the keyboard begins only through `keyboardTop(app)`
 * (ios-native/WalnutUITests/KeyboardCover.swift).
 *
 * The `Keyboard` element is only the keys: the predictions bar over them sits outside it and
 * covers the page as much. On CI the Keyboard read from y 583 and the bar from y 539, so the
 * thread list's drags, placed above y 583, started at y 541 on the bar and never moved the list
 * (2026-11-28, run 46105099856, ThreadFollowUpVoiceUITests: a Follow up box left at y 1002), and a
 * check that something sits above the keyboard let it sit under the bar. The class: a `.frame`
 * read on a keyboards query, directly or through a name bound to one.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { code } from './ios-timed-hide-scan'

const UI_TESTS = path.resolve(__dirname, '../../ios-native/WalnutUITests')
const HELPER = 'KeyboardCover.swift'

const files = fs.readdirSync(UI_TESTS).filter((f) => f.endsWith('.swift'))
const read = (f: string) => fs.readFileSync(path.join(UI_TESTS, f), 'utf8')

/** Line numbers of keyboard frame reads in one Swift file. */
export function keyboardFrameReads(raw: string): number[] {
  const src = code(raw)
  const names = [...src.matchAll(/\b(?:let|var)\s+(\w+)\s*=\s*\w*\.?keyboards\b[^\n]*/g)]
    .filter((m) => !/\.(keys|buttons)\b/.test(m[0]))
    .map((m) => m[1])
  const direct = /\bkeyboards\b(?:\.\w+|\[[^\]\n]*\]|\([^)\n]*\))*\.frame\b/
  const bound = names.length ? new RegExp(`\\b(?:${names.join('|')})\\.frame\\b`) : null
  const found: number[] = []
  src.split('\n').forEach((line, i) => {
    if (direct.test(line) || (bound && bound.test(line))) found.push(i + 1)
  })
  return found
}

describe('iOS UI tests: the keyboard begins at the bar over its keys', () => {
  it('finds direct and bound keyboard frame reads, and leaves keys and the helper', () => {
    expect(keyboardFrameReads('x <= app.keyboards.firstMatch.frame.minY')).toEqual([1])
    expect(keyboardFrameReads('x <= app.keyboards.element.frame.minY')).toEqual([1])
    expect(keyboardFrameReads('x <= app.keyboards.element(boundBy: 0).frame.minY')).toEqual([1])
    expect(keyboardFrameReads('let keyboard = app.keyboards.firstMatch\nlet top = keyboard.frame.minY')).toEqual([2])
    expect(keyboardFrameReads('let keyboard = app.keyboards.firstMatch\nkeyboard.waitForExistence(timeout: 5)')).toEqual([])
    expect(keyboardFrameReads('let key = app.keyboards.keys["a"]\nkey.frame.midX')).toEqual([])
    expect(keyboardFrameReads('if let top = keyboardTop(app) { XCTAssertLessThanOrEqual(y, top) }')).toEqual([])
    expect(keyboardFrameReads('// keyboard.frame.minY in a comment')).toEqual([])
  })

  it('no UI test reads the keyboard frame itself', () => {
    const found = files.filter((f) => f !== HELPER).flatMap((f) => keyboardFrameReads(read(f)).map((n) => `${f}:${n}`))
    expect(found, 'use keyboardTop(app) (WalnutUITests/KeyboardCover.swift)').toEqual([])
  })

  it('the helper is defined once and reads the bar over the keys', () => {
    const defs = files.filter((f) => /func keyboardTop\(/.test(read(f)))
    expect(defs).toEqual([HELPER])
    expect(read(HELPER)).toMatch(/SystemInputAssistantView/)
  })
})
