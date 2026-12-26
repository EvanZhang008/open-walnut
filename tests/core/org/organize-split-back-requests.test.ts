/**
 * Organize's split back and the requests layer (review round 2, O6).
 *
 * The store's own split door tells the requests layer that its write only moves things
 * (threads-store.ts splitThread: `move`), so a message that leaves a thread files no reply and no act
 * (thread-requests-write.ts). Organize's split back (organize/merge.action.ts splitBack) writes with
 * writeThreadsFor, which hands the layer no `move`. The layer finds a message that changed threads in
 * any write by itself; this test shows the two doors leave the same thing.
 *
 * Two nodes are seeded with the same two threads (the same ids), numbered by the layer, read and
 * merged the same way. On one the merge is taken back by Organize's split back, on the other by the
 * store's split door, message by message. Then, on both: the numbers of every thread and request,
 * each reply with its name and kind, and each reply's acted mark are the same, and the node's number
 * marks are the same. Invented garden data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-organize-split-back-requests'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../../src/core/org/thread-view.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setOneMatter } from '../../../src/core/org/one-matter-switch.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks, readNumberMarks } from '../../../src/core/org/thread-numbers.js'
import { requestsOf } from '../../../src/core/org/thread-requests.js'
import { _resetAuditWritesForTesting } from '../../../src/core/org/thread-audit-store.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'

const BY_ORGANIZE = 'node-split-back-organize'
const BY_STORE = 'node-split-back-store'
const MOMENT = '2026-12-01T00:00:00.000Z'
const T0 = Date.now() - 5 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const FROM = 'th-0000000e0001', INTO = 'th-0000000e0002'
const F1 = 'tm-0000000e0101', F2 = 'tm-0000000e0102', I1 = 'tm-0000000e0201'

/** His message with the node's answer a minute later, not read. */
const q = (id: string, min: number, asked: string, said: string) => ({ id, at: at(min), text: asked, via: 'chat', readsNothing: true, answer: { text: said, at: at(min + 1), part: true } })
const thread = (id: string, title: string, messages: unknown[], node: string): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(60), by: `task:${node}`, messages,
}) as unknown as OrgThread
/** The heater thread told twice: the moving one holds two questions, the kept one a question of its own. */
const seedOf = (node: string): OrgThread[] => [
  thread(FROM, 'Greenhouse heater trips again', [
    q(F1, 10, 'Does the greenhouse heater still trip?', 'It tripped once more on Tuesday night.'),
    q(F2, 30, 'Is the new breaker in?', 'The bigger breaker went in on Thursday.'),
  ], node),
  thread(INTO, 'Greenhouse heater trips at night', [q(I1, 20, 'Why does the heater trip?', 'The breaker is too small.')], node),
]

async function seed(node: string): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: seedOf(node) }))
}
const threads = async (node: string): Promise<OrgThread[]> => (await store.readThreads(node)).threads

/** What the requests layer wrote on a thread, without its times: the thread's number, each message's request and each reply. */
function requestsShape(t: OrgThread) {
  type Reqs = { req?: number; round?: string; reqNode?: string; reactsTo?: unknown; replies?: Array<{ name: string; kind: string; from?: string; acted?: { how?: string } }> }
  return {
    tno: t.tno,
    messages: t.messages.map((m) => {
      const x = m as unknown as Reqs
      return { id: m.id, req: x.req, round: x.round, reqNode: x.reqNode, reactsTo: x.reactsTo, replies: (x.replies ?? []).map((r) => [r.name, r.kind, r.from, r.acted?.how ?? null]) }
    }),
    requests: requestsOf(t).map((r) => [r.no, r.round, r.status, r.replies.map((x) => [x.name, x.acted?.how ?? null])]),
  }
}

/** Both nodes up to the merge: numbered, the first reply of the moving thread acknowledged by him, then merged. */
async function upToTheMerge(node: string): Promise<void> {
  await seed(node)
  // The node's first write under the switch numbers its threads whole.
  await store.writeThreadsFor(node, (cur) => ({ file: cur, out: null }))
  // His Acknowledge of the first reply: an acted mark the split must carry as it is.
  await store.patchThread(node, FROM, { ack_answer: F1, ack_answer_at: at(11) }, 'human')
  await store.mergeThread(node, FROM, INTO, 'human')
}

beforeEach(async () => {
  closeThreadsDb()
  _resetAuditWritesForTesting()
  _forgetNumberMarks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_organize: true } })
  setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT)
  setThreadsRequests(true)
})
afterEach(() => {
  setThreadsRequests(false)
  setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined)
})
afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  _resetAuditWritesForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a merge taken back: Organize\'s split back and the store\'s own split door leave the same requests', () => {
  it('the same numbers, replies and acted marks on the thread that came back and on the one it left', async () => {
    await upToTheMerge(BY_ORGANIZE)
    await upToTheMerge(BY_STORE)
    // Before either split: the two nodes hold the same thing, and the layer did number and mark it.
    const merged = (await threads(BY_ORGANIZE)).find((t) => t.id === INTO)!
    expect(merged.messages.map((m) => m.id).sort()).toEqual([F1, F2, I1].sort())
    expect(requestsShape(merged)).toEqual(requestsShape((await threads(BY_STORE)).find((t) => t.id === INTO)!))
    const before = requestsShape(merged)
    expect(before.tno).toEqual(expect.any(Number))
    expect(before.messages.every((m) => typeof m.req === 'number')).toBe(true)
    expect(before.messages.find((m) => m.id === F1)!.replies.map((r) => r[3])).toContain('ack')

    // Organize's split back: one write with writeThreadsFor, no `move`.
    const back = await splitBack(BY_ORGANIZE, INTO, FROM, 'human')
    expect(back.messages.sort()).toEqual([F1, F2].sort())
    // The store's split door: the first message into a new thread, the second into that thread; each write says `move`.
    const first = await store.splitThread(BY_STORE, INTO, F1, 'human', { keepOpen: true })
    await store.splitThread(BY_STORE, INTO, F2, 'human', { keepOpen: true, mergeInto: first.thread.id })

    const [organize, own] = [await threads(BY_ORGANIZE), await threads(BY_STORE)]
    const cameBack = (all: OrgThread[]) => all.find((t) => !t.closed && !t.mergedInto && t.id !== INTO && t.messages.some((m) => m.id === F1))!
    const left = (all: OrgThread[]) => all.find((t) => t.id === INTO)!
    expect(cameBack(organize).messages.map((m) => m.id).sort()).toEqual([F1, F2].sort())
    expect(cameBack(own).messages.map((m) => m.id).sort()).toEqual([F1, F2].sort())

    // The thread that came back: its number aside, the same requests, replies and marks.
    const { tno: noA, ...shapeA } = requestsShape(cameBack(organize))
    const { tno: noB, ...shapeB } = requestsShape(cameBack(own))
    expect(shapeA).toEqual(shapeB)
    // Organize's comes back as the thread it was, its own number with it; the split door makes a new thread, which takes the node's next.
    expect([noA, noB]).toEqual([1, 3])
    // What the messages carried before the split is what they carry after it, by both doors: no new reply, no new act.
    for (const id of [F1, F2]) {
      const was = before.messages.find((m) => m.id === id)!
      for (const shape of [shapeA, shapeB]) expect(shape.messages.find((m) => m.id === id), id).toEqual(was)
    }
    // The thread they left.
    expect(requestsShape(left(organize))).toEqual(requestsShape(left(own)))
    expect(requestsShape(left(organize)).messages.find((m) => m.id === I1)).toEqual(before.messages.find((m) => m.id === I1))
    // And the node's own counters: the same requests, and one thread number more where the split door made a new thread.
    const [mine, its] = [await readNumberMarks(BY_ORGANIZE), await readNumberMarks(BY_STORE)]
    expect({ ...mine, thread: mine!.thread + 1 }).toEqual(its)
  }, 60_000)
})

describe('a merge Organize applied, taken back with the requests layer on', () => {
  type Reply = { id?: string; name?: string; kind?: string; text?: string; from?: string; was?: { thread?: string } }
  const repliesOf = (t: OrgThread) => t.messages.map((m) => [m.id, ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => [r.id, r.kind, r.from, r.text])])
  const NEW = 'tm-0000000e0209'

  it('a summary given back is no new reply: nothing is filed on the kept thread, least of all under a question he asked since', async () => {
    const node = 'node-split-back-summary'
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    const [from, into] = seedOf(node)
    const own = 'The heater trips at night because the breaker is too small.'
    await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [
      { ...from, reply: 'The heater tripped once more on Tuesday night; the bigger breaker went in on Thursday.', replyAt: at(31) },
      { ...into, reply: own, replyAt: at(21) },
    ] }))
    await store.writeThreadsFor(node, (cur) => ({ file: cur, out: null }))
    const before = (await threads(node)).find((t) => t.id === INTO)!
    await store.mergeThread(node, FROM, INTO, 'human', { carry: true, undo: true })
    const merged = (await threads(node)).find((t) => t.id === INTO)!
    // The merge puts the other summary on the card and files this one as a message.
    expect(merged.reply).not.toBe(own)
    expect(repliesOf(merged).flatMap(([, rs]) => rs.map((r) => r[3])).filter((x) => x === own)).toEqual([own])
    // He asks again on the kept card, and presses Split back before the node writes anything.
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === INTO ? { ...t, messages: [...t.messages, { id: NEW, at: new Date().toISOString(), text: 'Did it hold this week?', via: 'chat', readsNothing: true }] } as OrgThread : t)) }, out: null }))
    const back = await splitBack(node, INTO, FROM, 'human')
    expect(back.thread!.id).toBe(FROM)
    const kept = (await threads(node)).find((t) => t.id === INTO)!
    // Its own summary is back, and no reply stands for it: each message holds the replies it held before the merge.
    expect(kept.reply).toBe(own)
    const held = new Map(repliesOf(before).map(([id, r]) => [id, r]))
    for (const [id, replies] of repliesOf(kept)) expect(replies, String(id)).toEqual(held.get(id) ?? [])
    expect(repliesOf(kept).find(([id]) => id === NEW)![1]).toEqual([])
  }, 60_000)

  // 2026-12-24, QA on a copy of real data: 3 of 12 threads came back from Split back under a new thread number. Each had once moved here from another task.
  it('a thread that had moved here from another task comes back under its own numbers', async () => {
    const node = 'node-split-back-moved'
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    const [from, into] = seedOf(node)
    const moved = { movedFrom: { task: 'task-greenhouse', title: 'Greenhouse', at: at(2), by: 'human' }, opener: { text: 'The heater tripped.', at: at(1), from: 'task', by: 'task:task-greenhouse' } }
    await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [{ ...from, ...moved }, { ...into, opener: { text: 'The greenhouse heater trips at night.', at: at(4), from: 'task', by: `task:${node}` } }] }))
    await store.writeThreadsFor(node, (cur) => ({ file: cur, out: null }))
    const was = (await threads(node)).find((t) => t.id === FROM)!
    expect(was.tno).toEqual(expect.any(Number))
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    await splitBack(node, INTO, FROM, `task:${node}`)
    const back = (await threads(node)).find((t) => t.id === FROM)!
    expect(back.tno).toBe(was.tno)
    expect(requestsShape(back)).toEqual(requestsShape(was))
    const ofOpener = (t: OrgThread) => { const o = t.opener as unknown as { req?: number; reqNode?: string }; return [o.req, o.reqNode] }
    expect(ofOpener(back)).toEqual(ofOpener(was))
  }, 60_000)

  it('a first post of the merged thread is on its own thread again, once: the reply the merge filed for it on the kept thread is gone', async () => {
    const node = 'node-split-back-first-post'
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    const [from, into] = seedOf(node)
    const post = (text: string, min: number) => ({ text, at: at(min), from: 'task', by: `task:${node}` })
    await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [
      { ...from, opener: post('The greenhouse heater tripped again last night.', 5) },
      { ...into, opener: post('The greenhouse heater trips at night.', 4) },
    ] }))
    await store.writeThreadsFor(node, (cur) => ({ file: cur, out: null }))
    const first = (await threads(node)).find((t) => t.id === FROM)!.opener as { id?: string; text: string }
    expect(first.id).toEqual(expect.any(String))
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    const everyItem = (all: OrgThread[]) => all.flatMap((t) => [
      ...(t.opener ? [[t.id, 'opener', (t.opener as { id?: string }).id]] : []),
      ...t.messages.flatMap((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => [t.id, 'reply', r.id])),
    ])
    // The merge filed the first post on the kept thread as a reply with the first post's own id.
    expect(everyItem(await threads(node)).filter(([, , id]) => id === first.id)).toEqual([[INTO, 'reply', first.id]])
    const back = await splitBack(node, INTO, FROM, `task:${node}`)
    expect(back.thread!.id).toBe(FROM)
    const after = await threads(node)
    expect(everyItem(after).filter(([, , id]) => id === first.id)).toEqual([[FROM, 'opener', first.id]])
    expect((after.find((t) => t.id === FROM)!.opener as { text: string }).text).toBe(first.text)
    // Its words are on no reply of the node, under any id (the numbering gives a second holder of an id a new one).
    const words = after.flatMap((t) => t.messages.flatMap((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => r.text)))
    expect(words).not.toContain(first.text)
    // No item of the node holds an id twice.
    const ids = everyItem(after).map(([, , id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
  }, 60_000)

  /** Every reply of the node's threads, wherever it hangs: under a message of his, under a first post. */
  const everyReply = (all: OrgThread[]) => all.flatMap((t) => [
    ...(((t.opener as unknown as { replies?: Reply[] } | undefined)?.replies ?? []).filter((r) => r.from !== 'opener').map((r) => [t.id, r.id, r.text])),
    ...t.messages.flatMap((m) => ((m as unknown as { replies?: Reply[] }).replies ?? []).map((r) => [t.id, r.id, r.text])),
  ])
  const post = (node: string, text: string, min: number) => ({ text, at: at(min), from: 'task', by: `task:${node}` })
  const opened = (node: string, id: string, title: string, text: string, min: number, messages: unknown[] = []) =>
    ({ id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(60), by: `task:${node}`, messages, opener: post(node, text, min) }) as unknown as OrgThread
  async function seedOpened(node: string, threadsOf: OrgThread[], numberFirst = true): Promise<void> {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: threadsOf }))
    if (numberFirst) await store.writeThreadsFor(node, (cur) => ({ file: cur, out: null }))
  }
  const FIRST = 'The greenhouse heater tripped again last night.'

  it('two threads the node opened, no message of his: the first post the merge filed under the kept thread\'s own first post comes off', async () => {
    const node = 'node-split-back-posts-only'
    await seedOpened(node, [opened(node, FROM, 'Greenhouse heater tripped again', FIRST, 5), opened(node, INTO, 'Greenhouse heater trips at night', 'The greenhouse heater trips at night.', 4)])
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    // The merge filed it on the kept thread, which has no request but its own first post.
    expect(everyReply(await threads(node)).filter(([, , text]) => text === FIRST).map(([tid]) => tid)).toEqual([INTO])
    const back = await splitBack(node, INTO, FROM, `task:${node}`)
    expect([back.thread!.id, back.messages]).toEqual([FROM, []])
    const after = await threads(node)
    expect(everyReply(after).filter(([, , text]) => text === FIRST)).toEqual([])
    expect((after.find((t) => t.id === FROM)!.opener as { text: string }).text).toBe(FIRST)
    expect(after.some((t) => t.mergedInto)).toBe(false)
  }, 60_000)

  it('the merge is the node\'s first write with the requests layer on (the first post has no id yet): still one copy after the split back', async () => {
    const node = 'node-split-back-first-write'
    const [from, into] = seedOf(node)
    await seedOpened(node, [{ ...from, opener: post(node, FIRST, 5) } as OrgThread, { ...into, opener: post(node, 'The greenhouse heater trips at night.', 4) } as OrgThread], false)
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    expect(everyReply(await threads(node)).filter(([, , text]) => text === FIRST).length).toBe(1)
    await splitBack(node, INTO, FROM, `task:${node}`)
    const after = await threads(node)
    expect(everyReply(after).filter(([, , text]) => text === FIRST)).toEqual([])
    expect((after.find((t) => t.id === FROM)!.opener as { text: string }).text).toBe(FIRST)
  }, 60_000)

  it('two merged threads opened with the same words at the same time: splitting one back takes its own filed post and leaves the other\'s', async () => {
    const node = 'node-split-back-same-first-post'
    const OTHER = 'th-0000000000c3'
    await seedOpened(node, [opened(node, FROM, 'Greenhouse heater tripped again', FIRST, 5), opened(node, OTHER, 'Greenhouse heater tripped once more', FIRST, 5), opened(node, INTO, 'Greenhouse heater trips at night', 'The greenhouse heater trips at night.', 4)])
    const firstId = ((await threads(node)).find((t) => t.id === FROM)!.opener as { id?: string }).id
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    await store.mergeThread(node, OTHER, INTO, `task:${node}`, { carry: true, undo: true })
    const filed = everyReply(await threads(node)).filter(([, , text]) => text === FIRST)
    expect(filed.map(([tid]) => tid)).toEqual([INTO, INTO])
    await splitBack(node, INTO, FROM, `task:${node}`)
    const after = await threads(node)
    // The other merged thread's post is still filed on the kept thread, under its own id; this one's is at home, once.
    const left = everyReply(after).filter(([, , text]) => text === FIRST)
    expect(left.map(([tid]) => tid)).toEqual([INTO])
    if (firstId) expect(left.map(([, id]) => id)).not.toContain(firstId)
    expect(filed.map(([, id]) => id)).toContain(left[0]![1])
    expect((after.find((t) => t.id === FROM)!.opener as { text: string }).text).toBe(FIRST)
    expect(after.find((t) => t.id === OTHER)!.mergedInto?.id).toBe(INTO)
    // And the other comes back too, with its post, leaving none filed.
    await splitBack(node, INTO, OTHER, `task:${node}`)
    const last = await threads(node)
    expect(everyReply(last).filter(([, , text]) => text === FIRST)).toEqual([])
    expect((last.find((t) => t.id === OTHER)!.opener as { text: string }).text).toBe(FIRST)
  }, 60_000)

  it('new words written into the reply the merge filed (the same id) are a reply of their own: the split back never deletes it', async () => {
    const node = 'node-split-back-rewritten'
    const [from, into] = seedOf(node)
    await seedOpened(node, [{ ...from, opener: post(node, FIRST, 5) } as OrgThread, { ...into, opener: post(node, 'The greenhouse heater trips at night.', 4) } as OrgThread])
    await store.mergeThread(node, FROM, INTO, `task:${node}`, { carry: true, undo: true })
    const filed = everyReply(await threads(node)).find(([, , text]) => text === FIRST)!
    const NEW = 'NEW RESULT: the breaker was replaced and the heater holds.'
    // The write layer puts new words into the newest unread reply and keeps its id (thread-requests-replies.ts fileOne), and they are the card's summary: here, by hand.
    const rewrite = (rs?: Reply[]) => rs?.map((r) => (r.id === filed[1] ? { ...r, text: NEW } : r))
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id !== INTO ? t : {
      ...t, reply: NEW, replyAt: new Date().toISOString(), messages: t.messages.map((m) => ({ ...m, ...((m as unknown as { replies?: Reply[] }).replies ? { replies: rewrite((m as unknown as { replies?: Reply[] }).replies) } : {}) })),
    } as OrgThread)) }, out: null }), { move: true })
    expect(everyReply(await threads(node)).filter(([, id]) => id === filed[1]).map(([, , text]) => text)).toEqual([NEW])
    await splitBack(node, INTO, FROM, `task:${node}`)
    const after = await threads(node)
    // The new words are still a reply, once, under its own id and under the message it hung under (which went home
    // with its thread); the first post is back on its own thread too, and nothing holds its words twice.
    expect(everyReply(after).filter(([, , text]) => text === NEW).map(([, id]) => id)).toEqual([filed[1]])
    expect(everyReply(after).filter(([, , text]) => text === FIRST)).toEqual([])
    expect((after.find((t) => t.id === FROM)!.opener as { text: string }).text).toBe(FIRST)
  }, 60_000)
})
