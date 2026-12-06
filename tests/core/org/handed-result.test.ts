/**
 * A question handed to a task stops reading "No answer yet" once that task's result is on the card
 * (2026-12-06): the class "a box says No answer yet while the card already holds the answer to it".
 * The link is exact or there is none (review of 2026-12-06, probes P1 to P4b):
 *
 *  - The hand-off row keeps the reply request its hand-off made (ThreadAnswer.handedAsks).
 *  - A result the node writes on that thread is that request's result (ThreadAnswer.resultOfAsks)
 *    only when the request's own record says the task it went to answered it or completed, within
 *    the turn that writes the result (after the session's previous turn ended, by this one's end).
 *    Then it fills the held question too: one box, one Acknowledge.
 *  - Anything else changes nothing: a progress note or a question back (no request settled), a reply
 *    to another request of the same task, a settle outside the turn, a restart that lost the turn's
 *    start, a card stored before the link existed (the reported card).
 * Invented bakery data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, heldOpen, holdReplaced, listedForHim, waitsForAnswer, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { ackAnswerOn, ackAnswersOn, ackClosesCard, owedCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { emptyThreads, fileMessage, normalizeThreads, setAnswers, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { byMessage, partAnswers } from '../../../src/core/org/reply-part-answers.js'
import { noteHandedOn, resetHandedOn } from '../../../src/core/org/thread-handed-on.js'
import { linkOf, heldAsks, withResultOf, type HandOffLinks } from '../../../src/core/org/thread-handed-result.js'
import { holdSettles, settledFills, withSettles, type HoldSettle } from '../../../src/core/org/thread-handed-settle.js'
import { readCardTags } from '../../../src/lib/card-tag.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => { inForce(false); resetHandedOn() })

type T = ViewThread<ViewMessage> & { id: string; state: string }
const NODE = 'node-bakery'
const OVEN = 'task-oven'
const FLOUR = 'task-flour'
const RQ_OVEN = 'rq-0000000a0001'
const RQ_FLOUR = 'rq-0000000b0001'
const RQ_OTHER = 'rq-0000000a0002'
const NOW = Date.parse('2026-12-06T16:00:00.000Z')
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees and bakes rye as well.'
const PARIS = 'It is 21:05 in Paris.'
const q1 = { id: 'tm-oven1', at: '2026-12-05T20:00:00.000Z', text: 'when will the oven work again?', via: 'chat' }
const q2 = { id: 'tm-oven2', at: '2026-12-05T20:09:00.000Z', text: 'and can it bake rye too?', via: 'chat' }
const held = (to: string[] = [OVEN], asks: string[] = [RQ_OVEN]) => ({ text: HOLD, at: '2026-12-05T20:01:00.000Z', part: true as const, interim: true as const, handedTo: to, ...(asks.length ? { handedAsks: asks } : {}) })
const result = (extra: Partial<ThreadAnswer> = {}) => ({ text: RESULT, at: '2026-12-06T12:00:00.000Z', part: true as const, ...extra })
// The turn that writes the result: the session's previous turn ended at SINCE, this one at UPTO.
const SINCE = '2026-12-06T11:00:00.000Z'
const UPTO = '2026-12-06T12:00:01.000Z'
const IN_TURN = '2026-12-06T11:59:00.000Z'
const links = (...l: Array<[string, string, string?]>): HandOffLinks => new Map(l.map(([id, by, at]) => [id, { by, at: at ?? IN_TURN }]))

/** What the store's write makes of `f` (thread-handed-settle.ts settleHandedHolds): the settles on their rows, the fills through setAnswers' one rule. */
function settledFile(f: ThreadsFile, s: ReadonlyMap<string, HoldSettle>): { file: ThreadsFile } {
  const stamped = withSettles(f, s)
  const fills = settledFills(f, s)
  return { file: fills.size ? setAnswers(stamped, fills).file : stamped }
}
/** A thread as the store reads it back (written as JSON, read through the normalizer). */
function stored(t: object): OrgThread {
  const file = normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [{ title: 'Oven', status: 'open', createdAt: q1.at, updatedAt: q1.at, by: `task:${NODE}`, ...t }] })), NODE)
  return file.threads[0]!
}
const fileOf = (...t: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads: t } as ThreadsFile)
const asksIds = (t: T) => (cardView(t, new Set(), { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id))
const view = (t: OrgThread) => t as unknown as T

describe('stored cards: only an exact link replaces the held question', () => {
  const answered = (q1Answer: object, q2Answer: object) => stored({
    id: 'th-oven', state: 'answered', tasks: [OVEN], replyIs: 'reply', reply: RESULT, replyAt: '2026-12-06T12:00:00.010Z', lineState: '2026-12-06T12:00:00.010Z',
    messages: [{ ...q1, answer: q1Answer }, { ...q2, answer: q2Answer }],
  })

  it('the reported card as stored (no request on its hand-off row): read against the records, it is answered', () => {
    const raw = answered({ ...held([OVEN], []), sid: 'sess-bakery-lead' }, result())
    // Before the records are read it waits, and the whole-card Acknowledge keeps it owed.
    expect(heldOpen(view(raw), raw.messages[0]!)).toBe(true)
    expect(owedCardAck(view(raw))).not.toBeNull()
    // The node's own request to the oven task in that turn, answered hours before the result (thread-handed-settle.ts).
    const rows = [{ id: RQ_OVEN, fromSessionId: 'sess-bakery-lead', toTaskId: OVEN, status: 'replied', createdAt: '2026-12-05T20:00:40.000Z', settledAt: '2026-12-05T20:30:00.000Z' }]
    const f = fileOf(raw)
    const t = view(settledFile(f, holdSettles(f, rows)).file.threads[0]!)
    expect(t.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    expect(asksIds(t)).toEqual([])
    expect(owedCardAck(t)).toBeNull()
  })

  it('a result naming the request its hand-off made: answered history, nothing waits, one Acknowledge closes it', () => {
    const t = view(answered(held(), result({ resultOfAsks: [RQ_OVEN] })))
    expect(holdReplaced(t, t.messages[0]!)).toBe(true)
    expect(waitsForAnswer(t, t.messages[0]!)).toBe(false)
    const card = cardView(t, new Set(), { reply: true })
    expect(card.waiting).toEqual([])
    expect(card.asks).toEqual([])
    expect(exchangesOf(t).map((x) => x.known)).toEqual([true, false])
    const acked = ackAnswersOn(t, [{ id: q2.id, at: result().at }], '2026-12-06T16:01:00.000Z')
    expect(acked.ok && acked.last).toBe(true)
    expect(ackClosesCard(t, acked)).toBe(true)
    expect(listedForHim([{ ...t, messages: acked.ok ? acked.messages : t.messages }], NOW)).toEqual([])
  })

  it('P4b: replaced holding words never keep the whole-card Acknowledge from closing (owedCardAck is null)', () => {
    const t = view(stored({
      id: 'th-oven', state: 'answered', tasks: [OVEN], replyIs: 'reply', reply: RESULT, replyAt: '2026-12-06T12:00:00.010Z', lineState: '2026-12-06T12:00:00.010Z', entriesRead: { description: '2026-12-06T12:00:00.010Z' },
      messages: [{ ...q1, answer: held() }, { ...q2, answer: result({ resultOfAsks: [RQ_OVEN] }), readAt: '2026-12-06T13:00:00.000Z' }],
    }))
    expect((cardView(t, new Set(), { reply: true }).entries ?? []).length).toBe(0)
    expect(listedForHim([t], NOW)).toEqual([])
    expect(owedCardAck(t)).toBeNull()
  })

  it('a result naming another request, or written before the hand-off, replaces nothing', () => {
    const other = view(answered(held(), result({ resultOfAsks: [RQ_OTHER] })))
    expect(heldOpen(other, other.messages[0]!)).toBe(true)
    const before = view(stored({ id: 'th-oven', state: 'answered', tasks: [OVEN], messages: [{ ...q2, at: '2026-12-05T19:00:00.000Z', answer: { ...result({ resultOfAsks: [RQ_OVEN] }), at: '2026-12-05T19:30:00.000Z' } }, { ...q1, answer: held() }] }))
    expect(heldOpen(before, before.messages[1]!)).toBe(true)
    // Holding words that name the request are never its result.
    const interim = view(answered(held(), { ...held(), at: result().at, resultOfAsks: [RQ_OVEN] }))
    expect(heldOpen(interim, interim.messages[0]!)).toBe(true)
  })

  it('a hand-off row that is no holding part (a whole reply that handed on) is replaced by the same rule, for the route and the phone', () => {
    const row = { text: HOLD, at: '2026-12-05T20:01:00.000Z', handedTo: [OVEN], handedAsks: [RQ_OVEN] }
    const t = view(answered(row, result({ resultOfAsks: [RQ_OVEN] })))
    expect(holdReplaced(t, t.messages[0]!)).toBe(true)
    expect(holdReplaced(view(answered(row, result())), t.messages[0]!)).toBe(false)
  })

  it('after a restart (JSON through the normalizer) the ids are kept; malformed ones are dropped', () => {
    const t = answered(held(), result({ resultOfAsks: [RQ_OVEN] }))
    expect(t.messages.map((m) => [m.answer?.handedAsks, m.answer?.resultOfAsks])).toEqual([[[RQ_OVEN], undefined], [undefined, [RQ_OVEN]]])
    const bad = stored({ id: 'th-oven', state: 'answered', messages: [{ ...q1, answer: { ...held(), handedAsks: RQ_OVEN } }, { ...q2, answer: { ...result(), resultOfAsks: [7] } }] })
    expect(bad.messages[0]!.answer?.handedAsks).toBeUndefined()
    expect(bad.messages[1]!.answer?.resultOfAsks).toBeUndefined()
  })
})

describe('the request record: answered or completed by its own task, nothing else', () => {
  const row = (over: object) => ({ id: RQ_OVEN, toTaskId: OVEN, status: 'replied', settledAt: IN_TURN, ...over })
  it('replied, or notified with the outcome completed, links; every other record does not', () => {
    expect(linkOf(row({}))).toEqual({ by: OVEN, at: IN_TURN })
    expect(linkOf(row({ status: 'notified', outcome: 'completed' }))).toEqual({ by: OVEN, at: IN_TURN })
    for (const over of [{ status: 'pending', settledAt: undefined }, { status: 'notified', outcome: 'error' }, { status: 'notified', outcome: 'awaiting_human' }, { status: 'expired', outcome: 'timeout' }, { status: 'withdrawn' }, { toTaskId: undefined }, { settledAt: undefined }]) {
      expect(linkOf(row(over)), JSON.stringify(over)).toBeNull()
    }
    expect(linkOf(undefined)).toBeNull()
  })
  it('the requests read are only those the open holding words name', () => {
    const t = stored({ id: 'th-oven', state: 'working', messages: [{ ...q1, answer: held([OVEN], [RQ_OVEN, RQ_OTHER]) }, { ...q2, answer: result({ handedAsks: [RQ_FLOUR] }) }] })
    expect(heldAsks(fileOf(t))).toEqual([RQ_OVEN, RQ_OTHER])
    // Only on the threads a write files answers on.
    expect(heldAsks(fileOf(t), new Set([q2.id]))).toEqual([RQ_OVEN, RQ_OTHER])
    expect(heldAsks(fileOf(t), new Set(['tm-elsewhere']))).toEqual([])
  })
})

describe('filing: the result of the exact request, settled in the turn that writes it', () => {
  const start = (extra: object[] = []) => stored({ id: 'th-oven', state: 'working', tasks: [OVEN], messages: [{ ...q1, answer: held() }, q2, ...extra] })
  const file = (t: OrgThread, l: HandOffLinks | undefined, answer: ThreadAnswer = result(), o: { since?: string; at?: string } = { since: SINCE }) =>
    view(setAnswers(fileOf(t), new Map([[o.at ?? q2.id, answer]]), { upTo: UPTO, filedAt: '2026-12-06T12:00:02.000Z', ...(l ? { links: l } : {}), ...(o.since ? { since: o.since } : {}) }).file.threads[0]!)

  it('the task answered its request in this turn: one answer under both, one box, one Acknowledge that closes the card', () => {
    const t = file(start(), links([RQ_OVEN, OVEN]))
    expect(t.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    expect(t.messages.map((m) => m.answer?.resultOfAsks)).toEqual([[RQ_OVEN], [RQ_OVEN]])
    expect(t.messages[0]!.answer?.interim).toBeUndefined()
    expect(exchangesOf(t).map((x) => x.messages.map((m) => m.id))).toEqual([[q1.id, q2.id]])
    const done = { ...t, state: 'answered' }
    expect((cardView(done, new Set(), { reply: true }).entries ?? []).map((e) => ({ key: e.key, ackId: e.ackId }))).toEqual([{ key: q1.id, ackId: q2.id }])
    const acked = ackAnswerOn(done, q2.id, '2026-12-06T16:01:00.000Z')
    expect(acked.ok && acked.last).toBe(true)
    expect(listedForHim([{ ...done, messages: acked.ok ? acked.messages : [] }], NOW)).toEqual([])
  })

  it('the task completed without replying (its record: notified, completed): the same', () => {
    const l = linkOf({ id: RQ_OVEN, toTaskId: OVEN, status: 'notified', outcome: 'completed', settledAt: IN_TURN })!
    const t = file(start(), new Map([[RQ_OVEN, l]]))
    expect(t.messages[0]!.answer?.text).toBe(RESULT)
  })

  it('P1: a progress note, a question back or a notice of the task settles no request: an unrelated answer fills nothing', () => {
    const t = file(start(), links(), { text: PARIS, at: '2026-12-05T20:10:00.000Z', part: true }, { since: '2026-12-05T20:05:00.000Z' })
    expect(t.messages[1]!.answer?.text).toBe(PARIS)
    expect(t.messages[1]!.answer?.resultOfAsks).toBeUndefined()
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
    expect(heldOpen({ ...t, state: 'answered' }, t.messages[0]!)).toBe(true)
  })

  it('P2: nothing known (no record was read, or a found request with no turn start): nothing changes', () => {
    const found = () => stored({ id: 'th-oven', state: 'working', tasks: [OVEN], messages: [{ ...q1, answer: { ...held(), handedAsksFound: true } }, q2] })
    for (const [t0, l, since] of [[start(), undefined, SINCE], [found(), links([RQ_OVEN, OVEN]), undefined]] as const) {
      const t = file(t0, l, result(), { since })
      expect(t.messages[1]!.answer?.resultOfAsks).toBeUndefined()
      expect(t.messages[0]!.answer?.text).toBe(HOLD)
      expect(heldOpen({ ...t, state: 'answered' }, t.messages[0]!)).toBe(true)
    }
  })

  it('changed 2026-12-06 (review round 3): a request the row recorded itself links whenever its task settled it, a restart that lost the turn\'s start too', () => {
    const t = file(start(), links([RQ_OVEN, OVEN]), result(), {})
    expect(t.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    expect(t.messages[1]!.answer?.resultOfAsks).toEqual([RQ_OVEN])
  })

  it('P3: two questions handed to two tasks: each follows its own request only', () => {
    const t0 = stored({ id: 'th-oven', state: 'working', tasks: [OVEN, FLOUR], messages: [{ ...q1, answer: held([OVEN], [RQ_OVEN]) }, { ...q2, answer: { ...held([FLOUR], [RQ_FLOUR]), at: '2026-12-05T20:10:00.000Z', text: 'Handed to the flour task.' } }] })
    // The oven task only wrote progress (no settle); the flour task answered its own request.
    const t = file(t0, links([RQ_FLOUR, FLOUR]), { ...result(), text: 'Rye flour is ordered.' })
    expect(t.messages[1]!.answer?.text).toBe('Rye flour is ordered.')
    expect(t.messages[1]!.answer?.resultOfAsks).toEqual([RQ_FLOUR])
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
    expect(heldOpen({ ...t, state: 'answered' }, t.messages[0]!)).toBe(true)
    expect(asksIds({ ...t, state: 'answered' })).toEqual([q1.id])
    // A request recorded as settled by another task than the one the question went to links nothing.
    const wrong = file(start(), links([RQ_OVEN, FLOUR]))
    expect(wrong.messages[0]!.answer?.text).toBe(HOLD)
  })

  it('a reply to another request of the same task in the turn links nothing', () => {
    const t = file(start(), links([RQ_OTHER, OVEN]))
    expect(t.messages[1]!.answer?.resultOfAsks).toBeUndefined()
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
  })

  it('a settle after this turn links nothing; before the previous turn ended, only a recorded request links (a found one does not)', () => {
    const found = () => stored({ id: 'th-oven', state: 'working', tasks: [OVEN], messages: [{ ...q1, answer: { ...held(), handedAsksFound: true } }, q2] })
    expect(file(start(), links([RQ_OVEN, OVEN, '2026-12-06T12:00:02.000Z'])).messages[0]!.answer?.text).toBe(HOLD)
    for (const at of ['2026-12-06T10:59:59.000Z', SINCE]) {
      expect(file(start(), links([RQ_OVEN, OVEN, at])).messages[0]!.answer?.text, at).toBe(RESULT)
      expect(file(found(), links([RQ_OVEN, OVEN, at])).messages[0]!.answer?.text, at).toBe(HOLD)
    }
  })

  it('a newer question of his that still waits keeps waiting; the handed one is answered', () => {
    const q3 = { id: 'tm-oven3', at: '2026-12-06T12:00:00.500Z', text: 'what about the proofing box?', via: 'chat' }
    const t = file(start([q3]), links([RQ_OVEN, OVEN]))
    expect(t.messages[0]!.answer?.text).toBe(RESULT)
    expect(t.messages[2]!.answer).toBeUndefined()
    expect(asksIds(t)).toEqual([q3.id])
  })

  it('holding words are never stamped; another answer between them keeps the held words, read as answered', () => {
    expect(withResultOf(start(), { ...result(), interim: true }, { links: links([RQ_OVEN, OVEN]), since: SINCE, upTo: UPTO }).resultOfAsks).toBeUndefined()
    const qx = { id: 'tm-ovenx', at: '2026-12-05T20:05:00.000Z', text: 'is the bread for today safe?', via: 'chat', answer: { text: 'Yes, it was baked before the fault.', at: '2026-12-05T20:06:00.000Z', part: true } }
    const t0 = stored({ id: 'th-oven', state: 'working', tasks: [OVEN], messages: [{ ...q1, answer: held() }, qx, q2] })
    const t = file(t0, links([RQ_OVEN, OVEN]))
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
    expect(asksIds(t)).toEqual([])
  })

  it('a whole reply read from the chat never fills holding words', () => {
    const t = file(start(), links([RQ_OVEN, OVEN]), { text: RESULT, at: result().at })
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
  })
})

describe('one turn, two subjects: what is filed where', () => {
  // His unrelated question sits on its own thread; the node answers it in the same turn as the oven
  // task's reply came in. Linking is per thread: only the node's words for the oven thread answer the
  // oven question; the unrelated thread keeps its own answer and is never stamped.
  const oven = () => stored({ id: 'th-oven', state: 'working', tasks: [OVEN], messages: [{ ...q1, answer: held() }, q2] })
  const paris = () => ({ ...stored({ id: 'th-paris', state: 'working', messages: [{ id: 'tm-paris', at: '2026-12-06T11:30:00.000Z', text: 'what time is it in Paris?', via: 'chat' }] }), title: 'Paris' })
  const turn = (answers: Array<[string, ThreadAnswer]>) => setAnswers(fileOf(oven(), paris()), new Map(answers), { upTo: UPTO, since: SINCE, links: links([RQ_OVEN, OVEN]) }).file

  it('only the unrelated question answered: the oven thread is untouched', () => {
    const f = turn([['tm-paris', { text: PARIS, at: result().at, part: true }]])
    expect(f.threads[0]!.messages.map((m) => m.answer?.text)).toEqual([HOLD, undefined])
    expect(f.threads[1]!.messages[0]!.answer).toMatchObject({ text: PARIS })
    expect(f.threads[1]!.messages[0]!.answer?.resultOfAsks).toBeUndefined()
  })

  it('both answered: the oven result fills the oven question; the Paris answer stays its own', () => {
    const f = turn([['tm-paris', { text: PARIS, at: result().at, part: true }], [q2.id, result()]])
    expect(f.threads[0]!.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    expect(f.threads[1]!.messages[0]!.answer?.text).toBe(PARIS)
    expect(f.threads[1]!.messages[0]!.answer?.resultOfAsks).toBeUndefined()
  })
})

describe('the whole path: hand-off part, restart, result part', () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 5, h, m)).toISOString()
  const parts = (f: ThreadsFile, reply: string, turn: { after?: string; upTo: string }, o: { links?: HandOffLinks; since?: string } = {}) =>
    setAnswers(f, byMessage(partAnswers(f, readCardTags(reply, { reply: true }).cards, () => true, turn, turn.upTo), { sid: 'S1', host: '__local__' }), { upTo: turn.upTo, ...o }).file

  it('the hand-off part keeps its request; after a restart the request\'s record links the result', () => {
    const f0 = fileMessage(emptyThreads(NODE), { text: q1.text, via: 'chat', sid: 'S1', at: at(20) }).file
    const id = f0.threads[0]!.id
    noteHandedOn(f0.threads[0]!, [OVEN], at(20, 1), [RQ_OVEN])
    const f1 = parts(f0, `${HOLD}\n<walnut-card thread="${id}" state="working"/>`, { after: at(19), upTo: at(20, 2) })
    expect(f1.threads[0]!.messages[0]!.answer).toMatchObject({ interim: true, handedTo: [OVEN], handedAsks: [RQ_OVEN] })
    const f2 = fileMessage(f1, { text: q2.text, via: 'chat', sid: 'S1', at: at(21, 30), threadId: id }).file
    expect(f2.threads[0]!.messages).toHaveLength(2)
    // The server restarts: the in-memory note of the hand-off is gone; the row and the record stay.
    resetHandedOn()
    const f3 = parts(f2, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(20, 2), upTo: at(23) }, { links: links([RQ_OVEN, OVEN, at(22)]), since: at(21) })
    const t = { ...f3.threads[0]!, state: 'answered' } as unknown as T
    expect(t.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
    expect(asksIds(t)).toEqual([])
    // The same turn without the record's settle: nothing changes.
    const f4 = parts(f2, `${RESULT}\n<walnut-card thread="${id}" state="answered"/>`, { after: at(20, 2), upTo: at(23) }, { links: links(), since: at(21) })
    expect(f4.threads[0]!.messages[0]!.answer?.text).toBe(HOLD)
  })
})
