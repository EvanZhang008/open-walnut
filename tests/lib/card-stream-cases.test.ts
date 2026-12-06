/**
 * The live card's shared cases (tests/fixtures/card-stream/cases.json, experiment
 * threads_card_stream): the phone's port of cardStreamParts (ios-native CardStream.swift,
 * CardStreamCasesTests) reads the same file, so the file must be what the server's reader gives
 * now. A change to src/lib/card-stream.ts or the rules under it fails here until the file is
 * regenerated (`bun tests/fixtures/card-stream/gen-cases.ts`), and then on the phone until its port
 * follows.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CASES_FILE, cardStreamCases, casesJson } from '../fixtures/card-stream/gen-cases.js'

describe('the shared card stream cases', () => {
  it('cases.json is what cardStreamParts reads from its inputs now', () => {
    expect(fs.readFileSync(CASES_FILE, 'utf8')).toBe(casesJson())
  })

  it('covers the shapes the phone must match', () => {
    const cases = cardStreamCases()
    expect(cases.length).toBeGreaterThan(100)
    // Some open, some closed, some none, some across messages: the file is no list of empties.
    expect(cases.some((c) => c.parts.some((p) => p.closed))).toBe(true)
    expect(cases.some((c) => c.parts.some((p) => !p.closed && p.words))).toBe(true)
    expect(cases.some((c) => c.parts.length === 0)).toBe(true)
    expect(cases.some((c) => c.texts.length > 1 && c.parts.length > 0)).toBe(true)
    expect(cases.some((c) => c.parts.length > 1)).toBe(true)
  })
})
