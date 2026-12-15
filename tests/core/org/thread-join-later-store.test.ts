/**
 * A join that waited on his decision, through the store's one write (threads-store.ts mutateThreads;
 * experiment threads_join_later), on both ways threads are kept: the refused merge keeps its mark and
 * answers in words that promise the join; his answer on the decision, a write that knows nothing of
 * the join, makes it in that same write, with one `merged` change; the Stop check's trial on a copy
 * keeps the mark too (rememberRefusedJoin). With the switch off a file written while it was on reads
 * and writes as today: the mark stays as stored, nothing joins, and turned on again the next write
 * makes the join. Invented bakery data.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-join-later-store'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { _setThreadsExportEveryForTesting } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { mergeThreads, threadIdNow, type OrgThread } from '../../../src/core/org/threads-model.js'
import { setJoinLater, setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { joinLaterWords } from '../../../src/core/org/thread-join-later.js'

let NODE = 'node-join-later-store'
let n = 0
const SUB = 'test-thread-join-later-store'
const BY = () => `task:${NODE}` as const
const ASK = 'Rye or spelt for the Saturday loaf?'
const ago = (sec: number) => new Date(Date.now() - sec * 1000).toISOString()

beforeEach(async () => {
  NODE = `node-join-later-store-${++n}`
  bus.unsubscribe(SUB)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  _setThreadsExportEveryForTesting(undefined)
  setOneMatter(true)
  setJoinLater(true)
})
afterEach(() => { setOneMatter(false); setJoinLater(false) })
afterAll(async () => {
  bus.unsubscribe(SUB)
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

function events(): Array<{ kind?: string; threadId?: string }> {
  const got: Array<{ kind?: string; threadId?: string }> = []
  bus.subscribe(SUB, (e) => {
    if (e.name === EventNames.ORG_THREADS_CHANGED && (e.data as { taskId?: string }).taskId === NODE) got.push(e.data as { kind?: string; threadId?: string })
  }, { global: true, interest: [EventNames.ORG_THREADS_CHANGED] })
  return got
}
const threads = async () => (await store.readThreads(NODE)).threads
const one = async (id: string) => (await threads()).find((t) => t.id === id)!
const openIds = async () => (await threads()).filter((t) => !t.closed).map((t) => t.id)

/** His chat words on a thread of their own, and the node's decision card waiting on him. */
async function setUp(): Promise<{ his: string; dec: string }> {
  const filed = await store.fileThreadMessage(NODE, { text: 'Does the rye starter need feeding twice a day?', via: 'chat', at: ago(60) })
  const at = ago(50)
  const dec: OrgThread = {
    id: 'th-d2d2d2d2d2d2', title: 'Saturday loaf flour', titled: true, state: 'needs', ask: ASK, reply: 'Rye keeps longer; I recommend it.', replyAt: at, reply_by: BY(),
    options: [{ id: 'o1', label: 'Rye', recommended: true }, { id: 'o2', label: 'Spelt' }], messages: [], createdAt: at, updatedAt: at, by: BY(), needsAt: at,
    opener: { text: 'Which flour for the Saturday loaf?', at, from: 'task', by: BY() },
  } as OrgThread
  await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: [...cur.threads, dec] }, out: undefined }))
  return { his: filed.thread.id, dec: dec.id }
}
const answer = (dec: string) => store.fileThreadMessage(NODE, { text: `Answer to "${ASK}": Rye`, via: 'follow-up', threadId: dec, at: new Date().toISOString() })

describe.each([['the JSON files', false], ['the database', true]] as const)('a join that waited on his decision, on %s', (_name, onDb) => {
  beforeEach(async () => {
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('refused and kept, then made by the write of his answer, with one merged change', async () => {
    const { his, dec } = await setUp()
    await expect(store.mergeThread(NODE, his, dec, BY())).rejects.toThrow(joinLaterWords(his, dec))
    expect((await one(his)).joinAfter).toMatchObject({ into: dec, by: BY() })
    expect(await one(dec)).toMatchObject({ state: 'needs', messages: [] })
    expect(await openIds()).toEqual([his, dec])
    const seen = events()
    await answer(dec)
    expect(await openIds()).toEqual([dec])
    const kept = await one(dec)
    expect(kept.messages.map((m) => m.text)).toEqual(['Does the rye starter need feeding twice a day?', `Answer to "${ASK}": Rye`])
    expect(kept.was).toEqual([his])
    expect(threadIdNow(await store.readThreads(NODE), his)).toBe(dec)
    expect(seen.filter((e) => e.kind === 'merged')).toEqual([{ taskId: NODE, kind: 'merged', threadId: dec }])
  })

  it('a refusal met outside a write (the Stop check\'s trial on a copy) is kept too; switch off, it is not', async () => {
    const { his, dec } = await setUp()
    let thrown: unknown
    try { mergeThreads(await store.readThreads(NODE), his, dec, BY(), new Date().toISOString()) } catch (err) { thrown = err }
    expect(await store.rememberRefusedJoin(NODE, thrown)).toBe(joinLaterWords(his, dec))
    expect((await one(his)).joinAfter?.into).toBe(dec)
    expect(await store.rememberRefusedJoin(NODE, new Error('another refusal'))).toBeNull()
    setJoinLater(false)
    expect(await store.rememberRefusedJoin(NODE, thrown)).toBeNull()
  })

  it('switch off on a file written while it was on: the mark stays as stored, nothing joins; on again, the next write joins', async () => {
    const { his, dec } = await setUp()
    await expect(store.mergeThread(NODE, his, dec, BY())).rejects.toThrow(/Walnut has kept this join and makes it by itself/)
    const mark = (await one(his)).joinAfter
    setJoinLater(false)
    // Today's refusal words, and no second mark written.
    await expect(store.mergeThread(NODE, his, dec, BY())).rejects.toThrow(/do not join it: leave them apart/)
    await answer(dec)
    expect(await openIds()).toEqual([his, dec])
    expect((await one(his)).joinAfter).toEqual(mark)
    expect((await one(dec)).state).toBe('working')
    // On again within the mark's 72 hours: the next write of any kind joins.
    setJoinLater(true)
    await store.markNeedsBuzzed(NODE, dec, new Date().toISOString())
    expect(await openIds()).toEqual([dec])
  })

  it('switch off, days pass, on again: a mark older than 72 hours is given up, the cards stay apart', async () => {
    const { his, dec } = await setUp()
    await expect(store.mergeThread(NODE, his, dec, BY())).rejects.toThrow(/Walnut has kept this join and makes it by itself/)
    setJoinLater(false)
    await answer(dec)
    // The mark as an earlier run wrote it, four days ago (written with the switch off, so as stored).
    const old = new Date(Date.now() - 96 * 3600_000).toISOString()
    await store.writeThreadsFor(NODE, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === his ? { ...t, joinAfter: { ...t.joinAfter!, at: old } } : t)) }, out: undefined }))
    setJoinLater(true)
    await store.markNeedsBuzzed(NODE, dec, new Date().toISOString())
    expect(await openIds()).toEqual([his, dec])
    expect((await one(his)).joinAfter).toBeUndefined()
  })
})
