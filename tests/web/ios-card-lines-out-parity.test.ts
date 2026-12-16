/**
 * The phone's "Hidden by Walnut" fold reads card lines by the server's one rule (src/lib/card-lines-out.ts): its port
 * (ios-native/Walnut/Timeline/CardLinesOut.swift) runs the shared cases; its live fold is tested there
 * (CardLinesOutCasesTests, rawline 2026-12-15).
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (p: string) => fs.readFileSync(p, 'utf8')

describe('the phone reads hidden card lines as the server does', () => {
  it('its port runs the shared no-card-lines cases', () => {
    const swift = read('ios-native/WalnutTests/CardLinesOutCasesTests.swift')
    expect(swift).toContain('tests/fixtures/hidden-lines/no-card-lines.json')
    expect(swift).toMatch(/CardLinesOut\.hiddenWithoutCardLines\(c\.hidden, streaming: c\.streaming \?\? false\), c\.drawn/u)
  })
})
