/**
 * The boxes of a card whose question went to a task once that task's result is on it (2026-12-06;
 * core/org/thread-answer-facts.ts handedResultIn, core/org/thread-handed-result.ts): read through the
 * card's own view, as the drawing reads it (web/src/components/org/thread-card-boxes-model.ts).
 *
 *  - The result of the request the hand-off made, under his later question only: the held question
 *    is behind Earlier, with no "No answer yet" and no Acknowledge; the result is the one open box.
 *  - As filed now (the result under both): one open box holding both questions, one Acknowledge.
 *  - Stored with no request on the hand-off row (the reported card), or the result of another
 *    request: the question keeps its own open box, "No answer yet", no Acknowledge.
 * Invented bakery data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { boxesOfCard, hasBoxAck } from '../../web/src/components/org/thread-card-boxes-model'
import { named } from '../../src/core/org/which-message-name.js'

const NOW = Date.parse('2026-12-06T16:00:00.000Z')
type M = ViewMessage
type T = ViewThread<M> & { closed?: unknown; replyIs?: string }
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees and bakes rye as well.'
const q1: M = { id: 'tm-oven1', at: '2026-12-05T20:00:00.000Z', text: 'when will the oven work again?', via: 'chat', readsNothing: true }
const q2: M = { id: 'tm-oven2', at: '2026-12-05T20:09:00.000Z', text: 'and can it bake rye too?', via: 'chat', readsNothing: true }
const RQ = 'rq-0000000a0001'
const held = (to: string[], asks: string[] = [RQ]) => ({ text: HOLD, at: '2026-12-05T20:01:00.000Z', part: true, interim: true, handedTo: to, ...(asks.length ? { handedAsks: asks } : {}) })
const result = (extra: object = {}) => ({ text: RESULT, at: '2026-12-06T12:00:00.000Z', part: true, ...extra })
const card = (messages: M[], tasks: string[]): T => named({ state: 'answered', tasks, replyIs: 'reply', reply: RESULT, replyAt: '2026-12-06T12:00:00.010Z', lineState: '2026-12-06T12:00:00.010Z', messages } as T)
const boxes = (t: T) => boxesOfCard(t, cardView(t, new Set(), { reply: true }), new Set(), false, NOW)
const shape = (b: ReturnType<typeof boxes>) => ({
  open: b.open.map((x) => ({ kind: x.kind, messages: x.messages.map((m) => m.id), ack: x.ack?.id ?? null })),
  earlier: b.earlier.map((x) => ({ kind: x.kind, messages: x.messages.map((m) => m.id) })),
})

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('a card whose question went to a task, with that task\'s result on it', () => {
  it('the result of its request under the later question: the held question behind Earlier, the result the one open box with its Acknowledge', () => {
    const b = boxes(card([{ ...q1, answer: held(['task-oven']) }, { ...q2, answer: result({ resultOfAsks: [RQ] }) }], ['task-oven']))
    expect(shape(b)).toEqual({
      open: [{ kind: 'answer', messages: [q2.id], ack: q2.id }],
      earlier: [{ kind: 'holding', messages: [q1.id] }],
    })
    expect(b.open.some((x) => x.kind === 'waiting' || x.kind === 'holding')).toBe(false)
    expect(hasBoxAck(b)).toBe(true)
  })

  it('as filed now: one open box holding both questions and the result, one Acknowledge', () => {
    const r = result({ resultOfAsks: [RQ] })
    const b = boxes(card([{ ...q1, answer: r }, { ...q2, answer: r }], ['task-oven']))
    expect(shape(b)).toEqual({ open: [{ kind: 'answer', messages: [q1.id, q2.id], ack: q2.id }], earlier: [] })
  })

  it('another request\'s result, or a row that names no request (the reported card as stored): its box and "No answer yet", no Acknowledge', () => {
    for (const t of [
      card([{ ...q1, answer: held(['task-oven']) }, { ...q2, answer: result({ resultOfAsks: ['rq-0000000b0001'] }) }], ['task-oven', 'task-flour']),
      card([{ ...q1, answer: held(['task-oven'], []) }, { ...q2, answer: result() }], ['task-oven']),
    ]) expect(shape(boxes(t)).open).toEqual([{ kind: 'holding', messages: [q1.id], ack: null }, { kind: 'answer', messages: [q2.id], ack: q2.id }])
  })
})
