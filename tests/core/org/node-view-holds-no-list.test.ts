/**
 * A kept Threads view (src/core/org/node-view.ts) holds no task list. Every task write gives a new
 * list, and each list carries what was worked out of it while it lives (its tree index, a status
 * pass's board facts, the threads-above context: some 15 to 25 MB on a real board). A kept view
 * held the list it was last checked on, and the row diff kept from that list held the next one, so
 * one view nobody read held every list after it, for up to the ten minutes a view is kept (found
 * behind a heap that doubled in the two minutes after a Mac wake, 2026-12-16, while status passes
 * wrote 49 and 44 tasks, each write a new list).
 *
 * Here one lead's view is read after every write and another's is left unread: node-view.ts holds
 * at most its few recent lists, the old lists are collected, and the unread view, checked at last
 * on a list far newer than any it held, still holds where nothing around it changed (no view
 * computed, no tree walked) and is computed again where something did.
 *
 * What's real: the task store, the threads store, node-view.ts. Mocked: the constants (a temp home).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-node-view-holds-no-list'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { Task } from '../../../src/core/types.js'
import { addTasksBulk, taskStoreSnapshot, updateTaskRaw } from '../../../src/core/task-manager.js'
import { writeThreadsFor } from '../../../src/core/org/threads-store.js'
import { nodeThreadsView, nodeViewStats, _forgetNodeViewsForTesting, _nodeViewListsHeldForTesting, _nodeViewMissesForTesting, _nodeViewAroundWhyForTesting } from '../../../src/core/org/node-view.js'
import { nodeViewReaderCounts } from '../../../src/core/org/node-view-readers.js'
import { treeShapeBuilds } from '../../../src/core/task-tree-index.js'
import { RACY_MS } from '../../../src/utils/json-kept.js'

const AT = new Date(Date.now() - 86_400_000).toISOString()
const WRITES = 30
/** The lists node-view.ts may hold (its RECENT_LISTS). */
const RECENT = 4
/** Tasks in no node's tree. */
const FAR = 40

// The clock: real time moved on by `offset`, so a threads file just written is past the store's
// racy window and is not read back again (as tests/core/org/node-view-races.test.ts does).
let offset = 0
const realNow = Date.now
const now = () => realNow() + offset

const needs = (ask: string) => ({ state: 'needs', source: 'session', ask, at: AT })
const row = (id: string, extra: Record<string, unknown>) => ({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', status: 'todo', created_at: AT, ...extra })

async function threadOn(node: string, task: string, ask: string): Promise<void> {
  await writeThreadsFor(node, (cur) => ({
    file: { ...cur, threads: [{ id: `th-${node}`, title: ask, state: 'needs', ask, tasks: [task], askOwner: { task, ask, at: AT, by: `task:${node}` }, messages: [{ id: `tm-${node}`, at: AT, text: ask, via: 'chat' }], createdAt: AT, updatedAt: AT }] as never },
    out: null,
  }))
}

beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(now)
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await addTasksBulk([
    row('vp-grove', { title: 'Grove VP', org_role: 'lead', project: 'Grove' }),
    row('grove-a', { title: 'Prune the pear trees', project: 'Grove', parent_task_id: 'vp-grove', user_status: needs('Prune the pears this week?') }),
    row('grove-b', { title: 'Mulch the apple rows', project: 'Grove', parent_task_id: 'vp-grove' }),
    row('vp-mill', { title: 'Mill VP', org_role: 'lead', project: 'Mill' }),
    row('mill-a', { title: 'Mend the mill roof', project: 'Mill', parent_task_id: 'vp-mill', user_status: needs('Mend the roof before the rains?') }),
    row('far-plot', { title: 'A plot in no grove', project: 'Elsewhere' }),
    // A board larger than any node's rows around: a check that read the board would show.
    ...Array.from({ length: FAR }, (_, i) => row(`far-${i}`, { title: `Plot ${i}`, project: 'Elsewhere' })),
  ] as never)
  await threadOn('vp-grove', 'grove-a', 'Prune the pears this week?')
  await threadOn('vp-mill', 'mill-a', 'Mend the roof before the rains?')
  offset += RACY_MS + 50
})
afterAll(async () => {
  vi.restoreAllMocks()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a kept Threads view holds no task list', () => {
  it('after many writes the old lists are not held, and the unread view is still checked right', async () => {
    _forgetNodeViewsForTesting()
    const grove = await nodeThreadsView('vp-grove')
    expect(grove.threads[0]?.askedIn?.task, 'the view read the rows around the node').toBe('grove-a')
    await nodeThreadsView('vp-mill')

    const lists: Array<WeakRef<readonly Task[]>> = []
    for (let i = 0; i < WRITES; i++) {
      await updateTaskRaw('far-plot', { title: `A plot in no grove ${i}` } as never)
      lists.push(new WeakRef(await taskStoreSnapshot()))
      await nodeThreadsView('vp-mill')
      expect(_nodeViewListsHeldForTesting(), `write ${i}: lists node-view.ts holds`).toBeLessThanOrEqual(RECENT)
    }

    // Bun's collector (the tests run on Bun): every list but the last few is gone.
    const gc = (globalThis as { Bun?: { gc(full: boolean): void } }).Bun?.gc
    expect(typeof gc, 'Bun.gc, to tell a held list from a collected one').toBe('function')
    for (let round = 0; round < 2; round++) { await new Promise((r) => setTimeout(r, 0)); gc!(true) }
    await new Promise((r) => setTimeout(r, 0))
    const old = lists.slice(0, WRITES - RECENT - 1)
    const alive = old.filter((ref) => ref.deref() !== undefined).length
    // A collector that scans the stack may keep one or two by chance; held lists keep all of them.
    expect(alive, `of the ${old.length} oldest lists, still alive`).toBeLessThanOrEqual(2)

    // The unread view, its last list long gone: nothing around it changed, so it holds, with no tree walk.
    const before = { ...nodeViewStats(), shapes: treeShapeBuilds() }
    expect(await nodeThreadsView('vp-grove'), 'the kept view').toBe(grove)
    expect(nodeViewStats().computed - before.computed, 'views computed').toBe(0)
    expect(treeShapeBuilds() - before.shapes, 'tree shapes built').toBe(0)
    expect(nodeViewStats().rowsChecked - before.rowsChecked, 'rows compared: its own rows around, never the board').toBeLessThanOrEqual(5)
    // Checked row by row at their places (the memory sample's nodeViewAround `place`), no tree read again.
    expect(nodeViewStats().aroundPlace - before.aroundPlace, 'checked by place').toBe(1)
    expect(nodeViewStats().aroundTree - before.aroundTree, 'trees read again').toBe(0)

    // A write to a task around it, many lists after: computed again, from the new row.
    await nodeThreadsView('vp-grove')
    for (let i = 0; i < RECENT + 2; i++) {
      await updateTaskRaw('far-plot', { title: `Another plot ${i}` } as never)
      await nodeThreadsView('vp-mill')
    }
    await updateTaskRaw('grove-a', { user_status: { state: 'working', source: 'session', at: new Date().toISOString() } } as never)
    for (let i = 0; i < RECENT + 2; i++) {
      await updateTaskRaw('far-plot', { title: `A third plot ${i}` } as never)
      await nodeThreadsView('vp-mill')
    }
    const c0 = { computed: nodeViewStats().computed, shapes: treeShapeBuilds(), around: _nodeViewMissesForTesting().around ?? 0, state: _nodeViewAroundWhyForTesting()['user_status.state'] ?? 0 }
    const changed = await nodeThreadsView('vp-grove')
    expect(changed, 'a view of the new row').not.toBe(grove)
    // Counted by what moved (the memory sample's nodeViewAround `miss`): a row around it.
    expect((_nodeViewMissesForTesting().around ?? 0) - c0.around, 'misses for a row around it').toBe(1)
    // And which of its fields moved (the sample's aroundWhy): it stopped asking.
    expect((_nodeViewAroundWhyForTesting()['user_status.state'] ?? 0) - c0.state, 'around misses for its user_status.state').toBe(1)
    expect(nodeViewStats().computed - c0.computed, 'views computed after a write around it').toBe(1)
    expect(treeShapeBuilds() - c0.shapes, 'tree shapes built: the tree kept its shape').toBe(0)

    // A task added under it, many lists after (the tree's shape moved): its rows around are read again.
    expect(await nodeThreadsView('vp-grove'), 'kept again').toBe(changed)
    await addTasksBulk([row('grove-c', { title: 'Stake the young plums', project: 'Grove', parent_task_id: 'vp-grove', user_status: needs('Stake the plums now?') })] as never)
    for (let i = 0; i < RECENT + 2; i++) {
      await updateTaskRaw('far-plot', { title: `A fourth plot ${i}` } as never)
      await nodeThreadsView('vp-mill')
    }
    const c1 = nodeViewStats()
    const by1 = nodeViewReaderCounts().web
    expect(await nodeThreadsView('vp-grove', { reader: 'web' }), 'a view of the new tree').not.toBe(changed)
    expect(nodeViewStats().computed - c1.computed, 'views computed after the tree moved').toBe(1)
    // The one way that reads the tree again, counted with its time (nodeViewAround `tree`).
    expect(nodeViewStats().aroundTree - c1.aroundTree, 'trees read again after the tree moved').toBe(1)
    expect(nodeViewStats().aroundTreeMs).toBeGreaterThanOrEqual(c1.aroundTreeMs)
    // And under the reader that asked, with its time (node-view-readers.ts).
    const by = nodeViewReaderCounts().web
    expect(by.tree - by1.tree, 'trees read again, by reader').toBe(1)
    expect(by.treeMs, 'and their time').toBeGreaterThan(by1.treeMs)
  })

  it('views computed one after another, each on the list of its own write, keep none of those lists', async () => {
    _forgetNodeViewsForTesting()
    await addTasksBulk(Array.from({ length: WRITES }, (_, i) => [
      row(`vp-${i}`, { title: `Barn VP ${i}`, org_role: 'lead', project: `Barn ${i}` }),
      row(`barn-${i}`, { title: `Paint barn ${i}`, project: `Barn ${i}`, parent_task_id: `vp-${i}`, user_status: needs(`Paint barn ${i} red?`) }),
    ]).flat() as never)
    for (let i = 0; i < WRITES; i++) await threadOn(`vp-${i}`, `barn-${i}`, `Paint barn ${i} red?`)
    offset += RACY_MS + 50
    const lists: Array<WeakRef<readonly Task[]>> = []
    const views: unknown[] = []
    for (let i = 0; i < WRITES; i++) {
      await updateTaskRaw('far-plot', { title: `A plot beside barn ${i}` } as never)
      lists.push(new WeakRef(await taskStoreSnapshot()))
      const view = await nodeThreadsView(`vp-${i}`)
      expect(view.threads[0]?.askedIn?.task, 'the view read the rows around the node, by id').toBe(`barn-${i}`)
      views.push(view)
    }
    const gc = (globalThis as { Bun?: { gc(full: boolean): void } }).Bun!.gc
    for (let round = 0; round < 2; round++) { await new Promise((r) => setTimeout(r, 0)); gc(true) }
    await new Promise((r) => setTimeout(r, 0))
    const old = lists.slice(0, WRITES - RECENT - 1)
    expect(old.filter((ref) => ref.deref() !== undefined).length, `of the ${old.length} oldest lists, still alive`).toBeLessThanOrEqual(2)
    expect(views).toHaveLength(WRITES)
  })

  it("a view read on the store's list and on a list filtered from it, in turns, reads the tree again once, not at every turn, and still sees a row around it change", async () => {
    // The store's list and orgTaskView's list without test-run tasks have two tree shapes and take
    // turns: each turn read the whole tree around the node again (2026-12-17 on the Mac: 61 such
    // reads in ten minutes with no tree shape built). Same rows on both: checked at their places.
    _forgetNodeViewsForTesting()
    const TURNS = 6
    const listOf = async (turn: number) => {
      const now = await taskStoreSnapshot()
      return turn % 2 === 0 ? now.filter((t) => t.id !== 'far-0') : now
    }
    const first = await nodeThreadsView('vp-grove', { tasks: await listOf(1) })
    const s0 = nodeViewStats()
    for (let turn = 0; turn < TURNS; turn++) {
      // A new list of each kind every turn, as each task write gives.
      await updateTaskRaw('far-plot', { title: `A plot for turn ${turn}` } as never)
      expect(await nodeThreadsView('vp-grove', { tasks: await listOf(turn) }), `turn ${turn}: the kept view`).toBe(first)
    }
    expect(nodeViewStats().computed - s0.computed, 'views computed').toBe(0)
    expect(nodeViewStats().aroundTree - s0.aroundTree, 'trees read again: once, for the new pair of shapes').toBe(1)
    expect(nodeViewStats().aroundPlace - s0.aroundPlace, 'the other turns: checked at their places').toBe(TURNS - 1)

    // A row around it changes (the tree keeps its shape) and the next read is on the other kind of list: computed again.
    await updateTaskRaw('grove-a', { user_status: needs('Prune the pears next week?') } as never)
    const s1 = nodeViewStats()
    expect(await nodeThreadsView('vp-grove', { tasks: await listOf(TURNS) }), 'a view of the changed row').not.toBe(first)
    expect(nodeViewStats().computed - s1.computed, 'views computed after a row around it changed').toBe(1)
  })
})
