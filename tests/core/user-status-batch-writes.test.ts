/**
 * A pass of the user status writes the statuses it changed in chunks (src/core/user-status-sync.ts
 * derivePass, src/core/task-manager.ts updateTasksRaw): one write lock and one transaction per chunk.
 * One write per changed task, each waiting for the in-process chain and the cross-process file lock
 * in turn, was most of a slow pass's write time on a busy machine (2026-12-19).
 *
 * What stays as it was: a row the lock refuses (completed meanwhile, claimed by a later pass) is
 * neither written nor announced; a row's events go out before any other writer can commit, and a
 * row's follow-ups run only while the row still holds what was written; one row that cannot be
 * written, or derived, loses only its own status; with leader_status_follows_workers on, a leader
 * reads only the status its worker was given, so that experiment keeps writing one row at a time;
 * and each row is written and announced exactly as updateTaskRaw writes and announces it
 * (tests/core/task-raw-writes.test.ts).
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-user-status-batch-writes'))

/**
 * What the store's write path did while `counting`: task-store lock sections and transactions, and a
 * hook run as the next transaction starts.
 */
const probe = vi.hoisted(() => ({
  counting: false, locks: 0, transactions: 0,
  onTransaction: null as null | (() => void),
  /** The cross-process lock taken at once, with no file system call: a writer as quick as it can be. */
  quickLock: false,
}))
/** The task whose derivation throws, by its due date (user-status.ts deriveUserStatus reads `dueDate`). */
const derive = vi.hoisted(() => ({ throwFor: null as string | null }))

vi.mock('../../src/utils/file-lock.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/utils/file-lock.js')>()
  const { TASKS_FILE } = await import('../../src/constants.js')
  return {
    ...real,
    withFileLock: ((file: string, ...rest: unknown[]) => {
      if (probe.counting && file === TASKS_FILE) probe.locks += 1
      if (probe.quickLock && file === TASKS_FILE) return (rest[0] as () => Promise<unknown>)()
      return (real.withFileLock as (...a: unknown[]) => unknown)(file, ...rest)
    }) as typeof real.withFileLock,
  }
})

vi.mock('../../src/core/task-db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/task-db.js')>()
  return {
    ...real,
    transaction: <T>(fn: (db: any) => T): T => {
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

vi.mock('../../src/core/user-status.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/user-status.js')>()
  return {
    ...real,
    deriveUserStatus: ((input: { dueDate?: string | null }, ...rest: unknown[]) => {
      if (derive.throwFor && input.dueDate === derive.throwFor) throw new TypeError('a rule met a field of an unexpected shape')
      return (real.deriveUserStatus as (...a: unknown[]) => unknown)(input, ...rest)
    }) as typeof real.deriveUserStatus,
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { addTask, getTask, updateTask, updateTaskRaw, updateTasksBulk } from '../../src/core/task-manager.js'
import { getDb } from '../../src/core/task-db.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import { buildBoardFacts } from '../../src/core/board-status-facts.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { updateConfig } from '../../src/core/config-manager.js'
import {
  deriveTurnsForTest, holdStatusWritesForTest, sameAskFollowersOf, STATUS_WRITE_CHUNK, stopUserStatusSync, syncUserStatuses,
} from '../../src/core/user-status-sync.js'
import type { Task } from '../../src/core/types.js'
import type { UserStatus } from '../../src/core/user-status.js'

beforeEach(async () => {
  stopUserStatusSync()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  Object.assign(probe, { counting: false, locks: 0, transactions: 0, onTransaction: null, quickLock: false })
  derive.throwFor = null
})

afterEach(() => {
  holdStatusWritesForTest(null)
  deriveTurnsForTest(null)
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

const sourceOf = (c: unknown[]) => (c[3] as { source?: string } | undefined)?.source
const taskOf = (c: unknown[]) => (c[1] as { task?: Task } | undefined)?.task

/** The ids of the status writes the bus announced, in order (TASK_UPDATED from the sync). */
function statusAnnouncements(emit: ReturnType<typeof vi.spyOn>): string[] {
  return emit.mock.calls.filter((c) => c[0] === EventNames.TASK_UPDATED && sourceOf(c) === 'user-status').map((c) => taskOf(c)!.id)
}

/** A pass of every task, with the lock sections and transactions it took counted. */
async function countedPass(): Promise<number> {
  probe.counting = true
  try { return await syncUserStatuses(null) } finally { probe.counting = false }
}

/** A status a pass never derives for a fresh task: written over its stored one, it is changed back. */
const STALE: UserStatus = { state: 'waiting', kind: 'outside', waitingOn: 'A stale status' }

describe('a pass writes its changed statuses in chunks', () => {
  it('12 changed statuses take one lock section and one transaction per chunk, never one per task', async () => {
    const all = await tasks(12)
    const emit = vi.spyOn(bus, 'emit')
    const changed = await countedPass()
    expect(changed).toBe(12)
    expect(STATUS_WRITE_CHUNK).toBe(10)
    expect(probe.locks).toBe(2)
    expect(probe.transactions).toBe(2)
    // Every row written and announced once, in the pass's order.
    expect(statusAnnouncements(emit)).toEqual(all.map((t) => t.id))
    for (const t of all) expect((await getTask(t.id)).user_status).toBeDefined()
  })

  it.each([[0, 0], [10, 1], [11, 2]])('%i changed statuses take %i chunks', async (n, chunks) => {
    const all = await tasks(11)
    await syncUserStatuses(null)
    // The first n made stale again: the pass changes exactly those.
    if (n) await updateTasksBulk(all.slice(0, n).map((t) => ({ id: t.id, patch: { user_status: STALE } })))
    const emit = vi.spyOn(bus, 'emit')
    expect(await countedPass()).toBe(n)
    expect(probe.locks).toBe(chunks)
    expect(probe.transactions).toBe(chunks)
    expect(statusAnnouncements(emit)).toEqual(all.slice(0, n).map((t) => t.id))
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

  it('a task another writer completes between two chunks is neither written nor announced by the second', async () => {
    const all = await tasks(STATUS_WRITE_CHUNK + 5)
    const late = all[STATUS_WRITE_CHUNK + 2]!
    let completed = false
    // The second chunk's holds come after the first chunk is written and followed up, before its own lock.
    holdStatusWritesForTest(async (id) => {
      if (id !== all[STATUS_WRITE_CHUNK]!.id || completed) return
      completed = true
      expect((await getTask(all[0]!.id)).user_status).toBeDefined()
      await updateTask(late.id, { phase: 'COMPLETE' }, { source: 'api' })
    })
    const emit = vi.spyOn(bus, 'emit')
    expect(await syncUserStatuses(null)).toBe(all.length - 1)
    expect(statusAnnouncements(emit)).toEqual(all.filter((t) => t.id !== late.id).map((t) => t.id))
    expect((await getTask(late.id)).user_status).toEqual({ state: 'done' })
  })

  it('a chunk whose statement fails is written again one row at a time: only the row that cannot be written loses its status', async () => {
    const all = await tasks(STATUS_WRITE_CHUNK + 5)
    const bad = all[2]!
    // The third row's UPDATE fails, in the chunk's transaction and alone after it.
    const db = getDb()!
    db.exec(`CREATE TEMP TRIGGER fail_third BEFORE UPDATE ON main.tasks WHEN NEW.id = '${bad.id}' BEGIN SELECT RAISE(ABORT, 'injected failure'); END`)
    const warn = vi.spyOn(log.task, 'warn')
    try {
      const emit = vi.spyOn(bus, 'emit')
      expect(await syncUserStatuses(null)).toBe(all.length - 1)
      expect(statusAnnouncements(emit).sort()).toEqual(all.filter((t) => t !== bad).map((t) => t.id).sort())
      expect((await getTask(bad.id)).user_status).toBeUndefined()
      for (const t of all) if (t !== bad) expect((await getTask(t.id)).user_status, t.title).toBeDefined()
      const lines = warn.mock.calls.filter((c) => c[0] === 'user-status: a chunk write failed, its rows written one at a time')
      expect(lines).toHaveLength(1)
      expect(lines[0]![1]).toMatchObject({ rows: STATUS_WRITE_CHUNK, failed: 1 })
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

  it('a writer that reacts to a chunk\'s first event announces after the chunk\'s event of the row it writes, never before', async () => {
    const all = await tasks(STATUS_WRITE_CHUNK)
    const last = all[all.length - 1]!
    let reacted: Promise<unknown> | null = null
    // The reacting writer as quick as it can be: the cross-process lock costs it no file system call.
    probe.quickLock = true
    const emit = vi.spyOn(bus, 'emit')
    bus.subscribe('batch-writes-reactor', (e) => {
      if (reacted || e.name !== EventNames.TASK_UPDATED || e.source !== 'user-status') return
      reacted = updateTask(last.id, { phase: 'COMPLETE' }, { source: 'api' })
    }, { global: true })
    try {
      await syncUserStatuses(null)
      await reacted
      const ofLast = emit.mock.calls.filter((c) => taskOf(c)?.id === last.id && (c[0] === EventNames.TASK_UPDATED || c[0] === EventNames.TASK_COMPLETED))
      // The chunk's event of the last row came first; the newer write's is the one the bus sent last.
      expect(ofLast.map((c) => [c[0], sourceOf(c)])[0]).toEqual([EventNames.TASK_UPDATED, 'user-status'])
      expect(taskOf(ofLast[ofLast.length - 1]!)!.phase).toBe('COMPLETE')
    } finally {
      bus.unsubscribe('batch-writes-reactor')
    }
  })

  it('a task whose derivation throws is skipped alone, with one warning for the pass; the rest are written', async () => {
    const all = await tasks(4)
    await updateTaskRaw(all[1]!.id, { due_date: '2031-01-02' })
    derive.throwFor = '2031-01-02'
    const warn = vi.spyOn(log.task, 'warn')
    expect(await syncUserStatuses(null)).toBe(3)
    expect((await getTask(all[1]!.id)).user_status).toBeUndefined()
    for (const t of [all[0]!, all[2]!, all[3]!]) expect((await getTask(t.id)).user_status).toBeDefined()
    const lines = warn.mock.calls.filter((c) => c[0] === 'user-status: tasks whose status could not be derived were skipped')
    expect(lines).toHaveLength(1)
    expect(lines[0]![1]).toMatchObject({ count: 1, firstTaskId: all[1]!.id })
  })

  it('the derivation lets the loop go once it has run DERIVE_TURN_MS, by the clock it reads', async () => {
    await tasks(5)
    let yields = 0
    // A clock that moves 10 ms at each read: past the turn after every task.
    let now = 0
    deriveTurnsForTest({ now: () => (now += 10), yieldTurn: async () => { yields += 1 } })
    expect(await syncUserStatuses(null)).toBe(5)
    expect(yields).toBe(4)
    // A clock that stands still: no turn ends, the pass never lets go.
    yields = 0
    deriveTurnsForTest({ now: () => 0, yieldTurn: async () => { yields += 1 } })
    await tasks(3, 'More')
    expect(await syncUserStatuses(null)).toBe(3)
    expect(yields).toBe(0)
  })

  it('a task a later pass derived while this pass had let the loop go is left to that pass at derivation, never written by this one', async () => {
    // The derivation-time skip (user-status-sync.ts derivePass decide: `later > pass`): the earlier pass
    // lets the loop go after its first task, and a later pass of the second task runs to its end meanwhile.
    const [x, t] = await tasks(2)
    let now = 0
    let later: Promise<number> | null = null
    deriveTurnsForTest({
      now: () => (now += 10),
      yieldTurn: async () => { if (!later) { later = syncUserStatuses(new Set([t.id])); await later } },
    })
    const holds: Array<[string, number]> = []
    holdStatusWritesForTest(async (id, pass) => { holds.push([id, pass]) })
    const emit = vi.spyOn(bus, 'emit')
    const earlier = await syncUserStatuses(null)
    expect(await later).toBe(1)
    // The earlier pass wrote x alone; t was written once, by the later pass.
    expect(earlier).toBe(1)
    expect(statusAnnouncements(emit).filter((id) => id === t.id)).toHaveLength(1)
    const passOf = (id: string) => holds.filter(([h]) => h === id).map(([, p]) => p)
    expect(passOf(t.id)).toHaveLength(1)
    expect(passOf(t.id)[0]).toBeGreaterThan(passOf(x.id)[0]!)
  })
})

describe('the tasks a written status makes read it again (same-ask followers)', () => {
  const fold = (holder: string) => ({ state: 'waiting', kind: 'task', waitingOn: 'Its holder', sameAsk: { id: holder, title: 'Holder', ask: 'Approve?', key: 'approve', stamp: 's', at: '2026-12-19T00:00:00.000Z' } }) as UserStatus
  const row = (id: string, status?: UserStatus) => ({ id, title: id, phase: 'NEED_ACTION', user_status: status } as Task)

  it('the board lists each holder\'s followers in board order, and a status written in the pass moves its follower', () => {
    const board = [row('h1'), row('f1', fold('h1')), row('h2'), row('f2', fold('h1')), row('f3', fold('h2')), row('plain', { state: 'working' } as UserStatus)]
    const facts = buildBoardFacts(board, false)
    expect([...facts.sameAskFollowers]).toEqual([['h1', ['f1', 'f2']], ['h2', ['f3']]])
    const followers = sameAskFollowersOf({ sameAskFollowers: facts.sameAskFollowers })
    expect(followers.of('h1')).toEqual(['f1', 'f2'])
    expect(followers.of('nobody')).toEqual([])
    // The experiment on: the pass writes f2 onto its copy, now folded under h2, and `plain` under h1.
    followers.moved('f2', fold('h2'))
    followers.moved('plain', fold('h1'))
    expect(followers.of('h1')).toEqual(['f1', 'plain'])
    expect(followers.of('h2').sort()).toEqual(['f2', 'f3'])
    // A status with no fold follows nobody.
    followers.moved('f1', { state: 'working' } as UserStatus)
    expect(followers.of('h1')).toEqual(['plain'])
  })

  it('a pass that writes a holder\'s status marks the tasks folded under it, with the experiment off', async () => {
    const [holder, follower, other] = await tasks(3)
    await syncUserStatuses(null)
    await updateTasksBulk([
      { id: follower.id, patch: { user_status: fold(holder.id) } },
      { id: holder.id, patch: { user_status: STALE } },
    ])
    const marked: string[] = []
    expect(await syncUserStatuses(new Set([holder.id]), Date.now(), (id) => marked.push(id))).toBe(1)
    expect(marked).toContain(follower.id)
    expect(marked).not.toContain(other.id)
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

