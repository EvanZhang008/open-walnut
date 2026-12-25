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
import { headsOf } from '../../../src/core/org/same-question.js'
import { answerMark, requestsOf } from '../../../src/core/org/thread-requests.js'
import { setThreadsPopUp } from '../../../src/core/org/thread-popup-rules.js'
import { prepareThreadCapture } from '../../../src/core/org/thread-capture.js'
import { boxOfWire } from '../../../src/core/org/box-ref.js'
import { forgetBoxInput } from '../../../src/core/org/box-input-switch.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'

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
    // Read, but the thread still says new (no turn end placed it): its newest request reads In progress
    // (thread-requests.ts openThreadStatus); once his next request comes it is Done.
    expect(t.state).toBe('new')
    expect(requestsOf(t)[0]!.status).toBe('working')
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

  it('the agent says he went on from its last answer: that answer is acted on by his words, an earlier one stays his to read', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'When do I prune the plum?', via: 'chat', at: ago(40) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'In summer, on a dry day.', at: ago(39) }]]))
    const q2 = await store.fileThreadMessage(NODE, { text: 'And the pear?', via: 'chat', at: ago(38), threadId: q1.thread.id })
    await store.setThreadAnswers(NODE, new Map([[q2.message.id, { text: 'In winter.', at: ago(30) }]]))
    // His words after it, on another matter's thread: what the agent reads as going on.
    await store.fileThreadMessage(NODE, { text: 'Fine, winter then. Where are the loppers?', via: 'chat', at: ago(-30) })
    await store.patchThread(NODE, q1.thread.id, { known: 'all' }, NODE)
    const t = await read(q1.thread.id)
    expect(requestsOf(t).map((r) => r.replies.map((x) => x.acted?.how))).toEqual([[undefined], ['reply']])
  })

  it('a session names replies none of whose words is unread: refused, nothing read', async () => {
    const q1 = await store.fileThreadMessage(NODE, { text: 'Is the frost cloth dry?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q1.message.id, { text: 'Yes, folded in the shed.', at: ago(29) }]]))
    await store.patchThread(NODE, q1.thread.id, { ack_answer: q1.message.id, ack_answer_at: ago(29) }, 'human').catch(() => null)
    await expect(store.patchThread(NODE, q1.thread.id, { ack_replies: [{ req: 1, name: 'A9' }] }, 'node-lead')).rejects.toThrow(/None of the replies named in ack_replies is unread/)
  })

  it.each([['off', false], ['on', true]] as const)('a Reply from one card of the new Threads screen names its reply: filed after that request with its box, that reply alone read, a newer one of the request still his (threads_box_input %s)', async (_, boxInput) => {
    setExperimentConfigReader(async () => ({ experimental: { threads_box_input: boxInput } }))
    forgetBoxInput()
    // #1 is his two lines in a row: A1 answers the first, A2 the second, both unread.
    const a1 = { text: 'Morden Blush and William Baffin take clay.', at: ago(40) }
    const a2 = { text: 'Plant them 60 cm apart.', at: ago(20) }
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, {
      id: 'th-a1b2c3d4e5f6', title: 'Rose bed', titled: true, state: 'answered', tno: 1, createdAt: ago(60), updatedAt: ago(20), by: 'agent',
      messages: [
        { id: 'tm-a1b2c301', at: ago(60), text: 'Which roses survive clay soil?', via: 'chat', readsNothing: true, req: 1, round: 'A', answer: a1, answerFiled: answerMark(a1),
          replies: [
            { name: 'A1', at: a1.at, filedAt: a1.at, kind: 'answer', text: a1.text, from: 'answer' },
            { name: 'A2', at: a2.at, filedAt: a2.at, kind: 'answer', text: a2.text, from: 'answer' },
          ] },
        { id: 'tm-a1b2c302', at: ago(59), text: 'And how far apart?', via: 'chat', readsNothing: true, req: 1, answer: a2, answerFiled: answerMark(a2) },
      ],
    } as never] }, out: null }))
    let t = await read('th-a1b2c3d4e5f6')
    expect(requestsOf(t).map((r) => [r.no, r.status, r.replies.map((x) => x.name)])).toEqual([[1, 'fyi', ['A1', 'A2']]])
    // His Reply on A1, as the web sends it (core/org/box-ref.ts: threadRe his last line of #1, threadReplies), through the capture every send takes.
    const box = boxOfWire({ threadRe: 'tm-a1b2c302', threadReplies: 'A1' })
    expect(box).toEqual({ re: 'tm-a1b2c302', replies: ['A1'] })
    const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message: 'Do the climbers need the same compost?', inChat: true, threadId: t.id, box: box! })
    await cap!.commit({ told: false })
    t = await read('th-a1b2c3d4e5f6')
    const sent = t.messages.find((m) => m.text === 'Do the climbers need the same compost?')!
    expect(sent, 'his words name the request they follow, whatever the switch').toMatchObject({ re: 'tm-a1b2c302', reReplies: ['A1'] })
    const reqs = requestsOf(t)
    expect(reqs.find((r) => r.no === 1)!.replies.map((x) => [x.name, x.acted?.how ?? null])).toEqual([['A1', 'reply'], ['A2', null]])
    expect(reqs.find((r) => r.no === 1)!.status, 'A2 still waits on him').toBe('fyi')
    // The old marks follow, as his Acknowledge of A1 by name reads them: A1's answer read, A2's still unread.
    expect(t.messages[0]!.readAt).toBeTruthy()
    expect(t.messages[1]!.readAt).toBeUndefined()
    setExperimentConfigReader(async () => ({ experimental: {} }))
    forgetBoxInput()
  })

  describe('what he typed in a Request is part of it (2026-12-25: his Reply came back as an untitled "Request 6" at the end)', () => {
    const said = (id: string, req: number, min: number, text: string, answer: string | null) => ({
      id, at: ago(min), text, via: 'chat', readsNothing: true, req, round: 'A',
      ...(answer ? { answer: { text: answer, at: ago(min - 1) }, answerFiled: answerMark({ text: answer, at: ago(min - 1) }), replies: [{ name: 'A1', at: ago(min - 1), filedAt: ago(min - 1), kind: 'answer', text: answer, from: 'answer' }] } : {}),
    })
    beforeEach(() => { setExperimentConfigReader(async () => ({ experimental: { threads_box_input: true } })); forgetBoxInput() })
    afterAll(() => { setExperimentConfigReader(async () => ({ experimental: {} })); forgetBoxInput() })
    const bed = 'tm-a1b2c401', edge = 'tm-a1b2c402', late = 'tm-a1b2c403'
    const send = async (id: string, message: string, box: { threadRe: string; threadReplies?: string }) => {
      const cap = await prepareThreadCapture({ task: { id: NODE, threads_on: true }, message, inChat: true, threadId: id, box: boxOfWire(box)! })
      await cap!.commit({ told: false })
      const t = await read(id)
      return { t, m: t.messages.find((x) => x.text === message)! as (typeof t.messages)[number] & { req?: number; sameAs?: string } }
    }
    const roses = async (id: string) => store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, {
      id, title: 'Rose bed', titled: true, state: 'answered', tno: 1, createdAt: ago(60), updatedAt: ago(20), by: 'agent',
      messages: [said(bed, 1, 60, 'Which roses survive clay soil?', 'Morden Blush takes clay.'), said(edge, 2, 40, 'How far apart do they stand?', 'Plant them 60 cm apart.'), said(late, 3, 5, 'Who prunes them in March?', null)],
    } as never] }, out: null }))

    it('under an answer of the first: in that Request, its answer alone read', async () => {
      await roses('th-a1b2c3d4e501')
      const { t, m } = await send('th-a1b2c3d4e501', 'And in wet clay?', { threadRe: bed, threadReplies: 'A1' })
      expect(headsOf(t.messages as never).get(m.id)).toBe(bed)
      expect(m).toMatchObject({ re: bed, reReplies: ['A1'] })
      expect(m.req, 'its number is its own, so he can take it out again').toBe(4)
      expect(requestsOf(t).find((r) => r.no === 1)!.replies[0]!.acted?.how).toBe('reply')
      expect(requestsOf(t).find((r) => r.no === 2)!.replies[0]!.acted ?? null).toBeNull()
    })
    it('under a question with no answer yet, another unanswered one standing last: never that one', async () => {
      await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id: 'th-a1b2c3d4e502', title: 'Rose bed', titled: true, state: 'answered', tno: 1, createdAt: ago(60), updatedAt: ago(20), by: 'agent',
        messages: [said(bed, 1, 60, 'Which roses survive clay soil?', null), said(edge, 2, 40, 'How far apart do they stand?', 'Plant them 60 cm apart.'), said(late, 3, 5, 'Who prunes them in March?', null)] } as never] }, out: null }))
      const { t, m } = await send('th-a1b2c3d4e502', 'The clay is wet too.', { threadRe: bed })
      expect(m.reReplies).toBeUndefined()
      expect(headsOf(t.messages as never).get(m.id)).toBe(bed)
      expect(headsOf(t.messages as never).get(late)).toBeUndefined()
    })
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
