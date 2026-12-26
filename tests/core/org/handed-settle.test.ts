/**
 * The hold of a handed question ends on the settle of its requests, whenever it happened
 * (src/core/org/thread-handed-settle.ts; 2026-12-06, the user's card: a question handed to a task,
 * the task replied long ago, the lead answered on the card later, and the first box still said
 * "No answer yet"). Pure: the rows are read against invented request records.
 *
 *  - The reported shape (a row stored before it named its requests): its request is found by the
 *    records (the node's own, to that task, in the turn that wrote the row), settled hours before the
 *    lead's result: the question joins the result's box, one Acknowledge closes the card.
 *  - Never: a result before the settle, one request of two still open, a settle by another task, an
 *    expired request, a second hand-off after the result, no result after the settle, a request out
 *    of the turn or from another session.
 * Invented bakery data only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { cardView, exchangesOf, heldOpen, holdReplaced, listedForHim, waitsForAnswer, type ViewMessage, type ViewThread } from '../../../src/core/org/thread-view.js'
import { ackAnswerOn, owedCardAck } from '../../../src/core/org/thread-answer-ack.js'
import { normalizeThreads, setAnswers, updateThread, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { answeredUpTo } from '../../../src/core/org/thread-answer-facts.js'
import { hisWordOpen } from '../../../src/core/org/thread-ended.js'
import { holdSettles, requestsOfRow, settledFills, withSettles, type HoldSettle, type SettleRow } from '../../../src/core/org/thread-handed-settle.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'

const inForce = (on: boolean) => { setReplyIsCard(on); setReplyTag(on); setOneMatter(on) }
beforeEach(() => inForce(true))
afterEach(() => inForce(false))

type T = ViewThread<ViewMessage> & { id: string; state: string }
const NODE = 'node-bakery'
const SID = 'sess-bakery-lead'
const OVEN = 'task-oven'
const FLOUR = 'task-flour'
const NOW = Date.parse('2026-12-06T16:00:00.000Z')
const HOLD = 'Handed to the oven task, it is checking the thermostat.'
const RESULT = 'The thermostat was replaced; the oven holds 220 degrees and bakes rye as well.'
const RQ = 'rq-0000000c0001'
const q1 = { id: 'tm-oven1', at: '2026-12-05T20:41:19.000Z', text: 'when will the oven work again?', via: 'chat' }
const q2 = { id: 'tm-oven2', at: '2026-12-05T20:49:51.000Z', text: 'and can it bake rye too?', via: 'chat' }
const HOLD_AT = '2026-12-05T20:42:04.000Z'
const held = (extra: object = {}) => ({ text: HOLD, at: HOLD_AT, part: true, interim: true, handedTo: [OVEN], sid: SID, host: '__local__', ...extra })
const result = (at = '2026-12-06T12:11:46.000Z') => ({ text: RESULT, at, part: true, sid: SID, host: '__local__' })
const row = (over: Partial<SettleRow> = {}): SettleRow => ({ id: RQ, fromSessionId: SID, toTaskId: OVEN, status: 'replied', createdAt: '2026-12-05T20:41:56.000Z', settledAt: '2026-12-05T20:49:45.000Z', ...over })

function stored(messages: object[], extra: object = {}): ThreadsFile {
  return normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [{ id: 'th-oven', title: 'Oven', status: 'open', state: 'answered', tasks: [OVEN], replyIs: 'reply', reply: RESULT, replyAt: '2026-12-06T12:11:46.010Z', lineState: '2026-12-06T12:11:46.010Z', createdAt: q1.at, updatedAt: q1.at, by: `task:${NODE}`, messages, ...extra }] })), NODE)
}
/** What the store's write makes of `f` (thread-handed-settle.ts settleHandedHolds): the settles on their rows, the fills through setAnswers' one rule. */
function settledFile(f: ThreadsFile, s: ReadonlyMap<string, HoldSettle>): { file: ThreadsFile } {
  const stamped = withSettles(f, s)
  const fills = settledFills(f, s)
  return { file: fills.size ? setAnswers(stamped, fills).file : stamped }
}
/** The file as the records make it: settles read, and the fills they make. */
const settled = (f: ThreadsFile, rows: SettleRow[], turnStart?: number) => settledFile(f, holdSettles(f, rows, () => turnStart)).file
const one = (f: ThreadsFile) => f.threads[0]! as unknown as T
const asks = (t: T) => (cardView(t, new Set(), { reply: true }).asks ?? []).flatMap((x) => x.messages.map((m) => m.id))
const reported = () => stored([{ ...q1, answer: held() }, { ...q2, answer: result() }])

describe('the reported shape: an old row, the task replied hours before the lead answered on the card', () => {
  it('before the records are read it waits; after, one box holds both questions and the result, one Acknowledge closes it', () => {
    const before = one(reported())
    expect(heldOpen(before, before.messages[0]!)).toBe(true)
    expect(asks(before)).toEqual([q1.id])
    const t = one(settled(reported(), [row()]))
    expect(t.messages[0]!.answer?.text).toBe(RESULT)
    expect(t.messages.map((m) => waitsForAnswer(t, m))).toEqual([false, false])
    expect(exchangesOf(t).map((x) => x.messages.map((m) => m.id))).toEqual([[q1.id, q2.id]])
    const card = cardView(t, new Set(), { reply: true })
    expect(card.asks).toEqual([])
    expect((card.entries ?? []).map((e) => ({ key: e.key, ackId: e.ackId }))).toEqual([{ key: q1.id, ackId: q2.id }])
    const acked = ackAnswerOn(t, q2.id, '2026-12-06T16:01:00.000Z')
    expect(acked.ok && acked.last).toBe(true)
    expect(listedForHim([{ ...t, messages: acked.ok ? acked.messages : [] }], NOW)).toEqual([])
  })

  it('the row keeps the request found and the settle, so the records are not needed again', () => {
    const f = reported()
    const s = holdSettles(f, [row()])
    expect(s.get(q1.id)).toEqual({ rowAt: HOLD_AT, handedAsks: [RQ], handedAsksFound: true, handedSettledAt: row().settledAt })
    // With no result after it yet: stamped, still waiting, drawn as today.
    // A card in work: no summary that answers it either.
    const alone = stored([{ ...q1, answer: held() }, q2], { state: 'working' })
    const t = one(settled(alone, [row()]))
    expect(t.messages[0]!.answer).toMatchObject({ text: HOLD, interim: true, handedAsks: [RQ], handedSettledAt: row().settledAt })
    expect(heldOpen(t, t.messages[0]!)).toBe(true)
    expect(asks(t)).toContain(q1.id)
    // Its result written later fills it through the writer's one rule, with no records read.
    const later = one(setAnswers({ ...alone, threads: [t] } as ThreadsFile, new Map([[q2.id, result()]])).file)
    expect(later.messages.map((m) => m.answer?.text)).toEqual([RESULT, RESULT])
  })

  it('a row that names its requests reads them, not the turn', () => {
    const t = one(settled(stored([{ ...q1, answer: held({ handedAsks: ['rq-0000000c0009'] }) }, { ...q2, answer: result() }]), [row(), row({ id: 'rq-0000000c0009', createdAt: '2026-12-01T00:00:00.000Z', settledAt: '2026-12-05T21:00:00.000Z' })]))
    expect(t.messages[0]!.answer?.text).toBe(RESULT)
  })

  it('a summary the node writes after the settle fills it, whatever newer message of his waits', () => {
    const q3 = { id: 'tm-oven3', at: '2026-12-06T11:00:00.000Z', text: 'and the proofing box?', via: 'chat' }
    const f = settled(stored([{ ...q1, answer: held() }, q2, q3], { state: 'working', reply: undefined, replyAt: undefined }), [row()])
    const t = one(updateThread(f, 'th-oven', { state: 'answered', reply: RESULT }, `task:${NODE}`, '2026-12-06T12:00:00.000Z').file)
    expect(t.messages[0]!.answer?.text).toBe(RESULT)
    expect(heldOpen(t, t.messages[0]!)).toBe(false)
  })

  it('a summary written after the settle on an answered card answers it too (handedResultIn)', () => {
    const t = one(settled(stored([{ ...q1, answer: held() }, q2], { replyAt: '2026-12-06T12:11:46.010Z' }), [row()]))
    expect(holdReplaced(t, t.messages[0]!)).toBe(true)
    // Not on a card in work, nor with a summary from before the settle.
    const working = one(settled(stored([{ ...q1, answer: held() }, q2], { state: 'working' }), [row()]))
    expect(holdReplaced(working, working.messages[0]!)).toBe(false)
    const early = one(settled(stored([{ ...q1, answer: held() }, q2], { replyAt: '2026-12-05T20:45:00.000Z' }), [row()]))
    expect(holdReplaced(early, early.messages[0]!)).toBe(false)
    // Nor with a status line's routine summary (lineReplyAt equal to replyAt: it answers nothing, thread-ended.ts).
    const routine = one(settled(stored([{ ...q1, answer: held() }, q2], { replyAt: '2026-12-06T12:11:46.010Z', lineReplyAt: '2026-12-06T12:11:46.010Z' }), [row()]))
    expect(holdReplaced(routine, routine.messages[0]!)).toBe(false)
  })

  it('a hand-off row that is no holding part is marked replaced by the same rule (the route, the phone)', () => {
    const t = one(settled(stored([{ ...q1, answer: { text: HOLD, at: HOLD_AT, handedTo: [OVEN], sid: SID } }, { ...q2, answer: result() }]), [row()]))
    expect(holdReplaced(t, t.messages[0]!)).toBe(true)
  })
})

describe('never: the question keeps waiting', () => {
  const stays = (f: ThreadsFile) => {
    const t = one(f)
    expect(t.messages[0]!.answer?.text).toBe(HOLD)
    expect(heldOpen(t, t.messages[0]!)).toBe(true)
    expect(asks(t)).toContain(q1.id)
    expect(owedCardAck(t)).not.toBeNull()
  }
  it('a result written before the settle (and the summary with it)', () => stays(settled(stored([{ ...q1, answer: held() }, { ...q2, answer: result('2026-12-05T20:45:00.000Z') }], { replyAt: '2026-12-05T20:45:00.010Z', lineState: '2026-12-05T20:45:00.010Z' }), [row()])))
  it('two requests of one row, one still pending', () => stays(settled(reported(), [row(), row({ id: 'rq-0000000c0002', status: 'pending', settledAt: undefined, createdAt: '2026-12-05T20:41:58.000Z' })])))
  it('a settle by another task than the one the row names', () => stays(settled(stored([{ ...q1, answer: held({ handedAsks: [RQ] }) }, { ...q2, answer: result() }]), [row({ toTaskId: FLOUR })])))
  it('an expired request, or one that ended with an error', () => {
    stays(settled(reported(), [row({ status: 'expired', outcome: 'timeout' })]))
    stays(settled(reported(), [row({ status: 'notified', outcome: 'error' })]))
  })
  it('a request settled before the row was written: no answer to this hand-off', () => {
    const early = row({ settledAt: new Date(Date.parse(HOLD_AT) - 1000).toISOString() })
    // The row never gains a settle from it (not only a settle the reader then ignores).
    expect(holdSettles(reported(), [early]).size).toBe(0)
    stays(settled(reported(), [early]))
    // Found by an earlier read and kept on the row (handedAsksFound): the same.
    const found = stored([{ ...q1, answer: held({ handedAsks: [RQ], handedAsksFound: true }) }, { ...q2, answer: result() }])
    expect(holdSettles(found, [row({ settledAt: '2026-12-05T20:42:00.000Z' })]).size).toBe(0)
    stays(settled(found, [row({ settledAt: '2026-12-05T20:42:00.000Z' })]))
  })

  it('review probe N3: an old row whose own hand-off made no request; the node\'s earlier request to that task on another subject, made before his message and replied before the row', () => {
    const f = reported()
    const earlier = row({ id: 'rq-0000000c00a3', createdAt: '2026-12-05T20:33:00.000Z', settledAt: '2026-12-05T20:37:00.000Z' })
    expect(holdSettles(f, [earlier]).size).toBe(0)
    expect(settledFills(f, holdSettles(f, [earlier])).size).toBe(0)
    stays(settled(f, [earlier]))
  })

  it('review probe N4b: settled, then the node writes new holding words for it: the wait restarts, its holding box stays, no fill', () => {
    const t0 = one(settled(stored([{ ...q1, answer: held() }], { state: 'working' }), [row()]))
    expect(t0.messages[0]!.answer?.handedSettledAt).toBe(row().settledAt)
    const again = { text: 'The oven task could not do it; I am on it another way.', at: '2026-12-05T21:00:00.000Z', part: true as const, interim: true as const }
    const f1 = setAnswers({ ...reported(), threads: [t0] } as ThreadsFile, new Map([[q1.id, again]]), { replace: true, upTo: again.at }).file
    const a1 = one(f1).messages[0]!.answer
    expect({ text: a1?.text, handedTo: a1?.handedTo, handedAsks: a1?.handedAsks, handedSettledAt: a1?.handedSettledAt }).toEqual({ text: again.text, handedTo: undefined, handedAsks: undefined, handedSettledAt: undefined })
    expect(heldOpen(one(f1), one(f1).messages[0]!)).toBe(true)
    // His next question answered directly: the re-held one keeps its holding box.
    const q2b = { ...q2, at: '2026-12-05T21:05:00.000Z' }
    const f2 = { ...f1, threads: [{ ...one(f1), messages: [...one(f1).messages, q2b] }] } as unknown as ThreadsFile
    const t = one(setAnswers(f2, new Map([[q2b.id, { ...result(), at: '2026-12-05T21:10:00.000Z' }]]), { upTo: '2026-12-05T21:10:00.000Z' }).file)
    expect(t.messages[0]!.answer?.text).toBe(again.text)
    expect(heldOpen({ ...t, state: 'answered' }, t.messages[0]!)).toBe(true)
    expect(asks({ ...t, state: 'answered' })).toContain(q1.id)
  })

  it('a second hand-off after the result: held again by its own requests', () => {
    const again = { ...held({ handedAsks: ['rq-0000000c0003'] }), at: '2026-12-06T13:00:00.000Z' }
    stays(settled(stored([{ ...q1, answer: again }, { ...q2, answer: result() }]), [row(), row({ id: 'rq-0000000c0003', createdAt: '2026-12-06T12:59:50.000Z', settledAt: '2026-12-06T14:00:00.000Z' })]))
  })
  it('no request found: from another session, out of the turn, or nothing recorded', () => {
    stays(settled(reported(), [row({ fromSessionId: 'sess-someone-else' })]))
    // Made before his message: not about his question.
    stays(settled(reported(), [row({ createdAt: new Date(Date.parse(q1.at) - 1000).toISOString() })]))
    stays(settled(reported(), [row({ createdAt: new Date(Date.parse(HOLD_AT) + 61_000).toISOString() })]))
    stays(settled(reported(), []))
  })
})

describe('the turn that wrote the row', () => {
  const a = held() as unknown as Parameters<typeof requestsOfRow>[0]
  it('no earlier than his message and the turn\'s start when known; a minute after the row at most', () => {
    const start = Date.parse('2026-12-05T20:41:40.000Z')
    // After his message (20:41:19), before the turn began: not this turn's.
    expect(requestsOfRow(a, [row({ createdAt: '2026-12-05T20:41:30.000Z' })], q1.at, start)).toEqual([])
    expect(requestsOfRow(a, [row({ createdAt: '2026-12-05T20:41:30.000Z' })], q1.at)).toEqual([RQ])
    // Before his message: never, whatever the turn says.
    expect(requestsOfRow(a, [row({ createdAt: '2026-12-05T20:41:00.000Z' })], q1.at)).toEqual([])
    expect(requestsOfRow(a, [row({ createdAt: '2026-12-05T20:43:03.000Z' })], q1.at, start)).toEqual([RQ])
    expect(requestsOfRow(a, [row({ createdAt: '2026-12-05T20:43:05.000Z' })], q1.at, start)).toEqual([])
    // His message's time unknown, a task the row does not name, or a row with no session: none.
    expect(requestsOfRow(a, [row()], undefined)).toEqual([])
    expect(requestsOfRow(a, [row({ toTaskId: FLOUR })], q1.at)).toEqual([])
    expect(requestsOfRow({ ...a, sid: undefined }, [row()], q1.at)).toEqual([])
  })
  it('changed 2026-12-06 (review round 3): no earlier than ten minutes before the row either', () => {
    // His message 17 hours before the row; the turn's start unknown.
    const long = { ...a, at: '2026-12-06T13:00:00.000Z' } as typeof a
    expect(requestsOfRow(long, [row({ createdAt: '2026-12-06T12:49:00.000Z' })], q1.at)).toEqual([])
    expect(requestsOfRow(long, [row({ createdAt: '2026-12-06T12:51:00.000Z' })], q1.at)).toEqual([RQ])
  })
  it('the known residual of old rows: a request made between his message and the row to that task, settled after the row, links', () => {
    // It may be on another subject; the records cannot tell. Named in the build report.
    const other = row({ id: 'rq-0000000c00a5', createdAt: '2026-12-05T20:41:30.000Z', settledAt: '2026-12-05T21:30:00.000Z' })
    expect(holdSettles(reported(), [other]).get(q1.id)).toMatchObject({ handedAsks: [other.id], handedSettledAt: other.settledAt })
  })
  it('several found are all the row\'s requests: it waits for every one', () => {
    const rows = [row(), row({ id: 'rq-0000000c0004', createdAt: '2026-12-05T20:41:59.000Z', settledAt: '2026-12-05T22:00:00.000Z' })]
    expect(holdSettles(reported(), rows).get(q1.id)).toMatchObject({ handedAsks: [RQ, 'rq-0000000c0004'], handedSettledAt: '2026-12-05T22:00:00.000Z' })
  })
})

describe('the file is changed only where a row gains something', () => {
  it('nothing found: the same file; the stored settle is not read again', () => {
    const f = reported()
    expect(settledFile(f, holdSettles(f, [])).file).toBe(f)
    const once = settled(f, [row()])
    expect(holdSettles(once, [row()]).size).toBe(0)
  })
  it('a row rewritten between the read and the write is left alone', () => {
    const f = reported()
    const s = holdSettles(f, [row()])
    const moved = stored([{ ...q1, answer: { ...held(), at: '2026-12-05T21:00:00.000Z' } }, { ...q2, answer: result() }])
    const kept = one(settledFile(moved, s).file).messages[0]!.answer
    expect(kept?.text).toBe(HOLD)
    expect(kept?.handedSettledAt).toBeUndefined()
  })
})


describe('one rule for every reader, on a card with no hand-off row (review round 2, finding 5)', () => {
  // He asked A (held by plain holding words), then B 30 s later, one request; B's answer read, the
  // node's line said answered after: A's holding words are history by the same-request rule.
  const card = (bAt: string) => normalizeThreads(JSON.parse(JSON.stringify({ version: 1, taskId: NODE, threads: [{
    id: 'th-0f0001', title: 'Fence', status: 'open', state: 'answered', lineState: '2026-12-05T12:00:00.000Z', replyIs: 'reply',
    reply: 'The gate is green.', replyAt: '2026-12-05T10:00:00.000Z', createdAt: '2026-12-05T09:00:00.000Z', updatedAt: '2026-12-05T12:00:00.000Z', by: `task:${NODE}`,
    messages: [
      { id: 'tm-0f000101', at: '2026-12-05T09:00:00.000Z', text: 'how tall should the fence be?', via: 'chat', answer: { text: 'Measuring the fence, back soon.', at: '2026-12-05T09:01:00.000Z', part: true, interim: true } },
      { id: 'tm-0f000102', at: bAt, text: 'and what colour should the gate be?', via: 'chat', readAt: '2026-12-05T11:00:00.000Z', answer: { text: 'The gate is green.', at: '2026-12-05T10:00:00.000Z', part: true } },
    ],
  }] })), NODE)
  const replaced = () => card('2026-12-05T09:01:30.000Z')
  const owed = () => card('2026-12-05T09:30:00.000Z')
  const code = (f: () => unknown) => { try { f(); return null } catch (e) { return (e as { code?: string }).code ?? 'error' } }
  const BY = `task:${NODE}` as const

  it('the close check: the node may close the card whose holding words were replaced; one still owed is refused', () => {
    expect(heldOpen(one(replaced()), one(replaced()).messages[0]!)).toBe(false)
    expect(code(() => updateThread(replaced(), 'th-0f0001', { close: 'dropped' }, BY, '2026-12-05T13:00:00.000Z'))).not.toBe('no_answer')
    expect(code(() => updateThread(replaced(), 'th-0f0001', { close: 'dropped' }, BY, '2026-12-05T13:00:00.000Z'))).not.toBe('bad_input')
    // Its later answer stands for both questions on the card, so it is refused only for what he has not reacted to.
    expect(code(() => updateThread(owed(), 'th-0f0001', { close: 'dropped' }, BY, '2026-12-05T13:00:00.000Z'))).toBe('not_reacted')
  })

  it('the summary fill: new words of the node no longer fill replaced holding words; still-owed ones they fill', () => {
    const r = one(updateThread(replaced(), 'th-0f0001', { state: 'answered', reply: 'The fence is two metres.' }, BY, '2026-12-05T13:00:00.000Z').file)
    expect(r.messages[0]!.answer?.text).toBe('Measuring the fence, back soon.')
    const o = one(updateThread(owed(), 'th-0f0001', { state: 'answered', reply: 'The fence is two metres.' }, BY, '2026-12-05T13:00:00.000Z').file)
    expect(o.messages[0]!.answer?.text).toBe('The fence is two metres.')
  })
})

describe('review round 3 of the hand-off box', () => {
  it('N6: the row recorded its own request, the task replied inside the hand-off turn before the row was written; the node\'s result answers both: one box, one Acknowledge', () => {
    const ROW_AT = '2026-12-05T20:03:00.000Z'
    const a1 = { id: 'tm-n6a', at: '2026-12-05T20:00:00.000Z', text: 'fix the oven', via: 'chat' }
    const a2 = { id: 'tm-n6b', at: '2026-12-05T20:05:00.000Z', text: 'and is it warm already?', via: 'chat' }
    const f = stored([{ ...a1, answer: held({ at: ROW_AT, handedAsks: [RQ] }) }, a2], { state: 'working' })
    const own = row({ createdAt: '2026-12-05T20:00:30.000Z', settledAt: '2026-12-05T20:02:00.000Z' })
    const s = holdSettles(f, [own])
    expect(s.get(a1.id)).toEqual({ rowAt: ROW_AT, handedSettledAt: own.settledAt })
    const res = { text: 'The oven works again and it is warm.', at: '2026-12-05T20:06:00.000Z', part: true as const }
    const t = one(setAnswers(withSettles(f, s), new Map([[a2.id, res]]), { upTo: res.at, since: '2026-12-05T20:03:30.000Z', links: new Map([[RQ, { by: OVEN, at: own.settledAt! }]]) }).file)
    const view = { ...t, state: 'answered' }
    expect(t.messages.map((m) => m.answer?.text)).toEqual([res.text, res.text])
    expect(asks(view)).toEqual([])
    const card = cardView(view, new Set(), { reply: true })
    expect(card.waiting).toEqual([])
    expect(exchangesOf(view).length).toBe(1)
    // The same row with no fill yet (records read only): read as answered by that result too.
    const read = one(withSettles(stored([{ ...a1, answer: held({ at: ROW_AT, handedAsks: [RQ] }) }, { ...a2, answer: res }]), s))
    expect(heldOpen(read, read.messages[0]!)).toBe(false)
  })

  describe('N7b: an older question merged in that never had an answer, then a question handed to a task the task answered', () => {
    const q0 = { id: 'tm-n7a', at: '2026-12-05T19:50:00.000Z', text: 'and the bread order?', via: 'chat', mergedFrom: 'th-bread' }
    const h1 = { id: 'tm-n7b', at: '2026-12-05T20:00:00.000Z', text: 'fix the oven', via: 'chat' }
    const card = (summary: object) => one(stored([q0, { ...h1, answer: held({ at: '2026-12-05T20:01:00.000Z', handedAsks: [RQ], handedSettledAt: '2026-12-05T20:30:00.000Z' }) }],
      { state: 'answered', reply: 'The oven works.', replyAt: '2026-12-05T21:00:00.000Z', lineState: '2026-12-05T21:00:00.000Z', ...summary }))
    it('only a status line\'s routine summary since: the handed question still waits, the older one too, and the sweep keeps the card', () => {
      const t = card({ lineReplyAt: '2026-12-05T21:00:00.000Z' })
      expect(heldOpen(t, t.messages[1]!)).toBe(true)
      expect(answeredUpTo(t)).toBe('')
      expect(hisWordOpen(t as unknown as OrgThread)).toBe(true)
    })
    it('a real summary since: the handed question is answered; the older one has no answer of its own, and the sweep reads it as any card does', () => {
      const t = card({})
      expect(heldOpen(t, t.messages[1]!)).toBe(false)
      // A hand-off row read as replaced is no answer of its own: it moves nothing (answeredUpTo).
      expect(answeredUpTo(t)).toBe('')
      expect(waitsForAnswer(t, t.messages[0]!)).toBe(true)
      // The node's own summary answers what came before it (thread-ended.ts hisWordOpen, ownResult):
      // the same verdict as the card with the older question alone, so the hand-off changes nothing here.
      const alone = one(stored([q0], { state: 'answered', reply: 'The oven works.', replyAt: '2026-12-05T21:00:00.000Z', lineState: '2026-12-05T21:00:00.000Z' }))
      expect(hisWordOpen(t as unknown as OrgThread)).toBe(hisWordOpen(alone as unknown as OrgThread))
    })
  })
})
