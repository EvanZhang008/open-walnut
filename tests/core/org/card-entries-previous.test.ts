/**
 * The latest reply and an older description never read as two current replies (threads_reply_is_card,
 * UI fixes after the proof, U3; src/core/org/thread-card-entries.ts). A stored description OLDER than
 * the newest answer drawn goes with that answer as its previous summary, folded under its footer; one
 * NEWER than every answer is the node's news and stays its own entry; the earlier note a description
 * keeps (stored beside it, or written into its end by the older writers) goes with its entry as
 * `earlier`, never inside the words. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { cardView, type ViewThread } from '../../../src/core/org/thread-view.js'
import { splitEarlier } from '../../../src/core/org/thread-reply-view.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 9, min)).toISOString()
const ANSWER = 'The north fence wants cedar posts every two metres.'
const SUMMARY = 'Measured the north side; the posts come next.'
function card(replyAt: number, reply = SUMMARY): ViewThread & { state: string } {
  return {
    state: 'answered', reply, replyAt: at(replyAt),
    messages: [{ id: 'tm-d00001', at: at(1), text: 'Which posts for the north fence?', via: 'chat', answer: { text: ANSWER, at: at(10), part: true } }],
  } as never
}
const entriesOf = (t: ViewThread) => cardView(t, new Set(), { reply: true }).entries ?? []

describe('an older description folds under the newest answer as its previous summary', () => {
  it('a card written before the switch: the description older than the answer is no second entry', () => {
    const e = entriesOf(card(5))
    expect(e.map((x) => x.kind)).toEqual(['exchange'])
    expect(e[0]!.text).toBe(ANSWER)
    expect(e[0]!.previous).toEqual({ text: SUMMARY, at: at(5) })
  })

  it('a description newer than every answer is the node\'s news: its own entry, as before', () => {
    const e = entriesOf(card(20))
    expect(e.map((x) => x.kind)).toEqual(['exchange', 'description'])
    expect(e[0]!.previous).toBeUndefined()
    expect(e[1]!.text).toBe(SUMMARY)
  })
})

describe('the earlier note goes with its entry, never inside its words', () => {
  it('a note the older writers wrote into the description\'s end is split off', () => {
    const e = entriesOf(card(20, `${SUMMARY}\n\n**Earlier on this card:** The gate was painted first.`))
    const d = e.find((x) => x.kind === 'description')!
    expect(d.text).toBe(SUMMARY)
    expect(d.earlier).toBe('The gate was painted first.')
  })

  it('the split reads both languages and leaves a summary with no note as it is', () => {
    expect(splitEarlier(`${SUMMARY}\n\n**\u8fd9\u5f20\u5361\u4e4b\u524d\uff1a** \u5148\u5237\u4e86\u95e8\u3002`)).toEqual({ head: SUMMARY, note: '\u5148\u5237\u4e86\u95e8\u3002' })
    expect(splitEarlier(SUMMARY)).toEqual({ head: SUMMARY })
  })

  it('an older description with a note keeps both under the newest answer', () => {
    const e = entriesOf(card(5, `${SUMMARY}\n\n**Earlier on this card:** The gate was painted first.`))
    expect(e).toHaveLength(1)
    expect(e[0]!.previous?.text).toBe(SUMMARY)
    expect(e[0]!.earlier).toBe('The gate was painted first.')
  })
})
