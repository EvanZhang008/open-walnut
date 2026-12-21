/**
 * Message numbers through the store (experiment threads_requests; src/core/org/threads-store.ts
 * mutateThreads, thread-requests-write.ts withRequests, thread-message-numbers.ts), on both backends:
 * writers racing on one node never give a number twice (the numbering runs inside the node's locked
 * write, on the file as that write read it); with the switch off nothing new is written; a thread
 * written while it was off is numbered once at the next write with it on. A temp home; invented
 * garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-message-numbers-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { setThreadsRequests } from '../../../src/core/org/thread-requests-switch.js'
import { _forgetNumberMarks } from '../../../src/core/org/thread-numbers.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

let NODE = 'node-numbers'
let k = 0
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const read = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)!
/** Every number a thread holds, his messages' and the node's replies'. */
const numbersOf = (t: OrgThread): Array<number | undefined> => [
  ...(t.opener?.replies ?? []).map((r) => r.n),
  ...t.messages.flatMap((m) => [m.n, ...(m.replies ?? []).map((r) => r.n)]),
]

afterAll(async () => {
  setThreadsRequests(false)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe.each([['JSON files', false], ['the Threads database', true]] as const)('on %s', (_, db) => {
  beforeEach(async () => {
    NODE = `node-numbers-${++k}`
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _setThreadsExportEveryForTesting(undefined)
    _resetThreadsBackendForTesting(db)
    _forgetNumberMarks()
    setThreadsRequests(true)
  })

  it('writers racing on one thread never give one number twice', async () => {
    const first = await store.fileThreadMessage(NODE, { text: 'Which beds need mulch?', via: 'chat', at: ago(60) })
    const id = first.thread.id
    const words = ['the roses', 'the tulips', 'the herbs', 'the hedge', 'the fern bed', 'the plum tree']
    // Six of his lines and two answers, all at once: each write numbers what is new on the file it read under the lock.
    await Promise.all([
      ...words.map((w, i) => store.fileThreadMessage(NODE, { text: `And ${w}, when?`, via: 'chat', at: ago(50 - i), threadId: id })),
      store.setThreadAnswers(NODE, new Map([[first.message.id, { text: 'The roses and the tulips first.', at: ago(40) }]])),
    ])
    const t = await read(id)
    const ns = numbersOf(t)
    expect(ns.every((n) => Number.isSafeInteger(n))).toBe(true)
    expect(new Set(ns).size).toBe(ns.length)
    expect([...ns].sort((a, b) => a! - b!)).toEqual(ns.map((_n, i) => i + 1))
    expect(t.nextN).toBe(ns.length + 1)
  })

  it('switch off: nothing new is written; on again, the thread is numbered once at its next write, and a write after changes no number', async () => {
    setThreadsRequests(false)
    const q = await store.fileThreadMessage(NODE, { text: 'Is the compost ready?', via: 'chat', at: ago(30) })
    await store.setThreadAnswers(NODE, new Map([[q.message.id, { text: 'Two more weeks.', at: ago(29) }]]))
    let t = await read(q.thread.id)
    expect(t.nextN).toBeUndefined()
    expect(t.messages[0]!.n).toBeUndefined()
    expect(JSON.stringify(t)).not.toMatch(/"rp-/)
    setThreadsRequests(true)
    await store.fileThreadMessage(NODE, { text: 'And the leaf mould?', via: 'chat', at: ago(10), threadId: q.thread.id })
    t = await read(q.thread.id)
    expect(numbersOf(t)).toEqual([1, 2, 3])
    expect(t.messages[0]!.replies?.[0]?.id).toMatch(/^rp-/)
    const ids = JSON.stringify(t.messages.map((m) => [m.id, m.n, (m.replies ?? []).map((r) => [r.id, r.n])]))
    await store.patchThread(NODE, q.thread.id, { title: 'Compost and leaf mould' }, 'human')
    t = await read(q.thread.id)
    expect(JSON.stringify(t.messages.map((m) => [m.id, m.n, (m.replies ?? []).map((r) => [r.id, r.n])]))).toBe(ids)
    expect(t.nextN).toBe(4)
  })

  it('a merge through the store door: the first post of the thread that goes is filed on the kept card, and his reply-to to it names that reply (review r3, finding 1)', async () => {
    const at = ago(40)
    const opened = (id: string, text: string): OrgThread => ({ id, title: text, state: 'answered', messages: [], createdAt: at, updatedAt: at, by: 'agent', opener: { text, at, from: 'task', by: 'agent' } } as unknown as OrgThread)
    const K = 'th-cafe00000001', S = 'th-cafe00000002'
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, opened(K, 'The compost bin is full.'), opened(S, 'The leaf mould bin is half full.')] }, out: undefined }))
    const first = (await read(S)).opener!.id!
    expect(first).toMatch(/^rp-/)
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === S ? { ...t, updatedAt: ago(30), by: 'human', messages: [{ id: 'tm-cafe0001', at: ago(30), text: 'Turn it this week.', via: 'chat', re: 'opener' }] } as OrgThread : t)) }, out: undefined }))
    expect((await read(S)).messages[0]!.replyTo).toEqual({ thread: S, id: first })
    await store.mergeThread(NODE, S, K, 'human')
    const kept = await read(K)
    const mine = kept.messages.find((m) => m.id === 'tm-cafe0001')!
    expect(mine.replyTo).toEqual({ thread: K, id: first })
    const carried = [...(kept.opener?.replies ?? []), ...kept.messages.flatMap((m) => m.replies ?? [])].find((r) => r.id === first)!
    expect(carried).toMatchObject({ from: 'summary', text: 'The leaf mould bin is half full.', was: { thread: S, n: 1 } })
    const ns = numbersOf(kept).concat(kept.opener?.n).filter((n) => n !== undefined)
    expect(new Set(ns).size).toBe(ns.length)
  })

})
