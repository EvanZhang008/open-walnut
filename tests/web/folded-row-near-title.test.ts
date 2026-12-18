/**
 * A folded row's line never says its title again, nearly either (experiment threads_conversation_status;
 * web/src/components/org/thread-tldr.ts headTldrOf, nearTitle). 2026-12-18, QA on his data copy: merged
 * records' folded rows read their title and, under it, almost the same sentence: the line came from
 * the thread the record went into (`went`, core/org/thread-went-words.ts), and only a whole-word repeat
 * was caught. A near repeat is the title's words in order with only case, punctuation, filler words or
 * a short trailing ask apart; the row then takes the next candidate. A line that adds words of its own
 * stays. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { drawnOnFoldedRow, headTldrOf, nearTitle, type HeadThread } from '../../web/src/components/org/thread-tldr'

const REPLY = 'Bark mulch goes on the rose beds in March, five centimetres deep. The roses get a feed first.'
/** A merge's record: no words of its own, the thread it went into lends its words (`went`). */
const merged = (title: string, latest: string): HeadThread => ({ title, state: 'answered', messages: [], went: { latest, latest_at: '2026-12-10T08:00:00.000Z', reply: REPLY, reply_at: '2026-12-10T08:00:00.000Z' } })
const rowLine = (t: HeadThread) => headTldrOf(t, { drawn: drawnOnFoldedRow() })

describe('a merged record\'s folded row: the line under its title is never nearly its title', () => {
  it.each([
    ['a trailing ask', 'Mulch the rose beds', 'Mulch the rose beds, shall I go ahead?'],
    ['case and punctuation', 'Mulch the rose beds', 'mulch the rose-beds!'],
    ['filler before it', 'Mulch the rose beds', 'So we mulch the rose beds then?'],
    ['the title an ask, the line plain', 'Should we mulch the rose beds?', 'Mulch rose beds'],
    ['a trailing "what do you think"', 'Mulch the rose beds', 'Mulch the rose beds. What do you think?'],
  ])('%s: the row takes the next line', (_name, title, latest) => {
    expect(nearTitle(latest, title)).toBe(true)
    expect(rowLine(merged(title, latest))).toBe('Bark mulch goes on the rose beds in March, five centimetres deep.')
  })
  it.each([
    ['a word of its own', 'Mulch the rose beds', 'Mulch the rose beds before the frost'],
    ['a different sentence', 'Mulch the rose beds', 'Bark chips came today'],
    ['a long tail that says more', 'Mulch the rose beds', 'Mulch the rose beds, or not, let me know now, ok, right?'],
    // A tail that answers is never filler (review of 2026-12-18): "not now", "No.", "yes, now" are the answer.
    ['an answer: not now', 'Mulch the rose beds', 'Mulch the rose beds: not now'],
    ['an answer after the question', 'Mulch the rose beds', 'Mulch the rose beds? No.'],
    ['an answer: yes, now', 'Mulch the rose beds', 'Mulch the rose beds: yes, now'],
    // Asking words said as a statement answer too ("go ahead." is his yes): only a line that asks drops its tail.
    ['an answer: go ahead.', 'Mulch the rose beds', 'Mulch the rose beds: go ahead.'],
  ])('%s: the line stays', (_name, title, latest) => {
    expect(nearTitle(latest, title)).toBe(false)
    expect(rowLine(merged(title, latest))).toBe(latest)
  })
  it('a short title is only repeated by its very words', () => {
    expect(nearTitle('Lettuce, ok?', 'Lettuce')).toBe(false)
    expect(nearTitle('lettuce', 'Lettuce')).toBe(true)
  })
  it('every candidate nearly the title: the row draws none rather than the title again', () => {
    const t: HeadThread = { title: 'Mulch the rose beds', state: 'answered', messages: [], went: { latest: 'Mulch the rose beds, ok?', reply: 'Mulch the rose beds, shall I?' } }
    expect(rowLine(t)).toBeNull()
  })
})
