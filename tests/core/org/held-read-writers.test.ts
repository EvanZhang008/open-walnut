/**
 * Holding words with real words (heldForHisAct) are read only by his own act on their box: the
 * writers the review of the first slice found (2026-12-09), each held to it.
 *  1. A node's write naming only such words with something else beside them (a state): the rest is
 *     written, the Acknowledge reads nothing and is told as skipped (`he_has_it`); refused only when
 *     the write carries nothing else.
 *  2. The legacy known mark turned into read times (thread-answer-ack.ts legacyReadMarks on his press
 *     of another box, threads-model.ts preserveReaction on a split) skips such words.
 *  3. An act on a box stamps the requests of the exchange the one grouping makes (exchangesOf).
 *  4. His later "ok, thanks" elsewhere does not stamp `acted` on such held replies; typed in their box it does, as any words there.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view'
import { boxFollowUpOn } from '../../../src/core/org/thread-box-follow-up'
import { ackAnswersOn } from '../../../src/core/org/thread-answer-ack'
import { ackSeenFor, heldNamedOf, patchCarriesMore, splitThreadMessage, ThreadError, updateThread, type OrgThread, type ThreadMessage, type ThreadsFile } from '../../../src/core/org/threads-model'
import { exchangeKeys, FIRST_MARKS, withRequests } from '../../../src/core/org/thread-requests-write'
import { Edit } from '../../../src/core/org/thread-requests-edit'
import { requestsOf } from '../../../src/core/org/thread-requests'

const TASK = 'garden-held-writers'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2026-12-10T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain. I have ordered the stakes and the twine, and I am still checking the compost.'
const REAL = 'The farm shop has peat-free compost in 50 litre bags; two are set aside for you.'
const held = (min: number) => ({ text: LONG, at: at(min), part: true, interim: true as const })
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', readsNothing: true, ...extra })
const thread = (messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread =>
  ({ id: 'th-bed000000001', title: 'Beds', state: 'working', messages, createdAt: at(0), updatedAt: at(0), by: NODE, ...extra } as OrgThread)
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: TASK, threads })

beforeEach(() => { setReadsNothingRead(() => true); setHoldingAckRead(() => '2026-12-01T00:00:00.000Z') })
afterEach(() => { setReadsNothingRead(() => false); setHoldingAckRead(() => undefined) })

describe("1. a node's write naming only such words, with more beside it", () => {
  const q1 = msg('tm-bed000000001', 1, 'where do the tomatoes go?', { answer: held(2) })
  const q2 = msg('tm-bed000000002', 3, 'and the compost?', { answer: { text: REAL, at: at(4) } })
  const seen = [{ id: q1.id, at: at(2) }]

  it('what it carries besides its Acknowledge', () => {
    expect(patchCarriesMore({ ack_answers: seen, user_words: 'ok', ack_skip_stale: true })).toBe(false)
    expect(patchCarriesMore({ ack_answers: seen, state: 'pending' })).toBe(true)
    expect(patchCarriesMore({ ack_answers: seen, reply: undefined })).toBe(false)
  })

  it('names the such words as skipped (he_has_it) and reads the rest; refused only with nothing else', () => {
    const t = thread([q1, q2])
    const both = { ack_answers: [...seen, { id: q2.id, at: at(4) }] }
    expect(heldNamedOf(t, both, NODE)).toEqual([{ id: q1.id, code: 'he_has_it' }])
    expect(heldNamedOf(t, both, 'human')).toEqual([])
    expect(ackSeenFor(t, both, NODE)).toEqual([{ id: q2.id, at: at(4) }])
    expect(ackSeenFor(t, { ack_answers: seen, state: 'pending' } as never, NODE)).toBeNull()
    expect(() => ackSeenFor(t, { ack_answers: seen }, NODE)).toThrow(ThreadError)
  })

  it('updateThread keeps the state it carries and leaves the words unread', () => {
    const r = updateThread(file(thread([q1])), 'th-bed000000001', { state: 'pending', ack_answers: seen }, NODE, at(10))
    expect(r.thread.state).toBe('pending')
    expect(r.thread.messages[0]!.readAt).toBeUndefined()
    let code = ''
    try { updateThread(file(thread([q1])), 'th-bed000000001', { ack_answers: seen }, NODE, at(10)) } catch (e) { code = (e as ThreadError).code }
    expect(code).toBe('he_has_it')
  })
})

describe('2. the legacy known mark never reads such words', () => {
  // A node's known mark past the words (it writes no read time for them), no read time on any message.
  const q1 = msg('tm-bed000000011', 1, 'where do the tomatoes go?', { answer: held(5) })
  const q2 = msg('tm-bed000000012', 6, 'and the compost?', { answer: { text: REAL, at: at(10) } })
  const marked = thread([q1, q2], { known: { through: q2.id, at: at(30), by: NODE } })

  it('his press on another box, newer than the mark (legacyReadMarks)', () => {
    const q3 = msg('tm-bed000000014', 32, 'and the stakes?', { answer: { text: 'Hazel stakes, two metres.', at: at(35) } })
    const r = ackAnswersOn({ ...marked, messages: [q1, q2, q3] }, [{ id: q3.id, at: at(35) }], at(40))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    // The mark's answer gets its read time first; the holding words stay his to read.
    expect(r.messages.slice(0, 2).map((m) => m.readAt)).toEqual([undefined, at(30)])
    expect(r.messages[2]!.readAt).toBeDefined()
  })

  it('a split of another message (preserveReaction)', () => {
    const q3 = msg('tm-bed000000013', 20, 'separately: when is the frost?')
    const r = splitThreadMessage(file({ ...marked, messages: [q1, { ...q2, answer: undefined }, q3], known: { through: q1.id, at: at(30), by: NODE } }), 'th-bed000000001', q3.id, NODE, at(40))
    expect(r.from.messages.find((m) => m.id === q1.id)!.readAt).toBeUndefined()
  })
})

describe('3. an act on a box stamps the requests of its whole exchange', () => {
  it('a message of his the one grouping folds in (no reply of its own, sent before the reply) is stamped too', () => {
    const A = { text: REAL, at: at(10) }
    const t = thread([
      msg('tm-bed000000021', 1, 'which compost?', { answer: A, req: 1 } as Partial<ThreadMessage>),
      msg('tm-bed000000022', 2, 'peat-free if they have it', { req: 2 } as Partial<ThreadMessage>),
      msg('tm-bed000000023', 3, 'two bags', { answer: A, req: 3 } as Partial<ThreadMessage>),
    ])
    expect(exchangeKeys(new Edit(t), 'tm-bed000000023').sort()).toEqual(['#1', '#2', '#3'])
    // A box with no answer yet is its own message.
    expect(exchangeKeys(new Edit(thread([msg('tm-bed000000024', 1, 'and the stakes?', { req: 4 } as Partial<ThreadMessage>)])), 'tm-bed000000024')).toEqual(['#4'])
  })
})

describe('4. his later "ok, thanks" and such held replies', () => {
  const M = { req: 2, thread: 2 }
  const write = (before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, min: number) => withRequests(before, change(before), { node: TASK, marks: M, at: at(min) }).file
  const get = (f: ThreadsFile) => f.threads[0]!
  const answered = (more: object = {}) => {
    let f = withRequests(file(), file(thread([msg('tm-bed000000031', 1, 'where do the tomatoes go?', { readsNothing: undefined })])), { node: TASK, marks: FIRST_MARKS, at: at(1) }).file
    f = write(f, (x) => file({ ...get(x), messages: get(x).messages.map((m) => ({ ...m, answer: { ...held(5), ...more } })) }), 5)
    return f
  }
  const thanks = (extra: Partial<ThreadMessage> = {}) => (x: ThreadsFile) => file({ ...get(x), messages: [...get(x).messages, msg('tm-bed000000032', 9, 'ok, thanks', { readsNothing: undefined, ...extra })] })

  it.each([['long', LONG], ['short', 'The shed has it now.']])('typed elsewhere in the thread: a reply he is to read, %s, stays unacted', (_, text) => {
    const f = write(answered({ text, handedTo: [] }), thanks(), 9)
    const reply = requestsOf(get(f))[0]!.replies[0]!
    expect(reply.kind).toBe('update')
    expect(reply.acted).toBeUndefined()
  })

  it('typed in their box: his reply on that box, as any words there', () => {
    // The box is read up to the time he saw, as the page sends it (thread-box-follow-up.ts).
    const f = write(answered(), (x) => file(boxFollowUpOn(get(thanks({ re: 'tm-bed000000031' } as Partial<ThreadMessage>)(x)), { id: 'tm-bed000000031', at: at(5) }, at(9), new Set())), 9)
    expect(requestsOf(get(f))[0]!.replies[0]!.acted).toEqual({ at: at(9), how: 'reply' })
  })
})
