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
import { closeDb, getDb, SESSION_DB_PATH, _setSectionRerunForTesting } from '../../src/core/session-db.js'
import Database from '../../src/lib/sqlite.js'
import { WALNUT_HOME } from '../../src/constants.js'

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

beforeEach(async () => {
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

  it('the tracker reset: a body queued behind the lock before it runs against nothing after it', async () => {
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
        fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
        fs.mkdirSync(WALNUT_HOME, { recursive: true })
      },
    })
    const results = await settleWithin([createSessionRecord(sid(11, 0), '', 'p', '/w', { title: 'two passes' })])
    _setSectionRerunForTesting(null)
    expect(wiped).toBe(true)
    expect(storedIds()).toEqual([])
    expectRefusedByName(results)
  })

  it('with no close, queued writes run in call order as before', async () => {
    const lock = await holdWriteLock()
    const queued = calls(Array.from({ length: N }, (_, i) => createSessionRecord(sid(12, i), '', 'p', '/w', { title: `queued ${i}` })))
    lock.release()
    await Promise.allSettled([lock.held])
    const results = await settleWithin(queued)
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true)
    expect(storedIds()).toEqual(Array.from({ length: N }, (_, i) => sid(12, i)))
  })
})

