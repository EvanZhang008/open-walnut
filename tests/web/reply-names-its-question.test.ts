/**
 * The Reply under a question the user answered names that question, by the id of the message that asked it, so his words
 * there are on that one and end no other that waits beside it (src/core/org/request-replied.ts). The Reply under a question
 * that waits names none, for its own field does. Words at the foot of a Request name none either: of two questions they ended
 * they are the answer of neither, and each says it is asked no more. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { answeredAskAmong, answeredAskOf, boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { answersIn } from '../../web/src/components/org/decision-answer'
import { endedOf, endedWord, NO_LONGER_ASKED } from '../../web/src/components/org/decision-ended'
import { askName } from '../../web/src/components/org/request-pieces'
import { askIdOf } from '../../web/src/components/org/request-stands'
import { replyTargetOf } from '../../web/src/components/sessions/chat-card-reply-model'
import { NO_REPLY } from '../../src/core/org/box-ref'

const at = (min: number) => `2027-01-01T10:${String(min).padStart(2, '0')}:00.000Z`
const asks = (n: number, over: object = {}) => ({ id: `rp-00000000000${n}`, name: `A${n}`, kind: 'ask', from: 'ask', at: at(n), filedAt: at(n), text: `About shelf ${n}.`, ask: `Shelf ${n}?`, askId: `ask-shelf${n}`, options: ['Top', 'Low'], ...over })
const thread = (...replies: object[]) => ({ id: 'th-0000000b0001', state: 'working', messages: [{ id: 'tm-000000000001', at: at(0), text: 'Which shelves?', via: 'chat', req: 1, round: 'A', replies }] }) as never
const PICKED = { acted: { at: at(9), how: 'choice', pick: { label: 'Top' } } }
const box = (over: object) => ({ key: 'a', ackId: 'tm-000000000001', kind: 'answer', messages: [{ id: 'tm-000000000001' }], text: 'About shelf 1.', at: at(1), ack: null, ...over }) as never

it('the Reply of a question he answered names it', () => {
  const t = thread(asks(1, PICKED), asks(2)), b = box({ askOf: 'rp-000000000001' })
  expect(answeredAskOf(t, b)).toBe('rp-000000000001')
  // On a card held at his press, which draws it as it asked him yet.
  expect(answeredAskOf(t, box({ askOf: 'rp-000000000001', asks: true }))).toBe('rp-000000000001')
  expect(boxReplyRef(t, { ...(b as object), onAsk: answeredAskOf(t, b) } as never)).toMatchObject({ re: 'tm-000000000001', reply: 'rp-000000000001' })
})

it('what came under it since he began to write takes nothing from it', () => {
  const t = thread(asks(1, PICKED), asks(2)), b = box({ askOf: 'rp-000000000001', after: [{ key: 'z', text: 'Noted.', at: at(12) }] }) as unknown as object
  expect(answeredAskOf(t, { ...b, upTo: at(1) } as never)).toBe('rp-000000000001')
})

it('one that waits is named by its own field alone, and a plain answer by nothing of a question', () => {
  const t = thread(asks(1, PICKED), asks(2, { undecided: true, keptOpen: at(3) }))
  expect(answeredAskOf(t, box({ askOf: 'rp-000000000002', asks: true }))).toBeUndefined()
  expect(answeredAskOf(t, box({}))).toBeUndefined()
})

it("a Request's field at a question he answered names that one by what the card knows it by, and no other", () => {
  const t = thread(asks(1, PICKED), asks(3, { undecided: true, keptOpen: at(4) }), asks(2))
  expect([1, 2, 3].map((n) => askIdOf(t, ['a/0', askName(`rp-00000000000${n}`)]))).toEqual([1, 2, 3].map((n) => `rp-00000000000${n}`))
  expect([askIdOf(t, []), askIdOf(t, [undefined, 'a/0']), askIdOf(t, [askName('rp-000000000009')])]).toEqual([undefined, undefined, undefined])
})

it('a card in the chat names the one question it put to him, once he answered it', () => {
  const t = thread(asks(1, PICKED), asks(2)), its = (...ids: number[]) => ids.map((n) => ({ id: `rp-00000000000${n}`, at: at(n) }))
  expect([answeredAskAmong(t, its(1)), answeredAskAmong(t, its(2)), answeredAskAmong(t, its(1, 2)), answeredAskAmong(t, its())]).toEqual(['rp-000000000001', undefined, undefined, undefined])
  // His press on it is still on its way, and the server has not told of it: the card says which question he pressed on.
  expect(replyTargetOf(t, new Set(), Date.parse(at(30)), null, [], at(5), 'rp-000000000002').box).toEqual({ re: 'tm-000000000001', reply: 'rp-000000000002', drewTo: at(5) })
})

it('a decision drawn apart keeps its place, which reads nothing, beside its name', () => {
  const t = thread(asks(1, PICKED))
  expect(boxReplyRef(t, box({ kind: 'decision', under: 'tm-000000000001', onAsk: 'rp-000000000001' }))).toMatchObject({ re: 'tm-000000000001', replies: [NO_REPLY], reply: 'rp-000000000001' })
})

describe('words at the foot of a Request', () => {
  const words = (over: object = {}) => ({ id: 'tm-000000000002', at: at(9), text: 'but only the red one', via: 'follow-up', re: 'tm-000000000001', ...over })
  const WORDS = { acted: { at: at(9), how: 'reply', ended: true } }, EARLIER = { acted: { at: at(7), how: 'choice', pick: { label: 'Top' } } }
  const served = (his: object, ...replies: object[]) => { const t = thread(...replies) as unknown as { messages: object[] }; return { ...t, messages: [...t.messages, his], status5: { ended: Object.fromEntries((replies as Array<{ id: string }>).map((r) => [r.id, 'replied'])) } } as never }
  const says = (t: never, n: number) => endedWord(endedOf(t, `rp-00000000000${n}`)!)
  const answered = (t: never) => [...answersIn(t)].map(([r, ms]) => [r.id, ms.map((m) => m.text)])
  it('that ended two are the answer of neither: each is asked no more', () => {
    const t = served(words({ onQuestion: { askId: 'ask-shelf2' } }), asks(1, WORDS), asks(2, WORDS))
    expect([says(t, 1), says(t, 2)]).toEqual([NO_LONGER_ASKED, NO_LONGER_ASKED])
    expect(answered(t)).toEqual([])
  })
  it('that ended one beside another he had just picked on are no answer to it, and his pick stands', () => {
    // The server writes the newest message there beside them as what they reply to: no press of his.
    const t = served(words({ onQuestion: { askId: 'ask-shelf2' }, replyTo: { thread: 'th-0000000b0001', id: 'rp-000000000002' } }), asks(1, EARLIER), asks(2, WORDS))
    expect([says(t, 1), says(t, 2)]).toEqual(['Replied (Chose Top)', NO_LONGER_ASKED])
    expect(answered(t)).toEqual([])
  })
  it('that name one by its own field stay its answer where it stands under another message of the Request by now', () => {
    const t = served(words({ re: 'tm-000000000003', reReplies: ['A2'] }), asks(1, WORDS), asks(2, WORDS)) as unknown as { messages: object[] }
    t.messages.splice(1, 0, { id: 'tm-000000000003', at: at(3), text: 'And the low ones?', via: 'follow-up', req: 1, round: 'A', re: 'tm-000000000001' })
    expect(says(t as never, 2)).toBe('Replied')
  })
  it.each([
    ['it stood alone', served(words(), asks(2, WORDS))],
    ['the agent wrote since his pick on the other, so it waited alone', served(words(), asks(1, EARLIER), asks(2, WORDS), { id: 'rp-000000000003', name: 'A3', kind: 'answer', from: 'answer', at: at(8), filedAt: at(8), text: 'Shelf 1 is up.' })],
    ['it was asked once the other was over', served(words(), asks(1, { acted: { at: at(1), how: 'choice', pick: { label: 'Top' } } }), asks(2, WORDS))],
    ['they name it by its own field', served(words({ reReplies: ['A2'] }), asks(1, EARLIER), asks(2, WORDS))],
    ['they name it by its Reply', served(words({ replyTo: { thread: 'th-0000000b0001', id: 'rp-000000000002' }, pressedReply: true }), asks(1, EARLIER), asks(2, WORDS))],
    ['they name it by its id', served(words({ re: undefined, onQuestion: { askId: 'ask-shelf2', named: true } }), asks(1, EARLIER), asks(2, WORDS))],
  ])('are its answer where %s', (_why, t) => {
    expect(says(t, 2)).toBe('Replied')
    expect(answered(t)).toEqual([['rp-000000000002', ['but only the red one']]])
  })
})
