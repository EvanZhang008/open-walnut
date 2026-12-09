/**
 * Requests and replies through the store (experiment threads_requests; src/core/org/threads-store.ts
 * mutateThreads, thread-requests-write.ts, thread-numbers.ts), on both backends (the JSON files and
 * the Threads database): his message filed is a numbered request, the node's answer its reply, his
 * Acknowledge reads it (Done), his follow-up the next round, a split keeps the numbers; the marks are
 * kept beside the store and never go back; with the switch off nothing is written and what was written
 * is kept. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-requests-store'))

/** The thread a move handed on as it left its node (`left`): what his replies on their way follow. */
const followed: Array<{ messages: number; closed: boolean; movedTo: boolean }> = []
vi.mock('../../../src/core/org/thread-reply-follow.js', () => ({
  repliesFollowMove: async (_from: string, _to: string, _id: string, left: { messages: unknown[]; closed?: unknown; movedTo?: unknown }) => {
    followed.push({ messages: left.messages.length, closed: !!left.closed, movedTo: !!left.movedTo })
  },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks, readNumberMarks, threadNumbersPath } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'

let NODE = 'node-requests'
let n = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-requests-${++n}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })

  it('his question, the answer, his Acknowledge, his follow-up: #1 A1 Done, then #2 round B', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'When do I lift the dahlias?', via: 'chat', at: ago(30) })
    let t = await read(q1.thread.id)
    expect(t.tno).toBe(1)
    expect(t.messages[0]).toMatchObject({ req: 1, round: 'A' })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'After the first frost blackens the leaves.', at: ago(29) }]]))
    t = await read(q1.thread.id)
    expect(requestsOf(t).map((r) => [r.no, r.status, r.replies.map((x) => x.name)])).toEqual([[1, 'fyi', ['A1']]])
    await store.patchThread(NODE, t.id, { ack_answer: q1.message.id, ack_answer_at: t.messages[0]!.answer!.at }, 'human')
    t = await read(q1.thread.id)
    expect(requestsOf(t)[0]!.status).toBe('done')
    expect(requestsOf(t)[0]!.replies[0]!.acted?.how).toBe('ack')
    await store.fileThreadMessage(NODE, { text: 'And where do I store the tubers?', via: 'chat', at: ago(1), threadId: t.id })
    t = await read(q1.thread.id)
    expect(requestsOf(t).map((r) => [r.no, r.round, r.status])).toEqual([[1, 'A', 'done'], [2, 'B', 'working']])
    expect(await readNumberMarks(NODE)).toEqual({ req: 3, thread: 2 })
  })

  it('his Acknowledge by reply name is one act: the old read mark of the same answer is written too (the phone and the counts follow)', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Where does the compost bin go?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Behind the shed, out of the sun.', at: ago(29) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'And the leaf cage?', via: 'chat', at: ago(20), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'Beside the bin.', at: ago(19) }]]))
    // The node said both are answered (so its card's last read is his Acknowledge of it, as on every card).
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === q1.thread.id ? { ...x, state: 'answered' as const, by: 'agent' as const } : x)) }, out: null }))
    let t = await read(q1.thread.id)
    expect(requestsOf(t).map((r) => [r.no, r.status])).toEqual([[1, 'fyi'], [2, 'fyi']])
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 1, name: 'A1' }] }, 'human')
    t = await read(q1.thread.id)
    // The request read, and the old mark every other view reads, in one write; the other request untouched.
    expect(requestsOf(t).map((r) => [r.no, r.status])).toEqual([[1, 'done'], [2, 'fyi']])
    expect(t.messages[0]!.readAt).toBeTruthy()
    expect(t.messages[1]!.readAt).toBeUndefined()
    expect(t.closed).toBeUndefined()
    // The last one read so: nothing is left on his card, which is his Acknowledge of it, as on every card.
    await store.patchThread(NODE, t.id, { ack_replies: [{ req: 2, name: 'B1' }] }, 'human')
    t = await read(q1.thread.id)
    // One reply's Acknowledge closed the whole thread, as the old card's last Acknowledge does
    // (docs/reference/threads.md): the close is the old layer's read of it.
    expect(t.closed).toMatchObject({ by: 'human', how: 'acked' })
    expect(requestsOf(t).map((r) => r.status)).toEqual(['done', 'done'])
  })

  it('a session names replies none of whose words is unread: refused, nothing read', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Is the frost cloth dry?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Yes, folded in the shed.', at: ago(29) }]]))
    await store.patchThread(NODE, q1.thread.id, { ack_answer: q1.message.id, ack_answer_at: ago(29) }, 'human').catch(() => null)
    await expect(store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: 1, name: 'A9' }] }, 'node-lead')).rejects.toThrow(/None of the replies named in ack_replies is unread/)
  })

  it('a split keeps the request\'s number and its reply', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Is the hedge too tall?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'A little: take a foot off.', at: ago(29) }]]))
    await store.patchThread(NODE, q1.thread.id, { ack_answer: q1.message.id, ack_answer_at: ago(29) }, 'human').catch(() => null)
    const q2 = await store.fileThreadMessage(NODE, { text: 'Who sells a long-reach trimmer?', via: 'chat', at: ago(5), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'The garden centre on the ring road.', at: ago(4) }]]))
    const split = await store.splitThread(NODE, q1.thread.id, q2.message.id, 'human')
    const moved = await read(split.thread.id)
    const r = requestsOf(moved)
    expect(r.map((x) => [x.no, x.round, x.replies.map((y) => [y.name, y.text])])).toEqual([[2, 'B', [['B1', 'The garden centre on the ring road.']]]])
    expect(moved.tno).toBe(2)
  })

  it('writes of one node at once never give the same number (finding 6)', async () => {
    const all = await Promise.all(['Rake the leaves?', 'Cover the pond?', 'Net the fruit cage?', 'Sharpen the shears?'].map((text, i) =>
      store.fileThreadMessage(NODE, { text, via: 'chat', at: ago(10 - i) })))
    const nos = await Promise.all(all.map(async (r) => (await read(r.thread.id)).messages[0]!.req))
    expect(new Set(nos).size).toBe(4)
    expect(await readNumberMarks(NODE)).toEqual({ req: 5, thread: 5 })
  })

  it('a split, a merge and a move write no reply and mark nothing read (finding 10)', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Where do the bulbs go?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Along the south fence.', at: ago(29) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'Can we order more crocus?', via: 'chat', at: ago(5), threadId: q1.thread.id })
    const split = await store.splitThread(NODE, q1.thread.id, q2.message.id, 'human')
    await store.mergeThread(NODE, split.thread.id, q1.thread.id, 'human')
    const t = await read(q1.thread.id)
    const reqs = requestsOf(t)
    expect(reqs.map((r) => [r.no, r.replies.map((x) => [x.name, x.acted?.how ?? null])])).toEqual([[1, [['A1', null]]], [2, []]])
  })

  it.each([[false], [true]])('a move hands on the thread as it left, never the copy or pointer it leaves (round 2, N1; pop up %s)', async (popUp) => {
    setThreadsPopUp(popUp)
    try {
      followed.length = 0
      const q = await store.fileThreadMessage(NODE, { text: 'Who waters the greenhouse in May?', via: 'chat', at: ago(10) })
      await store.moveThread({ from: { task: NODE, title: 'Garden' }, to: { task: `${NODE}-b`, title: 'Greenhouse' }, threadId: q.thread.id, by: 'human' })
      expect(followed).toEqual([{ messages: 1, closed: false, movedTo: false }])
      const there = (await store.readThreads(`${NODE}-b`)).threads.find((t) => t.id === q.thread.id)!
      expect(there.messages[0]).toMatchObject({ req: 1, reqNode: NODE })
    } finally { setThreadsPopUp(false) }
  })

  it('off: nothing is written; on again, what was written is kept and the new is numbered after it', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Mulch the strawberries?', via: 'chat', at: ago(30) })
    setThreadsRequests(false)
    const q2 = await store.fileThreadMessage(NODE, { text: 'Which straw?', via: 'chat', at: ago(20) })
    let t2 = await read(q2.thread.id)
    expect(t2.tno).toBeUndefined()
    expect(t2.messages[0]!.req).toBeUndefined()
    // Read before numbers: a derived request, its status by the same rule.
    expect(requestsOf(t2)).toMatchObject([{ derived: true, round: 'A', status: 'working' }])
    expect((await read(q1.thread.id)).messages[0]!.req).toBe(1)
    setThreadsRequests(true)
    await store.fileThreadMessage(NODE, { text: 'Barley straw is fine?', via: 'chat', at: ago(1) })
    t2 = await read(q2.thread.id)
    expect(t2.messages[0]!.req).toBe(2)
    expect(await fsp.readFile(threadNumbersPath(), 'utf8')).toContain(NODE)
  })
})
