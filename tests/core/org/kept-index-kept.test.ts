/**
 * The index of what is kept from a reader (src/core/org/thread-kept-read.ts keptIndexFor) is read once and kept until a
 * private task's threads or the tasks change: a thread written on a private task, or a new task list, renews it at the
 * next call. So an event to a program's socket costs the cut alone: no task's threads are read for it. On both stores, the threads
 * written through the store's own door. Made-up garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-kept-index-kept'))

// A task with a hold keeps its threads from every other task; the store hands one list per version, as orgTaskView does.
const T = vi.hoisted(() => ({ P: 'mrose0bd-0001', L: 'mfence00-0002', list: [] as Array<{ id: string; sync_hold?: object }> }))
vi.mock('../../../src/core/org/org-store.js', async (orig) => ({ ...(await orig<object>()), orgTaskView: async () => T.list }))
vi.mock('../../../src/core/org/thread-popup.js', async (orig) => ({ ...(await orig<object>()), keptFromViewer: async () => (owner: string) => !!T.list.find((t) => t.id === owner)?.sync_hold }))
// How often the store read a task's threads: a kept index reads none.
const reads = vi.hoisted(() => ({ n: 0 }))
vi.mock('../../../src/core/org/threads-store.js', async (orig) => {
  const m = await orig<typeof import('../../../src/core/org/threads-store.js')>()
  return { ...m, readThreads: (n: string) => { reads.n++; return m.readThreads(n) } }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { keptIndexFor, keptListWords, keptOut } from '../../../src/core/org/thread-kept-read.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

const { P, L } = T
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const at = new Date(Date.now() - 3_600_000).toISOString()
const card = (id: string, title: string) => ({ id, title, titled: true, state: 'wip', by: `task:${P}`, createdAt: at, updatedAt: at, messages: [{ id: `tm-${id.slice(3)}`, at, text: `${title}, by the gate.` }] })
const EVENT = { taskId: P, task: { id: P, title: 'Rose bed', phase: 'IN_PROGRESS', user_status: { state: 'needs', ask: 'Slate or wood for the pond lid?' } } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never)
    await fsp.writeFile(path.join(dir, `${P}.json`), JSON.stringify({ version: 1, taskId: P, threads: [card('th-aaaaaaaaaaa1', 'Lid over the pond')] }))
    if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(P) }
    T.list = [{ id: P, sync_hold: { state: 'private' } }, { id: L }]
  })

  it('is kept while nothing changes, and renewed by a thread written on the private task or a new task list', async () => {
    const first = await keptIndexFor(L)
    expect(await keptIndexFor(L)).toBe(first)
    await writeThreadsFor(P, (cur) => ({ file: { ...cur, threads: [...cur.threads, card('th-aaaaaaaaaaa2', 'Heron at dawn') as never] }, out: null }))
    const written = (await keptIndexFor(L))!
    expect(written).not.toBe(first)
    expect(written.threads.has('th-aaaaaaaaaaa2')).toBe(true)
    // A task made private (a new list from the store): the next call reads it.
    const Q = 'mpond00e-0003'
    T.list = [...T.list, { id: Q }]
    expect((await keptIndexFor(L))).not.toBe(written)
  })

  it('a task made private is kept at the very next event, with no wait for the kept index to age', async () => {
    const Q = 'mpond00e-0003', about = { taskId: Q, task: { id: Q, title: 'Pond', user_status: { state: 'needs', ask: 'Frogs or fish?' } } }
    T.list = [...T.list, { id: Q }]
    expect(keptOut(about, await keptIndexFor(''))).toBe(about)
    // Marked private: the store hands a new list, so the next event's index is read again.
    T.list = T.list.map((t) => (t.id === Q ? { ...t, sync_hold: { state: 'private' } } : t))
    expect(keptOut(about, await keptIndexFor(''))).toEqual({ taskId: Q, task: { id: Q, title: 'Pond', user_status: { state: 'needs' }, kept_private: keptListWords(Q) } })
  })

  it('once read, an event reads no task\'s threads again: it costs the cut alone', async () => {
    await keptIndexFor('')
    const N = 5_000, before = reads.n
    const t0 = performance.now()
    for (let i = 0; i < N; i++) keptOut(EVENT, await keptIndexFor(''))
    const ms = (performance.now() - t0) / N
    console.log(`kept index, kept: ${ms.toFixed(4)} ms per event`) // wall-clock-ok: printed for the record, never asserted
    expect(reads.n - before).toBe(0)
  })
})
