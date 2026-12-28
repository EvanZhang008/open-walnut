/**
 * Compact, why combined words were not taken (src/core/org/thread-compact-facts.ts compactWordsMiss): a
 * number, id, link or path is one fact whatever word follows it, and the general measure word of Chinese
 * between a number and its noun changes no fact.
 * Invented garden data; the words not in Latin letters are written as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { COMPACT_TEXT_MAX, compactWords, compactWordsMiss } from '../../../src/core/org/thread-compact'

describe('a name written with digits is one fact, whatever word follows it', () => {
  // The probe's refusal: a commit before a comma in the reply, before a Chinese word in the answer.
  const commit = '\u63d0\u4ea4 3fa9c21b07\uff0c\u6d4b\u8bd5 12 \u4e2a\u6587\u4ef6\u901a\u8fc7\u3002'
  it.each([
    ['a commit', commit, '3fa9c21b07 \u5728\u751f\u4ea7\u4e0a\u8fd0\u884c\uff0c\u6d4b\u8bd5 12 \u4e2a\u6587\u4ef6\u901a\u8fc7\u3002'],
    ['a thread id', '\u5199\u5728 th-58a1c307 \u4e0a\u3002', '\u5df2\u5199\u5165 th-58a1c307 \u5df2\u66f4\u65b0\u3002'],
    ['a part number', 'Part PX-220, ships in 3 days.', 'Part PX-220 \u5df2\u53d1\u8d27, ships in 3 days.'],
    ['a number after #', 'PR #482 \u5df2\u5f00\u3002', '\u5f00\u4e86 PR #482\u3002'],
    ['a link before a Chinese full stop', '\u76d1\u63a7 https://example.org/greenhouse/sensors \u5728\u770b\uff1b', '\u76d1\u63a7\u5730\u5740\u4e3a https://example.org/greenhouse/sensors\u3002'],
  ])('%s', (_name, reply, answer) => {
    expect(compactWordsMiss([{ text: reply }], answer)).toBeNull()
    expect(compactWordsMiss([{ text: answer }], reply)).toBeNull()
  })

  it('the letters of a name are part of its fact, and a Latin unit after it still counts', () => {
    // A version changed is refused, though the title gives the new one's digit.
    expect(compactWords([{ text: 'We stay on v2.' }], 'We stay on v3.', ['Upgrade to v3?']).model).toBe(false)
    expect(compactWords([{ text: 'Sensor S7 reads high.' }], 'Sensor S8 reads high.').model).toBe(false)
    expect(compactWords([{ text: 'Sensor S7 reads high.' }], 'S7 \u8bfb\u6570\u504f\u9ad8\u3002').model).toBe(true)
    expect(compactWords([{ text: 'The timeout-40 min check passed.' }], 'The timeout-40 s check passed.').model).toBe(false)
    expect(compactWords([{ text: 'Part PX-220 mm fits.' }], 'Part PX-220 cm fits.').model).toBe(false)
  })

  it('a number of its own still takes the word after it as its unit', () => {
    // "40 minutes" in Chinese is not "40 seconds".
    expect(compactWords([{ text: '\u7b49\u4e86 40 \u5206\u949f\u3002' }], '\u7b49\u4e86 40 \u79d2\u3002').model).toBe(false)
    // A changed id is still refused.
    expect(compactWords([{ text: 'Merged as 3fa9c21b07.' }], 'Merged as 3fa9c21b08.').model).toBe(false)
  })
})

describe('why the words were not taken', () => {
  const parts = [{ text: 'Two reviewers are on it.' }, { text: 'Approved by both.' }, { text: 'Merged as 7d1e44a, live at 14:05 UTC.' }]

  it('names the rule and the kinds of facts, never the words', () => {
    expect(compactWordsMiss(parts, null)).toEqual({ why: 'empty', kinds: [], count: 0, facts: [] })
    expect(compactWordsMiss(parts, 'x'.repeat(COMPACT_TEXT_MAX + 1))).toEqual({ why: 'long', kinds: [], count: 0, facts: [] })
    expect(compactWordsMiss(parts, 'Merged, live now.')).toMatchObject({ why: 'lost', kinds: ['number'] })
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC; see /garden/logs/merge.txt.')).toEqual({ why: 'made', kinds: ['path'], count: 1, facts: ['/garden/logs/merge.txt'] })
    // The probe's refusal: the words name a reply by its number.
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC. Reply 2 said both approved.')).toEqual({ why: 'made', kinds: ['digit'], count: 1, facts: ['2'] })
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC. Both reviewers approved.')).toBeNull()
  })

  it('a number of the title may be written: the agent reads it too', () => {
    const p = [{ text: 'Done, the bed is dug.' }]
    expect(compactWords(p, 'Bed 4 is dug.').model).toBe(false)
    expect(compactWords(p, 'Bed 4 is dug.', ['Dig bed 4'])).toEqual({ text: 'Bed 4 is dug.', model: true })
    expect(compactWordsMiss(p, 'Bed 4 is dug.', ['Dig bed 4'])).toBeNull()
  })

  it('the general measure word of Chinese between a number and its noun is the same fact without it', () => {
    // "No trip for 2 nights" written without and with the measure word.
    const bare = '\u8fde\u7eed 2\u665a\u6ca1\u8df3\u95f8\u3002'
    const measured = '\u8fde\u7eed 2 \u4e2a\u665a\u4e0a\u6ca1\u8df3\u95f8\u3002'
    expect(compactWords([{ text: bare }], measured).model).toBe(true)
    expect(compactWords([{ text: measured }], bare).model).toBe(true)
    // "3 months" (with the measure word) is a span, "March" a month of the year.
    expect(compactWords([{ text: '\u518d\u7b49 3 \u4e2a\u6708\u3002' }], '3\u6708\u4e0a\u7ebf\u3002').model).toBe(false)
    // The next word of the sentence after a number and a space is no unit to match: "at 09:11 it
    // ran" and "09:11 ran" (in Chinese) are the same time, both ways.
    const en = 'The pump ran at 09:11; 21 readings.'
    const zh = '\u6c34\u6cf5 09:11 \u8fd0\u884c\u4e86\uff0c21 readings\u3002'
    expect(compactWords([{ text: en }], zh).model).toBe(true)
    expect(compactWords([{ text: zh }], en).model).toBe(true)
    // The number alone is never matched to another unit: 40 minutes written is not 40 seconds.
    expect(compactWords([{ text: '\u7b49\u4e86 40 \u5206\u949f\u3002' }], 'Waited 40 s.').model).toBe(false)
    // Nor in an older reply: the words may not write it with a unit of their own.
    const older = [{ text: '\u7b49\u4e86 40 \u5206\u949f\u3002' }, { text: 'Done.' }]
    expect(compactWordsMiss(older, 'Done, after 40 s.')).toMatchObject({ why: 'made' })
    expect(compactWordsMiss(older, 'Done, after 40 \u79d2.')).toMatchObject({ why: 'made' })
    // Any other word of Chinese after a number is compared as written (the refusal names the
    // fact as written): a word that changes the fact is never let through.
    const no = (reply: string, words: string) => expect(compactWords([{ text: reply }], words).model, words).toBe(false)
    no('\u6d4b\u8bd5 10 \u4e2a\u901a\u8fc7\u3002', '\u6d4b\u8bd5 10 \u4e2a\u5931\u8d25\u3002') // 10 passed, 10 failed
    no('\u9884\u7b97 5 \u4e07\u5143\u3002', '\u9884\u7b97 5 \u4ebf\u5143\u3002') // 50 thousand, 500 million
    no('\u7b49\u4e86 3 \u5c0f\u65f6\u3002', '\u7b49\u4e86 3 \u4e2a\u6d4b\u8bd5\u3002') // 3 hours, 3 tests
    no('\u8dd1\u4e86 5 \u516c\u91cc\u3002', '\u8dd1\u4e86 5 \u516c\u65a4\u3002') // 5 km, 5 kg
    no('Waited 40 readings.', '\u7b49\u4e86 40 \u5206\u949f\u3002')
    no('\u7b49\u4e86 40 \u5206\u949f\u3002', 'Waited 40.')
    no('100 \u5186\u3002', '100 \u30c9\u30eb\u3002') // yen, dollars
    no('\u82b1\u4e86 5 \u4e07\u5143\u3002', '\u82b1\u4e86 5 \u4e07\u7f8e\u5143\u3002') // 50 thousand yuan, 50 thousand dollars
    no('\u7b49\u4e86 90 \u5206\u949f\u3002', '\u5f97\u4e86 90 \u5206\u3002') // 90 minutes, 90 points
    no('\u7b49\u4e86 1/2 \u5c0f\u65f6\u3002', '\u8d70\u4e86 1/2 \u516c\u91cc\u3002') // half an hour, half a km
    no('3 \u6642\u9593\u5f85\u3063\u305f\u3002', '3 \u6642\u306b\u5f85\u3063\u305f\u3002') // 3 hours, at 3 o'clock
    // Another noun after it is still another fact: 2 nights is not 2 days.
    expect(compactWords([{ text: bare }], '\u8fde\u7eed 2 \u4e2a\u767d\u5929\u6ca1\u8df3\u95f8\u3002').model).toBe(false)
  })
})
