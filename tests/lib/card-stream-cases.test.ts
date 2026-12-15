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
import { CASES_FILE, PLAIN_TWICE_FILE, cardStreamCases, casesJson, plainTwiceCases, plainTwiceJson } from '../fixtures/card-stream/gen-cases.js'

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

// Review dupline r1, N2: two plain state lines of one thread in one message read one of them (src/lib/card-merge-line.ts
// plainLineRead). The phone's port still drops both, so these cases are a file of their own until it follows.
describe('the plain-twice cases, for the phone\'s port to come', () => {
  it('cases-plain-twice.json is what cardStreamParts reads from its inputs now', () => {
    expect(fs.readFileSync(PLAIN_TWICE_FILE, 'utf8')).toBe(plainTwiceJson())
  })

  it('each streams the line read: its words, never the empty card both lines refused gave', () => {
    const cases = plainTwiceCases()
    expect(cases.length).toBeGreaterThanOrEqual(5)
    const qa = cases.find((c) => c.label.startsWith('a working line, the tasks line'))!
    expect(qa.parts).toEqual([{ thread: 'th-0a1b2c3d4e5f', words: 'The raised bed takes 40 cm of soil.', closed: true }])
    expect(cases.filter((c) => c.parts.some((p) => p.closed && p.words)).length).toBeGreaterThanOrEqual(4)
    // None of them is in the file the phone reads yet.
    const labels = new Set(cardStreamCases().map((c) => c.label))
    expect(cases.filter((c) => labels.has(c.label))).toEqual([])
  })
})
