/**
 * The agent's emoji on what he wrote from a card's own field is its whole answer (src/core/org/message-reactions.ts), and leaves nothing to read: no news says
 * that it came. The card he wrote on is then what the thread says, in its place, with the emoji on his words (web/src/components/org/ack-stay-place.ts
 * answeredByMark). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, cardGreyed, placeOnly, stayChose } from '../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { REPLIED_WORD, choseWord } from '../../web/src/components/org/stay-words'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2027-01-01T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-seeds0000001', WORDS = 'the beans are ordered already', UP = [{ emoji: '\u{1F44D}', at: iso(2) }]
const DONE = { id: ID, title: 'Seed order', state: 'answered', createdAt: iso(-90), updatedAt: iso(-40), messages: [] } as unknown as OrgThread
const ASKS = { ...DONE, state: 'needs', ask: 'Beans or peas?', needsAt: iso(-10), options: [{ id: 'o-1', label: 'Beans' }, { id: 'o-2', label: 'Peas' }] } as unknown as OrgThread
/** The thread with what he wrote on it, and what the agent did with it. */
const wrote = (was: OrgThread, its: object = {}): OrgThread => ({ ...was, state: 'working', updatedAt: iso(1), messages: [{ id: 'tm-seeds000011', at: iso(1), text: WORDS, via: 'follow-up', ...its }] }) as unknown as OrgThread
const settle = (m: ReturnType<typeof stayChose>, row: OrgThread, every = true) => settleStays(m, [row], new Set([ID]), every, new Set(), () => false)
const sent = (row = DONE, word = REPLIED_WORD) => stayChose(NO_STAYS, row, T0, word, false, WORDS)

describe('an emoji on what he wrote from the card', () => {
  it('his words on their way to an answer leave the card greyed', () => {
    expect(cardGreyed(settle(sent(), wrote(DONE)), ID)).toBe(true)
  })
  it.each([
    ['the emoji', { reactions: UP }],
    ['the emoji, and nothing more asked', { reactions: UP, asksNothing: { by: 'agent', at: iso(2) } }],
    ['only the mark that it asks nothing more', { asksNothing: { by: 'agent', at: iso(2) } }],
  ])('%s: the card keeps its place and is drawn as the thread is, his words on it', (_name, its) => {
    const row = { ...wrote(DONE, its), state: 'answered' } as OrgThread, m = settle(settle(sent(), wrote(DONE)), row)
    expect([cardGreyed(m, ID), placeOnly(m.stays.get(ID)!)]).toEqual([false, true])
    const [drawn] = drawStays([row], m)!
    expect(drawn!.messages).toEqual(row.messages)
    expect(drawn!.state).toBe('answered')
    expect(settle(m, row), 'and the list is at rest').toBe(m)
  })
  it('a list that holds no press lets the card go', () => {
    expect(settle(sent(), wrote(DONE, { reactions: UP }), false).stays.has(ID)).toBe(false)
  })
  it('one on his answer to a decision leaves the box he answered in as it is', () => {
    expect(cardGreyed(settle(sent(ASKS, choseWord('Beans')), wrote(ASKS, { reactions: UP })), ID)).toBe(true)
  })
})
