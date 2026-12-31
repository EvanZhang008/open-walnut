/**
 * Requests and replies (experiment threads_requests; src/core/org/thread-requests.ts and
 * thread-requests-write.ts), the pure layer: numbers per node that never change, a burst of his lines
 * before any reply is one request, every reply of the node a named card under one request (A1, A2;
 * the next round B1), one reply per turn written in several writes, a decision asked again stored
 * once, his acts (a box reply, a choice, an Acknowledge, a close) on the replies they name, threads
 * written before numbered oldest first with their answers as replies, a thread from another node
 * keeping its numbers, and the ONE status rule. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ackAnswersOn } from '../../../src/core/org/thread-answer-ack.js'
import { boxFollowUpOn } from '../../../src/core/org/thread-box-follow-up.js'
import { slowerBy } from '../../helpers/wall-clock-cures.js'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import { threadStatus } from '../../../src/core/org/thread-status5.js'
import { ACK_REPLIES_MAX, actedOn, parseAckReplies, requestsOf, requestStatus, roundLetter, type ThreadReply } from '../../../src/core/org/thread-requests.js'
import { FIRST_MARKS, withRequests, type NumberMarks, type RequestActs } from '../../../src/core/org/thread-requests-write.js'

const NODE = 'node-garden'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', ...extra })
const thread = (id: string, min: number, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'working', messages, createdAt: at(min), updatedAt: at(min), ...extra,
} as OrgThread)

/** One write: `change` turns the file before into the file after; the layer runs on the pair. */
function write(before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, marks: NumberMarks = FIRST_MARKS, min = 100, acts: RequestActs | null = null) {
  return withRequests(before, change(before), { node: NODE, marks, at: at(min), acts })
}
const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
const names = (rs: ReadonlyArray<{ name: string }>) => rs.map((r) => r.name)
/** The node's answer moves its thread to answered, as the store's write does (a result read on a thread still working is In progress). */
const answeredOn = (t: OrgThread): OrgThread => ({ ...t, state: 'answered' })
const withAnswer = (t: OrgThread, ids: string[], text: string, min: number, extra: Partial<NonNullable<ThreadMessage['answer']>> = {}): OrgThread =>
  ({ ...t, messages: t.messages.map((m) => (ids.includes(m.id) ? { ...m, answer: { text, at: at(min), ...extra } } : m)) })

describe('numbers', () => {
  it('a new thread is T1 and his first message request #1, round A; the marks move on', () => {
    const r = write(file([]), (f) => put(f, thread('th-aaaaaa000001', 1, [msg('tm-a00001', 1, 'How deep do the tulip bulbs go?')])))
    const t = get(r.file, 'th-aaaaaa000001')
    expect(t.tno).toBe(1)
    expect(t.messages[0]!.req).toBe(1)
    expect(t.messages[0]!.round).toBe('A')
    expect(r.marks).toEqual({ req: 2, thread: 2 })
  })

  it('two lines of his before any reply are one request; a line after the reply is the next round', () => {
    let f = write(file([]), (x) => put(x, thread('th-aaaaaa000002', 1, [msg('tm-b00001', 1, 'Which compost for the roses?')]))).file
    f = write(f, (x) => put(x, { ...get(x, 'th-aaaaaa000002'), messages: [...get(x, 'th-aaaaaa000002').messages, msg('tm-b00002', 2, 'And how much per bush?')] }), { req: 2, thread: 2 }).file
    expect(get(f, 'th-aaaaaa000002').messages.map((m) => m.req)).toEqual([1, 1])
    f = write(f, (x) => put(x, withAnswer(get(x, 'th-aaaaaa000002'), ['tm-b00001', 'tm-b00002'], 'Leaf mould, two spades a bush.', 5)), { req: 2, thread: 2 }).file
    const r = write(f, (x) => put(x, { ...get(x, 'th-aaaaaa000002'), messages: [...get(x, 'th-aaaaaa000002').messages, msg('tm-b00003', 9, 'Before or after the frost?')] }), { req: 2, thread: 2 })
    const t = get(r.file, 'th-aaaaaa000002')
    expect(t.messages.map((m) => m.req)).toEqual([1, 1, 2])
    expect(t.messages[2]!.round).toBe('B')
    const reqs = requestsOf(t)
    expect(reqs.map((q) => [q.no, q.round, q.messageIds.length])).toEqual([[1, 'A', 2], [2, 'B', 1]])
    expect(names(reqs[0]!.replies)).toEqual(['A1'])
  })

  it('a number is never given twice: the marks kept win over a file whose highest request was swept', () => {
    const r = write(file([]), (f) => put(f, thread('th-aaaaaa000003', 1, [msg('tm-c00001', 1, 'Prune the apple now?')])), { req: 58, thread: 13 })
    expect(get(r.file, 'th-aaaaaa000003').messages[0]!.req).toBe(58)
    expect(get(r.file, 'th-aaaaaa000003').tno).toBe(13)
    // A lost marks file starts above what the threads hold.
    const again = write(r.file, (f) => put(f, thread('th-aaaaaa000004', 2, [msg('tm-c00002', 2, 'And the pear?')])))
    expect(get(again.file, 'th-aaaaaa000004').messages[0]!.req).toBe(59)
    expect(again.marks).toEqual({ req: 60, thread: 15 })
  })

  it('a thread written before the switch is numbered whole, oldest first, its answers its first replies, read as it was', () => {
    const old1 = thread('th-bbbbbb000001', 10, [
      msg('tm-d00001', 10, 'Is the soil too wet?', { answer: { text: 'Yes, add grit.', at: at(11) }, readAt: at(12) }),
      msg('tm-d00002', 20, 'How much grit?'),
    ])
    const old0 = thread('th-bbbbbb000000', 1, [msg('tm-d00003', 1, 'When to sow peas?', { answer: { text: 'March.', at: at(2) } })])
    const r = withRequests(file([old1, old0]), file([old1, old0]), { node: NODE, marks: FIRST_MARKS, at: at(100) })
    expect(get(r.file, 'th-bbbbbb000000').messages[0]!.req).toBe(1)
    expect(get(r.file, 'th-bbbbbb000000').tno).toBe(1)
    const t1 = get(r.file, 'th-bbbbbb000001')
    expect(t1.messages.map((m) => [m.req, m.round])).toEqual([[2, 'A'], [3, 'B']])
    const reqs = requestsOf(t1)
    // The read answer stays read; his newer question waits.
    expect(reqs.map((q) => q.status)).toEqual(['done', 'working'])
    expect(reqs[0]!.replies[0]).toMatchObject({ name: 'A1', text: 'Yes, add grit.', kind: 'answer', acted: { how: 'legacy' } })
    // The same thread read before numbering gives the same requests.
    expect(requestsOf(old1).map((q) => [q.round, q.status, q.messageIds])).toEqual(reqs.map((q) => [q.round, q.status, q.messageIds]))
  })

  it('a first post (a trigger opened it) is a request of its own, its words the first reply for him', () => {
    const t = thread('th-cccccc000001', 1, [], { opener: { text: 'The frost alarm fired at 03:00.', at: at(1), from: 'trigger', by: 'node-garden' } as OrgThread['opener'] })
    const r = write(file([]), (f) => put(f, t))
    const reqs = requestsOf(get(r.file, 'th-cccccc000001'))
    expect(reqs).toHaveLength(1)
    expect(reqs[0]).toMatchObject({ no: 1, round: 'A', from: 'trigger', status: 'fyi' })
    expect(reqs[0]!.replies[0]).toMatchObject({ name: 'A1', from: 'opener', kind: 'update' })
  })

  it('a thread from another node keeps its numbers, marked as that node\'s, and takes a thread number here', () => {
    const moved = thread('th-dddddd000001', 1, [msg('tm-e00001', 1, 'Fence the beans?', { req: 7, round: 'A' })], { tno: 3, movedFrom: { task: 'node-other', title: 'Other', at: at(2), by: 'human' } })
    const r = withRequests(file([]), file([moved]), { node: NODE, marks: { req: 2, thread: 5 }, at: at(3), move: { from: 'node-other' } })
    const t = get(r.file, 'th-dddddd000001')
    expect(t.messages[0]).toMatchObject({ req: 7, reqNode: 'node-other' })
    expect(t.tno).toBe(5)
    // Its numbers are not this node's: the next request here is still #2.
    expect(r.marks.req).toBe(2)
    expect(requestsOf(t)[0]).toMatchObject({ no: 7, node: 'node-other' })
  })

  it('round letters go on past Z', () => {
    expect([0, 1, 25, 26, 27, 51, 52].map(roundLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA'])
  })
})

describe('replies', () => {
  const asked = () => write(file([]), (f) => put(f, thread('th-eeeeee000001', 1, [msg('tm-f00001', 1, 'Why are the leaves yellow?')]))).file
  const M = { req: 2, thread: 2 }

  it('each turn\'s answer is its own named card under the request; the first is kept', () => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Too much water.', 5)), M, 5).file
    f = write(f, (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Also short of iron: add chelate.', 30)), M, 30).file
    const r = requestsOf(get(f, 'th-eeeeee000001'))[0]!
    expect(r.replies.map((x) => [x.name, x.text])).toEqual([['A1', 'Too much water.'], ['A2', 'Also short of iron: add chelate.']])
    expect(r.status).toBe('fyi')
  })

  it('one turn writing its part and its summary in two writes is one reply', () => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Too much water: let the pots dry out between waterings.', 5, { part: true })), M, 5).file
    f = write(f, (x) => put(x, { ...get(x, 'th-eeeeee000001'), state: 'answered', reply: 'Too much water: let the pots dry out between waterings.', replyAt: at(5) }), M, 6).file
    const r = requestsOf(get(f, 'th-eeeeee000001'))[0]!
    expect(names(r.replies)).toEqual(['A1'])
    expect(r.replies[0]!.kind).toBe('answer')
  })

  it('the same words filed again add nothing', () => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Too much water.', 5)), M, 5).file
    f = write(f, (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Too much water.', 40)), M, 40).file
    expect(names(requestsOf(get(f, 'th-eeeeee000001'))[0]!.replies)).toEqual(['A1'])
  })

  it('"OK, understood" holding words only tell: no card for him, the request stays In progress', () => {
    const f = write(asked(), (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'OK, looking into it.', 5, { part: true, interim: true })), M, 5).file
    const r = requestsOf(get(f, 'th-eeeeee000001'))[0]!
    expect([r.replies[0]!.kind, r.replies[0]!.told]).toEqual(['update', true])
    expect(r.status).toBe('working')
  })

  it('a decision asked again in other words while he has not answered it: the new asking stands, the old one is read behind it', () => {
    const needs = (x: ThreadsFile, ask: string, id: string) => put(x, { ...get(x, 'th-eeeeee000001'), state: 'needs', ask, askId: id, options: [{ label: 'Iron chelate' }, { label: 'Repot' }], needsAt: at(10) } as OrgThread)
    let f = write(asked(), (x) => needs(x, 'Feed or repot?', 'ak-0000000001'), M, 10).file
    f = write(f, (x) => needs(x, 'Feed or repot first?', 'ak-0000000001'), M, 50).file
    const r = requestsOf(get(f, 'th-eeeeee000001'))[0]!
    expect(r.replies.map((x) => [x.name, x.kind, x.ask, x.replaces, !!x.acted])).toEqual([['A1', 'ask', 'Feed or repot?', undefined, true], ['A2', 'ask', 'Feed or repot first?', 'A1', false]])
    expect(r.status).toBe('needs')
    expect(threadStatus(get(f, 'th-eeeeee000001') as never, Date.parse(at(600)))).toBe('decide')
  })

  it('a decision with unread news on the same request: the request is Needs you', () => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, 'th-eeeeee000001'), ['tm-f00001'], 'Too much water.', 5)), M, 5).file
    f = write(f, (x) => put(x, { ...get(x, 'th-eeeeee000001'), state: 'needs', ask: 'Repot now?', askId: 'ak-0000000002', options: [{ label: 'Yes' }, { label: 'Wait' }] } as OrgThread), M, 40).file
    expect(requestsOf(get(f, 'th-eeeeee000001'))[0]!.status).toBe('needs')
  })
})

describe('acts: the one way a reply is read', () => {
  const M = { req: 2, thread: 2 }
  const answered = () => {
    let f = write(file([]), (x) => put(x, thread('th-ffffff000001', 1, [msg('tm-g00001', 1, 'Can I move the peony?')]))).file
    f = write(f, (x) => put(x, answeredOn(withAnswer(get(x, 'th-ffffff000001'), ['tm-g00001'], 'Yes, in autumn.', 5))), M, 5).file
    return f
  }

  it('his Acknowledge of the box reads its replies: the request is Done', () => {
    const f = answered()
    const r = write(f, (x) => put(x, { ...get(x, 'th-ffffff000001'), messages: get(x, 'th-ffffff000001').messages.map((m) => ({ ...m, readAt: at(20) })) }), M, 20, { thread: 'th-ffffff000001', seen: [{ id: 'tm-g00001', at: at(5) }] })
    const q = requestsOf(get(r.file, 'th-ffffff000001'))[0]!
    expect(q.replies[0]!.acted).toEqual({ at: at(20), how: 'ack' })
    expect(q.status).toBe('done')
  })

  it('his Acknowledge by name (the new Threads screen) reads exactly the named reply, with no read mark written', () => {
    let f = answered()
    f = write(f, (x) => put(x, { ...get(x, 'th-ffffff000001'), reply: 'Moved it to the sunny corner.', replyAt: at(9) } as OrgThread), M, 9).file
    expect(names(requestsOf(get(f, 'th-ffffff000001'))[0]!.replies)).toEqual(['A1', 'A2'])
    const r = write(f, (x) => x, M, 20, { thread: 'th-ffffff000001', seen: [], replies: [{ req: 1, name: 'A2' }, { req: 1, name: 'Z9' }] })
    const q = requestsOf(get(r.file, 'th-ffffff000001'))[0]!
    expect(q.replies.map((x) => [x.name, x.acted?.how ?? null])).toEqual([['A1', null], ['A2', 'ack']])
    // The answer A1 is still unread: For your information.
    expect(q.status).toBe('fyi')
  })

  it('an Acknowledge by name never reads a decision', () => {
    let f = write(file([]), (x) => put(x, thread('th-ffffff000003', 1, [msg('tm-k00001', 1, 'Stake the dahlias?')]))).file
    f = write(f, (x) => put(x, { ...get(x, 'th-ffffff000003'), state: 'needs', ask: 'Bamboo or metal stakes?', askId: 'ak-0000000004', options: [{ label: 'Bamboo' }, { label: 'Metal' }] } as OrgThread), M, 5).file
    expect(requestsOf(get(f, 'th-ffffff000003'))[0]!.replies.map((x) => [x.name, x.kind])).toEqual([['A1', 'ask']])
    const r = write(f, (x) => x, M, 20, { thread: 'th-ffffff000003', seen: [], replies: [{ req: 1, name: 'A1' }] })
    expect(requestsOf(get(r.file, 'th-ffffff000003'))[0]!.status).toBe('needs')
  })

  it('ack_replies as sent is checked: numbers, names like A1, at most ACK_REPLIES_MAX', () => {
    expect(parseAckReplies([{ req: 57, name: 'A1' }, { req: 3, node: 'task-x', name: 'AB12' }])).toEqual([{ req: 57, name: 'A1' }, { req: 3, node: 'task-x', name: 'AB12' }])
    for (const bad of [[], [{ req: 0, name: 'A1' }], [{ req: 1, name: 'first' }], [{ req: 1, name: 'A1', node: '' }], 'A1', Array.from({ length: ACK_REPLIES_MAX + 1 }, () => ({ req: 1, name: 'A1' }))]) expect(parseAckReplies(bad)).toBeNull()
  })

  it('a press the write refused (nothing a press changes was written) marks nothing', () => {
    const f = answered()
    const r = write(f, (x) => x, M, 20, { thread: 'th-ffffff000001', seen: [{ id: 'tm-g00001', at: at(5) }] })
    expect(requestsOf(get(r.file, 'th-ffffff000001'))[0]!.status).toBe('fyi')
  })

  it('a reply he typed in the box reads that box and opens the next round', () => {
    const f = answered()
    const r = write(f, (x) => put(x, boxFollowUpOn({ ...get(x, 'th-ffffff000001'), messages: [...get(x, 'th-ffffff000001').messages, msg('tm-g00002', 30, 'Which side of the bed?', { re: 'tm-g00001' } as Partial<ThreadMessage>)] }, { id: 'tm-g00001', at: at(5) }, at(30), new Set())), M, 30)
    const reqs = requestsOf(get(r.file, 'th-ffffff000001'))
    expect(reqs.map((q) => [q.round, q.status])).toEqual([['A', 'done'], ['B', 'working']])
    expect(reqs[0]!.replies[0]!.acted?.how).toBe('reply')
  })

  // An update beside an acknowledged answer must not say Acknowledged unless that update itself was pressed.
  describe('an Acknowledge of one box leaves every other box he has not read unread', () => {
    const T = 'th-ffffff000009', Q = 'tm-g00091'
    const ANSWER = 'By the wall, where the frost comes last.', UPDATE = 'The bed by the wall is dug, and holds twelve bulbs.'
    const acts = (f: ThreadsFile) => Object.fromEntries(requestsOf(get(f, T)).flatMap((q) => q.replies.map((r) => [r.text, actedOn(r)?.how ?? null])))
    /** An answer under his question, then an update of the node's (its summary) that no message asked for. */
    const card = () => {
      let f = write(file([]), (x) => put(x, thread(T, 1, [msg(Q, 1, 'Where do the tulips go?')]))).file
      f = write(f, (x) => put(x, answeredOn(withAnswer(get(x, T), [Q], ANSWER, 5))), M, 5).file
      return write(f, (x) => put(x, { ...get(x, T), reply: UPDATE, replyAt: at(6) }), M, 6).file
    }
    /** His Acknowledge of box `re`, as his card drew it at `seenAt`. Words he types there read their whole Request (request-replied.test.ts). */
    const press = (f: ThreadsFile, re: string, seenAt: number) => {
      const seen = [{ id: re, at: at(seenAt) }]
      return write(f, (x) => { const t = get(x, T), read = ackAnswersOn(t, seen, at(30), new Set()); return read.ok ? put(x, { ...t, messages: read.messages, ...(read.entriesRead ? { entriesRead: read.entriesRead } : {}) }) : x }, M, 30, { thread: T, seen }).file
    }

    it('from the answer: the update beside it is his to read', () => {
      expect(acts(press(card(), Q, 5))).toEqual({ [ANSWER]: 'ack', [UPDATE]: null })
    })
    it('from the update: the answer beside it is his to read', () => {
      expect(acts(press(card(), 'description', 6))).toEqual({ [ANSWER]: null, [UPDATE]: 'ack' })
    })
    it('his Acknowledge of one is the same: the update from before the answer is his to read', () => {
      let f = write(file([]), (x) => put(x, thread(T, 1, [msg(Q, 1, 'Where do the tulips go?')]))).file
      f = write(f, (x) => put(x, { ...get(x, T), reply: UPDATE, replyAt: at(3) }), M, 3).file
      f = write(f, (x) => put(x, answeredOn(withAnswer(get(x, T), [Q], ANSWER, 5))), M, 5).file
      const seen = [{ id: Q, at: at(5) }]
      const r = write(f, (x) => { const read = ackAnswersOn(get(x, T), seen, at(20), new Set()); if (!read.ok) throw new Error('refused'); return put(x, { ...get(x, T), messages: read.messages }) }, M, 20, { thread: T, seen })
      expect(acts(r.file)).toEqual({ [ANSWER]: 'ack', [UPDATE]: null })
    })
    it('the update repeats the answer in its first words: the one he pressed is read, the other is not', () => {
      const longer = `${ANSWER} ${UPDATE}`
      const f = write(card(), (x) => put(x, { ...get(x, T), reply: longer, replyAt: at(8) }), M, 8).file
      expect(acts(press(f, Q, 5))).toMatchObject({ [ANSWER]: 'ack', [longer]: null })
    })
    it('the answer changed after he saw it: the new words are his to read', () => {
      const f = write(card(), (x) => put(x, withAnswer(get(x, T), [Q], 'By the pond, not the wall.', 9)), M, 9).file
      expect(acts(press(f, Q, 5))).toMatchObject({ 'By the pond, not the wall.': null })
    })
    it('an answer another card holds too has its own Acknowledge here: a press on another box leaves it, its own reads it', () => {
      const S = 'tm-g00093'
      let f = write(file([]), (x) => put(x, thread(T, 1, [msg(S, 1, 'And the crocus?'), msg(Q, 2, 'Where do the tulips go?')]))).file
      f = write(f, (x) => put(put(x, withAnswer(withAnswer(answeredOn(get(x, T)), [S], 'Both in the bed.', 5), [Q], ANSWER, 6)), withAnswer(answeredOn(thread('th-ffffff000010', 3, [msg('tm-g00094', 3, 'The crocus bed?')])), ['tm-g00094'], 'Both in the bed.', 5)), M, 6).file
      expect(acts(press(f, Q, 6))).toEqual({ 'Both in the bed.': null, [ANSWER]: 'ack' })
      expect(acts(press(f, S, 5))).toEqual({ 'Both in the bed.': 'ack', [ANSWER]: null })
    })
    it('two questions of one request answered in one turn, at one time: each reads its own answer, and one said first as the update too', () => {
      const P = 'tm-g00095', POND = 'The pond net goes on in October.'
      const two = () => write(file([]), (x) => put(x, thread(T, 1, [msg(Q, 1, 'Where do the tulips go?'), msg(P, 2, 'And the pond net?')]))).file
      const f = write(two(), (x) => put(x, withAnswer(withAnswer(answeredOn(get(x, T)), [Q], ANSWER, 5), [P], POND, 5)), M, 5).file
      expect(acts(press(f, Q, 5))).toEqual({ [ANSWER]: 'ack', [POND]: null })
      expect(acts(press(f, P, 5))).toEqual({ [ANSWER]: null, [POND]: 'ack' })
      let g = write(two(), (x) => put(x, withAnswer(answeredOn(get(x, T)), [Q], ANSWER, 5)), M, 5).file
      g = write(g, (x) => put(x, { ...get(x, T), reply: POND, replyAt: at(6) }), M, 6).file
      g = write(g, (x) => put(x, withAnswer(get(x, T), [P], POND, 6)), M, 7).file
      expect(acts(press(g, Q, 5))).toEqual({ [ANSWER]: 'ack', [POND]: null })
    })
    it('two answers in the same short words, at two times: the one he pressed is read, the other is not', () => {
      const P = 'tm-g00096'
      let f = write(file([]), (x) => put(x, thread(T, 1, [msg(Q, 1, 'Is the bed dug?'), msg(P, 2, 'Is the net up?')]))).file
      f = write(f, (x) => put(x, withAnswer(answeredOn(get(x, T)), [Q], 'Done.', 4)), M, 4).file
      f = write(f, (x) => put(x, withAnswer(get(x, T), [P], 'Done.', 9)), M, 9).file
      const read = (g: ThreadsFile) => requestsOf(get(g, T)).flatMap((q) => q.replies.map((r) => [r.at, r.acted?.how ?? null]))
      expect(read(press(f, Q, 4))).toEqual(read(f).map(([when]) => [when, when === at(4) ? 'ack' : null]))
      expect(read(f).length).toBeGreaterThan(0)
    })
    it('the answer that is the summary now reads the note it carries: no key of its own is left to read it by', () => {
      const f = write(card(), (x) => put(x, { ...withAnswer(get(x, T), [Q], 'By the pond, not the wall.', 9), reply: 'By the pond, not the wall.', replyAt: at(9), replyEarlier: UPDATE } as OrgThread), M, 9).file
      expect(acts(press(f, Q, 9))).toMatchObject({ [UPDATE]: 'ack', 'By the pond, not the wall.': 'ack' })
    })
    it('an update a newer one took the place of is no part of the answer, and the update\'s own Acknowledge reads both', () => {
      let f = write(card(), (x) => put(x, { ...get(x, T), reply: 'The soil is good.', replyAt: at(8) }), M, 8).file
      expect(acts(press(f, Q, 5))).toEqual({ [ANSWER]: 'ack', [UPDATE]: null, 'The soil is good.': null })
      f = press(f, 'description', 8)
      expect(acts(f)).toEqual({ [ANSWER]: null, [UPDATE]: 'ack', 'The soil is good.': 'ack' })
    })
    // A press marks only the words that were there to be seen; an update that arrives while he types stays unread (2026-12-24).
    it('the update changed before he pressed: the new words are his to read', () => {
      const f = write(card(), (x) => put(x, { ...get(x, T), reply: 'The soil is good.', replyAt: at(8) }), M, 8).file
      expect(acts(press(f, 'description', 6))).toEqual({ [ANSWER]: null, [UPDATE]: null, 'The soil is good.': null })
    })
    it('a reply that names the update with no time it was seen at (a decision drawn apart) reads nothing', () => {
      const f = write(card(), (x) => {
        const t = get(x, T), next = { ...t, messages: [...t.messages, msg('tm-g00092', 30, 'Which wall?', { re: 'description', inBox: true, notLive: true, readsNothing: true } as Partial<ThreadMessage>)] }
        return put(x, boxFollowUpOn(next, null, at(30), new Set()))
      }, M, 30).file
      expect(acts(f)).toEqual({ [ANSWER]: null, [UPDATE]: null })
    })
    it('an ok typed in one box reads as any words typed there', () => {
      const typed = (text: string) => (f: ThreadsFile, re: string, seenAt: number) => write(f, (x) => {
        const t = get(x, T), next = { ...t, messages: [...t.messages, msg('tm-g00092', 30, text, { re, inBox: true, notLive: true, readsNothing: true } as Partial<ThreadMessage>)] }
        return put(x, boxFollowUpOn(next, { id: re, at: at(seenAt) }, at(30), new Set()))
      }, M, 30).file
      const ok = typed('ok, thanks')
      expect(acts(ok(card(), Q, 5))).toEqual(acts(typed('Which wall?')(card(), Q, 5)))
      const f = write(card(), (x) => put(x, withAnswer(get(x, T), [Q], 'By the pond, not the wall.', 9)), M, 9).file
      expect(acts(ok(f, Q, 5))).toEqual(acts(typed('Which wall?')(f, Q, 5)))
    })
    it('an update the newest words carry as their earlier note is his to read too', () => {
      const f = write(card(), (x) => put(x, { ...get(x, T), reply: 'Looking at the soil now.', replyAt: at(8), replyEarlier: UPDATE } as OrgThread), M, 8).file
      expect(acts(press(f, Q, 5))).toMatchObject({ [ANSWER]: 'ack', [UPDATE]: null })
    })
  })

  it('his choice reads the decision; the request goes In progress until the node answers', () => {
    let f = write(file([]), (x) => put(x, thread('th-ffffff000002', 1, [msg('tm-h00001', 1, 'Net the cabbages?')]))).file
    f = write(f, (x) => put(x, { ...get(x, 'th-ffffff000002'), state: 'needs', ask: 'Fine net or fleece?', askId: 'ak-0000000003', options: [{ label: 'Fine net' }, { label: 'Fleece' }] } as OrgThread), M, 5).file
    f = write(f, (x) => put(x, { ...get(x, 'th-ffffff000002'), state: 'working', messages: [...get(x, 'th-ffffff000002').messages, msg('tm-h00002', 8, 'Fine net', { answers: { ask_id: 'ak-0000000003' } })] }), M, 8).file
    const reqs = requestsOf(get(f, 'th-ffffff000002'))
    expect(reqs[0]!.replies[0]!.acted?.how).toBe('choice')
    expect(reqs[0]!.status).toBe('working')
  })

  it('a close by him is Done for every request on the thread', () => {
    const f = answered()
    const r = write(f, (x) => put(x, { ...get(x, 'th-ffffff000001'), closed: { how: 'acked', at: at(40), by: 'human' } } as OrgThread), M, 40, { thread: 'th-ffffff000001', seen: 'all' })
    const q = requestsOf(get(r.file, 'th-ffffff000001'))[0]!
    expect(q.status).toBe('done')
    expect(q.replies[0]!.acted?.how).toBe('close')
  })
})

describe('his reaction and a shared reply', () => {
  const M = { req: 2, thread: 2 }
  const answered = () => {
    let f = write(file([]), (x) => put(x, thread('th-gggggg000001', 1, [msg('tm-i00001', 1, 'Is it time to plant garlic?')]))).file
    return write(f, (x) => put(x, answeredOn(withAnswer(get(x, 'th-gggggg000001'), ['tm-i00001'], 'Yes, plant before the ground freezes.', 5))), M, 5).file
  }

  // His act is the mark an older release stored on such a message (act: true); his words alone are a message as any other.
  it.each([['on its card', { via: 'follow-up' }, { at: at(9), how: 'reaction' }, 'done'], ['in the chat, where the agent names what he answered', {}, undefined, 'fyi']] as const)('"ok, thanks" marked as his act %s opens no round, and reads the reply it reacts to only on the card', (_where, extra, acted, status) => {
    const r = write(answered(), (x) => put(x, { ...get(x, 'th-gggggg000001'), messages: [...get(x, 'th-gggggg000001').messages, msg('tm-i00002', 9, 'ok, thanks', { ...extra, act: true } as Partial<ThreadMessage>)] }), M, 9)
    const t = get(r.file, 'th-gggggg000001')
    expect(t.messages[1]!.req).toBeUndefined()
    expect(t.messages[1]!.reactsTo).toEqual({ req: 1 })
    const reqs = requestsOf(t)
    expect(reqs).toHaveLength(1)
    expect(reqs[0]!.replies[0]!.acted).toEqual(acted)
    expect(reqs[0]!.status).toBe(status)
    expect(r.marks.req).toBe(2)
  })

  it('"ok, thanks" with no mark, "ok" with a picture, or before any reply, is a request', () => {
    const f = write(file([]), (x) => put(x, thread('th-gggggg000002', 1, [msg('tm-i00003', 1, 'ok')]))).file
    expect(get(f, 'th-gggggg000002').messages[0]!.req).toBe(1)
    const thanks = write(answered(), (x) => put(x, { ...get(x, 'th-gggggg000001'), messages: [...get(x, 'th-gggggg000001').messages, msg('tm-i00002', 9, 'ok, thanks')] }), M, 9).file
    expect(get(thanks, 'th-gggggg000001').messages[1]!.req).toBe(2)
    const g = write(answered(), (x) => put(x, { ...get(x, 'th-gggggg000001'), messages: [...get(x, 'th-gggggg000001').messages, msg('tm-i00004', 9, 'ok', { images: ['/pics/bed.png'] })] }), M, 9).file
    expect(get(g, 'th-gggggg000001').messages[1]!.req).toBe(2)
  })

  it('one answer filed on two requests is one reply, under the newest, read by both', () => {
    let f = write(answered(), (x) => put(x, { ...get(x, 'th-gggggg000001'), messages: [...get(x, 'th-gggggg000001').messages, msg('tm-i00005', 20, 'How deep, and how far apart?')] }), M, 20).file
    f = write(f, (x) => put(x, withAnswer(get(x, 'th-gggggg000001'), ['tm-i00001', 'tm-i00005'], 'Five cm deep, fifteen apart, before the frost.', 25)), { req: 3, thread: 2 }, 25).file
    const reqs = requestsOf(get(f, 'th-gggggg000001'))
    expect(reqs.map((q) => [q.no, q.replies.map((x) => x.name)])).toEqual([[1, ['A1']], [2, ['B1']]])
    expect(reqs[1]!.replies[0]!.for).toEqual([1])
    expect(reqs[0]!.shared).toEqual([{ no: 2, name: 'B1' }])
    expect(reqs.map((q) => q.status)).toEqual(['fyi', 'fyi'])
    // His Acknowledge of the older box reads the shared reply too.
    const g = write(f, (x) => put(x, { ...get(x, 'th-gggggg000001'), messages: get(x, 'th-gggggg000001').messages.map((m) => ({ ...m, readAt: at(30) })) }), { req: 3, thread: 2 }, 30, { thread: 'th-gggggg000001', seen: [{ id: 'tm-i00001', at: at(25) }] }).file
    expect(requestsOf(get(g, 'th-gggggg000001')).map((q) => q.status)).toEqual(['done', 'done'])
  })
})

describe('review round 1: the cases a diff got wrong', () => {
  const M = { req: 2, thread: 2 }
  const T = 'th-hhhhhh000001'
  const asked = () => write(file([]), (x) => put(x, thread(T, 1, [msg('tm-j00001', 1, 'Should I lift the tulips?')]))).file
  const needs = (x: ThreadsFile, id: string, extra: Partial<OrgThread> = {}) => put(x, { ...get(x, T), state: 'needs', ask: 'Lift now or wait?', askId: id, options: [{ label: 'Now' }, { label: 'Wait' }], reply: 'Lift now or wait a week?', ...extra } as OrgThread)
  const chose = (x: ThreadsFile, id: string, min: number) => put(x, { ...get(x, T), state: 'working', messages: [...get(x, T).messages, msg(`tm-j0${min}`, min, 'Now', { answers: { ask_id: id } })] })

  it('a new decision in the same words after he answered the last one is a new reply, and waits on him (finding 1)', () => {
    let f = write(asked(), (x) => needs(x, 'ak-0000000011'), M, 5).file
    f = write(f, (x) => chose(x, 'ak-0000000011', 8), M, 8).file
    f = write(f, (x) => needs(x, 'ak-0000000012'), M, 20).file
    const q = requestsOf(get(f, T))[0]!
    expect(q.replies.map((r) => [r.name, r.kind, r.askId, r.acted?.how])).toEqual([['A1', 'ask', 'ak-0000000011', 'choice'], ['A2', 'ask', 'ak-0000000012', undefined]])
    expect(q.status).toBe('needs')
  })

  it.each([
    ['his Acknowledge', (f: ThreadsFile) => write(f, (x) => put(x, { ...get(x, T), messages: get(x, T).messages.map((m) => ({ ...m, readAt: at(30) })) }), M, 30, { thread: T, seen: [{ id: 'tm-j00001', at: at(25) }] })],
    ['his "ok, thanks" on the card, marked as his act', (f: ThreadsFile) => write(f, (x) => put(x, { ...get(x, T), messages: [...get(x, T).messages, msg('tm-j00030', 30, 'ok thanks', { via: 'follow-up', act: true } as Partial<ThreadMessage>)] }), M, 30)],
  ])('%s reads the news but never a decision still waiting (finding 2)', (_, press) => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, T), ['tm-j00001'], 'They are still green: give them time.', 5, { sid: 's-1' } as never)), M, 5).file
    f = write(f, (x) => needs(x, 'ak-0000000013'), M, 25).file
    const q = requestsOf(get(press(f).file, T))[0]!
    expect(q.replies.map((r) => [r.kind, r.acted?.how])).toEqual([['answer', expect.any(String)], ['ask', undefined]])
    expect(q.status).toBe('needs')
  })

  it('an answer written while the switch was off (or by an older release) is filed at the next write (finding 3)', () => {
    const f = asked()
    // Written without the layer: the answer is there, no reply for it.
    const off = put(f, withAnswer(get(f, T), ['tm-j00001'], 'Yes, once the leaves yellow.', 9))
    const r = write(off, (x) => put(x, { ...get(x, T), title: 'Tulips' }), M, 40)
    const q = requestsOf(get(r.file, T))[0]!
    expect(q.replies.map((x) => [x.name, x.text])).toEqual([['A1', 'Yes, once the leaves yellow.']])
    expect(q.status).toBe('fyi')
  })

  it('a thread moved back over its own pointer keeps the other node\'s numbers as that node\'s, and a move acts on nothing (finding 4)', () => {
    const pointer = { ...thread(T, 1, []), closed: { how: 'dropped', at: at(2), by: 'human' }, movedTo: { task: 'node-other', title: 'Other', at: at(2), by: 'human' }, tno: 3 } as OrgThread
    const back = thread(T, 1, [msg('tm-j00050', 1, 'Fence the beans?', { req: 7, round: 'A', re: 'tm-j00049' } as Partial<ThreadMessage>)], { tno: 4, movedFrom: { task: 'node-other', title: 'Other', at: at(9), by: 'human' } })
    const r = withRequests(file([pointer]), file([back]), { node: NODE, marks: { req: 50, thread: 50 }, at: at(10), move: { from: 'node-other' } })
    const t = get(r.file, T)
    expect(t.messages[0]).toMatchObject({ req: 7, reqNode: 'node-other' })
    // Its own number here comes back with it (round 2, N4).
    expect(t.tno).toBe(3)
    expect(r.marks).toEqual({ req: 50, thread: 50 })
  })

  it('a merge (a move write) files nothing for words a message says, and one message for a summary none says, its earlier note left out (finding 5)', () => {
    let f = asked()
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-j00001'], 'Lift them when the foliage has died back fully.', 5)), M, 5).file
    const LIFT = 'Lift them when the foliage has died back fully.', FEED = 'Feed the dahlias weekly.', LABEL = '\n\n**Earlier on this card:** '
    const moved = (reply: string) => requestsOf(get(withRequests(f, put(f, { ...get(f, T), reply }), { node: NODE, marks: M, at: at(50), move: {} }).file, T))[0]!.replies.map((x) => x.text)
    expect(moved(`${LIFT}${LABEL}${FEED}`)).toEqual([LIFT])
    expect(moved(`${FEED}${LABEL}${LIFT}`)).toEqual([LIFT, FEED])
  })

  it('a malformed field is taken off, never thrown on (finding 7)', () => {
    const bad = thread(T, 1, [msg('tm-j00060', 1, 'Water the ferns?', { req: 'x' as never, replies: [null, { name: 'A1' }] as never })], { tno: -3 })
    expect(() => withRequests(file([bad]), file([bad]), { node: NODE, marks: FIRST_MARKS, at: at(2) })).not.toThrow()
    const t = get(withRequests(file([bad]), file([bad]), { node: NODE, marks: FIRST_MARKS, at: at(2) }).file, T)
    expect(t.messages[0]!.req).toBe(1)
    expect(t.tno).toBe(1)
  })

  it('numbering a long old thread stays linear (finding 8)', async () => {
    // A thread of question, answer, "ok, thanks": 100 times the messages is about 100 times the work, never 10,000.
    const oldThread = (n: number) => {
      const messages: ThreadMessage[] = []
      // Each thanks carries the act mark an older release stored, so it opens no Request.
      for (let i = 0; i < n; i++) messages.push(msg(`tm-${(0x100000 + i).toString(16)}`, i, i % 2 ? 'ok, thanks' : `Row ${i}: water it?`, i % 2 ? { act: true } as Partial<ThreadMessage> : { answer: { text: `Row ${i}: yes, a little.`, at: at(i + 0.5) } }))
      return thread('th-hhhhhh000002', 0, messages)
    }
    const small = oldThread(40)
    const big = oldThread(4000)
    const number = (t: OrgThread) => withRequests(file([t]), file([t]), { node: NODE, marks: FIRST_MARKS, at: at(5000) })
    expect(requestsOf(get(number(big).file, 'th-hhhhhh000002'))).toHaveLength(2000)
    expect(await slowerBy(() => number(small), () => number(big))).toBeLessThan(1_000)
  })

  it('words of two turns with no session named are two replies; an ask never absorbs a result (finding 9)', () => {
    let f = write(asked(), (x) => put(x, withAnswer(get(x, T), ['tm-j00001'], 'Leave them two more weeks.', 5)), M, 5).file
    f = write(f, (x) => needs(x, 'ak-0000000014', { reply: 'Or lift the early ones now?' }), M, 6).file
    const q = requestsOf(get(f, T))[0]!
    expect(q.replies.map((x) => x.kind)).toEqual(['answer', 'ask'])
  })
})

describe('review round 2: identity by a mark, moves by any door', () => {
  const M = { req: 2, thread: 2 }
  const T = 'th-kkkkkk000001'
  const T2 = 'th-kkkkkk000002'
  const ack = (f: ThreadsFile, id: string, min: number, upTo: number) => write(f, (x) => put(x, { ...get(x, T), messages: get(x, T).messages.map((m) => ({ ...m, readAt: at(min) })) }), M, min, { thread: T, seen: [{ id, at: at(upTo) }] }).file

  it('a longer summary over a reply he acted on is a new reply, never swallowed (N2)', () => {
    const first = 'Pruned the pear in late winter, only the crossing branches were taken.'
    let f = write(file([]), (x) => put(x, thread(T, 1, [msg('tm-k00001', 1, 'How did the pruning go?')]))).file
    f = write(f, (x) => put(x, answeredOn(withAnswer(get(x, T), ['tm-k00001'], first, 5))), M, 5).file
    f = ack(f, 'tm-k00001', 10, 6)
    expect(requestsOf(get(f, T))[0]!.status).toBe('done')
    f = write(f, (x) => put(x, { ...get(x, T), state: 'answered', reply: `${first} The apple has canker; I removed two limbs and burned them.`, replyAt: at(30) } as OrgThread), M, 30).file
    const q = requestsOf(get(f, T))[0]!
    expect(q.replies.map((r) => [r.name, !!r.acted])).toEqual([['A1', true], ['A2', false]])
    expect(q.status).toBe('fyi')
  })

  it('a split that takes a request\'s head away never files the answer left behind again (N3)', () => {
    let f = write(file([]), (x) => put(x, thread(T, 1, [msg('tm-k00011', 1, 'Mulch the roses?'), msg('tm-k00012', 2, 'With bark or straw?')]))).file
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-k00012'], 'Bark: it lasts the winter.', 5)), M, 5).file
    f = ack(f, 'tm-k00012', 10, 6)
    // The split (a move write) takes the head into a thread of its own.
    const cur = get(f, T)
    f = withRequests(f, put(put(f, { ...cur, messages: cur.messages.slice(1) }), thread(T2, 20, cur.messages.slice(0, 1))), { node: NODE, marks: M, at: at(20), move: {} }).file
    // The next unrelated write.
    f = write(f, (x) => put(x, { ...get(x, T), title: 'Roses' }), M, 30).file
    expect(requestsOf(get(f, T)).flatMap((q) => q.replies).filter((r) => !r.acted)).toEqual([])
  })

  it('an answer reply taken off is never filed again (N6), nor flips a summary back (N7)', () => {
    let f = write(file([]), (x) => put(x, thread(T, 1, [msg('tm-k00021', 1, 'Is the hedge done?')]))).file
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-k00021'], 'Done, the clippings are bagged.', 5)), M, 5).file
    expect(get(f, T).messages[0]).toMatchObject({ answerFiled: expect.stringMatching(new RegExp(`^${at(5)}#`)) })
    // The reply is gone (an older build kept forty).
    const cut = put(f, { ...get(f, T), messages: get(f, T).messages.map((m) => ({ ...m, replies: [] })) })
    const r = write(cut, (x) => put(x, { ...get(x, T), title: 'Hedge' }), M, 40)
    expect(requestsOf(get(r.file, T))[0]!.replies).toEqual([])
    // A correction (a new answer time) is filed.
    const fixed = write(r.file, (x) => put(x, withAnswer(get(x, T), ['tm-k00021'], 'Done, and the clippings went to the tip.', 50)), M, 50)
    expect(requestsOf(get(fixed.file, T))[0]!.replies.map((x) => x.text)).toEqual(['Done, and the clippings went to the tip.'])
  })

  it('a corrected answer names the reply it replaces; a second answer of another slot replaces nothing (round 3)', () => {
    let f = write(file([]), (x) => put(x, thread(T, 1, [msg('tm-k00041', 1, 'How tall is the hedge?'), msg('tm-k00042', 2, 'And how wide?')]))).file
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-k00041'], 'About two metres.', 5)), M, 5).file
    // The node rewrites the same slot: a correction.
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-k00041'], 'About two and a half metres, I measured again.', 8)), M, 8).file
    const reqs = requestsOf(get(f, T))
    const first = reqs.find((q) => q.messageIds.includes('tm-k00041'))!
    expect(first.replies.map((r) => [r.name, r.replaces ?? null])).toEqual([['A1', null], ['A2', 'A1']])
    // Another message's answer in the same request is a second valid answer: it replaces nothing.
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-k00042'], 'One metre wide.', 9)), M, 9).file
    const all = requestsOf(get(f, T)).flatMap((q) => q.replies)
    expect(all.find((r) => r.text === 'One metre wide.')!.replaces).toBeUndefined()
  })

  it('back over its closed copy, by a door that does not say move: its own thread number, its own requests home, the other node\'s kept as that node\'s, no act (N4, N5, N8)', () => {
    const mine = msg('tm-k00031', 1, 'Stake the dahlias?', { req: 7, round: 'A' } as Partial<ThreadMessage>)
    const copy = { ...thread(T, 1, [mine]), tno: 3, closed: { how: 'dropped', at: at(2), by: 'human' }, movedTo: { task: 'node-other', title: 'Other', at: at(2), by: 'human' } } as OrgThread
    const theirs = msg('tm-k00032', 8, 'And the tall ones too?', { req: 4, round: 'B', re: 'tm-k00031' } as Partial<ThreadMessage>)
    const back = thread(T, 1, [{ ...mine, reqNode: NODE } as ThreadMessage, theirs], { tno: 7, movedFrom: { task: 'node-other', title: 'Other', at: at(9), by: 'human' } })
    const r = withRequests(file([copy]), file([back]), { node: NODE, marks: { req: 50, thread: 50 }, at: at(10) })
    const t = get(r.file, T)
    expect(t.tno).toBe(3)
    expect(t.messages.map((m) => [m.req, (m as { reqNode?: string }).reqNode])).toEqual([[7, undefined], [4, 'node-other']])
    expect(requestsOf(t).flatMap((q) => q.replies)).toEqual([])
    expect(r.marks).toEqual({ req: 50, thread: 50 })
  })

  it('a merge inside any write files no reply from the summary it composed (N5)', () => {
    let f = write(file([]), (x) => put(put(x, thread(T, 1, [msg('tm-k00041', 1, 'Prune the roses?')])), thread(T2, 2, [msg('tm-k00042', 2, 'Feed the dahlias?')]))).file
    f = write(f, (x) => put(put(x, { ...withAnswer(get(x, T), ['tm-k00041'], 'Prune them in March.', 5), state: 'answered', reply: 'Prune them in March.', replyAt: at(5) } as OrgThread), { ...withAnswer(get(x, T2), ['tm-k00042'], 'Feed them weekly.', 6), state: 'answered', reply: 'Feed them weekly.', replyAt: at(6) } as OrgThread), { req: 3, thread: 3 }, 6).file
    // A write of another kind that merges T2 into T, composing T's summary from both.
    const merged = (x: ThreadsFile) => ({ ...x, threads: [{ ...get(x, T), reply: 'Feed them weekly.\n\n**Earlier on this card:** Prune them in March.', replyAt: at(20), messages: [...get(x, T).messages, ...get(x, T2).messages] } as OrgThread] })
    const r = write(f, merged, { req: 3, thread: 3 }, 20)
    expect(requestsOf(get(r.file, T)).map((q) => [q.no, q.replies.map((x) => x.text)])).toEqual([[1, ['Prune them in March.']], [2, ['Feed them weekly.']]])
  })
})

describe('review round 3: the last fixes', () => {
  const M = { req: 2, thread: 2 }
  const T = 'th-mmmmmm000001'
  const T2 = 'th-mmmmmm000002'
  const start = () => write(file([]), (x) => put(x, thread(T, 1, [msg('tm-m00001', 1, 'How are the tomato beds?')]))).file

  it('holding words replaced by their result at the same time stay, as the told reply before it (R3-1)', () => {
    let f = write(start(), (x) => put(x, withAnswer(get(x, T), ['tm-m00001'], 'On it.', 3, { interim: true } as never)), M, 3).file
    expect(requestsOf(get(f, T))[0]!.replies.map((r) => [r.name, r.told])).toEqual([['A1', true]])
    f = write(f, (x) => put(x, withAnswer(get(x, T), ['tm-m00001'], 'The tomato beds are fine; two plants have blight and I pulled them.', 3)), M, 4).file
    const q = requestsOf(get(f, T))[0]!
    expect(q.replies.map((r) => [r.name, r.told ? 'told' : r.kind, r.text])).toEqual([['A1', 'told', 'On it.'], ['A2', 'answer', 'The tomato beds are fine; two plants have blight and I pulled them.']])
    expect(q.status).toBe('fyi')
  })

  it('new words written in the same write as a merge are a reply; only the carried note is not (R3-2)', () => {
    let f = write(file([]), (x) => put(put(x, thread(T, 1, [msg('tm-m00011', 1, 'Where does the mint go?')])), thread(T2, 2, [msg('tm-m00012', 2, 'And the sage?')]))).file
    const merged = (x: ThreadsFile) => ({ ...x, threads: [{ ...get(x, T), state: 'answered', reply: 'Mint goes in a pot by the door; the sage in the dry bed.', replyAt: at(20), messages: [...get(x, T).messages, ...get(x, T2).messages] } as OrgThread] })
    const r = write(f, merged, { req: 3, thread: 3 }, 20)
    expect(requestsOf(get(r.file, T)).flatMap((q) => q.replies.map((x) => x.text))).toEqual(['Mint goes in a pot by the door; the sage in the dry bed.'])
  })

  it('a closed copy a move left here never reads as moved in, on any write (R3-3)', () => {
    const op = { id: 'op-1', at: at(1), text: 'The shed roof leaks.', from: 'node', req: 7, round: 'A' }
    const copy = { ...thread(T, 1, []), opener: op, tno: 3, movedFrom: { task: 'node-other', title: 'Other', at: at(1), by: 'human' }, closed: { how: 'dropped', at: at(2), by: 'human' }, movedTo: { task: 'node-z', title: 'Z', at: at(2), by: 'human' } } as unknown as OrgThread
    const f = file([copy])
    const plain = withRequests(f, f, { node: NODE, marks: { req: 50, thread: 50 }, at: at(10) })
    expect((get(plain.file, T).opener as { reqNode?: string }).reqNode).toBeUndefined()
    const beside = withRequests(f, put(f, thread(T2, 9, [msg('tm-m00021', 9, 'Fix it?', { req: 4 } as Partial<ThreadMessage>)])), { node: NODE, marks: { req: 50, thread: 50 }, at: at(10), move: { from: 'node-z' } })
    expect((get(beside.file, T).opener as { reqNode?: string }).reqNode).toBeUndefined()
    expect(get(beside.file, T2).messages[0]).toMatchObject({ req: 4, reqNode: 'node-z' })
  })

  it('an answer on a request with no head here is not marked filed (R3-4)', () => {
    const alone = thread(T, 1, [msg('tm-m00031', 5, 'ok thanks', { reactsTo: { req: 3 }, answer: { text: 'Glad it helped.', at: at(6) } } as Partial<ThreadMessage>)], { tno: 1 })
    const r = withRequests(file([alone]), file([alone]), { node: NODE, marks: { req: 9, thread: 9 }, at: at(10) })
    expect((get(r.file, T).messages[0] as { answerFiled?: string }).answerFiled).toBeUndefined()
  })

  it('a forty-first reply drops none, the result included: it stays Done (R3-6)', () => {
    let f = write(start(), (x) => put(x, withAnswer(get(x, T), ['tm-m00001'], 'All beds weeded.', 3)), M, 3).file
    const acted = { at: at(4), how: 'ack' as const }
    const fill = Array.from({ length: 39 }, (_, i): ThreadReply => ({ name: `A${i + 2}`, at: at(5 + i), filedAt: at(5 + i), kind: 'update', text: `Status ${i}: still checking row ${i}.`, from: 'summary', acted }))
    f = put(f, { ...get(f, T), messages: get(f, T).messages.map((m) => ({ ...m, replies: [{ ...(m as { replies: ThreadReply[] }).replies[0]!, acted }, ...fill] })) })
    // Its replies read Done by the one rule (the thread here still says working, so the screen draws it In progress).
    expect(requestStatus(requestsOf(get(f, T))[0]!.replies, { state: 'answered' })).toBe('done')
    f = write(f, (x) => put(x, { ...get(x, T), reply: 'Row 40 checked too.', replyAt: at(60) } as OrgThread), M, 60).file
    const q = requestsOf(get(f, T))[0]!
    expect(q.replies).toHaveLength(41)
    expect(q.replies.some((r) => r.text === 'All beds weeded.')).toBe(true)
  })
})

describe('requestStatus, the one rule', () => {
  const r = (kind: ThreadReply['kind'], acted = false, extra: Partial<ThreadReply> = {}): ThreadReply => ({ name: 'A1', at: at(1), filedAt: at(1), kind, text: 'x', from: 'answer', ...(acted ? { acted: { at: at(2), how: 'ack' } } : {}), ...extra })
  const open = { state: 'working' as const }
  it.each([
    ['no reply yet', [], open, 'working'],
    ['holding words only', [r('update', false, { told: true, acted: { at: at(1), how: 'told' } })], open, 'working'],
    ['news unread', [r('update')], open, 'fyi'],
    ['news read, result to come', [r('update', true)], open, 'working'],
    ['answer unread', [r('answer')], open, 'fyi'],
    ['answer read', [r('answer', true)], open, 'done'],
    ['a decision that still stands', [r('ask', false, { askId: 'ak-1' })], { state: 'needs', askId: 'ak-1' }, 'needs'],
    ['a decision the node took back', [r('ask', false, { askId: 'ak-1' })], { state: 'working' }, 'working'],
    ['a decision replaced by another', [r('ask', false, { askId: 'ak-1' })], { state: 'needs', askId: 'ak-2' }, 'working'],
    ['a closed thread', [r('answer')], { state: 'answered', closed: { by: 'human' } }, 'done'],
  ] as const)('%s', (_, replies, t, want) => {
    expect(requestStatus(replies as ThreadReply[], t as Parameters<typeof requestStatus>[1])).toBe(want)
  })
})

describe('a decision read onto a thread with no reply of its own (a task\'s held ask)', () => {
  // His question, numbered and answered (the answer unread), with its request line (`ask`, set on most
  // threads); then the task asks again and the view reads its held ask onto the thread (thread-report-ask.ts
  // withHeldAsk): needs, `heldAsk`, its ask and maybe choices, no ask reply.
  const answered = { id: 'th-peas00000001', title: 'Pea sticks', state: 'answered', ask: 'Hazel or birch for the pea sticks?', createdAt: at(0), updatedAt: at(5), messages: [{ ...msg('tm-peas0001', 1, 'Hazel or birch for the pea sticks?'), req: 1, round: 'A', replies: [{ name: 'A1', at: at(4), filedAt: at(4), kind: 'answer', text: 'Hazel, it lasts longer.', from: 'answer' }] }] } as unknown as OrgThread
  const held = { id: 'ak-peas1', ask: 'Which sticks for the peas?', was: 'answered' }
  const asked = { ...answered, state: 'needs', askId: 'ak-peas1', ask: held.ask, heldAsk: held, options: [{ id: 'o-1', label: 'Hazel' }, { id: 'o-2', label: 'Birch' }] } as unknown as OrgThread
  const newest = (t: OrgThread) => requestsOf(t as never).at(-1)!.status
  it('the task asking it is Needs you, his unread answer there or not', () => {
    expect(newest(answered)).toBe('fyi')
    expect(newest(asked)).toBe('needs')
  })
  it('a held ask with no choices, or choices with no held ask, is a decision held on it: Needs you', () => {
    expect(newest({ ...answered, state: 'needs', askId: 'ak-peas1', ask: held.ask, heldAsk: held } as unknown as OrgThread)).toBe('needs')
    expect(newest({ ...answered, state: 'needs', options: [{ id: 'o-1', label: 'Hazel' }, { id: 'o-2', label: 'Birch' }] } as unknown as OrgThread)).toBe('needs')
  })
  it('a thread that waits on him in plain words (its request line, no decision) keeps For your information while words there are unread', () => {
    expect(newest({ ...answered, state: 'needs' } as OrgThread)).toBe('fyi')
    expect(newest({ ...answered, state: 'needs', ask: 'Tell me which sticks you have.' } as OrgThread)).toBe('fyi')
  })
})
