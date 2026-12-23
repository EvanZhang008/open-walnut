/**
 * A session write called before the store closed never lands in the store opened after it (the store
 * epoch, session-db.ts sessionStoreEpoch). A close is closeDb, a test's wipe of the data home (the
 * handle reopenIfWiped replaces) and the tracker's test reset. A write queued behind the tracker's
 * write lock, waiting for SQLite's file lock, or between the two passes of a section run twice, is
 * either committed before the close or rejected by name (SessionStoreClosedError, SESSION_DB_CLOSED),
 * and every one of them settles.
 *
 * Why: a write left queued by one test ran after the next test's reset and wrote its row into the
 * fresh store (the leftover row of tests/providers/turn-end-status-write.test.ts, de43a6a4e6). The
 * session writer of stage 2 makes such late writes more common: each answer comes later.
 *
 * Each case reads the store's rows the moment the store closed, lets the queued writes go, and reads
 * them again: a row more is a write that landed after the close. The writes are called in the same
 * turn as the close: each is still in its own awaits (ensureSessionInit) when the store closes, and
 * its epoch is the one it noted at its entry (session-tracker.ts sessionWriteCall), not the one of
 * the moment it reaches the lock.
 *
 * Not covered, by design: a write CALLED after the close by a chain that began before it (a
 * fire-and-forget refine that awaits, then writes, such as the fork title's in
 * src/core/sessions/session-controls.ts). It belongs to the store open at its call, and runs there.
 *
 * Not covered yet, in the second describe: writes that still land in the store opened after. Each
 * case holds what happens today, so it goes red when src/ closes its gap: turn it round then. A gap
 * is open in a test process only: a server never closes its store or wipes its home.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-store-epoch'))

import {
  _resetSessionTrackerForTesting, _withSessionWriteLockForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord,
} from '../../src/core/session-tracker.js'
import * as sessionDb from '../../src/core/session-db.js'
import { applySessionCopyInSlices, closeDb, COPY_SLICE_ROWS, getDb, SESSION_DB_PATH, _setSectionRerunForTesting, transactionWhenFree } from '../../src/core/session-db.js'
import { noteHeldOnHost, resetHostHeldForTesting } from '../../src/core/org/host-held-lines.js'
import { composeHinted, renderHintBlock } from '../../src/core/hints/hint-format.js'
import Database from '../../src/lib/sqlite.js'
import { runSessionMigrationIfNeeded } from '../../src/core/session-db-migration.js'
import { SESSIONS_FILE, WALNUT_HOME } from '../../src/constants.js'
import type { SessionRecord } from '../../src/core/types.js'

const N = 8
const sid = (tag: number, i: number) => `5e000000-0000-4000-8000-${(tag * 0x1000 + i).toString(16).padStart(12, '0')}`

/** The ids the store holds now, read through the store's own handle (opened again when closed). */
function storedIds(): string[] {
  return (getDb()!.prepare('SELECT claude_session_id FROM sessions ORDER BY claude_session_id').pluck().all() as string[])
}

/** Every promise's outcome, or a failure naming how many never settled within `ms`. */
async function settleWithin<T>(ps: Promise<T>[], ms = 10_000): Promise<PromiseSettledResult<T>[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const out = await Promise.race([
    Promise.allSettled(ps),
    new Promise<'timeout'>((r) => { timer = setTimeout(() => r('timeout'), ms) }),
  ])
  clearTimeout(timer)
  if (out === 'timeout') throw new Error(`writes left unsettled after ${ms} ms`)
  return out
}

/**
 * The writes, each with its rejection taken at once: one may be refused before the case reaches
 * settleWithin (a wait for the file lock sees the wipe on its next try), and its outcome is read there.
 */
function calls<T>(ps: Promise<T>[]): Promise<T>[] {
  for (const p of ps) p.catch(() => {})
  return ps
}

/** A write's outcome is a rejection by name: the store closed after it was called. */
function expectRefusedByName(results: PromiseSettledResult<unknown>[]): void {
  for (const r of results) {
    expect(r.status).toBe('rejected')
    const err = (r as PromiseRejectedResult).reason as { name?: string; code?: string }
    expect(err.code).toBe('SESSION_DB_CLOSED')
    expect(err.name).toBe('SessionStoreClosedError')
    expect(err).toBeInstanceOf(sessionDb.SessionStoreClosedError)
  }
}

/** The wipe with no turn of the loop in it: a write called just before has only its own first turn behind it. */
function wipeHomeNow(): void {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(WALNUT_HOME, { recursive: true })
}

async function wipeHome(): Promise<void> {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}

/** Hold the tracker's write lock until the returned release is called: its body runs once this resolves. */
async function holdWriteLock(): Promise<{ held: Promise<void>; release: () => void }> {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const held = _withSessionWriteLockForTesting(() => gate)
  await new Promise<void>((r) => setImmediate(r))
  return { held, release }
}

/** A leader's row as a copy put carries it. */
const copyRow = (tag: number, i: number): SessionRecord => ({
  claudeSessionId: sid(tag, i), taskId: 'copied', project: 'p', startedAt: '2026-12-01T00:00:00Z', lastActiveAt: '2026-12-01T00:00:00Z',
  messageCount: 0, cwd: '/w', host: 'elsewhere', process_status: 'idle', mode: 'default',
})

/** Run `act` with every look at the store's file through `look(n)`, the nth look from 1: true or false answers it, undefined looks. */
async function withLooks<T>(look: (n: number) => boolean | undefined, act: () => T | Promise<T>): Promise<{ looks: number; value: T }> {
  const real = fs.existsSync.bind(fs)
  let looks = 0
  const spy = vi.spyOn(fs, 'existsSync').mockImplementation((p) => (String(p) === SESSION_DB_PATH ? look(++looks) : undefined) ?? real(p))
  try { return { value: await act(), looks } } finally { spy.mockRestore() }
}

beforeEach(async () => {
  resetHostHeldForTesting()
  _setSectionRerunForTesting(null)
  closeDb()
  _resetSessionTrackerForTesting()
  await wipeHome()
})
afterEach(() => {
  _setSectionRerunForTesting(null)
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a write called before the store closed never lands in the store opened after', () => {
  it('closeDb: writes queued behind the write lock are rejected by name, the reopened store has only what committed before', async () => {
    for (let i = 0; i < 2; i++) await createSessionRecord(sid(1, i), '', 'p', '/w', { title: `before ${i}` })
    const lock = await holdWriteLock()
    const queued = calls([
      ...Array.from({ length: N }, (_, i) => createSessionRecord(sid(2, i), '', 'p', '/w', { title: `queued ${i}` })),
      updateSessionRecord(sid(1, 0), { title: 'queued update' }),
    ])
    closeDb()
    const atClose = storedIds()
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    // A row more than the store held at its close is a write that landed after it.
    expect(storedIds()).toEqual(atClose)
    expect(atClose).toEqual([sid(1, 0), sid(1, 1)])
    expect((await getSessionByClaudeId(sid(1, 0)))?.title).toBe('before 0')
    expectRefusedByName(results)
  })

  it('a wipe of the data home (the handle reopenIfWiped replaces): queued writes never reach the new file', async () => {
    await createSessionRecord(sid(3, 0), '', 'p', '/w', { title: 'before' })
    const lock = await holdWriteLock()
    const queued = calls(Array.from({ length: N }, (_, i) => createSessionRecord(sid(4, i), '', 'p', '/w', { title: `queued ${i}` })))
    await wipeHome()
    const atWipe = storedIds()
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    expect(storedIds()).toEqual(atWipe)
    expect(atWipe).toEqual([])
    expectRefusedByName(results)
  })

  it('a teardown (closeDb, the tracker reset, a wipe): queued writes are refused, and a write called after it runs', async () => {
    // The store open and the tracker initialised first: the writes below reach the lock at once.
    await createSessionRecord(sid(5, 50), '', 'p', '/w', { title: 'before' })
    const lock = await holdWriteLock()
    const queued = calls(Array.from({ length: N }, (_, i) => createSessionRecord(sid(5, i), '', 'p', '/w', { title: `queued ${i}` })))
    closeDb()
    _resetSessionTrackerForTesting()
    await wipeHome()
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    expect(storedIds()).toEqual([])
    expectRefusedByName(results)
    // A write called after the reset runs as any other.
    await createSessionRecord(sid(5, 99), '', 'p', '/w', { title: 'after' })
    expect(storedIds()).toEqual([sid(5, 99)])
  })

  it('the tracker reset alone, the store left open: a write queued behind the lock before it is refused by name', async () => {
    await createSessionRecord(sid(13, 50), '', 'p', '/w', { title: 'before' })
    const lock = await holdWriteLock()
    const queued = calls(Array.from({ length: N }, (_, i) => createSessionRecord(sid(13, i), '', 'p', '/w', { title: `queued ${i}` })))
    const epoch = sessionDb.sessionStoreEpoch()
    _resetSessionTrackerForTesting()
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    // Nothing but the reset refused them: the store never closed.
    expect(sessionDb.sessionStoreEpoch()).toBe(epoch)
    expect(storedIds()).toEqual([sid(13, 50)])
    expectRefusedByName(results)
    for (const r of results) expect(String((r as PromiseRejectedResult).reason)).toMatch(/the session tracker was reset/)
  })

  it('a section its body reaches after an await of its own, the store closed in that await: refused, by the epoch of the call', async () => {
    await createSessionRecord(sid(14, 0), '', 'p', '/w', { title: 'before' })
    let go!: () => void
    const gate = new Promise<void>((r) => { go = r })
    let began = false
    const write = calls([_withSessionWriteLockForTesting(async () => {
      began = true
      await gate
      return transactionWhenFree('test.late-section', (db) => { db.prepare('DELETE FROM sessions').run() })
    })])
    await vi.waitFor(() => expect(began).toBe(true))
    closeDb()
    // The store is open again when the section comes: its own moment's epoch would let it through.
    expect(storedIds()).toEqual([sid(14, 0)])
    go()
    const results = await settleWithin(write)
    expect(storedIds()).toEqual([sid(14, 0)])
    expectRefusedByName(results)
  })

  it('a slice of a copy put waiting for SQLite\'s file lock across a wipe gives up by name, never commits in the new file', async () => {
    await createSessionRecord(sid(15, 0), '', 'p', '/w', { title: 'before' })
    const other = new Database(SESSION_DB_PATH)
    other.exec('BEGIN IMMEDIATE')
    try {
      const waiting = calls([applySessionCopyInSlices({ rows: [copyRow(16, 0)] })])
      wipeHomeNow()
      const results = await settleWithin(waiting)
      expect(storedIds()).toEqual([])
      expectRefusedByName(results)
    } finally {
      try { if (other.inTransaction) other.exec('ROLLBACK') } catch { /* closed below */ }
      other.close()
    }
  })

  it('a write waiting for SQLite\'s file lock across a wipe gives up by name, never commits in the new file', async () => {
    await createSessionRecord(sid(6, 0), '', 'p', '/w', { title: 'before' })
    // Another connection holds the file's write lock: the write waits with the loop free (waitForLockThenRun).
    const other = new Database(SESSION_DB_PATH)
    other.exec('BEGIN IMMEDIATE')
    const waiting = calls([createSessionRecord(sid(7, 0), '', 'p', '/w', { title: 'waited' })])
    await new Promise((r) => setTimeout(r, 30))
    await wipeHome()
    try {
      const results = await settleWithin(waiting)
      other.exec('ROLLBACK')
      expect(storedIds()).toEqual([])
      expectRefusedByName(results)
    } finally {
      try { if (other.inTransaction) other.exec('ROLLBACK') } catch { /* closed below */ }
      other.close()
    }
  })

  it('a write waiting for SQLite\'s file lock across closeDb gives up by name', async () => {
    await createSessionRecord(sid(8, 0), '', 'p', '/w', { title: 'before' })
    const other = new Database(SESSION_DB_PATH)
    other.exec('BEGIN IMMEDIATE')
    const waiting = calls([createSessionRecord(sid(9, 0), '', 'p', '/w', { title: 'waited' })])
    await new Promise((r) => setTimeout(r, 30))
    closeDb()
    try {
      const results = await settleWithin(waiting)
      other.exec('ROLLBACK')
      expect(storedIds()).toEqual([sid(8, 0)])
      expectRefusedByName(results)
    } finally {
      try { if (other.inTransaction) other.exec('ROLLBACK') } catch { /* closed below */ }
      other.close()
    }
  })

  it('a section run twice: a wipe between its passes stops the second pass by name', async () => {
    await createSessionRecord(sid(10, 0), '', 'p', '/w', { title: 'before' })
    let wiped = false
    _setSectionRerunForTesting({
      between: (label) => {
        if (wiped || label !== 'tracker.create-record') return
        wiped = true
        wipeHomeNow()
      },
    })
    const results = await settleWithin([createSessionRecord(sid(11, 0), '', 'p', '/w', { title: 'two passes' })])
    _setSectionRerunForTesting(null)
    expect(wiped).toBe(true)
    expect(storedIds()).toEqual([])
    expectRefusedByName(results)
  })

  it('the import of a legacy sessions.json, the store closed while it reads the file: it fails, and none of its rows land in the new store', async () => {
    getDb()
    fs.writeFileSync(SESSIONS_FILE, JSON.stringify({ version: 2, sessions: [copyRow(24, 0)] }))
    const importing = calls([runSessionMigrationIfNeeded()])
    closeDb()
    // The store's file only: the legacy file is still being read.
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(SESSION_DB_PATH + suffix, { force: true })
    expect(storedIds()).toEqual([])
    const [r] = await settleWithin(importing)
    // No epoch check stops it (it runs in transaction()): its last statement writes a table only the
    // old store has, which takes the rows back. A change that makes the table there needs the check.
    expect(r.status).toBe('rejected')
    expect(storedIds()).toEqual([])
  })

  it('with no close, queued writes all commit, in the order they were called', async () => {
    const lock = await holdWriteLock()
    const committed: number[] = []
    // Called in an order its ids do not give, so a read sorted by id cannot stand in for it.
    const order = [5, 2, 7, 0, 3, 6, 1, 4]
    const queued = calls(order.map((i) => createSessionRecord(sid(12, i), '', 'p', '/w', { title: `queued ${i}` }).then(() => { committed.push(i) })))
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
    expect(committed).toEqual(order)
    expect(getDb()!.prepare('SELECT claude_session_id FROM sessions ORDER BY rowid').pluck().all()).toEqual(order.map((i) => sid(12, i)))
  })
})

describe('known gaps: a write that still lands in the store opened after (what happens today, for stage 2 to turn round)', () => {
  it('a copy put in slices: the slices after a close land in the new store (each notes the epoch when it starts)', async () => {
    getDb()
    const rows = Array.from({ length: COPY_SLICE_ROWS + 1 }, (_, i) => copyRow(20, i))
    const put = applySessionCopyInSlices({ rows })
    // The first slice committed in the call's own turn; the second waits for the loop.
    expect(storedIds()).toHaveLength(COPY_SLICE_ROWS)
    closeDb()
    wipeHomeNow()
    expect(storedIds()).toEqual([])
    await put
    expect(storedIds()).toEqual([sid(20, COPY_SLICE_ROWS)])
  })

  it('a wipe between a section\'s last check and the look that opens its connection: the section commits in the new file', async () => {
    const landedWhenWipedBeforeLook = async (n: number): Promise<{ looks: number; value: 'landed' | 'refused' }> => {
      closeDb()
      wipeHomeNow()
      getDb()
      return withLooks((look) => { if (look === n) wipeHomeNow(); return undefined }, async () => {
        try {
          await transactionWhenFree('test.looks', (db) => { db.prepare("INSERT INTO session_host_held (id, sid, thread, at, kept) VALUES ('row', 's', 't', 'a', 1)").run() })
          return 'landed'
        } catch (err) {
          expect((err as { code?: string }).code).toBe('SESSION_DB_CLOSED')
          return 'refused'
        }
      })
    }
    const { looks } = await landedWhenWipedBeforeLook(0)
    const outcomes: string[] = []
    for (let n = 1; n <= looks; n++) outcomes.push((await landedWhenWipedBeforeLook(n)).value)
    // Before the first look: the write was called after the wipe, and is the new store's. Before any
    // later one it is refused, but for the last: getDb looks again there, and nothing checks after it.
    expect(looks).toBeGreaterThan(2)
    expect(outcomes).toEqual(['landed', ...Array.from({ length: looks - 2 }, () => 'refused'), 'landed'])
  })

  it('the same window in the wait for SQLite\'s file lock: a wipe after the wait\'s check commits in the new file', async () => {
    const waitedOutWipeBeforeLook = async (n: number): Promise<'landed' | 'refused'> => {
      closeDb()
      wipeHomeNow()
      getDb()
      const other = new Database(SESSION_DB_PATH)
      other.exec('BEGIN IMMEDIATE')
      try {
        // Its first try found the lock held, in this turn: every look from here on is the wait's.
        const waiting = calls([Promise.resolve(transactionWhenFree('test.wait-looks', (db) => { db.prepare("INSERT INTO session_host_held (id, sid, thread, at, kept) VALUES ('row', 's', 't', 'a', 1)").run() }))])
        const { value: [r] } = await withLooks((look) => { if (look === n) wipeHomeNow(); return undefined }, () => settleWithin(waiting))
        if (r.status === 'rejected') expectRefusedByName([r])
        return r.status === 'fulfilled' ? 'landed' : 'refused'
      } finally {
        try { if (other.inTransaction) other.exec('ROLLBACK') } catch { /* closed below */ }
        other.close()
      }
    }
    // Look 1 is the check of the wait's epoch; look 2 is getDb's, for the connection.
    expect(await waitedOutWipeBeforeLook(1)).toBe('refused')
    expect(await waitedOutWipeBeforeLook(2)).toBe('landed')
  })

  it('one false "gone" of the file: the next real wipe is not counted, and a queued write lands in the new store', async () => {
    await createSessionRecord(sid(21, 0), '', 'p', '/w', { title: 'before' })
    const before = sessionDb.sessionStoreEpoch()
    await withLooks(() => false, () => { expect(sessionDb.sessionStoreEpoch()).toBe(before + 1) })
    const lock = await holdWriteLock()
    const queued = calls([createSessionRecord(sid(22, 0), '', 'p', '/w', { title: 'queued' })])
    wipeHomeNow()
    lock.release()
    await Promise.allSettled([lock.held])
    const [r] = await settleWithin(queued)
    expect(r.status).toBe('fulfilled')
    expect(storedIds()).toEqual([sid(22, 0)])
  })

  it('a held-lines write queued before a close lands in the new store (it notes the epoch when its turn comes)', async () => {
    const heldIds = () => getDb()!.prepare('SELECT id FROM session_host_held').pluck().all()
    getDb()
    const message = composeHinted('Which oven?', { before: [renderHintBlock('threads', 'filed under thread th-aaaa1111 "Oven plan"')], after: [] })
    const noted = noteHeldOnHost(sid(23, 0), [{ id: 'qm-held-1', message, enqueuedAt: '2026-12-01T00:00:00Z' }])
    closeDb()
    wipeHomeNow()
    expect(heldIds()).toEqual([])
    await noted
    expect(heldIds()).toEqual(['qm-held-1'])
  })
})
