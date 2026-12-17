/**
 * Compact, why the model's words were not taken (src/core/org/thread-compact-facts.ts
 * compactWordsMiss) and the input they are written from (thread-compact-run.ts compactInput).
 *
 * 2026-12-17: on production most combined replies of one day fell back to the newest reply's own
 * words, logged only as "lost a fact, held one no reply gave, or were too long". A probe of the small
 * model on made-up replies found two classes of refusal that were no fault of the words:
 *   - the input labelled each reply "Reply 2 of 3, written <time>", and a model that wrote "reply 2"
 *     wrote a number no reply gave (the check refuses any, a lone digit too);
 *   - Chinese puts the general measure word between a number and its noun or leaves it out, so
 *     "2 nights" written with it read as another unit than the reply's.
 * And a number of the thread's title, which is in the input too, read as invented.
 * Invented garden data; the words not in Latin letters are written as \u escapes.
 */
import { describe, expect, it } from 'vitest'
import { COMPACT_TEXT_MAX, compactWords, compactWordsMiss } from '../../../src/core/org/thread-compact'
import { COMPACT_READ_TOKENS, COMPACT_THINKING_ROOM, compactInput } from '../../../src/core/org/thread-compact-run'

const part = (text: string, i: number) => ({ id: `tm-${'abcdef'[i]}`, at: '2026-12-17T09:40:00.000Z', text, kind: 'answer' as const })

describe('the read has room for the longest words it may write', () => {
  // 2026-12-17: a cap of 1500 tokens held the model's thinking and no words (why "empty").
  it('its token cap holds the thinking and COMPACT_TEXT_MAX characters at a token each', () => {
    expect(COMPACT_READ_TOKENS).toBeGreaterThanOrEqual(COMPACT_THINKING_ROOM + COMPACT_TEXT_MAX)
  })
})

describe('the input the model writes from', () => {
  it('adds no number of its own: every digit in it comes from the title, a reply or the marker', () => {
    for (const n of [1, 2, 3, 7]) {
      const parts = Array.from({ length: n }, (_, i) => part(`The bed is dug${i ? ' again' : ''}.`, i))
      const input = compactInput('Dig the bean bed', parts as never, '<<marker>>')
      expect(input, `${n} replies`).not.toMatch(/\d/)
      // The order is still told: the newest reply says it is the newest.
      expect(input.split('<<marker>>').at(-2)).toContain('newest')
    }
  })
})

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

describe('why the model\'s words were not taken', () => {
  const parts = [{ text: 'Two reviewers are on it.' }, { text: 'Approved by both.' }, { text: 'Merged as 7d1e44a, live at 14:05 UTC.' }]

  it('names the rule and the kinds of facts, never the words', () => {
    expect(compactWordsMiss(parts, null)).toEqual({ why: 'empty', kinds: [], count: 0 })
    expect(compactWordsMiss(parts, 'x'.repeat(COMPACT_TEXT_MAX + 1))).toEqual({ why: 'long', kinds: [], count: 0 })
    expect(compactWordsMiss(parts, 'Merged, live now.')).toMatchObject({ why: 'lost', kinds: ['number'] })
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC; see /garden/logs/merge.txt.')).toEqual({ why: 'made', kinds: ['path'], count: 1 })
    // The probe's refusal: the words name a reply by its number.
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC. Reply 2 said both approved.')).toEqual({ why: 'made', kinds: ['digit'], count: 1 })
    expect(compactWordsMiss(parts, 'Merged as 7d1e44a, live at 14:05 UTC. Both reviewers approved.')).toBeNull()
  })

  it('a number of the title may be written: it is in the input too', () => {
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
    // Another noun after it is still another fact: 2 nights is not 2 days.
    expect(compactWords([{ text: bare }], '\u8fde\u7eed 2 \u4e2a\u767d\u5929\u6ca1\u8df3\u95f8\u3002').model).toBe(false)
  })
})
