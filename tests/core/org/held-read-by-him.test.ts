/**
 * Holding words that carry real words are read only by his own act on their box (heldForHisAct,
 * threads_holding_ack in force, filed from its recorded moment on: heldReadMoment): a later message of his
 * elsewhere, the node's known mark or a node's ack_answer never read them, and the box keeps its
 * Acknowledge; his press reads them. Bare holding words and words filed before the cutoff read as
 * before. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, heldForHisAct, setHoldingAckRead, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'
// The switch came on before the first release of the rule, so the rule counts from that release's instant.
import { HELD_READ_BY_HIM_FROM as FIRST_RELEASE_FROM } from '../../../src/core/org/thread-answer-facts'
import { ackAnswersOn } from '../../../src/core/org/thread-answer-ack'
import { ackSeenFor, fileMessage, ThreadError, type OrgThread } from '../../../src/core/org/threads-model'
import { boxFootOf, boxesOfCard } from '../../../web/src/components/org/thread-card-boxes-model'

const NOW = Date.parse('2026-12-10T10:00:00.000Z')
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; updatedAt: string }
const NONE: ReadonlySet<string> = new Set()
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking the compost.'
const BARE = 'On it, back with the compost shortly.'
const HELD_AT = '2026-12-10T09:01:00.000Z'
const q1: M = { id: 'tm-bed0001', at: '2026-12-10T09:00:00.000Z', text: 'where do the tomatoes go?', via: 'chat', readsNothing: true }
// A later message of his, typed in the chat, long after the words.
const later: M = { id: 'tm-bed0009', at: '2026-12-10T09:30:00.000Z', text: 'also, when does the frost come?', via: 'chat' }
const held = (text: string, at = HELD_AT) => ({ text, at, part: true, interim: true as const })
const card = (messages: M[], extra: Partial<T> = {}): T => ({ id: 'th-bed1', state: 'working', updatedAt: HELD_AT, messages, ...extra } as T)
const first = (t: T) => exchangesOf(t)[0]!
/** `t` once his Follow up typed on it is filed, which reads what the card had drawn. */
const replied = (t: T, at = later.at): T =>
  fileMessage({ version: 1, taskId: 'bed-a', threads: [t as unknown as OrgThread] }, { text: 'also, when does the frost come?', via: 'follow-up', at, threadId: t.id }).thread as unknown as T

let on = true
beforeEach(() => { on = true; setReadsNothingRead(() => true); setHoldingAckRead(() => (on ? '2026-12-01T00:00:00.000Z' : undefined)) })
afterEach(() => { setReadsNothingRead(() => false); setHoldingAckRead(() => undefined) })

describe('held words with words: only his act on the box reads them', () => {
  it('which words it covers: real words, the switch in force, filed from the cutoff on', () => {
    expect(heldForHisAct(held(LONG))).toBe(true)
    expect(heldForHisAct(held(BARE))).toBe(false)
    expect(heldForHisAct({ ...held(LONG), interim: undefined })).toBe(false)
    expect(heldForHisAct(held(LONG, '2026-12-08T23:59:59.000Z'))).toBe(false)
    expect(heldForHisAct(held(LONG, FIRST_RELEASE_FROM))).toBe(true)
    on = false
    expect(heldForHisAct(held(LONG))).toBe(false)
  })

  it('a later message of his elsewhere in the thread does not read them; the box keeps its Acknowledge', () => {
    const t = card([{ ...q1, answer: held(LONG) }, later])
    expect(first(t).known).toBe(false)
    expect(first(replied(card([{ ...q1, answer: held(LONG) }]))).known).toBe(false)
    const boxes = boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW)
    const box = boxes.open.find((b) => b.key === q1.id)!
    expect(box.ack).toEqual({ id: q1.id, at: HELD_AT })
    // "Still working" is the quiet word beside the time; the Acknowledge is drawn beside it.
    expect(boxFootOf(box, { earlier: false, state: 'working' }, (at) => at.slice(11, 16))).toBe('Still working · 09:01')
  })

  it("the node's known mark does not read them", () => {
    const t = card([{ ...q1, answer: held(LONG) }], { known: { through: q1.id, at: '2026-12-10T09:40:00.000Z', by: 'agent' } })
    expect(first(t).known).toBe(false)
  })

  it('his press on the box reads them, every message of the exchange', () => {
    const q2: M = { id: 'tm-bed0002', at: '2026-12-10T09:00:40.000Z', text: 'and the beans?', via: 'chat', readsNothing: true }
    const t = card([{ ...q1, answer: held(LONG) }, { ...q2, answer: held(LONG) }, later])
    const acked = ackAnswersOn(t, [{ id: q2.id, at: HELD_AT }], '2026-12-10T09:45:00.000Z')
    expect(acked.ok).toBe(true)
    if (!acked.ok) return
    expect(acked.messages.slice(0, 2).map((m) => m.readAt)).toEqual([HELD_AT, HELD_AT])
    expect(first(card(acked.messages)).known).toBe(true)
  })

  it("his Acknowledge of the card reads them", () => {
    const t = card([{ ...q1, answer: held(LONG) }], { ackedAt: '2026-12-10T09:40:00.000Z' })
    expect(first(t).known).toBe(true)
  })

  it("a node's ack_answer naming only such words is refused; his own press passes through", () => {
    const t = { ...card([{ ...q1, answer: held(LONG) }]), title: 'Beds' } as unknown as OrgThread
    expect(() => ackSeenFor(t, { ack_answers: [{ id: q1.id, at: HELD_AT }] }, 'agent')).toThrow(ThreadError)
    expect(ackSeenFor(t, { ack_answers: [{ id: q1.id, at: HELD_AT }] }, 'human')).toEqual([{ id: q1.id, at: HELD_AT }])
    const bare = { ...card([{ ...q1, answer: held(BARE) }]), title: 'Beds' } as unknown as OrgThread
    expect(ackSeenFor(bare, { ack_answers: [{ id: q1.id, at: HELD_AT }] }, 'agent')).toEqual([{ id: q1.id, at: HELD_AT }])
  })
})

describe('as before', () => {
  it('bare holding words: his Follow up on the card reads them', () => {
    expect(first(replied(card([{ ...q1, answer: held(BARE) }]))).known).toBe(true)
  })

  it('words filed before the cutoff: his Follow up on the card reads them', () => {
    const old = '2026-12-08T09:01:00.000Z'
    const t = card([{ ...q1, at: '2026-12-08T09:00:00.000Z', answer: held(LONG, old) }])
    expect(first(replied(t, '2026-12-08T09:30:00.000Z')).known).toBe(true)
  })

  it('a real answer: his Follow up on the card reads it', () => {
    const t = card([{ ...q1, answer: { text: LONG, at: HELD_AT, part: true } }])
    expect(first(replied(t)).known).toBe(true)
  })
})
