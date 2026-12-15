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

// Review dupline r1, N2: two plain state lines of one thread in one message read one of them (src/lib/card-merge-line.ts
// plainLineRead), and the phone's port (CardPairs.swift `pieces`) reads them from cases.json the same way.
describe('two plain lines of one thread in one message', () => {
  const of = (label: string) => cardStreamCases().find((c) => c.label.startsWith(label))
  it('stream the line read: its words, never the empty card both lines refused gave', () => {
    expect(of('a working line, the tasks line')!.parts).toEqual([{ thread: 'th-0a1b2c3d4e5f', words: 'The raised bed takes 40 cm of soil.', closed: true }])
    // A line sharing another thread's words above it has none of its own: the later line, with words, is read.
    const shared = of('a message with no opening: a working line right below another thread')!
    expect(shared.parts).toEqual([{ thread: 'th-0a1b2c3d4e5f', words: 'The raised bed takes 40 cm of soil.\n\nTwo parts topsoil, one part compost.', closed: true }])
  })
})
