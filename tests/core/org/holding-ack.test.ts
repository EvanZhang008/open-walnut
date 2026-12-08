/**
 * Holding words he can read get their own Acknowledge (experiment threads_holding_ack; 2026-12-07,
 * the user, paraphrased: a question has two things, the first response he reads and acknowledges,
 * and the final result he waits for). Read through the same pure rules the server and the web read
 * (core/org/thread-answer-facts.ts readableWords, holdPassed; thread-view.ts; thread-answer-ack.ts;
 * web/src/components/org/thread-card-boxes-model.ts):
 *   H1 non-bare holding words he has not reacted to: an Acknowledge on their box, the card in the
 *      results group whatever its state, the time line "Still working" / "Still waiting" / the time
 *      alone under a hand-off, never "No answer yet";
 *   H2 his Acknowledge reads them; the question is still owed (Working or Waiting, never closed),
 *      the box keeps its time line and has no Acknowledge; the final answer is a new unread answer;
 *   H3 a follow-up of his after them reads them;
 *   H4 a bare holding line, a hand-off with no words of its own: nothing changes;
 *   H5 two messages that share one holding part are one box, one Acknowledge;
 *   H6 what he already went past is read, one test per condition;
 *   H7 off: today's reading.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HOLDING_ACK_FROM, answerForHim, cardView, exchangesOf, hasUnreadReply, holdPassed, readableWords, setHoldingAckRead, setReadsNothingRead, unreadReplyOf, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'
import { groupThreads, threadGroupWhy } from '../../../src/core/org/thread-groups'
import { ackAnswerOn, ackPatchNow, ackAnswersOn } from '../../../src/core/org/thread-answer-ack'
import { boxFootOf, boxesOfCard, type CardBox } from '../../../web/src/components/org/thread-card-boxes-model'

const NOW = Date.parse('2026-12-09T10:00:00.000Z')
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; updatedAt: string; closed?: { at?: string; by: string } }
const NONE: ReadonlySet<string> = new Set()

const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const HANDED = 'The pond pump question went to the pump task with your words: it will say whether the filter or the impeller is worn, and order the part that is.'
const BARE = 'On it, back with the compost shortly.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for Friday.'

const q1: M = { id: 'tm-bed0001', at: '2026-12-09T09:00:00.000Z', text: 'where do the tomatoes go?', via: 'chat', readsNothing: true }
const q2: M = { id: 'tm-bed0002', at: '2026-12-09T09:00:40.000Z', text: 'and the beans?', via: 'chat', readsNothing: true }
const held = (text: string, extra: object = {}) => ({ text, at: '2026-12-09T09:01:00.000Z', part: true, interim: true as const, ...extra })
const card = (messages: M[], state = 'working', extra: Partial<T> = {}): T => ({ id: 'th-bed1', state, updatedAt: '2026-12-09T09:01:00.000Z', messages, ...extra } as T)
const boxesOf = (t: T) => boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW)
const clock = (at: string) => `at ${at.slice(11, 16)}`
const foot = (b: CardBox<M>, t: T) => boxFootOf(b, { earlier: false, live: false, state: t.state }, clock)
const groupOf = (t: T) => (Object.entries(groupThreads([t], NOW)).find(([, ts]) => ts.includes(t))?.[0])

let on = true
beforeEach(() => { on = true; setReadsNothingRead(() => true); setHoldingAckRead(() => on) })
afterEach(() => { setReadsNothingRead(() => false); setHoldingAckRead(() => false) })

describe('H1: holding words he can read are read like an answer', () => {
  it('a working line: Acknowledge on its box, in the results group, "Still working" with their time', () => {
    const t = card([{ ...q1, answer: held(LONG) }])
    expect(answerForHim(t.messages[0]!.answer)).toBe(true)
    expect(hasUnreadReply(t, {}, NOW)).toBe(true)
    expect(groupOf(t)).toBe('read')
    expect(threadGroupWhy(t, true, NOW)).toMatchObject({ group: 'read', why: 'unread_reply', stands: 'working' })
    const b = boxesOf(t)
    expect(b.open.map((x) => ({ kind: x.kind, ack: x.ack, seen: x.seen }))).toEqual([{ kind: 'holding', ack: { id: q1.id, at: '2026-12-09T09:01:00.000Z' }, seen: undefined }])
    expect(foot(b.open[0]!, t)).toBe('Still working · at 09:01')
  })

  it('whatever the state: a card the node called answered, and one waiting ("Still waiting")', () => {
    const answered = card([{ ...q1, answer: held(LONG) }], 'answered')
    expect(groupOf(answered)).toBe('read')
    expect(foot(boxesOf(answered).open[0]!, answered)).toBe('Still working · at 09:01')
    const waiting = card([{ ...q1, answer: held(LONG) }], 'pending')
    expect(groupOf(waiting)).toBe('read')
    expect(threadGroupWhy(waiting, true, NOW)).toMatchObject({ group: 'read', stands: 'waiting' })
    expect(boxesOf(waiting).open[0]!.ack).not.toBeNull()
    expect(foot(boxesOf(waiting).open[0]!, waiting)).toBe('Still waiting · at 09:01')
  })

  it('a hand-off with words of its own: his to read, the time alone under its "Waiting for the result from" line', () => {
    const t = card([{ ...q1, answer: held(HANDED, { handedTo: ['task-pump'] }) }], 'working', { tasks: ['task-pump'] } as Partial<T>)
    expect(answerForHim(t.messages[0]!.answer)).toBe(true)
    expect(groupOf(t)).toBe('read')
    const b = boxesOf(t).open[0]!
    expect(b).toMatchObject({ kind: 'holding', ack: { id: q1.id }, handedTo: ['task-pump'] })
    expect(foot(b, t)).toBe('at 09:01')
    // A hand-off row that names no task it can show: what it waits for, in words.
    const none = card([{ ...q1, answer: held(HANDED, { handedTo: [] }) }])
    expect(foot(boxesOf(none).open[0]!, none)).toBe('Still waiting · at 09:01')
  })

  it('the ack route takes it: read as of their own time, the question still owed', () => {
    const t = card([{ ...q1, answer: held(HANDED, { handedTo: ['task-pump'] }) }])
    const r = ackAnswerOn(t, q1.id, '2026-12-09T09:30:00.000Z', NONE, '2026-12-09T09:01:00.000Z')
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.messages[0]!.readAt).toBe('2026-12-09T09:01:00.000Z'); expect(r.last).toBe(false) }
  })
})

describe('H2: his Acknowledge reads the words; the question is still owed', () => {
  it('on a card the node called answered: back to Working, never closed; the box keeps "Still working", no Acknowledge', () => {
    const t = card([{ ...q1, answer: held(LONG) }], 'answered')
    const seen = [{ id: q1.id, at: t.messages[0]!.answer!.at }]
    const plan = { seen, fields: { ack_answers: seen }, closes: false }
    const { patch, closes } = ackPatchNow(t, NONE, { ack_answers: seen } as { ack_answers: typeof seen; state?: string; close?: string }, plan, '2026-12-09T09:30:00.000Z', true)
    expect(closes).toBe(false)
    expect(patch.state).toBe('working')
    const acked = ackAnswersOn(t, seen, '2026-12-09T09:30:00.000Z', NONE)
    expect(acked.ok).toBe(true)
    const after = card(acked.ok ? acked.messages : [], 'working')
    expect(hasUnreadReply(after, {}, NOW)).toBe(false)
    expect(groupOf(after)).toBe('working')
    const b = boxesOf(after).open[0]!
    expect({ kind: b.kind, ack: b.ack, seen: b.seen }).toEqual({ kind: 'holding', ack: null, seen: undefined })
    expect(foot(b, after)).toBe('Still working · at 09:01')
  })

  it('a waiting card he acknowledged stays in Waiting', () => {
    const t = card([{ ...q1, answer: held(LONG), readAt: '2026-12-09T09:01:00.000Z' }], 'pending')
    expect(groupOf(t)).toBe('waiting')
    expect(foot(boxesOf(t).open[0]!, t)).toBe('Still waiting · at 09:01')
  })

  it('the final answer in its place is a new unread answer: back in the results group with an Acknowledge', () => {
    const t = card([{ ...q1, answer: { text: RESULT, at: '2026-12-09T09:40:00.000Z', part: true }, readAt: '2026-12-09T09:01:00.000Z' }], 'answered')
    expect(groupOf(t)).toBe('read')
    expect(boxesOf(t).open.map((x) => ({ kind: x.kind, ack: x.ack?.id ?? null }))).toEqual([{ kind: 'answer', ack: q1.id }])
  })
})

describe('H3: a follow-up of his after holding words reads them', () => {
  it('typed on the card: the first box is read, his new question waits', () => {
    const f: M = { id: 'tm-bed0003', at: '2026-12-09T09:05:00.000Z', text: 'and where do the peppers go?', via: 'follow-up' }
    const t = card([{ ...q1, answer: held(LONG) }, f])
    const xs = exchangesOf(t)
    expect(xs[0]!.known).toBe(true)
    expect(boxesOf(t).open.find((x) => x.key === q1.id)?.ack ?? null).toBeNull()
  })
})

describe('H4: a bare holding line and a hand-off with no words of its own change nothing', () => {
  it('no Acknowledge, out of his sight in Working, "No answer yet"', () => {
    for (const a of [held(BARE), held('Handed to the pump task.', { handedTo: ['task-pump'] })]) {
      const t = card([{ ...q1, answer: a }])
      expect(answerForHim(a)).toBe(false)
      expect(readableWords(a)).toBe(false)
      expect(groupOf(t)).toBe('working')
      const b = boxesOf(t).open[0]!
      expect(b.ack).toBeNull()
      expect(foot(b, t)).toBe('No answer yet · at 09:00')
    }
  })
})

describe('H5: two messages sharing one holding part are one box', () => {
  it('one box, one Acknowledge for both', () => {
    const a = held(LONG)
    const t = card([{ ...q1, answer: a }, { ...q2, answer: a }], 'answered')
    const b = boxesOf(t)
    expect(b.open.map((x) => ({ messages: x.messages.map((m) => m.id), ack: x.ack?.id ?? null }))).toEqual([{ messages: [q1.id, q2.id], ack: q2.id }])
    const r = ackAnswerOn(t, q2.id, '2026-12-09T09:30:00.000Z', NONE, a.at)
    expect(r.ok && r.messages.map((m) => m.readAt)).toEqual([a.at, a.at])
  })
})

describe('H6: holding words he already went past count as read', () => {
  const a = held(LONG)
  const base = (extra: Partial<T> = {}, more: M[] = []) => card([{ ...q1, answer: a }, ...more], 'working', extra)
  const read = (t: T) => holdPassed(t, a) && exchangesOf(t)[0]!.known && !hasUnreadReply(t, {}, NOW)

  it('none of the conditions: unread', () => {
    expect(holdPassed(base(), a)).toBe(false)
    expect(hasUnreadReply(base(), {}, NOW)).toBe(true)
  })
  it('filed before the cut-over instant', () => {
    const old = { ...a, at: '2026-12-07T23:59:00.000Z' }
    const t = card([{ ...q1, at: '2026-12-07T23:58:00.000Z', answer: old }])
    expect(holdPassed(t, old)).toBe(true)
    expect(exchangesOf(t)[0]!.known).toBe(true)
    expect(Date.parse(HOLDING_ACK_FROM)).toBe(Date.parse('2026-12-08T00:00:00Z'))
  })
  it('he wrote in the thread after them (a chat message filed there too)', () => {
    expect(read(base({}, [{ id: 'tm-bed0009', at: '2026-12-09T09:10:00.000Z', text: 'what about the shed?', via: 'chat', readsNothing: true }]))).toBe(true)
  })
  it('a letter\'s message or an agent\'s after them is not his word', () => {
    expect(holdPassed(base({}, [{ id: 'tm-bed0009', at: '2026-12-09T09:10:00.000Z', text: 'a note', via: 'letter' }]), a)).toBe(false)
    expect(holdPassed(base({}, [{ id: 'tm-bed0009', at: '2026-12-09T09:10:00.000Z', text: 'a note', via: 'chat', delivery: { by: 'agent' } } as M]), a)).toBe(false)
  })
  it('he acknowledged the card after them', () => {
    expect(read(base({ ackedAt: '2026-12-09T09:20:00.000Z' }))).toBe(true)
  })
  it('he acknowledged another box after them (a read mark after their time)', () => {
    const other: M = { id: 'tm-bed0005', at: '2026-12-09T08:00:00.000Z', text: 'how deep is the bed?', via: 'chat', answer: { text: 'Forty centimetres.', at: '2026-12-09T08:01:00.000Z', part: true }, readAt: '2026-12-09T09:20:00.000Z' }
    expect(read(card([other, { ...q1, answer: a }]))).toBe(true)
  })
  it('he read a later answer of the node there', () => {
    const later: M = { id: 'tm-bed0006', at: '2026-12-09T09:00:50.000Z', text: 'and the squash?', via: 'chat', answer: { text: 'The squash goes by the fence, where it can climb.', at: '2026-12-09T09:30:00.000Z', part: true }, readAt: '2026-12-09T09:30:00.000Z' }
    expect(holdPassed(card([{ ...q1, answer: a }, later]), a)).toBe(true)
  })
  it('he read a node entry written after them, gave his own known mark after them, or closed the card after them', () => {
    expect(read(base({ entriesRead: { description: '2026-12-09T09:20:00.000Z' } }))).toBe(true)
    expect(read(base({ known: { through: q1.id, at: '2026-12-09T09:20:00.000Z', by: 'human' } }))).toBe(true)
    expect(holdPassed(base({ known: { through: q1.id, at: '2026-12-09T09:20:00.000Z', by: 'agent' } }), a)).toBe(false)
    expect(holdPassed(base({ closed: { at: '2026-12-09T09:20:00.000Z', by: 'node' } }), a)).toBe(true)
  })
})

describe('H7: the switch off reads as today', () => {
  it('a hand-off with words is no answer for him; holding words keep "No answer yet" and the seen mark; nothing already passed is read by it', () => {
    on = false
    const handed = held(HANDED, { handedTo: ['task-pump'] })
    expect(answerForHim(handed)).toBe(false)
    expect(readableWords(held(LONG))).toBe(false)
    const t = card([{ ...q1, answer: held(LONG) }])
    const b = boxesOf(t).open[0]!
    expect({ ack: b.ack, seen: !!b.seen }).toEqual({ ack: null, seen: true })
    expect(foot(b, t)).toBe('No answer yet · at 09:00')
    // Filed before the cut-over: still words for him, as today (the seen mark reads them).
    const old = { ...held(LONG), at: '2026-12-07T23:59:00.000Z' }
    expect(unreadReplyOf(exchangesOf(card([{ ...q1, at: '2026-12-07T23:58:00.000Z', answer: old }]))[0]!)).toBe(true)
  })
})
