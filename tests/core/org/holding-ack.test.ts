/**
 * Holding words the user can read get their own Acknowledge (experiment threads_holding_ack,
 * 2026-12-07): a question can get holding words first and its final result later, and reading the
 * first must not close the wait for the second. Read through the same pure rules the server and the web read
 * (core/org/thread-answer-facts.ts readableWords, heldBeforeSwitch; thread-view.ts; thread-answer-ack.ts;
 * web/src/components/org/thread-card-boxes-model.ts, thread-left.ts):
 *   H1 non-bare holding words he has not reacted to: an Acknowledge on their box, the card in the
 *      results group whatever its state, the time line "Still working" / "Still waiting" / the time
 *      alone under a hand-off, never "No answer yet";
 *   H2 his Acknowledge reads them; the question is still owed, never closed: Waiting when only a
 *      hand-off's result is owed, Working when the node is on it; the box keeps its time line and has
 *      no Acknowledge; the final answer is a new unread answer;
 *   H3 a follow-up of his after them reads them;
 *   H4 words of any length are words (a short line, a hand-off's short words); a box with no words has no
 *      Acknowledge and is never what puts a card in the results group; a reply from before parts has none;
 *   H5 two messages that share one holding part are one box, one Acknowledge;
 *   H6 they are read by exactly the rules that read an answer, each case against the same words as
 *      an answer (review of round 1, R1);
 *   H8 words filed before the moment the switch came on read as read, compared as instants;
 *   H7 off: today's reading.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { answerForHim, cardView, exchangesOf, hasUnreadReply, heldBeforeSwitch, readableWords, setHoldingAckRead, setReadsNothingRead, unreadReplyOf, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view'
import { groupThreads, threadGroupWhy } from '../../../src/core/org/thread-groups'
import { ackAnswerOn, ackPatchNow, ackAnswersOn } from '../../../src/core/org/thread-answer-ack'
import { holdingAckMoment } from '../../../src/core/org/holding-ack-switch'
import { boxFootOf, boxesOfCard, type CardBox } from '../../../web/src/components/org/thread-card-boxes-model'
import { answersReadOn } from '../../../web/src/components/org/thread-left'
import type { OrgThread } from '../../../web/src/api/org-threads'

const NOW = Date.parse('2026-12-09T10:00:00.000Z')
type M = ViewMessage
type T = ViewThread<M> & { id: string; state: string; updatedAt: string; closed?: { at?: string; by: string } }
const NONE: ReadonlySet<string> = new Set()

const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking which compost the farm shop has in stock this week.'
const HANDED = 'The pond pump question went to the pump task with your words: it will say whether the filter or the impeller is worn, and order the part that is.'
/** The same in few words: they only tell how it goes, so the question under them still waits for its answer (thread-status5.ts unansweredOf). Longer ones say something: read, nothing waits. */
const TELLS = 'The tomatoes likely go in the north bed; checking the compost now.'
const HANDED_ON = 'Your pond pump question went to the pump task; it reports back today.'
const BARE = 'On it, back with the compost shortly.'
const RESULT = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for Friday.'

const q1: M = { id: 'tm-bed0001', at: '2026-12-09T09:00:00.000Z', text: 'where do the tomatoes go?', via: 'chat', readsNothing: true }
const q2: M = { id: 'tm-bed0002', at: '2026-12-09T09:00:40.000Z', text: 'and the beans?', via: 'chat', readsNothing: true }
const held = (text: string, extra: object = {}) => ({ text, at: '2026-12-09T09:01:00.000Z', part: true, interim: true as const, ...extra })
const card = (messages: M[], state = 'working', extra: Partial<T> = {}): T => ({ id: 'th-bed1', state, updatedAt: '2026-12-09T09:01:00.000Z', messages, ...extra } as T)
const boxesOf = (t: T) => boxesOfCard(t, cardView(t, NONE, { reply: true }), NONE, false, NOW)
const clock = (at: string) => `at ${at.slice(11, 16)}`
const foot = (b: CardBox<M>, t: T) => boxFootOf(b, { earlier: false, state: t.state }, clock)
const groupOf = (t: T) => (Object.entries(groupThreads([t], NOW)).find(([, ts]) => ts.includes(t))?.[0])

/** The moment the switch came on for this install, as the server recorded it: before every word below. */
const SINCE = '2026-12-09T00:00:00.000Z'
let on = true
let since = SINCE
beforeEach(() => { on = true; since = SINCE; setReadsNothingRead(() => true); setHoldingAckRead(() => (on ? since : undefined)) })
afterEach(() => { setReadsNothingRead(() => false); setHoldingAckRead(() => undefined) })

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
    const t = card([{ ...q1, answer: held(HANDED_ON, { handedTo: ['task-pump'] }) }])
    const r = ackAnswerOn(t, q1.id, '2026-12-09T09:30:00.000Z', NONE, '2026-12-09T09:01:00.000Z')
    expect(r.ok).toBe(true)
    if (r.ok) { expect(r.messages[0]!.readAt).toBe('2026-12-09T09:01:00.000Z'); expect(r.last).toBe(false) }
  })
})

describe('H2: his Acknowledge reads the words; the question is still owed', () => {
  it('on a card the node called answered: back to Working, never closed; the box keeps "Still working", no Acknowledge', () => {
    const t = card([{ ...q1, answer: held(TELLS) }], 'answered')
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

  const press = (t: T) => {
    const seen = [{ id: t.messages[0]!.id, at: t.messages[0]!.answer!.at }]
    const plan = { seen, fields: { ack_answers: seen }, closes: false }
    const { patch, closes } = ackPatchNow(t, NONE, { ack_answers: seen } as { ack_answers: typeof seen; state?: string; close?: string }, plan, '2026-12-09T09:30:00.000Z', true)
    const acked = ackAnswersOn(t, seen, '2026-12-09T09:30:00.000Z', NONE)
    const after = card(acked.ok ? acked.messages : [], patch.state ?? t.state)
    // The web draws the press as the server files it (thread-left.ts answersReadOn).
    const web = answersReadOn(t as unknown as OrgThread, seen, '2026-12-09T09:30:00.000Z', NONE)
    return { state: patch.state ?? t.state, closes, group: groupOf(after), web: web?.state, webClosed: !!web?.closed }
  }

  it('a hand-off\'s words (its result still owed): Waiting, whatever the state, never closed; the web draws the same', () => {
    for (const state of ['answered', 'working', 'pending']) {
      const t = card([{ ...q1, answer: held(HANDED_ON, { handedTo: ['task-pump'] }) }], state, { tasks: ['task-pump'] } as Partial<T>)
      expect(groupOf(t), state).toBe('read')
      expect(press(t), state).toEqual({ state: 'pending', closes: false, group: 'waiting', web: 'pending', webClosed: false })
    }
  })

  it('a working line with no hand-off: Working, from answered or working; the web draws the same', () => {
    for (const state of ['answered', 'working']) {
      const t = card([{ ...q1, answer: held(TELLS) }], state)
      expect(press(t), state).toEqual({ state: 'working', closes: false, group: 'working', web: 'working', webClosed: false })
    }
  })

  it('a hand-off and a working line both owed: the node is on one, so Working', () => {
    const a = held(HANDED_ON, { handedTo: ['task-pump'] })
    const t = card([{ ...q1, answer: a }, { ...q2, answer: { ...held(TELLS), at: '2026-12-09T09:01:30.000Z' }, readAt: '2026-12-09T09:01:30.000Z' }], 'answered', { tasks: ['task-pump'] } as Partial<T>)
    expect(press(t)).toMatchObject({ state: 'working', closes: false, web: 'working' })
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

describe('H3: a follow-up of his on the card does not read holding words with words (only his act on their box)', () => {
  it('typed on the card: the first box keeps its Acknowledge, his new question waits', () => {
    const f: M = { id: 'tm-bed0003', at: '2026-12-09T09:05:00.000Z', text: 'and where do the peppers go?', via: 'follow-up' }
    const t = card([{ ...q1, answer: held(LONG) }, f])
    const xs = exchangesOf(t)
    expect(xs[0]!.known).toBe(false)
    expect(boxesOf(t).open.find((x) => x.key === q1.id)?.ack).toEqual({ id: q1.id, at: '2026-12-09T09:01:00.000Z' })
  })
})

describe('H4: words of any length are words (one rule, 2026-12-08); a box with none has no Acknowledge', () => {
  it('a short holding line and a hand-off\'s short words: an Acknowledge, in the results group, never "No answer yet"', () => {
    for (const [a, line] of [[held(BARE), 'Still working · at 09:01'], [held('Handed to the pump task.', { handedTo: ['task-pump'] }), 'at 09:01']] as const) {
      const t = card([{ ...q1, answer: a }], 'working', { tasks: ['task-pump'] } as Partial<T>)
      expect(answerForHim(a)).toBe(true)
      expect(readableWords(a)).toBe(true)
      expect(groupOf(t)).toBe('read')
      const b = boxesOf(t).open[0]!
      expect(b.ack).toEqual({ id: q1.id, at: a.at })
      expect(foot(b, t)).toBe(line)
    }
  })

  it('his Acknowledge of a short holding line: read, the card leaves for Working', () => {
    const t = card([{ ...q1, answer: held(BARE) }], 'answered')
    const seen = [{ id: q1.id, at: t.messages[0]!.answer!.at }]
    const { patch } = ackPatchNow(t, NONE, { ack_answers: seen } as { ack_answers: typeof seen; state?: string }, { seen, fields: { ack_answers: seen }, closes: false }, '2026-12-09T09:30:00.000Z', true)
    expect(patch.state).toBe('working')
    const acked = ackAnswersOn(t, seen, '2026-12-09T09:30:00.000Z', NONE)
    expect(groupOf(card(acked.ok ? acked.messages : [], 'working'))).toBe('working')
  })

  it('no words of the node: no Acknowledge, never what puts a card in the results group; "No answer yet", or the hand-off line\'s time', () => {
    const none = card([q1])
    expect(boxesOf(none).open[0]!).toMatchObject({ kind: 'waiting', ack: null })
    expect(foot(boxesOf(none).open[0]!, none)).toBe('No answer yet · at 09:00')
    const empty = held('', { handedTo: ['task-pump'] })
    const t = card([{ ...q1, answer: empty }], 'working', { tasks: ['task-pump'] } as Partial<T>)
    expect(answerForHim(empty)).toBe(false)
    expect(groupOf(t)).toBe('working')
    expect(boxesOf(t).open[0]!.ack).toBeNull()
    expect(foot(boxesOf(t).open[0]!, t)).toBe('at 09:01')
    const nowhere = held('  ', { handedTo: [] })
    const u = card([{ ...q1, answer: nowhere }])
    expect(foot(boxesOf(u).open[0]!, u)).toBe('No answer yet · at 09:00')
  })

  it('holding words with no `part` (filed by another writer): his to read too, by the one rule; filed before the moment: read', () => {
    const { part: _p, ...words } = held(LONG)
    const t = card([{ ...q1, answer: words }])
    expect(answerForHim(words)).toBe(true)
    const b = boxesOf(t).open[0]!
    expect(b.ack).toEqual({ id: q1.id, at: words.at })
    expect(foot(b, t)).toBe('Still working · at 09:01')
    since = '2026-12-09T09:30:00.000Z'
    expect(exchangesOf(t)[0]!.known).toBe(true)
    expect(groupOf(t)).toBe('working')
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

describe('H6: holding words are read by exactly the rules that read an answer', () => {
  const T1 = '2026-12-09T09:01:00.000Z'
  const words = { text: LONG, at: T1, part: true }
  const q2b: M = { id: 'tm-bed0002', at: '2026-12-09T09:00:10.000Z', text: 'and which saw for the plum?', via: 'chat', readsNothing: true }
  const result2 = { text: RESULT, at: T1, part: true }
  /** q1's words read as known, as holding words and as the same words an answer. */
  const knownBoth = (make: (a: M['answer']) => T): { held: boolean; answer: boolean } => ({
    held: exchangesOf(make({ ...words, interim: true }))[0]!.known,
    answer: exchangesOf(make({ ...words }))[0]!.known,
  })
  const cases: Array<[string, (a: M['answer']) => T]> = [
    ['his Acknowledge of another box (q2) only', (a) => {
      const t = card([{ ...q1, answer: a }, { ...q2b, answer: result2 }], 'answered')
      const r = ackAnswerOn(t, q2b.id, '2026-12-09T09:05:00.000Z', NONE, T1)
      return card(r.ok ? r.messages : [], 'answered')
    }],
    ['a follow-up typed in another box (q2\'s)', (a) => card([{ ...q1, answer: a }, { ...q2b, answer: result2 }, { id: 'tm-bed0003', at: '2026-12-09T09:05:00.000Z', text: 'which day for the plum saw?', via: 'follow-up', inBox: true, re: q2b.id } as M], 'answered')],
    ['a chat message on another subject, filed readsNothing', (a) => card([{ ...q1, answer: a }, { id: 'tm-bed0004', at: '2026-12-09T09:05:00.000Z', text: 'by the way who invented grafting', via: 'chat', readsNothing: true }])],
    ['a join not checked yet', (a) => card([{ ...q1, answer: a }, { id: 'tm-bed0005', at: '2026-12-09T09:01:02.000Z', text: 'ok and the roses?', via: 'chat', joined: 'recent' } as M])],
    ['his message one second after them', (a) => card([{ ...q1, answer: a }, { id: 'tm-bed0007', at: '2026-12-09T09:01:01.000Z', text: 'thanks', via: 'follow-up' }])],
  ]
  for (const [name, make] of cases) {
    it(`not read by ${name}, as an answer is not`, () => {
      expect(knownBoth(make)).toEqual({ held: false, answer: false })
      expect(hasUnreadReply(make({ ...words, interim: true }), {}, NOW)).toBe(true)
    })
  }

  // A later message of his elsewhere reads an answer, never holding words with words (heldForHisAct).
  const readsAnswerOnly: Array<[string, (a: M['answer']) => T]> = [
    ['a follow-up typed on the card long enough after them', (a) => card([{ ...q1, answer: a }, { id: 'tm-bed0008', at: '2026-12-09T09:05:00.000Z', text: 'and the peppers?', via: 'follow-up' }])],
    // Today's rule for an answer: a message of his merged in from another thread, minutes later, is his word here.
    ['a message of his merged in from another thread two minutes after them', (a) => card([{ ...q1, answer: a }, { id: 'tm-bed0006', at: '2026-12-09T09:03:00.000Z', text: 'pond pump?', via: 'chat', mergedFrom: 'th-pond' } as M])],
  ]
  for (const [name, make] of readsAnswerOnly) {
    it(`read by ${name} as an answer, never as holding words with words`, () => {
      expect(knownBoth(make)).toEqual({ held: false, answer: true })
    })
  }

  const reads: Array<[string, (a: M['answer']) => T]> = [
    ['his Acknowledge of the card after them', (a) => card([{ ...q1, answer: a }], 'working', { ackedAt: '2026-12-09T09:20:00.000Z' })],
    ['his read mark on their own message', (a) => card([{ ...q1, answer: a, readAt: T1 }])],
    ['the card closed by him', (a) => card([{ ...q1, answer: a }], 'working', { closed: { at: '2026-12-09T09:20:00.000Z', by: 'human' } })],
  ]
  for (const [name, make] of reads) {
    it(`read by ${name}, as an answer is`, () => {
      expect(knownBoth(make)).toEqual({ held: true, answer: true })
    })
  }

  it('none of these reads them: a node\'s close, an agent\'s known mark, a later answer he read elsewhere on the card', () => {
    const later: M = { id: 'tm-bed0006', at: '2026-12-09T09:00:50.000Z', text: 'and the squash?', via: 'chat', readsNothing: true, answer: { text: 'The squash goes by the fence, where it can climb.', at: '2026-12-09T09:30:00.000Z', part: true }, readAt: '2026-12-09T09:30:00.000Z' }
    for (const make of [
      (a: M['answer']) => card([{ ...q1, answer: a }], 'working', { closed: { at: '2026-12-09T09:20:00.000Z', by: 'node' } }),
      (a: M['answer']) => card([{ ...q1, answer: a }], 'working', { known: { through: q1.id, at: '2026-12-09T09:20:00.000Z', by: 'agent' } } as Partial<T>),
      (a: M['answer']) => card([{ ...q1, answer: a }, later]),
    ]) {
      expect(knownBoth(make).held).toBe(false)
    }
  })
})

describe('H8: words filed before the switch came on for this install read as read', () => {
  const at = (x: string) => card([{ ...q1, at: x, answer: { ...held(LONG), at: x } }])
  it('before the moment: read; after it: the answer\'s rules (unread)', () => {
    since = '2026-12-09T09:00:30.000Z'
    expect(exchangesOf(at('2026-12-09T09:00:00.000Z'))[0]!.known).toBe(true)
    expect(hasUnreadReply(at('2026-12-09T09:00:00.000Z'), {}, NOW)).toBe(false)
    expect(exchangesOf(at('2026-12-09T09:01:00.000Z'))[0]!.known).toBe(false)
  })

  it('a real answer filed before the moment is untouched: still unread', () => {
    since = '2026-12-09T09:00:30.000Z'
    expect(exchangesOf(card([{ ...q1, answer: { text: RESULT, at: '2026-12-09T09:00:10.000Z', part: true } }]))[0]!.known).toBe(false)
  })

  it('compared as instants: .500Z after a whole second, and mixed millisecond formats order right', () => {
    since = '2026-12-08T00:00:00Z'
    expect(heldBeforeSwitch({ at: '2026-12-08T00:00:00.500Z' })).toBe(false)
    expect(heldBeforeSwitch({ at: '2026-12-07T23:59:59.900Z' })).toBe(true)
    since = '2026-12-09T09:01:00.700Z'
    expect(heldBeforeSwitch({ at: '2026-12-09T09:01:00Z' })).toBe(true)
    since = '2026-12-09T09:01:00Z'
    expect(heldBeforeSwitch({ at: '2026-12-09T09:01:00.700Z' })).toBe(false)
    expect(heldBeforeSwitch({ at: '2026-12-09T09:01:00.000Z' })).toBe(false)
  })

  it('filed after the moment though written before it (filedAt): after', () => {
    since = '2026-12-09T09:00:30.000Z'
    expect(heldBeforeSwitch({ at: '2026-12-09T09:00:00.000Z', filedAt: '2026-12-09T09:00:40.000Z' })).toBe(false)
  })

  it('in force with no moment recorded yet: everything already there is old', () => {
    since = 'not a time'
    expect(heldBeforeSwitch({ at: '2026-12-09T09:01:00.000Z' })).toBe(true)
  })

  it('the moment kept: in force with none records now; one recorded stays; off takes it away; on again records a later one', () => {
    expect(holdingAckMoment(true, undefined, '2026-12-09T08:00:00.000Z')).toEqual({ since: '2026-12-09T08:00:00.000Z', write: '2026-12-09T08:00:00.000Z' })
    expect(holdingAckMoment(true, '2026-12-09T08:00:00.000Z', '2026-12-09T08:05:00.000Z')).toEqual({ since: '2026-12-09T08:00:00.000Z' })
    expect(holdingAckMoment(false, '2026-12-09T08:00:00.000Z', '2026-12-09T08:10:00.000Z')).toEqual({ since: undefined, write: null })
    expect(holdingAckMoment(false, undefined, '2026-12-09T08:10:00.000Z')).toEqual({ since: undefined })
    expect(holdingAckMoment(true, undefined, '2026-12-09T08:20:00.000Z')).toEqual({ since: '2026-12-09T08:20:00.000Z', write: '2026-12-09T08:20:00.000Z' })
    expect(holdingAckMoment(true, 'garbage', '2026-12-09T08:30:00.000Z')).toEqual({ since: '2026-12-09T08:30:00.000Z', write: '2026-12-09T08:30:00.000Z' })
  })

  it('off then on: words between the two moments are read; words after the new one are not', () => {
    since = '2026-12-09T08:00:00.000Z'
    const t = at('2026-12-09T09:00:00.000Z')
    expect(exchangesOf(t)[0]!.known).toBe(false)
    since = '2026-12-09T09:30:00.000Z'
    expect(exchangesOf(t)[0]!.known).toBe(true)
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
    // Filed before any moment: still words for him, as today (the seen mark reads them).
    const old = { ...held(LONG), at: '2026-12-07T23:59:00.000Z' }
    expect(unreadReplyOf(exchangesOf(card([{ ...q1, at: '2026-12-07T23:58:00.000Z', answer: old }]))[0]!)).toBe(true)
    // A hand-off's words, acknowledged with it off, are never read (no Acknowledge): the state moves as before.
    const t2 = card([{ ...q1, answer: { text: RESULT, at: '2026-12-09T09:01:00.000Z', part: true } }, { ...q2, answer: held(HANDED_ON, { handedTo: ['task-pump'] }) }], 'answered')
    const seen = [{ id: q1.id, at: '2026-12-09T09:01:00.000Z' }]
    const { patch } = ackPatchNow(t2, NONE, { ack_answers: seen } as { ack_answers: typeof seen; state?: string }, { seen, fields: { ack_answers: seen }, closes: false }, '2026-12-09T09:30:00.000Z', true)
    expect(patch.state).toBe('working')
  })
})
