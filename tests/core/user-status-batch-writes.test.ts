/**
 * A pass of the user status writes the statuses it changed in chunks (src/core/user-status-sync.ts
 * derivePass, src/core/task-manager.ts updateTasksRaw): one write lock and one transaction per chunk.
 * One write per changed task, each waiting for the in-process chain and the cross-process file lock
 * in turn, was most of a slow pass's write time on a busy machine (2026-12-19).
 *
 * What stays as it was: a row the lock refuses (completed meanwhile, claimed by a later pass) is
 * neither written nor announced; with leader_status_follows_workers on, a leader reads only the status
 * its worker was given, so that experiment keeps writing one row at a time; and each row is written
 * and announced exactly as updateTaskRaw writes and announces it. New: a chunk is all or nothing, and
 * another writer gets the lock between two chunks, never inside one.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-user-status-batch-writes'))

/** What the store's write path did while `counting`: task-store lock sections and transactions. */
const probe = vi.hoisted(() => ({ counting: false, locks: 0, transactions: 0, onTransaction: null as null | (() => void) }))

vi.mock('../../src/utils/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/file-lock.js')>()
  const { TASKS_FILE } = await import('../../src/constants.js')
  return {
    ...real,
    withFileLock: ((file: string, ...rest: unknown[]) => {
      if (probe.counting && file === TASKS_FILE) probe.locks += 1
      return (real.withFileLock as (...a: unknown[]) => unknown)(file, ...rest)
    }) as typeof real.withFileLock,
  }
})

vi.mock('../../src/core/task-db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/task-db.js')>()
  return {
    ...real,
    transaction: <T>(fn: (db: never) => T): T => {
      if (probe.counting) {
        probe.transactions += 1
        const hook = probe.onTransaction
        probe.onTransaction = null
        hook?.()
      }
      return real.transaction(fn as never)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, getTask, updateTask, updateTaskRaw, updateTasksRaw, type RawRowWrite } from '../../src/core/task-manager.js'
import { getDb } from '../../src/core/task-db.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { holdStatusWritesForTest, STATUS_WRITE_CHUNK, stopUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import type { Task } from '../../src/core/types.js'

beforeEach(async () => {
  stopUserStatusSync()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  Object.assign(probe, { counting: false, locks: 0, transactions: 0, onTransaction: null })
})

afterEach(() => {
  holdStatusWritesForTest(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

afterAll(async () => {
  stopUserStatusSync()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function tasks(n: number, prefix = 'Task'): Promise<Task[]> {
  const out: Task[] = []
  for (let i = 0; i < n; i++) out.push((await addTask({ title: `${prefix} ${i}`, project: 'Acme' })).task)
  return out
}

/** The ids of the status writes the bus announced, in order (TASK_UPDATED from the sync). */
function statusAnnouncements(emit: ReturnType<typeof vi.spyOn>): string[] {
  return emit.mock.calls
    .filter((c) => c[0] === EventNames.TASK_UPDATED && (c[3] as { source?: string } | undefined)?.source === 'user-status')
    .map((c) => (c[1] as { task: Task }).task.id)
}

/** A pass of every task, with the lock sections and transactions it took counted. */
async function countedPass(): Promise<number> {
  probe.counting = true
  try { return await syncUserStatuses(null) } finally { probe.counting = false }
}

describe('a pass writes its changed statuses in chunks', () => {
  it('30 changed statuses take one lock section and one transaction per chunk, never one per task', async () => {
    const all = await tasks(30)
    const emit = vi.spyOn(bus, 'emit')
    const changed = await countedPass()
    expect(changed).toBe(30)
    const chunks = Math.ceil(30 / STATUS_WRITE_CHUNK)
    expect(chunks).toBeLessThan(30)
    expect(probe.locks).toBe(chunks)
    expect(probe.transactions).toBe(chunks)
    // Every row written and announced once, in the pass's order.
    expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
    for (const t of all) expect((await getTask(t.id)).user_status).toBeDefined()
  })

  it('a row the lock refuses (completed while the pass ran) is neither written nor announced; the rest of its chunk is', async () => {
    const [a, b, c] = await tasks(3)
    let completed = false
    // Before the chunk takes the lock: the task completes, so the chunk's check of its row refuses it.
    holdStatusWritesForTest(async (id) => {
      if (id !== b.id || completed) return
      completed = true
      await updateTask(b.id, { phase: 'COMPLETE' }, { source: 'api' })
    })
    const emit = vi.spyOn(bus, 'emit')
    expect(await syncUserStatuses(null)).toBe(2)
    expect(statusAnnouncements(emit)).toEqual([a.id, c.id])
    expect((await getTask(b.id)).user_status).toEqual({ state: 'done' })
    for (const t of [a, c]) expect((await getTask(t.id)).user_status?.state).not.toBe('done')
  })

  it('a chunk whose statement fails writes and announces none of its rows; the next chunk is written', async () => {
    const all = await tasks(STATUS_WRITE_CHUNK + 5)
    const first = all.slice(0, STATUS_WRITE_CHUNK)
    const second = all.slice(STATUS_WRITE_CHUNK)
    // The third row's UPDATE fails inside the first chunk's transaction, after two rows were written in it.
    const db = getDb()!
    db.exec(`CREATE TEMP TRIGGER fail_third BEFORE UPDATE ON main.tasks WHEN NEW.id = '${first[2]!.id}' BEGIN SELECT RAISE(ABORT, 'injected failure'); END`)
    try {
      const emit = vi.spyOn(bus, 'emit')
      expect(await syncUserStatuses(null)).toBe(second.length)
      expect(statusAnnouncements(emit)).toEqual(second.map((t) => t.id))
      for (const t of first) expect((await getTask(t.id)).user_status, t.title).toBeUndefined()
      for (const t of second) expect((await getTask(t.id)).user_status, t.title).toBeDefined()
    } finally {
      db.exec('DROP TRIGGER IF EXISTS temp.fail_third')
    }
  })

  it('a chunk is one transaction the loop never leaves, and a writer that queues meanwhile goes before the next chunk', async () => {
    const other = (await addTask({ title: 'Written by someone else', project: 'Acme' })).task
    await syncUserStatuses(null)
    const all = await tasks(STATUS_WRITE_CHUNK + 5)
    const db = getDb()!
    db.exec('CREATE TEMP TABLE written_rows (n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT)')
    db.exec('CREATE TEMP TRIGGER log_written AFTER UPDATE ON main.tasks BEGIN INSERT INTO written_rows (id) VALUES (NEW.id); END')
    let foreign: Promise<unknown> | null = null
    // Once the first chunk holds the lock (its transaction is starting), an ordinary write of another
    // task queues on the lock behind it.
    holdStatusWritesForTest(async () => {
      if (probe.counting) return
      probe.counting = true
      probe.onTransaction = () => { foreign = updateTask(other.id, { title: 'Written between two chunks' }, { source: 'api' }) }
    })
    try {
      await syncUserStatuses(null)
      probe.counting = false
      await foreign
      const order = (db.prepare('SELECT id FROM written_rows ORDER BY n').all() as { id: string }[]).map((r) => r.id)
      const firstIds = all.slice(0, STATUS_WRITE_CHUNK).map((t) => t.id)
      const secondIds = all.slice(STATUS_WRITE_CHUNK).map((t) => t.id)
      const at = (id: string) => order.indexOf(id)
      // The first chunk's rows sit together: nothing was written between two of them.
      expect(order.slice(at(firstIds[0]!), at(firstIds[0]!) + firstIds.length)).toEqual(firstIds)
      expect(order.slice(at(secondIds[0]!), at(secondIds[0]!) + secondIds.length)).toEqual(secondIds)
      // The queued write went after the first chunk and before the second.
      const foreignAt = at(other.id)
      expect(foreignAt).toBeGreaterThan(at(firstIds[firstIds.length - 1]!))
      expect(foreignAt).toBeLessThan(at(secondIds[0]!))
      expect((await getTask(other.id)).title).toBe('Written between two chunks')
    } finally {
      db.exec('DROP TRIGGER IF EXISTS temp.log_written')
      db.exec('DROP TABLE IF EXISTS temp.written_rows')
    }
  })
})

describe('with leader_status_follows_workers on, a pass writes one row at a time, as before', () => {
  async function team() {
    const p = (await addTask({ title: 'Leader' })).task
    const m = (await addTask({ title: 'Nested leader', parent_task_id: p.id })).task
    const w = (await addTask({ title: 'Worker', parent_task_id: m.id })).task
    for (const t of [p, m, w]) {
      const sid = `session-${t.id}`
      await createSessionRecord(sid, t.id)
      await updateTaskRaw(t.id, { phase: 'IN_PROGRESS', session_id: sid }, { emitEvent: false, push: false })
      await updateSessionRecord(sid, { process_status: t.id === w.id ? 'running' : 'idle' })
    }
    return { p, m, w }
  }

  it('each written status is its own write, and the leaders above read it in the same pass', async () => {
    const { p, m, w } = await team()
    await updateConfig({ experimental: { leader_status_follows_workers: true } })
    const changed = await countedPass()
    expect(changed).toBe(3)
    expect(probe.locks).toBe(changed)
    for (const t of [p, m, w]) expect((await getTask(t.id)).user_status?.state).toBe('working')
  })

  it('a worker\'s status the lock refuses is never what its leaders read: they keep the status it has', async () => {
    const { p, m, w } = await team()
    await updateConfig({ experimental: { leader_status_follows_workers: true } })
    await syncUserStatuses(null)
    // The worker now waits, so the pass derives Waiting for it and its leaders...
    await updateSessionRecord(`session-${w.id}`, { process_status: 'idle' })
    await updateTask(w.id, { phase: 'WAITING', wait_until: new Date(Date.now() + 60_000).toISOString() })
    // ...but it completes before its write takes the lock, which refuses the write.
    holdStatusWritesForTest(async (id) => { if (id === w.id) await updateTask(w.id, { phase: 'COMPLETE' }, { source: 'api' }) })
    await syncUserStatuses(null)
    expect((await getTask(w.id)).user_status).toEqual({ state: 'done' })
    // The leaders read the worker's stored status (Working), never the Waiting it was not given.
    for (const t of [m, p]) expect((await getTask(t.id)).user_status?.state).toBe('working')
  })
})

describe('updateTasksRaw writes and announces each row exactly as updateTaskRaw does', () => {
  /** A row as stored, without what differs between two tasks made alike (id, title). */
  const shape = (t: Task) => { const { id: _id, title: _title, ...rest } = t; return rest }
  /** The events of one task, in order, with the task's own row in its shape. */
  function eventsOf(emit: ReturnType<typeof vi.spyOn>, id: string) {
    return emit.mock.calls
      .filter((c) => (c[1] as { task?: Task } | undefined)?.task?.id === id && (c[3] as { source?: string } | undefined)?.source === 'user-status')
      .map((c) => {
        const { task, ...data } = c[1] as { task: Task } & Record<string, unknown>
        return { name: c[0], data: { ...data, task: shape(task) }, to: c[2] }
      })
  }

  it('the same rows, the same outcomes, the same events per task', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T05:00:00.000Z'))
    const patches: Array<{ patch: RawRowWrite['patch']; refuse?: boolean }> = [
      { patch: { user_status: { state: 'working' } } },
      { patch: { phase: 'NEED_ACTION' } },
      { patch: { phase: 'COMPLETE' } },
      { patch: { tags: ['Beta', 'alpha', 'alpha'] } },
      // Nothing changes: no write, no event.
      { patch: { title: 'Same' } },
      // Refused by its check of the stored row.
      { patch: { user_status: { state: 'waiting', kind: 'outside', waitingOn: 'A reply' } }, refuse: true },
    ]
    const one: Task[] = []
    const many: Task[] = []
    for (let i = 0; i < patches.length; i++) {
      one.push((await addTask({ title: 'Same', project: 'Acme' })).task)
      many.push((await addTask({ title: 'Same', project: 'Acme' })).task)
    }
    const emit = vi.spyOn(bus, 'emit')
    const singles = []
    for (const [i, { patch, refuse }] of patches.entries()) {
      singles.push((await updateTaskRaw(one[i]!.id, patch, { emitEvent: true, source: 'user-status', shouldUpdate: () => !refuse })).changed)
    }
    const outcomes = await updateTasksRaw(
      [...patches.map(({ patch, refuse }, i) => ({ id: many[i]!.id, patch, shouldUpdate: () => !refuse })), { id: 'no-such-task', patch: { title: 'Gone' } }],
      { emitEvent: true, source: 'user-status' },
    )
    expect(outcomes.map((o) => o.changed)).toEqual([...singles, false])
    expect(singles).toEqual([true, true, true, true, false, false])
    for (let i = 0; i < patches.length; i++) {
      expect(shape(await getTask(many[i]!.id)), `row ${i}`).toEqual(shape(await getTask(one[i]!.id)))
      expect(eventsOf(emit, many[i]!.id), `events of row ${i}`).toEqual(eventsOf(emit, one[i]!.id))
    }
    // A phase move is announced twice (the task, then its phase), as updateTaskRaw does.
    expect(eventsOf(emit, many[1]!.id).map((e) => e.name)).toEqual([EventNames.TASK_UPDATED, EventNames.TASK_PHASE_CHANGED])
    expect(eventsOf(emit, many[2]!.id).map((e) => e.name)).toEqual([EventNames.TASK_COMPLETED, EventNames.TASK_PHASE_CHANGED])
  })
})
