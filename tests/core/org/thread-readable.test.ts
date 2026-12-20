/**
 * A readable version of a request of his (src/core/org/thread-readable.ts). The experiment that wrote
 * one, threads_request_readable, was retired on 2026-12-20: what it wrote stays on the requests as data
 * (kept whole, a malformed one dropped), and numbersKept, the check it ran on a draft, stays for the
 * requests layer. Invented garden data; other scripts only as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { numbersKept } from '../../../src/core/org/thread-readable.js'
import { normalizeRequestFields } from '../../../src/core/org/thread-requests.js'

const LONG = 'so i was thinking maybe we move the tomatos to the south bed but only if the soil there drains ok, ideally before the 15th, and no more than 12 plants because the rest go to the neighbours, does that make sense or is it too late'

describe('the same numbers', () => {
  it('a lost or changed number refuses it', () => {
    expect(numbersKept(LONG, 'Move them south only if it drains, ideally by the 15th, at most 12 plants.')).toBe(true)
    expect(numbersKept(LONG, 'Move them south, ideally by the 15th.')).toBe(false)
    expect(numbersKept(LONG, 'Move them south, ideally by the 16th, at most 12 plants.')).toBe(false)
    // Both ways: a number the rewrite adds refuses it too.
    expect(numbersKept('a few plants', 'at most 3 plants')).toBe(false)
    // Digit groups, leading zeros folded: the same time or date however it is punctuated.
    expect(numbersKept('water at 9:30 on the 08th', 'water at 9点30 on the 8th')).toBe(true)
    // A different grouping is refused, which is safe: nothing is stored.
    expect(numbersKept('keep it under 1,200 g', 'keep it under 1200 g')).toBe(false)
  })
})

describe('stored on the request', () => {
  it('a version written before stays when whole, dropped when malformed', () => {
    const ok = { readable: { title: 'Move the tomatoes?', summary: 'Only if it drains.', lang: 'Chinese', at: '2026-12-08T22:00:00.000Z', of: '233#1k2j3h' } }
    expect(normalizeRequestFields(ok)).toBe(ok)
    expect(normalizeRequestFields({ readable: { title: 'x' } as never })).toEqual({})
  })
})
