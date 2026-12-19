/**
 * The task store's raw writers (src/core/task-manager.ts): updateTaskRaw, one row, and updateTasksRaw, a
 * status pass's chunk of rows (src/core/user-status-sync.ts). Both judge and write a row by the one
 * function (judgeRawRow), so they store and announce the same; the chunk adds what only a batch needs:
 * a failure of the store itself rolls the whole chunk back, one row's own check skips only that row,
 * and a row's follow-up runs only while the row still holds what the chunk wrote (2026-12-19).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-raw-writes'))

/** Transactions taken while `counting`, and a stand-in for the handle a transaction body gets. */
const probe = vi.hoisted(() => ({
  counting: false, transactions: 0, handle: null as null | ((handle: any) => any),
  /** A statement of the store's own connection (getDb) that fails when prepared, by the start of its SQL. */
  failPrepare: null as null | string,
}))

vi.mock('../../src/core/task-db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/task-db.js')>()
  return {
    ...real,
    transaction: <T>(fn: (db: any) => T): T => {
      if (probe.counting) probe.transactions += 1
      const wrap = probe.handle
      return real.transaction((db: any) => fn(wrap ? wrap(db) : db))
    },
    getDb: (...a: unknown[]) => {
      const db = (real.getDb as (...x: unknown[]) => any)(...a)
      if (!db || !probe.failPrepare) return db
      return new Proxy(db, {
        get(target, key) {
          if (key !== 'prepare') return Reflect.get(target, key)
          return (sql: string) => {
            if (probe.failPrepare && sql.startsWith(probe.failPrepare)) throw new Error(`injected: ${probe.failPrepare}`)
            return target.prepare(sql)
          }
        },
      })
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, getTask, listTasks, updateTaskRaw, updateTasksRaw, type RawRowWrite } from '../../src/core/task-manager.js'
import { getDb, rowToTask, taskToRow, TASK_DB_PATH } from '../../src/core/task-db.js'
import Database from '../../src/lib/sqlite.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import type { Task } from '../../src/core/types.js'
import type { UserStatus } from '../../src/core/user-status.js'

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  Object.assign(probe, { counting: false, transactions: 0, handle: null, failPrepare: null })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

afterAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function tasks(n: number, prefix = 'Task'): Promise<Task[]> {
  const out: Task[] = []
  for (let i = 0; i < n; i++) out.push((await addTask({ title: `${prefix} ${i}`, project: 'Acme' })).task)
  return out
}

const sourceOf = (c: unknown[]) => (c[3] as { source?: string } | undefined)?.source
const taskOf = (c: unknown[]) => (c[1] as { task?: Task } | undefined)?.task

/** The ids of the status writes the bus announced, in order (TASK_UPDATED with source user-status). */
function statusAnnouncements(emit: ReturnType<typeof vi.spyOn>): string[] {
  return emit.mock.calls.filter((c) => c[0] === EventNames.TASK_UPDATED && sourceOf(c) === 'user-status').map((c) => taskOf(c)!.id)
}

const STALE: UserStatus = { state: 'waiting', kind: 'outside', waitingOn: 'A stale status' }

describe('updateTasksRaw on its own', () => {
  it('a row whose own check throws is skipped alone, its error in its outcome', async () => {
    const [a, b, c] = await tasks(3)
    const boom = new Error('a check of this row threw')
    const outcomes = await updateTasksRaw([
      { id: a.id, patch: { user_status: STALE } },
      { id: b.id, patch: { user_status: STALE }, shouldUpdate: () => { throw boom } },
      { id: c.id, patch: { user_status: STALE } },
    ], { emitEvent: true, source: 'user-status' })
    expect(outcomes.map((o) => o.changed)).toEqual([true, false, true])
    expect(outcomes[1]).toMatchObject({ changed: false, error: boom })
    expect((await getTask(b.id)).user_status).toBeUndefined()
    for (const t of [a, c]) expect((await getTask(t.id)).user_status).toEqual(STALE)
  })

  it('a SQLite error reading a row, or a transaction SQLite ended itself, rolls the whole chunk back', async () => {
    const [a, b, c] = await tasks(3)
    // The read of b fails in SQLite itself (a real SQLite error), after a was written in the transaction.
    probe.handle = (db) => new Proxy(db, {
      get(target, key) {
        if (key !== 'prepare') return Reflect.get(target, key)
        return (sql: string) => {
          const stmt = target.prepare(sql)
          if (!sql.startsWith('SELECT * FROM tasks WHERE id')) return stmt
          return new Proxy(stmt, { get: (s, k) => k === 'get' ? (id: string) => (id === b.id ? target.prepare('SELECT * FROM no_such_table').get() : s.get(id)) : Reflect.get(s, k) })
        }
      },
    })
    await expect(updateTasksRaw([a, b, c].map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' })).rejects.toThrow(/no_such_table/)
    for (const t of [a, b, c]) expect((await getTask(t.id)).user_status, t.title).toBeUndefined()
    // A row's own check that throws once the transaction is gone (SQLite ended it) is the store's failure too.
    probe.handle = (db) => new Proxy(db, { get: (target, key) => key === 'inTransaction' ? false : Reflect.get(target, key) })
    await expect(updateTasksRaw([
      { id: a.id, patch: { user_status: STALE } },
      { id: b.id, patch: { user_status: STALE }, shouldUpdate: () => { throw new Error('after the transaction ended') } },
    ], { emitEvent: true, source: 'user-status' })).rejects.toThrow(/after the transaction ended/)
    expect((await getTask(a.id)).user_status).toBeUndefined()
  })

  it('a follow-up that throws never keeps the rows after it from theirs; every row is announced', async () => {
    const all = await tasks(3)
    const handed: number[] = []
    const emit = vi.spyOn(bus, 'emit')
    const warn = vi.spyOn(log.task, 'warn')
    const outcomes = await updateTasksRaw(all.map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' }, (_task, at) => {
      handed.push(at)
      if (at === 0) throw new Error('a follow-up failed')
    })
    expect(handed).toEqual([0, 1, 2])
    expect(outcomes.every((o) => o.changed)).toBe(true)
    expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
    expect(warn.mock.calls.filter((c) => c[0] === 'updateTasksRaw: a written row\'s follow-up failed')).toHaveLength(1)
  })

  it('a row another writer changed after the commit is announced as written, but its follow-up is left to that writer', async () => {
    const all = await tasks(3)
    const other = new Database(TASK_DB_PATH)
    const handed: number[] = []
    bus.subscribe('batch-writes-overwrite', (e) => {
      // At the first row's event, another process writes the second row's status over the chunk's.
      if (e.name !== EventNames.TASK_UPDATED || (e.data as { task: Task }).task.id !== all[0]!.id) return
      other.prepare("UPDATE tasks SET payload = json_set(payload, '$.user_status', json(?)) WHERE id = ?").run(JSON.stringify({ state: 'working' }), all[1]!.id)
    }, { global: true })
    try {
      const emit = vi.spyOn(bus, 'emit')
      const outcomes = await updateTasksRaw(all.map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' }, (_t, at) => handed.push(at))
      expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
      expect(handed).toEqual([0, 2])
      expect(outcomes.map((o) => o.changed && o.followedUp)).toEqual([true, false, true])
    } finally {
      bus.unsubscribe('batch-writes-overwrite')
      other.close()
    }
  })

  it('a row whose phase another writer moved after the commit is still followed up; only a newer write of what the chunk wrote takes it over', async () => {
    const all = await tasks(3)
    const other = new Database(TASK_DB_PATH)
    const handed: number[] = []
    bus.subscribe('batch-writes-phase-move', (e) => {
      // At the first row's event: the second row's session ends its turn (its phase moves, its status
      // stays the chunk's), and another write replaces the third row's status.
      if (e.name !== EventNames.TASK_UPDATED || (e.data as { task: Task }).task.id !== all[0]!.id) return
      other.prepare("UPDATE tasks SET phase = 'NEED_ACTION' WHERE id = ?").run(all[1]!.id)
      other.prepare("UPDATE tasks SET payload = json_set(payload, '$.user_status', json(?)) WHERE id = ?").run(JSON.stringify({ state: 'working' }), all[2]!.id)
    }, { global: true })
    try {
      const outcomes = await updateTasksRaw(all.map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' }, (_t, at) => handed.push(at))
      expect(handed).toEqual([0, 1])
      expect(outcomes.map((o) => o.changed && o.followedUp)).toEqual([true, true, false])
    } finally {
      bus.unsubscribe('batch-writes-phase-move')
      other.close()
    }
  })

  it('a row that cannot be read back before its follow-up is still followed up, with a warning; the call never rejects', async () => {
    const all = await tasks(3)
    const handed: number[] = []
    const warn = vi.spyOn(log.task, 'warn')
    const emit = vi.spyOn(bus, 'emit')
    // From the first follow-up on, the read of a row by its id fails.
    const outcomes = await updateTasksRaw(all.map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' }, (_t, at) => {
      handed.push(at)
      probe.failPrepare = 'SELECT * FROM tasks WHERE id = ?'
    })
    probe.failPrepare = null
    expect(handed).toEqual([0, 1, 2])
    expect(outcomes.map((o) => o.changed && o.followedUp)).toEqual([true, true, true])
    expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
    expect(warn.mock.calls.filter((c) => c[0] === 'updateTasksRaw: a written row could not be read back before its follow-up, followed up')).toHaveLength(2)
  })

  it('a failure after the commit (the store cache\'s patch) never hides the written rows: announced, returned, one warning', async () => {
    const all = await tasks(3)
    // The store's snapshot is current, so the commit patches it (patchStoreCacheRows), and that read fails.
    await listTasks()
    probe.failPrepare = 'SELECT * FROM tasks WHERE id IN ('
    const warn = vi.spyOn(log.task, 'warn')
    const emit = vi.spyOn(bus, 'emit')
    const handed: number[] = []
    let outcomes
    try {
      outcomes = await updateTasksRaw(all.map((t) => ({ id: t.id, patch: { user_status: STALE } })), { emitEvent: true, source: 'user-status' }, (_t, at) => handed.push(at))
    } finally {
      probe.failPrepare = null
    }
    expect(outcomes.map((o) => o.changed)).toEqual([true, true, true])
    expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
    expect(handed).toEqual([0, 1, 2])
    expect(warn.mock.calls.filter((c) => c[0] === 'updateTasksRaw: the write lock failed after the commit, the written rows announced')).toHaveLength(1)
    // The store, read again, holds what was committed.
    for (const t of all) expect((await getTask(t.id)).user_status).toEqual(STALE)
  })
})

describe('updateTaskRaw as it was', () => {
  it('a write that changes no column opens no transaction', async () => {
    const [t] = await tasks(1)
    await updateTaskRaw(t!.id, { sync_error: 'the push failed' })
    probe.counting = true
    // sync_error set to nothing is a change of the field but no column to write (taskToRow skips it).
    const res = await updateTaskRaw(t!.id, { sync_error: undefined }, { emitEvent: true })
    probe.counting = false
    expect(res.changed).toBe(false)
    expect(probe.transactions).toBe(0)
  })

  it('a row stored with no phase is still announced (TASK_UPDATED), only its phase event is not', async () => {
    const [t] = await tasks(1)
    getDb()!.prepare('UPDATE tasks SET phase = NULL WHERE id = ?').run(t!.id)
    const emit = vi.spyOn(bus, 'emit')
    const res = await updateTaskRaw(t!.id, { title: 'Renamed' }, { emitEvent: true, source: 'api' })
    expect(res.changed).toBe(true)
    const names = emit.mock.calls.filter((c) => taskOf(c)?.id === t!.id).map((c) => c[0])
    expect(names).toEqual([EventNames.TASK_UPDATED])
  })
})

describe('updateTaskRaw stores a payload field', () => {
  it('the payload column is the encoding of the whole row as merged, the fields the write did not touch kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-19T05:00:00.000Z'))
    const [t] = await tasks(1)
    await updateTaskRaw(t!.id, { user_status: { state: 'working' }, group_id: 'folder-1' })
    const read = () => getDb()!.prepare('SELECT * FROM tasks WHERE id = ?').get(t!.id) as Record<string, unknown>
    const before = rowToTask(read())
    vi.setSystemTime(new Date('2026-12-19T05:01:00.000Z'))
    await updateTaskRaw(t!.id, { user_status: STALE }, { emitEvent: true, source: 'user-status' })
    const row = read()
    const after = rowToTask(row)
    expect(after.group_id).toBe('folder-1')
    // Byte for byte: the payload of the row as it was with the patch and its field times on it.
    expect(row.payload).toBe(taskToRow({ ...before, user_status: STALE, field_at: after.field_at }).payload)
  })
})

describe('updateTasksRaw writes and announces each row exactly as updateTaskRaw does', () => {
  /** A row as stored, without what differs between two tasks made alike (id, title). */
  const shape = (t: Task) => { const { id: _id, title: _title, ...rest } = t; return rest }
  /** The events of one task, in order, with the task's own row in its shape. */
  function eventsOf(emit: ReturnType<typeof vi.spyOn>, id: string) {
    return emit.mock.calls
      .filter((c) => taskOf(c)?.id === id && sourceOf(c) === 'user-status')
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
