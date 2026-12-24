/**
 * The id of a thread that moved to another task and was merged there before a merge kept the id
 * (2026-11-27) is written onto the thread it joined, from the pointer the task it left still
 * holds (src/core/org/thread-merged-ids.ts keepOldMergedIds, threads-model.ts keepMergedIds).
 *
 * 2026-11-29, real use: a task wrote a card line with the id of a thread its lead had moved to it
 * and merged four days before; the line was refused as naming no thread of its own.
 *
 * Pure rule first, then the pass through the real store on both ways threads are kept, seeded with
 * files as an older build left them.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-merged-ids'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import * as store from '../../../src/core/org/threads-store.js'
import { keepMergedIds, THREAD_WAS_MAX, threadIdNow, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { keepOldMergedIds } from '../../../src/core/org/thread-merged-ids.js'

// Hours ago, never a fixed date: a closed thread is deleted after its week.
const T0 = Date.now() - 3 * 3600_000
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** One of his asks as a stored thread. */
function asked(id: string, text: string, over: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: text, titled: true, state: 'working',
    messages: [{ id: `tm-${id.slice(3)}01`, at: iso(0), text, via: 'chat' }],
    createdAt: iso(0), updatedAt: iso(5), ...over,
  } as OrgThread
}

/** What the task a thread left keeps of it: closed, pointing where it went and at the thread it joined there. */
function pointer(id: string, from: string, to: string, merged?: string): OrgThread {
  return {
    id, title: 'moved on', titled: true, state: 'pending', messages: [], createdAt: iso(0), updatedAt: iso(12), by: `task:${from}`,
    closed: { how: 'dropped', at: iso(12), by: `task:${from}`, told: true },
    movedTo: { task: to, title: 'Shed repairs', at: iso(12), by: `task:${from}`, kind: 'hand', why: 'merged there', ...(merged ? { merged } : {}) },
  } as OrgThread
}

const file = (taskId: string, threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId, threads } as ThreadsFile)

describe('keepMergedIds: an id merged here before merges kept it', () => {
  const here = file('shed', [asked('th-b00001', 'the shed door sticks'), asked('th-b00002', 'which paint for the fence?')])

  it('goes onto the thread it joined, and then names it', () => {
    const r = keepMergedIds(here, [{ id: 'th-a00001', into: 'th-b00001' }])
    expect(r.added).toEqual([{ id: 'th-a00001', into: 'th-b00001' }])
    expect(r.file.threads.find((t) => t.id === 'th-b00001')?.was).toEqual(['th-a00001'])
    expect(threadIdNow(r.file, 'th-a00001')).toBe('th-b00001')
    // A record, not news: nothing else of the thread moved, and the other thread is the same object.
    const { was: _was, ...rest } = r.file.threads[0]!
    expect(rest).toEqual(here.threads[0])
    expect(r.file.threads[1]).toBe(here.threads[1])
  })

  it('a second pass adds nothing and hands the same file back', () => {
    const once = keepMergedIds(here, [{ id: 'th-a00001', into: 'th-b00001' }]).file
    const twice = keepMergedIds(once, [{ id: 'th-a00001', into: 'th-b00001' }])
    expect(twice.added).toEqual([])
    expect(twice.file).toBe(once)
  })

  it('goes after the ids a later merge kept', () => {
    const kept = file('shed', [asked('th-b00001', 'the shed door sticks', { was: ['th-b00009'] })])
    expect(keepMergedIds(kept, [{ id: 'th-a00001', into: 'th-b00001' }]).file.threads[0]!.was).toEqual(['th-b00009', 'th-a00001'])
  })

  it('follows the thread it joined when that one was merged on since', () => {
    const later = file('shed', [asked('th-b00002', 'which paint for the fence?', { was: ['th-b00001'] })])
    const r = keepMergedIds(later, [{ id: 'th-a00001', into: 'th-b00001' }])
    expect(r.added).toEqual([{ id: 'th-a00001', into: 'th-b00002' }])
    expect(threadIdNow(r.file, 'th-a00001')).toBe('th-b00002')
  })

  it('leaves alone an id a thread here still has, a thread that is not here, and a full list', () => {
    // It moved in and was never merged (the merge was refused): the thread is open under its own id.
    const open = file('shed', [...here.threads, asked('th-a00001', 'the gate latch')])
    expect(keepMergedIds(open, [{ id: 'th-a00001', into: 'th-b00001' }]).added).toEqual([])
    expect(keepMergedIds(here, [{ id: 'th-a00001', into: 'th-b0ffee' }]).added).toEqual([])
    const full = file('shed', [asked('th-b00001', 'the shed door sticks', { was: Array.from({ length: THREAD_WAS_MAX }, (_, i) => `th-f${String(i).padStart(5, '0')}`) })])
    const r = keepMergedIds(full, [{ id: 'th-a00001', into: 'th-b00001' }])
    expect(r.added).toEqual([])
    expect(r.file).toBe(full)
  })

  it('writes the title a merged thread had onto the id kept without one, and never over one that is kept', () => {
    const was = { by: 'task:shed', at: iso(12), title: 'Do we answer the neighbour about the fence?' } as const
    const kept = file('shed', [
      asked('th-b00001', 'the shed door sticks', { was: ['th-a00001'], wasBy: { 'th-a00001': { by: 'task:shed', at: iso(11) } } }),
      // The merged thread's own record, still here for its week.
      { ...pointer('th-a00001', 'shed', 'shed'), movedTo: undefined, mergedInto: { id: 'th-b00001', title: 'the shed door sticks', by: 'task:shed', at: iso(11) } } as OrgThread,
    ])
    const r = keepMergedIds(kept, [{ id: 'th-a00001', into: 'th-b00001', was }])
    expect(r.file.threads[0]!.wasBy).toEqual({ 'th-a00001': { by: 'task:shed', at: iso(11), title: was.title } })
    expect(r.file.threads[0]!.updatedAt).toBe(iso(5))
    expect(keepMergedIds(r.file, [{ id: 'th-a00001', into: 'th-b00001', was: { ...was, title: 'other words' } }]).file).toBe(r.file)
  })

  it('takes several ids for one thread and for different threads in one pass', () => {
    const r = keepMergedIds(here, [{ id: 'th-a00001', into: 'th-b00001' }, { id: 'th-a00002', into: 'th-b00001' }, { id: 'th-a00003', into: 'th-b00002' }])
    expect(r.added).toHaveLength(3)
    expect(r.file.threads.map((t) => t.was)).toEqual([['th-a00001', 'th-a00002'], ['th-a00003']])
  })
})

async function seed(taskId: string, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads }))
}
const wasOf = async (taskId: string, id: string) => (await store.readThreads(taskId)).threads.find((t) => t.id === id)?.was

describe.each([['the JSON files', false], ['the database', true]] as const)('keepOldMergedIds on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    // The files an older build left: two tasks handed threads to `shed`, which merged them.
    await seed('garden-lead', [
      asked('th-a00009', 'when do the bulbs go in?'),
      pointer('th-a00001', 'garden-lead', 'shed', 'th-b00001'),
      pointer('th-a00002', 'garden-lead', 'shed', 'th-b00001'),
      // Moved, never merged: open on `shed` under its own id.
      pointer('th-a00004', 'garden-lead', 'shed'),
      // Its target is on a task that keeps no threads any more.
      pointer('th-a00005', 'garden-lead', 'gone-task', 'th-d00001'),
    ])
    await seed('fence-lead', [
      pointer('th-c00001', 'fence-lead', 'shed', 'th-b00002'),
      // A merge made since the id is kept: the thread it joined holds it already.
      pointer('th-c00002', 'fence-lead', 'shed', 'th-b00003'),
    ])
    await seed('shed', [
      asked('th-b00001', 'the shed door sticks'),
      asked('th-b00002', 'which paint for the fence?', { closed: { how: 'acked', at: iso(30), by: 'human' } } as Partial<OrgThread>),
      asked('th-b00003', 'is the roof felt dry?', { was: ['th-c00002'] }),
      asked('th-a00004', 'the gate latch'),
    ])
    _resetThreadsBackendForTesting(onDb)
    expect(await useThreadsDb()).toBe(onDb)
  })

  // The database's waiting file writes go out before the next test removes the home.
  afterEach(async () => { await flushThreadsExports().catch(() => {}) })

  afterAll(async () => {
    _resetThreadsBackendForTesting(undefined)
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
  })

  it('writes each pointer\'s id on the thread it joined, open or closed, and the id then names that thread', async () => {
    expect(threadIdNow(await store.readThreads('shed'), 'th-a00001')).toBe('th-a00001')
    // Three ids, and the title of th-c00002, whose id its merge kept without one.
    expect(await keepOldMergedIds()).toEqual({ tasks: 1, added: 4 })
    expect((await store.readThreads('shed')).threads.find((t) => t.id === 'th-b00003')?.wasBy?.['th-c00002']?.title).toBe('moved on')
    expect(await wasOf('shed', 'th-b00001')).toEqual(['th-a00001', 'th-a00002'])
    expect(await wasOf('shed', 'th-b00002')).toEqual(['th-c00001'])
    // With the title each had, which its pointer loses after a week.
    expect((await store.readThreads('shed')).threads.find((t) => t.id === 'th-b00001')?.wasBy?.['th-a00001']?.title).toBe('moved on')
    const now = await store.readThreads('shed')
    expect(threadIdNow(now, 'th-a00001')).toBe('th-b00001')
    expect(threadIdNow(now, 'th-a00002')).toBe('th-b00001')
    expect(threadIdNow(now, 'th-c00001')).toBe('th-b00002')
  })

  it('leaves the rest as it was: a merge that kept its id, a thread never merged, the tasks the threads left', async () => {
    const before = { garden: await store.readThreads('garden-lead'), fence: await store.readThreads('fence-lead') }
    await keepOldMergedIds()
    expect(await wasOf('shed', 'th-b00003')).toEqual(['th-c00002'])
    expect(await wasOf('shed', 'th-a00004')).toBeUndefined()
    expect((await store.readThreads('garden-lead')).threads).toEqual(before.garden.threads)
    expect((await store.readThreads('fence-lead')).threads).toEqual(before.fence.threads)
    // What the thread says, and when it last moved, is as it was: no card changes for him.
    const door = (await store.readThreads('shed')).threads.find((t) => t.id === 'th-b00001')!
    expect(door).toMatchObject({ state: 'working', updatedAt: iso(5), title: 'the shed door sticks' })
    expect(door.messages).toHaveLength(1)
  })

  it('a thread merged on its own task goes onto the thread it joined where that one lives now', async () => {
    const merged = (id: string, into: string, title: string) => ({ ...pointer(id, 'hedge', 'hedge'), title, movedTo: undefined, mergedInto: { id: into, title: 'x', by: 'task:hedge', at: iso(12) } }) as unknown as OrgThread
    // Merged into th-b00001 on `hedge`, whose copy moved to `shed` since and still lists it.
    await seed('hedge', [merged('th-e00001', 'th-b00001', 'Do we answer Rowan?'), { ...pointer('th-b00001', 'hedge', 'shed'), was: ['th-e00001'] } as OrgThread])
    await keepOldMergedIds()
    expect((await store.readThreads('shed')).threads.find((t) => t.id === 'th-b00001')?.wasBy?.['th-e00001']?.title).toBe('Do we answer Rowan?')
    expect((await store.readThreads('hedge')).threads.find((t) => t.id === 'th-b00001')?.wasBy).toBeUndefined()
  })

  it('a second pass writes nothing', async () => {
    await keepOldMergedIds()
    const after = await store.readThreads('shed')
    expect(await keepOldMergedIds()).toEqual({ tasks: 0, added: 0 })
    expect((await store.readThreads('shed')).threads).toEqual(after.threads)
  })
})
