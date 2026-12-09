/**
 * "Acknowledge" reads only what he saw (threads_reply_is_card, review round 2, S1 and S4): the card
 * sends the entries it drew, each with the answer's time as drawn; an answer filed since stays on the
 * card, one filed in place of the drawn one is refused as changed, and one reply to several of his
 * messages is one entry, read by one Acknowledge. A follow-up's reading-nothing mark is read only
 * with the switch in force (review round 3, S3), so these run with it on. Every item carries the
 * time drawn (round 3, S2). Invented data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../../src/core/org/one-matter-switch'
import { ackAnswerOn, ackAnswersOn, ackSeenOf, parseAckAnswers } from '../../../src/core/org/thread-answer-ack'
import { cardView, type ViewThread } from '../../../src/core/org/thread-view'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))
const T0 = Date.UTC(2026, 11, 3, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type A = { text: string; at: string; part?: boolean; interim?: boolean }
type M = { id: string; at: string; text: string; answer?: A; readAt?: string; readsNothing?: true }
const thread = (messages: M[], extra: Partial<ViewThread<M>> = {}): ViewThread<M> & { id: string; state: string } => ({ id: 'th-pond', state: 'answered', messages, updatedAt: at(60), ...extra })
const entries = (t: ViewThread<M>) => cardView(t, new Set(), { reply: true }).entries ?? []
const drawn = (t: ViewThread<M>) => entries(t).map((e) => ({ id: e.ackId ?? e.kind, at: e.at }))

const twoAnswered = thread([
  { id: 'tm-a1', at: at(0), text: 'How deep is the pond?', answer: { text: 'About 1.2 metres at the middle.', at: at(1), part: true } },
  { id: 'tm-b2', at: at(2), text: 'And the liner?', readsNothing: true, answer: { text: 'A 1 mm rubber liner.', at: at(3), part: true } },
])

describe('Acknowledge all reads only the entries drawn', () => {
  it('both drawn, both read: nothing left, so the card may close', () => {
    const acked = ackAnswersOn(twoAnswered, drawn(twoAnswered), at(10))
    expect(acked).toMatchObject({ ok: true, last: true, skipped: [] })
  })

  it('race: an answer filed after the draw stays on the card, and the card does not close', () => {
    const seen = drawn(twoAnswered)
    const later = { ...twoAnswered, messages: [...twoAnswered.messages, { id: 'tm-c3', at: at(4), text: 'And the pump?', readsNothing: true as const, answer: { text: 'A 2000 l/h pump.', at: at(5), part: true } }] }
    const acked = ackAnswersOn(later, seen, at(10))
    expect(acked.ok && acked.last).toBe(false)
    expect(acked.ok && entries({ ...later, messages: acked.messages }).map((e) => e.ackId)).toEqual(['tm-c3'])
  })

  it('race: an answer filed in place of the drawn one is refused as changed, never read unseen', () => {
    const seenAt = twoAnswered.messages[0].answer!.at
    const replaced = { ...twoAnswered, messages: twoAnswered.messages.map((m, i) => (i === 0 ? { ...m, answer: { text: 'About 1.5 metres: the far end is deeper.', at: at(6), part: true } } : m)) }
    expect(ackAnswerOn(replaced, 'tm-a1', at(10), undefined, seenAt)).toMatchObject({ ok: false, code: 'thread_changed', status: 409 })
    const all = ackAnswersOn(replaced, drawn(twoAnswered), at(10))
    expect(all).toMatchObject({ ok: true, last: false, skipped: [{ id: 'tm-a1', code: 'thread_changed' }] })
    expect(all.ok && entries({ ...replaced, messages: all.messages }).map((e) => e.ackId)).toEqual(['tm-a1'])
  })

  it('a description entry he saw is read with the card; one written since is not', () => {
    const described = thread([{ id: 'tm-a1', at: at(0), text: 'How deep is the pond?', answer: { text: 'About 1.2 metres.', at: at(1), part: true } }], { reply: 'The pump arrives Friday.', replyAt: at(8) })
    const seen = drawn(described)
    expect(seen.map((s) => s.id)).toEqual(['tm-a1', 'description'])
    expect(ackAnswersOn(described, seen, at(10))).toMatchObject({ ok: true, last: true })
    const rewritten = { ...described, reply: 'The pump arrives Monday instead.', replyAt: at(9) }
    expect(ackAnswersOn(rewritten, seen, at(10))).toMatchObject({ ok: true, last: false })
  })
})

describe('with the switch off a stored reading-nothing mark is not read (round 3, S3)', () => {
  it('his follow-up reads the answer above it again: only the last is an entry', () => {
    inForce(false)
    expect(entries(twoAnswered).map((e) => e.ackId)).toEqual(['tm-b2'])
  })
})

describe('one reply to several of his messages is one entry (S4)', () => {
  const ONE = 'Two metres deep, a 1 mm liner, and a 2000 l/h pump.'
  it('three questions and one part: one entry, his three messages in it, one Acknowledge reads all three', () => {
    const t = thread(['tm-a1', 'tm-b2', 'tm-c3'].map((id, i) => ({ id, at: at(i), text: `question ${i + 1}`, answer: { text: ONE, at: at(5), part: true } })))
    const es = entries(t)
    expect(es).toHaveLength(1)
    expect(es[0].exchange!.messages.map((m) => m.id)).toEqual(['tm-a1', 'tm-b2', 'tm-c3'])
    expect(es[0].text).toBe(ONE)
    const acked = ackAnswersOn(t, drawn(t), at(10))
    expect(acked.ok && acked.messages.every((m) => m.readAt === at(10))).toBe(true)
    expect(acked).toMatchObject({ ok: true, last: true })
  })

  it('three questions answered in three turns: three entries', () => {
    const t = thread(['tm-a1', 'tm-b2', 'tm-c3'].map((id, i) => ({ id, at: at(i * 2), text: `question ${i + 1}`, readsNothing: i ? true as const : undefined, answer: { text: `answer ${i + 1}`, at: at(i * 2 + 1), part: true } })))
    expect(entries(t).map((e) => e.text)).toEqual(['answer 1', 'answer 2', 'answer 3'])
  })
})

describe('the HTTP shape', () => {
  it('ack_answers: { id, at } items only, node entries by kind; a bare id or an item with no time is refused (round 3, S2)', () => {
    expect(parseAckAnswers([{ id: 'tm-bbbbbb', at: at(3) }, { id: 'description', at: at(8) }, { id: 'opener', at: '' }])).toEqual([{ id: 'tm-bbbbbb', at: at(3) }, { id: 'description', at: at(8) }, { id: 'opener', at: '' }])
    expect(parseAckAnswers(['tm-aaaaaa'])).toBeNull()
    expect(parseAckAnswers([{ id: 'tm-bbbbbb', at: at(3) }, 'tm-aaaaaa'])).toBeNull()
    expect(parseAckAnswers([{ id: 'tm-aaaaaa' }])).toBeNull()
    expect(parseAckAnswers([{ id: 'tm-aaaaaa', at: '' }])).toBeNull()
    expect(parseAckAnswers([])).toBeNull()
    expect(parseAckAnswers('tm-aaaaaa')).toBeNull()
    expect(parseAckAnswers([{ id: 'th-aaaaaa' }])).toBeNull()
    expect(parseAckAnswers([{ id: 'tm-aaaaaa', at: 'soon' }])).toBeNull()
  })

  it('ack_answer with ack_answer_at, and ack_answers, read as one list', () => {
    expect(ackSeenOf({ ack_answer: 'tm-aaaaaa', ack_answer_at: at(1) })).toEqual([{ id: 'tm-aaaaaa', at: at(1) }])
    expect(ackSeenOf({ ack_answers: [{ id: 'tm-aaaaaa', at: at(2) }] })).toEqual([{ id: 'tm-aaaaaa', at: at(2) }])
    // A node's own ack_answer may leave the time out: it is held to his reaction since instead.
    expect(ackSeenOf({ ack_answer: 'tm-aaaaaa' })).toEqual([{ id: 'tm-aaaaaa' }])
    expect(ackSeenOf({})).toBeNull()
  })
})

describe('his own press on one box read already (2026-12-09: his choice read the answers above it)', () => {
  // His choice filed on the card read both answers above it; the stay still draws the second box with its Acknowledge.
  const chosen = thread([
    ...twoAnswered.messages.map((m) => ({ ...m, readAt: at(20) })),
    { id: 'tm-c3', at: at(20), text: 'The rubber liner' },
  ], { state: 'working', known: { through: 'tm-b2', at: at(20) } })
  const press = [{ id: 'tm-b2', at: at(3) }]

  it('is taken and reads nothing: the box greys, never a refusal no retry can clear', () => {
    const own = ackAnswersOn(chosen, press, at(21), undefined, true)
    expect(own).toMatchObject({ ok: true, none: true, last: false, skipped: [{ id: 'tm-b2', code: 'already_read' }] })
    expect(own.ok && own.messages).toBe(chosen.messages)
  })

  it('any other press keeps the refusal: a node\'s write, an older client, Acknowledge all', () => {
    expect(ackAnswersOn(chosen, press, at(21))).toMatchObject({ ok: false, code: 'already_read', status: 409 })
    expect(ackAnswersOn(chosen, [{ id: 'tm-a1', at: at(1) }, ...press], at(21), undefined, true)).toMatchObject({ ok: false, code: 'already_read', status: 409 })
  })
})
