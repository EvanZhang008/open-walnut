/**
 * A host replica takes its leader's task order by moving only the rows out of place, and never
 * rewrites its whole store for an order or a registry (task-manager.ts applyTaskReplica,
 * replication/task-replica-order.ts).
 *
 * 2026-12-02/03, a dev host: the leader's whole-store writes move every row they change to the end
 * (INSERT OR REPLACE), the replica's row copies update in place, so 40 of 62 manifest rounds found
 * the orders apart, and each rewrote all ~8,500 rows: a 2 to 64 s hold of the host service's event
 * loop, which every session read of that host waited behind (GET /api/sessions/:id/history p95 4.8 s).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-task-replica-reorder', { CLOUD_MODE: true }))

import { WALNUT_HOME, TASKS_DIR } from '../../../src/constants.js'
import * as tm from '../../../src/core/task-manager.js'
import { closeDb, getDb } from '../../../src/core/task-db.js'
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js'
import { _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { syncTaskReplica, _resetTaskReplicaForTesting, type TaskReplicaDeps } from '../../../src/core/replication/task-replica.js'
import * as store from '../../../src/core/replication/task-replica-store.js'
import { rowsToReappend } from '../../../src/core/replication/task-replica-order.js'
import { _resetDeleteTombstonesForTesting } from '../../../src/core/task-queue.js'
import type { Task } from '../../../src/core/types.js'
import type { TaskReplicaRegistry } from '../../../src/core/task-manager.js'

const NOW = '2026-12-03T08:00:00.000Z'
const row = (id: string, extra: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local',
  session_ids: [], description: `about ${id}`, summary: '', note: '', created_at: NOW, updated_at: NOW, ...extra,
} as Task)

let primary: Task[] = []
let registry: TaskReplicaRegistry = { projects: {}, task_groups: {}, custom_tiers: [] }
const deps: TaskReplicaDeps = {
  view: async () => ({ tasks: primary, registry }),
  post: async (payload) => {
    const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
    const r = body.op === 'sync' ? await store.replicaSync(body) : body.op === 'status' ? await store.replicaStatus(body) : await store.replicaPut(body)
    return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error }
  },
}

/** The leader's whole-store write of a changed row: a new row object, moved to the end of its order. */
function leaderEditMovesToEnd(id: string, patch: Partial<Task>): void {
  const t = primary.find((x) => x.id === id)!
  primary = [...primary.filter((x) => x.id !== id), { ...t, ...patch }]
}

const rowids = (): Map<string, number> =>
  new Map((getDb()!.prepare('SELECT id, rowid AS r FROM tasks').all() as Array<{ id: string; r: number }>).map((x) => [x.id, x.r]))
const copyOrder = (): string[] => getDb()!.prepare('SELECT id FROM tasks ORDER BY rowid').pluck().all() as string[]

beforeEach(async () => {
  closeSessionDb()
  _resetSessionTrackerForTesting()
  closeDb()
  tm._resetForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(TASKS_DIR, { recursive: true })
  store._resetTaskReplicaStoreForTesting()
  _resetTaskReplicaForTesting()
  _resetDeleteTombstonesForTesting()
  registry = { projects: { Acme: { source: 'local', order_index: 0 } }, task_groups: {}, custom_tiers: [] }
  primary = Array.from({ length: 200 }, (_, i) => row(`t${String(i).padStart(3, '0')}`))
})

afterEach(() => {
  closeSessionDb()
  _resetSessionTrackerForTesting()
  closeDb()
  tm._resetForTesting()
})

describe('rowsToReappend: the rows to move to the end', () => {
  it.each([
    ['in order already', ['a', 'b', 'c'], ['a', 'b', 'c'], []],
    ['rows the leader moved to the end', ['a', 'b', 'c', 'd', 'e'], ['a', 'c', 'e', 'b', 'd'], ['b', 'd']],
    ['a row moved to the front moves every row after it', ['a', 'b', 'c'], ['c', 'a', 'b'], ['a', 'b']],
    ['rows the order does not name keep their order after it', ['x', 'a', 'b'], ['a', 'b'], ['x']],
    ['an id not in the copy is left out', ['a', 'b'], ['b', 'zz', 'a'], ['a']],
    ['a reversal moves all but the first', ['a', 'b', 'c'], ['c', 'b', 'a'], ['b', 'a']],
  ])('%s', (_name, current, order, moved) => {
    expect(rowsToReappend(current, order)).toEqual(moved)
    // The result always reaches the wanted order: the rows kept, then the moved ones.
    const kept = current.filter((id) => !moved.includes(id))
    const named = order.filter((id) => current.includes(id))
    expect([...kept, ...moved]).toEqual([...named, ...current.filter((id) => !named.includes(id))])
  })
})

describe('a replica takes the leader\'s order without rewriting its whole store', () => {
  it('rows the leader moved to the end are the only rows moved, and the copy ends in the leader\'s order', async () => {
    await syncTaskReplica(deps)
    expect(copyOrder()).toEqual(primary.map((t) => t.id))
    const before = rowids()
    const wholeWrites = tm._storeStatsForTesting().wholeStoreWrites
    leaderEditMovesToEnd('t010', { summary: 'edited on the leader' })
    leaderEditMovesToEnd('t120', { phase: 'IN_PROGRESS', status: 'in_progress' })
    leaderEditMovesToEnd('t050', { note: '- 08:05 moved' })
    // The edits arrive as row copies, then a manifest round brings the order.
    await syncTaskReplica(deps)
    await syncTaskReplica(deps)
    expect(copyOrder()).toEqual(primary.map((t) => t.id))
    const after = rowids()
    const movedRows = [...before].filter(([id, r]) => after.get(id) !== r).map(([id]) => id).sort()
    expect(movedRows).toEqual(['t010', 't050', 't120'])
    expect(tm._storeStatsForTesting().wholeStoreWrites - wholeWrites, 'a replica\'s copy never writes its whole store').toBe(0)
    expect((await tm.getTask('t120')).phase).toBe('IN_PROGRESS')
    expect((await tm.listTasks()).map((t) => t.id)).toEqual(primary.map((t) => t.id))
  })

  it('a moved row keeps every stored value byte for byte', async () => {
    primary[5] = row('t005', { note: 'line one\nline two \u{1F600}', field_at: { note: '2026-12-01T00:00:00.000Z' } } as Partial<Task>)
    await syncTaskReplica(deps)
    const read = () => getDb()!.prepare('SELECT * FROM tasks WHERE id = ?').get('t005')
    const stored = read()
    primary = [...primary.filter((t) => t.id !== 't005'), primary[5]]
    await syncTaskReplica(deps)
    expect(copyOrder().at(-1)).toBe('t005')
    expect(read()).toEqual(stored)
  })

  it('a registry change rewrites the registry tables, never a task row', async () => {
    await syncTaskReplica(deps)
    const before = rowids()
    const wholeWrites = tm._storeStatsForTesting().wholeStoreWrites
    registry = { ...registry, task_groups: { g_new: { label: 'New folder', project: 'Acme' } }, custom_tiers: [{ id: 'ct_now', label: 'Now' }] }
    await syncTaskReplica(deps)
    expect(rowids()).toEqual(before)
    expect(tm._storeStatsForTesting().wholeStoreWrites - wholeWrites).toBe(0)
    const groups = getDb()!.prepare('SELECT id, label FROM task_groups').all()
    expect(groups).toEqual([{ id: 'g_new', label: 'New folder' }])
  })

  it('the cached store takes the moved rows and the new registry in place: no full rebuild on the next read', async () => {
    await syncTaskReplica(deps)
    await tm.listTasks() // the cache is filled
    const scans = tm._storeStatsForTesting().fullScans
    leaderEditMovesToEnd('t030', { summary: 'edited on the leader' })
    leaderEditMovesToEnd('t007', { summary: 'edited too' })
    registry = { ...registry, task_groups: { g_new: { label: 'New folder', project: 'Acme' } } }
    await syncTaskReplica(deps)
    const listed = await tm.listTasks()
    expect(tm._storeStatsForTesting().fullScans, 'a registry or order round must not drop the whole cache').toBe(scans)
    // What the cache holds is what the copy holds.
    expect(listed.map((t) => t.id)).toEqual(copyOrder())
    expect(listed.find((t) => t.id === 't007')?.summary).toBe('edited too')
    expect((await tm.taskStoreForReplica()).registry.task_groups).toEqual({ g_new: { label: 'New folder', project: 'Acme' } })
  })

  it('applyTaskReplica calls no whole-store write on any path: rows, removals, an order, a registry', () => {
    // The class guard: a new path of the replica's apply that ends in writeStore is a full rewrite again.
    const src = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../src/core/task-manager.ts'), 'utf8') as string
    const at = src.indexOf('async function applyTaskReplicaNow(')
    const end = src.indexOf('\n}\n', at)
    expect(at).toBeGreaterThan(0)
    expect(src.slice(at, end)).not.toMatch(/\bwriteStore\(|\breadStore\(/)
  })

  it('the copy\'s order is read from the id index, never a walk of the whole table', async () => {
    // 2026-12-03 13:20Z on a dev host: `SELECT id FROM tasks ORDER BY rowid` walked all ~12,500 pages
    // of a 50 MB copy cold and held the service's loop 2.3 s inside the apply.
    primary = Array.from({ length: 30 }, (_, i) => row(`t${String(i).padStart(3, '0')}`))
    await syncTaskReplica(deps)
    leaderEditMovesToEnd('t004', { summary: 'moved' })
    await syncTaskReplica(deps)
    const src = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../../src/core/task-manager.ts'), 'utf8') as string
    const at = src.indexOf('function taskRowOrder(')
    const sql = /prepare\('([^']+)'\)/.exec(src.slice(at, src.indexOf('\n}\n', at)))?.[1]
    expect(sql).toBeTruthy()
    const plan = (getDb()!.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((x) => x.detail).join(' | ')
    expect(plan).toMatch(/COVERING INDEX/)
    expect(tm.taskRowOrder(getDb()! as never)).toEqual(copyOrder())
    expect(copyOrder()).toEqual(primary.map((t) => t.id))
    // Every order read in the apply goes through it.
    const apply = src.slice(src.indexOf('async function applyTaskReplicaNow('), src.indexOf('\n}\n', src.indexOf('async function applyTaskReplicaNow(')))
    expect(apply).not.toMatch(/FROM tasks[^']*ORDER BY rowid/)
    expect(apply).toMatch(/taskRowOrder\(handle\)/)
  })
})
