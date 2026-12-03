/**
 * On a host replica (`walnut web --replica`) the task copy takes its leader's order and registry
 * through the one apply connection, with the shared handle read only (src/replica/copy-guard.ts):
 * the rows out of place move, nothing else is rewritten, and a statement on the wrong handle would
 * throw `readonly`. The companion's twin of this is tests/core/replication/task-replica-reorder.test.ts.
 * 2026-12-03: whole-store rewrites of a host's copy held its service's loop 2 to 64 s per round.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { useHostReplicaEnv, type HostReplicaEnv } from '../helpers/replica-host-env.js'
import type { Task } from '../../src/core/types.js'
import type { TaskReplicaRegistry } from '../../src/core/task-manager.js'
import type { TaskReplicaDeps } from '../../src/core/replication/task-replica.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-replica-copy-order'))

let env: HostReplicaEnv | null = null

beforeAll(async () => {
  const c = await import('../../src/constants.js')
  env = useHostReplicaEnv(c.WALNUT_HOME)
  ;(await import('../../src/core/server-role.js'))._resetServerRoleForTesting()
})

afterAll(async () => {
  ;(await import('../../src/core/task-db.js')).closeDb()
  ;(await import('../../src/core/session-db.js')).closeDb()
  env?.restore()
  ;(await import('../../src/core/server-role.js'))._resetServerRoleForTesting()
})

const NOW = '2026-12-03T08:00:00.000Z'
const row = (id: string, extra: Partial<Task> = {}): Task => ({
  id, title: `Task ${id}`, status: 'todo', phase: 'TODO', priority: 'none', project: 'Acme', source: 'local',
  session_ids: [], description: '', summary: '', note: '', created_at: NOW, updated_at: NOW, ...extra,
} as Task)

describe('a host replica\'s task copy takes the leader\'s order on its apply connection', () => {
  it('moves only the rows out of place, writes the registry, and never writes through the shared handle', async () => {
    const taskDb = await import('../../src/core/task-db.js')
    const tm = await import('../../src/core/task-manager.js')
    const store = await import('../../src/core/replication/task-replica-store.js')
    const { syncTaskReplica, _resetTaskReplicaForTesting } = await import('../../src/core/replication/task-replica.js')
    _resetTaskReplicaForTesting()
    let primary: Task[] = Array.from({ length: 60 }, (_, i) => row(`h${String(i).padStart(2, '0')}`))
    let registry: TaskReplicaRegistry = { projects: { Acme: { source: 'local', order_index: 0 } }, task_groups: {}, custom_tiers: [] }
    const deps: TaskReplicaDeps = {
      view: async () => ({ tasks: primary, registry }),
      post: async (payload) => {
        const body = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>
        const r = body.op === 'sync' ? await store.replicaSync(body) : body.op === 'status' ? await store.replicaStatus(body) : await store.replicaPut(body)
        return r.ok ? { ok: true, reply: r } : { ok: false, outcome: 'failed', status: r.status, error: r.error }
      },
    }
    const db = taskDb.getDb()!
    expect(db.pragma('query_only', { simple: true })).toBe(1)
    const order = () => db.prepare('SELECT id FROM tasks ORDER BY rowid').pluck().all() as string[]
    const rowids = () => new Map((db.prepare('SELECT id, rowid AS r FROM tasks').all() as Array<{ id: string; r: number }>).map((x) => [x.id, x.r]))

    const [first] = await syncTaskReplica(deps)
    expect(first).toMatchObject({ kind: 'tasks', action: 'synced' })
    expect(order()).toEqual(primary.map((t) => t.id))

    await tm.listTasks() // the cache is filled
    const scans = tm._storeStatsForTesting().fullScans
    const before = rowids()
    // The leader's whole-store write moves each row it changes to the end.
    for (const id of ['h05', 'h40']) {
      const t = primary.find((x) => x.id === id)!
      primary = [...primary.filter((x) => x.id !== id), { ...t, summary: `edited ${id}` }]
    }
    registry = { ...registry, task_groups: { g_host: { label: 'Host folder', project: 'Acme' } } }
    await syncTaskReplica(deps)

    expect(order()).toEqual(primary.map((t) => t.id))
    const after = rowids()
    expect([...before].filter(([id, r]) => after.get(id) !== r).map(([id]) => id).sort()).toEqual(['h05', 'h40'])
    expect(db.prepare('SELECT summary FROM tasks WHERE id = ?').pluck().get('h40')).toBe('edited h40')
    expect(db.prepare('SELECT id, label FROM task_groups').all()).toEqual([{ id: 'g_host', label: 'Host folder' }])
    expect(tm._storeStatsForTesting().wholeStoreWrites).toBe(0)
    const listed = await tm.listTasks()
    // The apply connection's own commit is the only change: the cache takes it, no full rebuild.
    expect(tm._storeStatsForTesting().fullScans).toBe(scans)
    expect(listed.map((t) => t.id)).toEqual(primary.map((t) => t.id))
    expect(listed.find((t) => t.id === 'h40')?.summary).toBe('edited h40')
    expect((await tm.taskStoreForReplica()).registry.task_groups).toEqual({ g_host: { label: 'Host folder', project: 'Acme' } })

    // Another process writes the copy (a session's stop hook does) before the next apply: the cache
    // must not take that commit as its own. It drops, and the next read shows the foreign write.
    const foreign = taskDb.openCopyApplyConnection()
    try { foreign.prepare('UPDATE tasks SET note = ? WHERE id = ?').run('- written by a stop hook', 'h20') } finally { foreign.close() }
    const t = primary.find((x) => x.id === 'h11')!
    primary = [...primary.filter((x) => x.id !== 'h11'), { ...t, summary: 'edited h11' }]
    await syncTaskReplica(deps)
    const relisted = await tm.listTasks()
    expect(relisted.find((x) => x.id === 'h20')?.note).toBe('- written by a stop hook')
    expect(relisted.map((x) => x.id)).toEqual(primary.map((x) => x.id))
  })
})
