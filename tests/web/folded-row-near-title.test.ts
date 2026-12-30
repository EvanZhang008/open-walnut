/**
 * A folded row's line is never its title itself, and any other line its agent wrote is drawn as written
 * (web/src/components/org/thread-tldr.ts headTldrOf, src/core/org/title-said.ts sameWords): one that says the title
 * in other words, adds one, or answers it is never judged a repeat, in any language. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { drawnOnFoldedRow, headTldrOf, type HeadThread } from '../../web/src/components/org/thread-tldr'

const TITLE = 'Mulch the rose beds'
const REPLY = 'Bark mulch goes on the rose beds in March, five centimetres deep. The roses get a feed first.'
/** A merge's record: no words of its own, the thread it went into lends its words (`went`). */
const merged = (latest: string, reply = REPLY): HeadThread => ({ title: TITLE, state: 'answered', messages: [], went: { latest, latest_at: '2026-12-10T08:00:00.000Z', reply, reply_at: '2026-12-10T08:00:00.000Z' } })
const rowLine = (t: HeadThread) => headTldrOf(t, { drawn: drawnOnFoldedRow() })

describe('the line under a folded row\'s title', () => {
  it.each([TITLE, `**${TITLE}**`, ` ${TITLE} `])('the title itself (%s): the row takes the next line', (latest) => {
    expect(rowLine(merged(latest))).toBe('Bark mulch goes on the rose beds in March, five centimetres deep.')
  })
  it.each([
    'Mulch the rose beds, shall I go ahead?', 'mulch the rose-beds!', 'So we mulch the rose beds then?', 'Mulch the rose beds. What do you think?',
    'Mulch the rose beds before the frost', 'Mulch the rose beds? No.', 'Mulch the rose beds: go ahead.', 'Bark chips came today',
  ])('any other line stays as written: %s', (latest) => {
    expect(rowLine(merged(latest))).toBe(latest)
  })
  it('nothing but the title: the row draws no line', () => {
    expect(rowLine(merged(TITLE, TITLE))).toBeNull()
  })
})
