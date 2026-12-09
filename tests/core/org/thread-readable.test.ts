/**
 * A readable version of a request of his (experiment threads_request_readable,
 * src/core/org/thread-readable.ts): made only when it helps (long words, or another script than his
 * reply language), in his reply language, faithful or nothing: a lost number or a check that does not
 * answer FAITHFUL stores nothing. Invented garden data; other scripts only as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { checkPassed, checkPrompt, numbersKept, parseRewrite, readableLanguage, rewritePrompt, wantsReadable, wordsMark } from '../../../src/core/org/thread-readable.js'
import { normalizeRequestFields } from '../../../src/core/org/thread-requests.js'

const CHINESE = 'Talk to the user in Chinese.'
const LONG = 'so i was thinking maybe we move the tomatos to the south bed but only if the soil there drains ok, ideally before the 15th, and no more than 12 plants because the rest go to the neighbours, does that make sense or is it too late'

describe('when a version helps', () => {
  it('long words always; short ones only when in another script than his reply language; empty never', () => {
    expect(wantsReadable(LONG, CHINESE)).toBe(true)
    expect(wantsReadable(LONG, null)).toBe(true)
    expect(wantsReadable('Water the ferns today please, they look dry', CHINESE)).toBe(true)
    expect(wantsReadable('\u4eca\u5929\u7ed9\u8568\u7c7b\u6d47\u6c34', CHINESE)).toBe(false)
    expect(wantsReadable('Water the ferns?', null)).toBe(false)
    expect(wantsReadable('ok thanks, got it', CHINESE)).toBe(false)
    expect(wantsReadable('   ', CHINESE)).toBe(false)
  })

  it('in his reply language, else the language he wrote in', () => {
    expect(readableLanguage(CHINESE)).toMatch(/Chinese/)
    expect(readableLanguage(null)).toBe('the language the words are written in')
    expect(rewritePrompt(LONG, readableLanguage(CHINESE)).system).toContain('Write in Chinese')
  })
})

describe('faithful or nothing', () => {
  it('the prompts ask to keep every negation, number, condition and wish strength, and add nothing', () => {
    const p = rewritePrompt(LONG, 'English').system
    for (const words of ['negation', 'number', 'condition', 'strength of every wish', 'Add nothing']) expect(p).toContain(words)
    expect(checkPrompt(LONG, 't', 's').system).toContain('Unsure: CHANGED')
  })

  it('reads two lines back, SKIP or anything else as none', () => {
    expect(parseRewrite('TITLE: Move the tomatoes south?\nSUMMARY: Only if the soil drains; ideally before the 15th; at most 12 plants.')).toEqual({ title: 'Move the tomatoes south?', summary: 'Only if the soil drains; ideally before the 15th; at most 12 plants.' })
    expect(parseRewrite('SKIP')).toBeNull()
    expect(parseRewrite('Sure! Here is a rewrite.')).toBeNull()
    expect(parseRewrite('TITLE: only a title')).toBeNull()
  })

  it('a lost or changed number refuses it', () => {
    expect(numbersKept(LONG, 'Move them south only if it drains, ideally by the 15th, at most 12 plants.')).toBe(true)
    expect(numbersKept(LONG, 'Move them south, ideally by the 15th.')).toBe(false)
    expect(numbersKept(LONG, 'Move them south, ideally by the 16th, at most 12 plants.')).toBe(false)
    // Both ways: a number the rewrite adds refuses it too.
    expect(numbersKept('a few plants', 'at most 3 plants')).toBe(false)
    // Digit groups, leading zeros folded: the same time or date however it is punctuated.
    expect(numbersKept('water at 9:30 on the 08th', 'water at 9\u70b930 on the 8th')).toBe(true)
    // A different grouping is refused, which is safe: nothing is stored.
    expect(numbersKept('keep it under 1,200 g', 'keep it under 1200 g')).toBe(false)
  })

  it('only a plain FAITHFUL passes the check', () => {
    expect(checkPassed('FAITHFUL')).toBe(true)
    expect(checkPassed(' faithful. ')).toBe(true)
    expect(checkPassed('CHANGED')).toBe(false)
    expect(checkPassed('FAITHFUL, mostly')).toBe(false)
    expect(checkPassed('')).toBe(false)
  })
})

describe('stored on the request', () => {
  it('kept when whole, dropped when malformed; the words mark changes with the words', () => {
    const ok = { readable: { title: 'Move the tomatoes?', summary: 'Only if it drains.', lang: 'Chinese', at: '2026-12-08T22:00:00.000Z', of: wordsMark(LONG) } }
    expect(normalizeRequestFields(ok)).toBe(ok)
    expect(normalizeRequestFields({ readable: { title: 'x' } as never })).toEqual({})
    expect(wordsMark(LONG)).not.toBe(wordsMark(`${LONG} and the peppers too`))
  })
})
