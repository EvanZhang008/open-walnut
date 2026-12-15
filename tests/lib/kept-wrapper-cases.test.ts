/**
 * The shared cases of a thread block the keep rules leave in a reply, its made-up wrapper tag taken
 * out (StripOptions keptBlockWrappers 'drop', 2026-12-14): tests/fixtures/internal-lines/kept-wrapper-cases.json
 * holds what the server's stripTurnMarker draws, finished (`shown`) and while it streams in (`live`), and
 * the same with threads_list_hidden on (`onShown`, `onLive`);
 * the phone runs the same file (ios-native/WalnutTests/KeptBlockWrapperCasesTests.swift), so a change
 * on one side the other lacks fails on one of them.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { stripTurnMarker } from '../../src/lib/turn-end-marker.js'

interface Case { label: string; text: string; shown: string; live: string; onShown: string; onLive: string }
const FILE = 'tests/fixtures/internal-lines/kept-wrapper-cases.json'
const cases = JSON.parse(fs.readFileSync(FILE, 'utf8')) as Case[]

describe('a kept thread block is drawn without its made-up tag, on the server and the phone alike', () => {
  it.each(cases.map((c) => [c.label, c] as const))('%s', (_label, c) => {
    expect(stripTurnMarker(c.text)).toBe(c.shown)
    expect(stripTurnMarker(c.text, true)).toBe(c.live)
    expect(stripTurnMarker(c.text, false, true)).toBe(c.onShown)
    expect(stripTurnMarker(c.text, true, true)).toBe(c.onLive)
  })

  it('the file holds both kinds: a tag that goes and one that stays', () => {
    expect(cases.some((c) => /<\/?walnut-/u.test(c.text) && !/<\/?walnut-/u.test(c.shown))).toBe(true)
    expect(cases.some((c) => /<\/?walnut-/u.test(c.shown))).toBe(true)
  })

  it('the phone runs the same cases through its timeline strip, finished and live', () => {
    const swift = fs.readFileSync('ios-native/WalnutTests/KeptBlockWrapperCasesTests.swift', 'utf8')
    expect(swift).toContain(FILE)
    expect(swift).toMatch(/TimelineTurnMarker\.strip\(c\.text, listHidden: false\), c\.shown/u)
    expect(swift).toMatch(/TimelineTurnMarker\.stripLive\(c\.text, listHidden: false\), c\.live/u)
    expect(swift).toMatch(/SessionOwedRows\.words\(c\.text, listHidden: false\)\.text, c\.shown/u)
    expect(swift).toMatch(/TimelineTurnMarker\.strip\(c\.text, listHidden: true\), c\.onShown/u)
    expect(swift).toMatch(/TimelineTurnMarker\.stripLive\(c\.text, listHidden: true\), c\.onLive/u)
  })
})
