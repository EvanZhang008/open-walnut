/**
 * The Undo of "Acknowledge all before <day>" across a restart of the server
 * (src/core/org/thread-sweep-batch-store.ts, src/web/routes/org-threads-sweep-v1.ts).
 *
 * The batch was kept in memory only: a deploy restarts the server up to once an hour, and a pending
 * Undo then answered 410 with nothing taken back. It is kept in a file under the data home now:
 *
 *   1. a batch is on disk before ack-older answers, and holds nothing but its own record;
 *   2. the server stops and a new one starts on the same data home: the Undo takes the batch back,
 *      every mark as it was, and the file is gone once no batch is left;
 *   3. a batch whose 15 minutes ran out while the server was down says so (410 undo_gone, "ran
 *      out"), changes nothing, and is cleaned from the file;
 *   4. a data home with no batch file (an older release's) answers an unknown batch 410 in words.
 *
 *   5. an Undo cut off part way (the process died after the first node's write): the batch is still
 *      kept, the next Undo writes the rest, and the node written already changes nothing again.
 *
 *   6. the disk refuses the file, or a newer release wrote it: the act answers 200, the Undo works
 *      from memory, and what is on disk is not touched.
 *
 * The store keeps no copy in memory, so the second server can only answer from the file; (1) fails
 * on a server that keeps batches in memory.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-sweep-undo-restart'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { SWEEP_ID } from '../../src/core/org/thread-sweep.js'
import { SWEEP_BATCH_MS, undoOlderIn, type SweepRead } from '../../src/core/org/thread-sweep-batch.js'
import { forgetSweepBatches, sweepBatchesFile } from '../../src/core/org/thread-sweep-batch-store.js'

let base = ''
let node = ''
const T0 = Date.now() - 120 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const SINCE = at(30)
const ONE = 'th-0000000c7a01'
const TWO = 'th-0000000c7a02'
/** A batches file as a release after this one might write it. */
const NEWER = JSON.stringify({ v: 99, batches: [{ id: 'sb-later', at: Date.now(), by: 'human', read: [], more: true }] })

type Msg = OrgThread['messages'][number]
const ask = (id: string, text: string, answer: string): Msg =>
  ({ id, at: at(2), text, via: 'chat', readsNothing: true, answer: { text: answer, at: at(4), part: true } }) as Msg
const thread = (id: string, title: string, messages: Msg[]): OrgThread =>
  ({ id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(12), by: 'task:lead', messages }) as OrgThread

const call = (method: string, url: string, data?: unknown) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json' }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
})
const marks = async (): Promise<Record<string, Array<string | undefined>>> =>
  Object.fromEntries((await store.readThreads(node)).threads.map((t) => [t.id, t.messages.map((m) => m.readAt)]))
const onDisk = async (): Promise<Array<{ id: string; at: number }> | null> => {
  const text = await fs.readFile(sweepBatchesFile(), 'utf8').catch(() => null)
  return text === null ? null : (JSON.parse(text) as { batches: Array<{ id: string; at: number }> }).batches
}

async function boot(): Promise<void> {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
async function restart(): Promise<void> {
  await stopServer()
  await boot()
}
async function ackOlder(): Promise<string> {
  const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node })
  expect(res.status).toBe(200)
  const out = (await res.json()) as { batch: string; cards: number; answers: number }
  expect(out).toMatchObject({ cards: 2, answers: 2 })
  return out.batch
}

beforeAll(async () => {
  node = (await ensureProjectLead('Vineyard')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${node}.json`), JSON.stringify({ version: 1, taskId: node, threads: [
    thread(ONE, 'The pruning', [ask('tm-0000c7a011', 'Are the vines pruned?', 'Two rows left.')]),
    thread(TWO, 'The netting', [ask('tm-0000c7a021', 'Is the netting up?', 'Up on the south side.')]),
  ] }))
  await boot()
  expect((await call('PUT', '/api/config', { experimental: { threads_sweep: true } })).status).toBe(200)
  expect((await call('PUT', '/api/config', { experimental_on: { [SWEEP_ID]: SINCE } })).status).toBe(200)
}, 60_000)

afterAll(async () => {
  await forgetSweepBatches()
  await call('PUT', '/api/config', { experimental: { threads_sweep: false } }).catch(() => {})
  await stopServer()
})

describe('the Undo of a sweep batch across a restart of the server', () => {
  it('a data home with no batch file answers an unknown batch 410 in words', async () => {
    expect(await onDisk()).toBeNull()
    const res = await call('POST', '/api/v1/org/threads-sweep/undo', { batch: 'sb-0000000000000000' })
    expect(res.status).toBe(410)
    expect(JSON.stringify(await res.json())).toMatch(/undo_gone.*Too late to undo: no batch by that id is kept/)
  })

  it('batch, restart on the same data home, undo: every mark is back and the file is gone', async () => {
    const before = await marks()
    expect(before).toEqual({ [ONE]: [undefined], [TWO]: [undefined] })
    const batch = await ackOlder()
    expect(Object.values(await marks()).flat().every(Boolean)).toBe(true)
    // On disk before the answer went: what a server that starts after this one reads.
    expect((await onDisk())?.map((b) => b.id)).toEqual([batch])

    await restart()
    expect((await onDisk())?.map((b) => b.id)).toEqual([batch])
    const res = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ cards: 2, answers: 2, gone: 0 })
    expect(await marks()).toEqual(before)
    // Used: cleaned, and a second Undo says so.
    expect(await onDisk()).toBeNull()
    const again = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(again.status).toBe(410)
    expect(JSON.stringify(await again.json())).toMatch(/Too late to undo/)
  }, 60_000)

  it('a batch whose 15 minutes ran out while the server was down says so, changes nothing and is cleaned', async () => {
    const batch = await ackOlder()
    const read = await marks()
    await stopServer()
    // The file as it would stand 15 minutes and a second later (the server is down: nothing else writes it).
    const kept = JSON.parse(await fs.readFile(sweepBatchesFile(), 'utf8')) as { v: number; batches: Array<{ at: number }> }
    for (const b of kept.batches) b.at -= SWEEP_BATCH_MS + 1000
    await fs.writeFile(sweepBatchesFile(), JSON.stringify(kept))
    await boot()

    const late = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(late.status).toBe(410)
    expect(JSON.stringify(await late.json())).toMatch(/undo_gone.*15 minutes ran out/)
    expect(await marks()).toEqual(read)
    expect(await onDisk()).toBeNull()
  }, 60_000)

  it('an Undo cut off after the first of two nodes: the batch is still kept, the next Undo writes the rest, every mark back exactly once', async () => {
    const hops = (await ensureProjectLead('Hop yard')).id
    const THREE = 'th-0000000c7a03'
    const FOUR = 'th-0000000c7a04'
    await store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, thread(THREE, 'The trellis', [ask('tm-0000c7a031', 'Is the trellis mended?', 'One post left.')])] }, out: undefined }))
    await store.writeThreadsFor(hops, (cur) => ({ file: { ...cur, threads: [...cur.threads, thread(FOUR, 'The hop bines', [ask('tm-0000c7a041', 'Are the bines strung?', 'Strung to the top wire.')])] }, out: undefined }))
    const whole = async () => Object.fromEntries(await Promise.all([node, hops].map(async (n) => [n, (await store.readThreads(n)).threads] as const)))
    const before = await whole()

    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'all' })
    expect(res.status).toBe(200)
    const { batch } = (await res.json()) as { batch: string }
    const kept = (JSON.parse(await fs.readFile(sweepBatchesFile(), 'utf8')) as { batches: Array<{ id: string; read: SweepRead[] }> }).batches.find((b) => b.id === batch)!
    expect([...new Set(kept.read.map((r) => r.task))].sort()).toEqual([node, hops].sort())
    expect(await whole()).not.toEqual(before)

    // The Undo wrote its first node, and the process died before anything else: that node's write as
    // the route makes it, the file untouched, then a server started on the same data home.
    await store.writeThreadsFor(node, (cur) => ({ file: undoOlderIn(cur, kept.read.filter((r) => r.task === node), new Date().toISOString(), 'human').file, out: undefined }))
    await restart()
    expect((await onDisk())?.map((b) => b.id)).toEqual([batch])

    const undo = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
    expect(undo.status).toBe(200)
    // Only the node not written yet is counted: the first one's rows changed nothing this time.
    expect(await undo.json()).toMatchObject({ cards: 1, answers: 1, gone: 0 })
    expect(await whole()).toEqual(before)
    expect(await onDisk()).toBeNull()
    expect((await call('POST', '/api/v1/org/threads-sweep/undo', { batch })).status).toBe(410)
    expect(await whole()).toEqual(before)
  }, 60_000)

  it.each([
    ['the disk refuses the file (its place is a folder)', async () => { await fs.mkdir(sweepBatchesFile(), { recursive: true }) }, async () => expect((await fs.stat(sweepBatchesFile())).isDirectory()).toBe(true)],
    ['a newer release wrote the file', async () => { await fs.writeFile(sweepBatchesFile(), NEWER) }, async () => expect(await fs.readFile(sweepBatchesFile(), 'utf8')).toBe(NEWER)],
  ])('%s: the act still answers 200, its Undo takes every mark back from memory, and what is on disk is as it was', async (_name, put, same) => {
    const ids = (await store.threadTaskIds()).filter(Boolean)
    const whole = async () => Promise.all(ids.map(async (n) => (await store.readThreads(n)).threads))
    const before = await whole()
    await fs.rm(sweepBatchesFile(), { recursive: true, force: true })
    await put()
    try {
      const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'all' })
      expect(res.status).toBe(200)
      const out = (await res.json()) as { batch: string; cards: number }
      expect(out.cards).toBe(2)
      expect(await whole()).not.toEqual(before)
      await same()
      // An id nobody kept, with the file unreadable: 410 in words, never a 500.
      const none = await call('POST', '/api/v1/org/threads-sweep/undo', { batch: 'sb-0000000000000001' })
      expect(none.status).toBe(410)
      const undo = await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch })
      expect(undo.status).toBe(200)
      expect(await undo.json()).toMatchObject({ cards: 2, gone: 0 })
      expect(await whole()).toEqual(before)
      await same()
      expect((await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch })).status).toBe(410)
    } finally { await fs.rm(sweepBatchesFile(), { recursive: true, force: true }) }
  }, 60_000)
})
