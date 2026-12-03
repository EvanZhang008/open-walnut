/**
 * Parts on the card (experiment threads_reply_is_card, phase 2b; the write side files a reply's
 * part as an ordinary answer with `part: true`, and one from a line still at work with
 * `interim: true` too):
 *  - a part is this thread's own words: two threads given the same words by one reply are neither
 *    "shared" (thread-view.ts sharedAnswers), and each card draws its own entry;
 *  - a holding part is no answer for him (thread-view.ts isInterim): with the reply option no entry,
 *    his message still waiting with the holding words; never news by itself; never acknowledged
 *    (thread-answer-ack.ts), and never the last thing that closes the card.
 * Without the reply option the card reads as before. Seeded as the write side stores it, with the
 * switch in force so a follow-up's reading-nothing mark is read (review round 3, S3). Invented data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../../src/core/org/one-matter-switch'
import { cardView, hasThreadNews, sharedAnswers, unreactedAnswers, type ViewThread } from '../../../src/core/org/thread-view'
import { ackAnswerOn } from '../../../src/core/org/thread-answer-ack'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))
const T0 = Date.UTC(2026, 11, 3, 9, 0)
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
type A = { text: string; at: string; part?: boolean; interim?: boolean }
type M = { id: string; at: string; text: string; answer?: A; readAt?: string; readsNothing?: true }
const thread = (id: string, messages: M[], extra: Partial<ViewThread<M>> = {}): ViewThread<M> & { id: string; state: string } => ({ id, state: 'answered', messages, updatedAt: at(60), ...extra })

const SAME = 'Both are ordered for Thursday.'
const HOLD = 'Checking the shop\'s stock now; back shortly.'
const A1 = 'The north gate and the barn gate need new hinges.'

describe('a part is never shared', () => {
  const gates = thread('th-gates', [{ id: 'tm-g', at: at(0), text: 'Did the hinges go out?', answer: { text: SAME, at: at(2), part: true } }])
  const paint = thread('th-paint', [{ id: 'tm-p', at: at(1), text: 'And the paint?', answer: { text: SAME, at: at(2), part: true } }])

  it('two threads with the same part words: neither is shared, both are entries', () => {
    const shared = sharedAnswers([gates, paint])
    expect([...shared]).toEqual([])
    for (const t of [gates, paint]) expect(cardView(t, shared, { reply: true }).entries!.map((e) => e.text)).toEqual([SAME])
  })

  it('a whole reply filed under both, as before parts, is still shared', () => {
    const strip = (t: typeof gates) => ({ ...t, messages: t.messages.map((m) => ({ ...m, answer: { text: m.answer!.text, at: m.answer!.at } })) })
    expect([...sharedAnswers([strip(gates), strip(paint)])].sort()).toEqual(['tm-g', 'tm-p'])
  })
})

describe('a holding part is not an answer', () => {
  const onlyHolding = thread('th-hold', [{ id: 'tm-1', at: at(0), text: 'Do they have the hinges?', answer: { text: HOLD, at: at(1), part: true, interim: true } }], { state: 'working', reply: HOLD, replyAt: at(1), replyIs: 'reply' })
  const realThenHolding = thread('th-two', [
    { id: 'tm-1', at: at(0), text: 'Which gates need hinges?', answer: { text: A1, at: at(1), part: true } },
    // Filed as reading nothing (thread-reads-nothing.test.ts): his follow-up is no receipt for a1.
    { id: 'tm-2', at: at(3), text: 'Do they have them in stock?', readsNothing: true, answer: { text: HOLD, at: at(4), part: true, interim: true } },
  ], { state: 'working', reply: HOLD, replyAt: at(4), replyIs: 'reply' })

  it('q1 with a holding part and nothing else: no entry, one waiting row with the holding words', () => {
    const v = cardView(onlyHolding, new Set(), { reply: true })
    expect(v.entries).toEqual([])
    expect(v.unread).toEqual([])
    expect(v.waiting.map((x) => [x.messages[0]!.id, x.answer?.text])).toEqual([['tm-1', HOLD]])
    // Never news by itself.
    expect(hasThreadNews({ ...onlyHolding, reply: undefined, replyAt: undefined })).toBe(false)
    expect(unreactedAnswers(onlyHolding)).toBe(0)
  })

  it('q1 answered and unread, q2 on holding words: one entry with its Acknowledge, q2 waiting', () => {
    const v = cardView(realThenHolding, new Set(), { reply: true })
    expect(v.entries!.map((e) => [e.key, e.ackId, e.text])).toEqual([['tm-1', 'tm-1', A1]])
    expect(v.waiting.map((x) => x.messages[0]!.id)).toEqual(['tm-2'])
    // The holding words are no description entry either.
    expect(v.entries!.some((e) => e.kind === 'description')).toBe(false)
  })

  it('ack_answer on a holding part is refused; on q1 it is not the last, so the card does not close', () => {
    const refused = ackAnswerOn(realThenHolding, 'tm-2', at(9))
    expect(refused).toMatchObject({ ok: false, code: 'no_answer', status: 409 })
    expect(!refused.ok && refused.message).toMatch(/holding words/)
    const acked = ackAnswerOn(realThenHolding, 'tm-1', at(9))
    expect(acked).toMatchObject({ ok: true, last: false })
  })

  it('on a thread the node calls answered, q2 on holding words still waits, and q1 is not the last to acknowledge (review round 3, M3)', () => {
    const answered = { ...realThenHolding, state: 'answered' }
    const v = cardView(answered, new Set(), { reply: true })
    expect(v.waiting.map((x) => x.messages[0]!.id)).toEqual(['tm-2'])
    expect(v.entries!.map((e) => e.key)).toEqual(['tm-1'])
    expect(ackAnswerOn(answered, 'tm-1', at(9))).toMatchObject({ ok: true, last: false })
  })

  it('without the reply option (switch off): the card reads as today', () => {
    const v = cardView(realThenHolding)
    expect(v.entries).toBeUndefined()
    expect(v.waiting).toEqual([])
    expect(cardView(onlyHolding).waiting).toEqual([])
  })
})
