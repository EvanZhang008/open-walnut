/**
 * The node view counts each read, computation and kept-view tree read under the reader that asked
 * (src/core/org/node-view-readers.ts), and the `node view readers` line says each reader's counts
 * since the last line: labels and numbers only, never a task id, a title or a path.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-readers'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _setRacyMsForTest } from '../../../src/utils/json-kept.js'
import { addTasksBulk } from '../../../src/core/task-manager.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { _forgetNodeViewsForTesting, nodeThreadsView } from '../../../src/core/org/node-view.js'
import { log } from '../../../src/logging/index.js'
import { sampleMemory } from '../../../src/core/observability/memory-ledger.js'
import { NODE_VIEW_READERS, NODE_VIEW_READERS_MESSAGE, nodeViewReaderCounts, readerCounts, takeReaderCounts } from '../../../src/core/org/node-view-readers.js'

const AT = new Date(Date.now() - 86_400_000).toISOString()

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  // A file written this moment is read each time, never kept: here it is kept at once, so a read after the first computes nothing.
  _setRacyMsForTest(-1e15)
  await addTasksBulk([
    { id: 'vp-grove', title: 'Grove VP', org_role: 'lead', project: 'Grove', phase: 'IN_PROGRESS', status: 'todo', created_at: AT },
    { id: 'grove-a', title: 'Prune the pear trees', project: 'Grove', parent_task_id: 'vp-grove', phase: 'IN_PROGRESS', status: 'todo', created_at: AT, user_status: { state: 'needs', source: 'session', ask: 'Prune the pears this week?', at: AT } },
  ] as never)
  await writeThreadsFor('vp-grove', (cur) => ({ file: { ...cur, threads: [{ id: 'th-prune', title: 'Pear pruning', state: 'needs', ask: 'Prune the pears this week?', tasks: ['grove-a'], askOwner: { task: 'grove-a', ask: 'Prune the pears this week?', at: AT, by: 'task:vp-grove' }, messages: [{ id: 'tm-prune', at: AT, text: 'Prune the pears?', via: 'chat' }], createdAt: AT, updatedAt: AT }] as never }, out: null }))
})
afterAll(async () => { _setRacyMsForTest(null); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('node view reads by reader', () => {
  it('counts each read under its reader, and a computation under the reader whose read made it', async () => {
    const { nodeViewStats } = await import('../../../src/core/org/node-view.js')
    takeReaderCounts()
    const before = nodeViewReaderCounts()
    const s0 = nodeViewStats()
    const first = await nodeThreadsView('vp-grove', { reader: 'web' })
    expect(first.threads[0]?.askedIn?.task).toBe('grove-a')
    await nodeThreadsView('vp-grove', { reader: 'web' })
    await nodeThreadsView('vp-grove', { reader: 'web' })
    await nodeThreadsView('vp-grove', { reader: 'status-pass' })
    await nodeThreadsView('vp-grove')
    const after = nodeViewReaderCounts()
    const s1 = nodeViewStats()
    const d = (r: keyof typeof after, k: 'reads' | 'computed') => after[r][k] - before[r][k]
    expect(d('web', 'reads')).toBe(3)
    expect(d('status-pass', 'reads')).toBe(1)
    expect(d('unlabeled', 'reads')).toBe(1)
    expect(d('web', 'computed'), 'the first read computes').toBeGreaterThanOrEqual(1)
    expect(after.web.computeMs).toBeGreaterThan(before.web.computeMs)
    // By reader, the counts add up to the shared view's own.
    const sum = (k: 'reads' | 'computed') => NODE_VIEW_READERS.reduce((n, r) => n + d(r, k), 0)
    expect(sum('reads')).toBe(s1.reads - s0.reads)
    expect(sum('computed')).toBe(s1.computed - s0.computed)
    // Once kept, a read by another reader computes nothing.
    expect(d('status-pass', 'computed') + d('unlabeled', 'computed'), 'the kept view answered').toBe(0)
  })

  it('two reads at once of one view: each its own read, the one computation under one of them', async () => {
    _forgetNodeViewsForTesting()
    const before = nodeViewReaderCounts()
    await Promise.all([nodeThreadsView('vp-grove', { reader: 'web' }), nodeThreadsView('vp-grove', { reader: 'held' })])
    const after = nodeViewReaderCounts()
    expect(['web', 'held'].map((r) => after[r as 'web'].reads - before[r as 'web'].reads)).toEqual([1, 1])
    expect(['web', 'held'].reduce((n, r) => n + after[r as 'web'].computed - before[r as 'web'].computed, 0)).toBe(1)
  })

  it('the threads above a node count under who asked for them', async () => {
    await addTasksBulk([
      { id: 'vp-creek', title: 'Creek VP', org_role: 'lead', project: 'Creek', phase: 'IN_PROGRESS', status: 'todo', created_at: AT },
      { id: 'creek-a', title: 'Clear the creek', threads_on: true, project: 'Creek', parent_task_id: 'vp-creek', phase: 'IN_PROGRESS', status: 'todo', created_at: AT },
    ] as never)
    await writeThreadsFor('creek-a', (cur) => ({ file: { ...cur, threads: [{ id: 'th-creek', title: 'Creek stones', state: 'needs', ask: 'Move the stones?', messages: [{ id: 'tm-creek', at: AT, text: 'The stones?', via: 'chat' }], createdAt: AT, updatedAt: AT }] as never }, out: null }))
    const readBy = async (run: () => Promise<unknown>) => {
      const before = nodeViewReaderCounts()
      await run()
      const after = nodeViewReaderCounts()
      return Object.fromEntries(NODE_VIEW_READERS.filter((r) => after[r].reads !== before[r].reads).map((r) => [r, after[r].reads - before[r].reads]))
    }
    const { poppedIndex, poppedThreadsFor } = await import('../../../src/core/org/thread-popup.js')
    expect(await readBy(async () => {
      expect((await poppedIndex({ onlyViewer: 'vp-creek', reader: 'above-list' })).byViewer.get('vp-creek')?.map((t) => t.id)).toEqual(['th-creek'])
    })).toEqual({ 'above-list': 1 })
    expect(await readBy(() => poppedThreadsFor('vp-creek', { reader: 'above-held' }))).toEqual({ 'above-held': 1 })
  })

  it('the line has a field per reader that read, each only numbers, and starts over after it', () => {
    readerCounts('recheck').reads += 1
    const since = takeReaderCounts()
    const labels = new Set<string>(NODE_VIEW_READERS)
    for (const [k, v] of Object.entries(since)) {
      expect(labels.has(k), k).toBe(true)
      expect(Object.keys(v!).sort()).toEqual(['computeMs', 'computed', 'reads', 'tree', 'treeMs'])
      for (const n of Object.values(v!)) expect(Number.isInteger(n), `${k}: ${n}`).toBe(true)
    }
    expect(since.recheck?.reads).toBe(1)
    expect(takeReaderCounts(), 'nothing read since the last line').toEqual({})
  })

  it('a computation that ends after the line that told its read is told by the next line', () => {
    takeReaderCounts()
    const by = readerCounts('held')
    by.reads += 1
    expect(takeReaderCounts().held).toMatchObject({ reads: 1, computed: 0 })
    by.computed += 1
    expect(takeReaderCounts().held).toMatchObject({ reads: 0, computed: 1 })
    by.computeMs += 40
    expect(takeReaderCounts().held).toMatchObject({ reads: 0, computed: 0, computeMs: 40 })
  })

  it('each memory sample writes the line, and none when nothing read since', () => {
    takeReaderCounts()
    const info = vi.spyOn(log.obs, 'info').mockImplementation(() => {})
    try {
      const lines = () => info.mock.calls.filter((c) => c[0] === NODE_VIEW_READERS_MESSAGE).map((c) => c[1])
      readerCounts('settle').reads += 2
      sampleMemory()
      expect(lines()).toEqual([{ settle: { reads: 2, computed: 0, computeMs: 0, tree: 0, treeMs: 0 } }])
      sampleMemory()
      expect(lines()).toHaveLength(1)
    } finally { info.mockRestore() }
  })

  it('a reader adds to the same counters every read (no object per read)', () => {
    expect(readerCounts('web')).toBe(readerCounts('web'))
    expect(readerCounts(undefined)).toBe(readerCounts('unlabeled'))
  })
})
