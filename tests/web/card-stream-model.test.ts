/**
 * The live card's pure half (web/src/components/org/card-stream-model.ts, experiment
 * threads_card_stream): the words of each thread a turn's messages hold so far, by the server's own
 * pair rule; whether the stored card holds them (then the live words give way: no doubled text);
 * which threads being written a list lifts into sight. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answeredByLive, cardStreamIn, liftedLive, liveCardsOf, storedHolds, turnTexts } from '../../web/src/components/org/card-stream-model'
import { cardOpenLine, cardTagLine } from '../../src/lib/card-tag'

const A = 'th-aaaaaaaaaaaa'
const B = 'th-bbbbbbbbbbbb'
const at = (min: number) => new Date(Date.UTC(2026, 11, 4, 9, min)).toISOString()
const thread = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: 'Garden bed', state: 'working', createdAt: at(0), updatedAt: at(1),
  messages: [{ id: `tm-${id}`, at: at(1), text: 'How deep should the bed be?', via: 'chat' as const }],
  ...extra,
}) as Parameters<typeof storedHolds>[0] & { id: string; closed?: string }

describe('the words of each thread so far', () => {
  it('an open pair is being written; a closed one is not; the newest message wins for a thread', () => {
    const first = [cardOpenLine(A), 'Forty centimetres.', cardTagLine(A)].join('\n')
    const second = ['Also:', cardOpenLine(B), 'A 15 m hose'].join('\n')
    const live = liveCardsOf([first, second], false)
    expect([...live.values()]).toEqual([
      { thread: A, words: 'Forty centimetres.', writing: false },
      { thread: B, words: 'A 15 m hose', writing: true },
    ])
    // The turn ended: nothing is still being written.
    expect([...liveCardsOf([first, second], true).values()].map((c) => c.writing)).toEqual([false, false])
    const again = [cardOpenLine(A), 'Forty-five, on second thought.'].join('\n')
    expect(liveCardsOf([first, again], false).get(A)?.words).toBe('Forty-five, on second thought.')
  })

  it('a reply with no opening line streams no card, and an opening with no words yet shows none', () => {
    expect(liveCardsOf(['Forty centimetres.\n' + cardTagLine(A)], false).size).toBe(0)
    expect(liveCardsOf([`Hi.\n${cardOpenLine(A)}\n`], false).size).toBe(0)
  })

  it('reads the main lane of the live turn only: a subagent\'s text and a finished turn are not its words', () => {
    const blocks = [
      { type: 'text', content: `${cardOpenLine(A)}\nOld turn words.\n${cardTagLine(A)}` },
      { type: 'text', content: `${cardOpenLine(B)}\nHelper words`, parentToolUseId: 'toolu_1' },
      { type: 'tool_call', toolUseId: 'toolu_2', name: 'Bash' },
      { type: 'text', content: `${cardOpenLine(A)}\nNew words` },
    ] as unknown as Parameters<typeof turnTexts>[0]['blocks']
    expect(turnTexts({ blocks }, 1)).toEqual([`${cardOpenLine(A)}\nNew words`])
  })
})

describe('the stored card takes their place', () => {
  it('its description or an answer under his message holding the same words, whitespace aside', () => {
    expect(storedHolds(thread(A), 'Forty centimetres.')).toBe(false)
    expect(storedHolds(thread(A, { reply: 'Forty  centimetres.' }), 'Forty centimetres.')).toBe(true)
    const answered = thread(A, { messages: [{ id: 'tm-1', at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty\ncentimetres.', at: at(2), part: true } }] })
    expect(storedHolds(answered, 'Forty centimetres.')).toBe(true)
    // An older answer with other words: still writing over it.
    expect(storedHolds(answered, 'Forty-five centimetres, after all.')).toBe(false)
  })

  it('a long answer the store cut at its cap still counts, a short prefix never does', () => {
    const long = 'Soil: '.repeat(60).trim()
    const cut = thread(A, { reply: long.slice(0, 240) })
    expect(storedHolds(cut, long)).toBe(true)
    expect(storedHolds(thread(A, { reply: 'Soil:' }), long)).toBe(false)
  })
})

describe('a thread being written is lifted into sight', () => {
  const live = liveCardsOf([[cardOpenLine(A), 'Forty centimetres.'].join('\n'), [cardOpenLine(B), 'A hose.'].join('\n')], false)
  it('only one the list keeps out of sight and not closed; its stored card stays lifted while the words are live', () => {
    const threads = [thread(A), thread(B, { closed: at(3) })]
    expect(liftedLive(threads, live, () => false).map((t) => t.id)).toEqual([A])
    expect(liftedLive(threads, live, () => true)).toEqual([])
    // The store holds the words now: the card stays where he watched them written, not in a fold.
    expect(liftedLive([thread(A, { reply: 'Forty centimetres.' })], live, () => false).map((t) => t.id)).toEqual([A])
    expect(liftedLive(threads, new Map(), () => false)).toEqual([])
  })
})

describe('his message the words answer', () => {
  it('the newest of his with no answer or only holding words; none when the newest is answered', () => {
    const t = thread(A, { messages: [
      { id: 'tm-1', at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty.', at: at(2) } },
      { id: 'tm-2', at: at(3), text: 'And the width?', via: 'chat', answer: { text: 'On it.', at: at(4), interim: true } },
    ] })
    expect(answeredByLive(t)).toMatchObject({ m: { id: 'tm-2' }, n: 2 })
    expect(answeredByLive(thread(A, { messages: [{ id: 'tm-1', at: at(1), text: 'How deep?', via: 'chat', answer: { text: 'Forty.', at: at(2) } }] }))).toBeNull()
  })
})

describe('the switch', () => {
  const on = { threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true }
  it('in force only with the reply as the card in force too', () => {
    expect(cardStreamIn({ ...on, threads_card_stream: true })).toBe(true)
    expect(cardStreamIn({ ...on })).toBe(false)
    expect(cardStreamIn({ threads_card_stream: true })).toBe(false)
  })
})
