/**
 * The live card's shared cases (tests/fixtures/card-stream/cases.json, experiment
 * threads_card_stream): the phone's port of cardStreamParts (ios-native CardStream.swift,
 * CardStreamCasesTests) reads the same file, so the file must be what the server's reader gives
 * now. A change to src/lib/card-stream.ts or the rules under it fails here until the file is
 * regenerated (`bun tests/fixtures/card-stream/gen-cases.ts`), and then on the phone until its port
 * follows.
 *
 * One exception, PHONE_BEHIND below: the phone's live card has not taken the turn join rule yet
 * (src/lib/card-turn.ts joinTurnWords, 2026-12-06: a later message's words for a thread are added
 * below a result, replacing only holding words or an earlier piece they rewrite). For those cases
 * the shared file keeps the words the phone gives (the older rule: the newest message's pair wins),
 * and their words by the join rule live on the TypeScript side only, in
 * tests/fixtures/card-stream/turn-join-live.json. Meanwhile the phone's live card follows the old
 * rule while a second message of a turn is written; the stored card, joined by the server, replaces
 * it at the turn's end. The Swift port moves these cases back into the shared file and empties the
 * list (its land regenerates cases.json and runs both sides).
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cardStreamParts } from '../../src/lib/card-stream.js'
import { CASES_FILE, TURN_JOIN_FILE, cardStreamCases, sharedCasesJson, turnJoinJson, type CardStreamCase } from '../fixtures/card-stream/gen-cases.js'

/** The phone's live card has not taken the turn join rule yet: these cases only shrink, to none. */
const PHONE_BEHIND: readonly string[] = [
  'the same thread opened in two messages',
  'closed, then opened again in a later message, its end line half written',
  'opened twice in one later message: the first start over holds',
  'a later message\'s line after a closed pair: the words above it are the card',
  'a later message\'s line after a closed pair takes its words back to the tag before them',
  'a later message\'s second line for one thread starts nothing over',
  'a line for a pair closed in the same message starts nothing over',
]
/** The list's size when it was made: it never grows. */
const PHONE_BEHIND_MAX = 7

const shared = JSON.parse(fs.readFileSync(CASES_FILE, 'utf8')) as CardStreamCase[]
const tsSide = JSON.parse(fs.readFileSync(TURN_JOIN_FILE, 'utf8')) as CardStreamCase[]
const behind = new Set(PHONE_BEHIND)

describe('the shared card stream cases', () => {
  it('cases.json is what cardStreamParts reads from its inputs now, but for the cases the phone is behind on', () => {
    expect(fs.readFileSync(CASES_FILE, 'utf8')).toBe(sharedCasesJson(behind, shared))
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

describe('the phone\'s live card has not taken the turn join rule yet', () => {
  it('the list only shrinks, and names each case once', () => {
    expect(PHONE_BEHIND.length).toBeLessThanOrEqual(PHONE_BEHIND_MAX)
    expect(behind.size).toBe(PHONE_BEHIND.length)
  })

  it('each name is a case of the shared file, whose words there are still not the join rule\'s', () => {
    for (const label of PHONE_BEHIND) {
      const c = shared.find((x) => x.label === label)
      expect(c, label).toBeDefined()
      // Once the shared file holds the join rule's words for it, the case leaves the list.
      expect(c!.parts, label).not.toEqual(cardStreamParts(c!.texts))
    }
  })

  it('each has its counterpart on the TypeScript side, with the same texts, read by the join rule now', () => {
    expect(tsSide.map((c) => c.label).sort()).toEqual([...PHONE_BEHIND].sort())
    for (const c of tsSide) expect(c.texts, c.label).toEqual(shared.find((x) => x.label === c.label)!.texts)
    expect(fs.readFileSync(TURN_JOIN_FILE, 'utf8')).toBe(turnJoinJson(behind))
  })
})
