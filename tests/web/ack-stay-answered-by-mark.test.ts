/**
 * The agent's emoji on what he wrote from a card's own field is its whole answer (src/core/org/message-reactions.ts), and leaves nothing to read: no news says
 * that it came. The card he wrote on is then what the thread says, in its place, with the emoji on his words (web/src/components/org/ack-stay-place.ts
 * answeredByMark). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, cardGreyed, placeOnly, pressWordsOn, stayAcked, stayChose, stayFollowed } from '../../web/src/components/org/ack-stay'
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

// A card he has just acknowledged stands grey in its place, and the page says what he wrote on it where he wrote it: an emoji on that showed nowhere while he stayed (2027-01-01).
describe('an emoji on what he wrote on a card that is grey already', () => {
  const PICK = 'Beans', READ = { id: 'tm-seeds000001', at: iso(-60), text: 'Which seeds do we need?', answer: { text: 'Beans and peas.', at: iso(-50) } }
  const UNREAD = { ...DONE, messages: [READ] } as unknown as OrgThread, mine = { id: 'tm-seeds000011', at: iso(1), text: WORDS, via: 'follow-up' }, pick = { id: 'tm-seeds000010', at: iso(0), text: PICK, chose: true }
  const on = (was: OrgThread, ...more: object[]) => ({ ...was, updatedAt: iso(2), messages: [...was.messages, ...more] }) as unknown as OrgThread
  const acked = stayFollowed(stayAcked(NO_STAYS, UNREAD, T0), UNREAD, READ.id, T0, true, WORDS)
  const picked = stayChose(stayChose(NO_STAYS, ASKS, T0, choseWord(PICK), false, PICK), ASKS, T0, choseWord(PICK), false, WORDS)
  const shows = (m: typeof acked, row: OrgThread) => { const next = settle(m, row); return { grey: cardGreyed(next, ID), drawn: drawStays([row], next)![0]!.messages.filter((x) => x.id !== READ.id).map((x) => x.id), rests: settle(next, row) === next } }
  const NOTHING_MORE = { asksNothing: { by: 'agent', at: iso(2) } }
  for (const [card, m, was, before] of [['acknowledged', acked, UNREAD, []], ['whose decision he made', picked, ASKS, [pick]]] as const) {
    it.each([
      ['waiting', {}, []],
      ['with the emoji', { reactions: UP, ...NOTHING_MORE }, [mine.id]],
      ['with the emoji, an answer still owed', { reactions: UP }, [mine.id]],
      ['with no emoji, and nothing more asked', NOTHING_MORE, [mine.id]],
      ['that no agent said anything of', { asksNothing: true }, []],
    ])(`${card}: it stays grey, and his words %s are drawn as they are`, (_name, its, drawn) => {
      expect(shows(m, on(was, ...before, { ...mine, ...its }))).toEqual({ grey: true, drawn, rests: true })
    })
  }
  it('only the decision grey, another answer of the card still unread: his words with the emoji stand on it all the same', () => {
    const m = pressWordsOn(stayChose(NO_STAYS, ASKS, T0, choseWord(PICK), true, PICK), ID, WORDS), live = (its: object) => on(ASKS, pick, { ...mine, ...its })
    const drawn = (row: OrgThread) => drawStays([row], settleStays(m, [row], new Set([ID]), true, new Set(), () => true))![0]!.messages.map((x) => x.id)
    expect([drawn(live({})), drawn(live({ reactions: UP, ...NOTHING_MORE }))]).toEqual([[], [mine.id]])
  })
  it('what he picked is said by its own box, with an emoji on it too', () => {
    expect(shows(picked, on(ASKS, { ...pick, reactions: UP, ...NOTHING_MORE }, mine)).drawn).toEqual([])
  })
})
