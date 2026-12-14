/**
 * The session store's reads off the loop thread (session-db.ts): the search's recent list on every
 * keystroke, the fleet's open counts every 5 s, a copy round's keys and a start's whole-table reads.
 *  - the repeated reads (the search, the fleet's count) go to one worker the store keeps
 *    (sqlite-read-worker.ts keptReader), not a worker started and the file opened for each read
 *    (about 20 ms a read); a list of thousands of rows goes to a worker of its own;
 *  - the one-off whole-table reads each go to a worker of their own with their own deadline: one late
 *    never fails the search's reads or sends them to the loop;
 *  - a read whose store was closed and opened again while it waited answers from the store as it is
 *    now, never from the closed connection, whether the worker answered or failed;
 *  - a read whose store was closed and not opened again fails: the store is never opened for it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-off-loop-reads'))

import { WALNUT_HOME } from '../../src/constants.js'
import { _sessionDbOpenForTesting, closeDb, getDb, readSessionRowsOffLoop } from '../../src/core/session-db.js'
import { _resetSessionTrackerForTesting, countOpenSessionsByHost, createSessionRecord, listRecentSessionRecords } from '../../src/core/session-tracker.js'
import { _keptWorkersStartedForTesting } from '../../src/lib/sqlite-read-worker.js'

async function wipe(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}
beforeEach(wipe)
afterEach(wipe)

async function seed(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await createSessionRecord(`s-${i}`, `task-${i}`, 'garden', '/w', { pid: 4000 + i })
}

describe('the session store\'s reads off the loop thread', () => {
  it('go to one worker the store keeps, read after read', async () => {
    await seed(5)
    const started = _keptWorkersStartedForTesting()
    for (let i = 0; i < 20; i++) {
      expect((await listRecentSessionRecords(400, { repeated: true })).map((s) => s.claudeSessionId).sort()).toEqual(['s-0', 's-1', 's-2', 's-3', 's-4'])
      await countOpenSessionsByHost()
    }
    expect(_keptWorkersStartedForTesting() - started).toBe(1)
  })

  it('a list of thousands of rows reads on a worker of its own, never queued on the kept one', async () => {
    await seed(5)
    const started = _keptWorkersStartedForTesting()
    expect((await listRecentSessionRecords(10_000)).length).toBe(5)
    expect(_keptWorkersStartedForTesting()).toBe(started)
    // The fleet's count, every 5 s while its page is open, is the kept worker's.
    await countOpenSessionsByHost()
    expect(_keptWorkersStartedForTesting()).toBe(started + 1)
  })

  it('a start\'s read past its deadline sends no search read to the loop', async () => {
    await seed(5)
    const handle = getDb()!
    const onLoop: string[] = []
    const prepare = handle.prepare.bind(handle)
    vi.spyOn(handle, 'prepare').mockImplementation(((sql: string) => { onLoop.push(sql); return prepare(sql) }) as typeof handle.prepare)
    // A whole-table read no worker starts, opens the file and answers in a millisecond: it reads on the loop.
    const start = readSessionRowsOffLoop('SELECT claude_session_id FROM sessions', [], { deadlineMs: 1 })
    const searches = [listRecentSessionRecords(400, { repeated: true }), listRecentSessionRecords(400, { repeated: true })]
    expect((await start).length).toBe(5)
    for (const found of await Promise.all(searches)) expect(found.length).toBe(5)
    // And after it, as before it.
    expect((await listRecentSessionRecords(400, { repeated: true })).length).toBe(5)
    expect(onLoop.filter((sql) => /ORDER BY last_active_at DESC LIMIT/.test(sql)), 'the search\'s reads on the loop').toEqual([])
    expect(onLoop, 'the start\'s read, late, on the loop').toContain('SELECT claude_session_id FROM sessions')
  })

  it('a read whose store was closed while it waited, and not opened again, fails: the store is not opened for it', async () => {
    await seed(2)
    const started = _keptWorkersStartedForTesting()
    const read = listRecentSessionRecords(400, { repeated: true })
    // Until the read waits on the kept worker (microtasks only: no worker message is taken meanwhile).
    for (let i = 0; i < 100 && _keptWorkersStartedForTesting() === started; i++) await Promise.resolve()
    expect(_keptWorkersStartedForTesting()).toBe(started + 1)
    closeDb()
    await expect(read).rejects.toThrow()
    expect(_sessionDbOpenForTesting()).toBe(false)
  })

  it('a read whose store was opened again while it waited answers from the store as it is now', async () => {
    await seed(2)
    const read = listRecentSessionRecords(400, { repeated: true })
    closeDb()
    getDb()
    expect((await read).map((s) => s.claudeSessionId).sort()).toEqual(['s-0', 's-1'])
  })

  it('a read the worker fails while the store was opened again reads the store as it is now, not the closed connection', async () => {
    await seed(1)
    // A TEMP table is the loop's connection's own (the changed-rows record): the worker fails on it,
    // and only the store's handle can answer.
    const read = readSessionRowsOffLoop('SELECT count(*) AS n FROM temp.session_rows_changed')
    closeDb()
    getDb()
    expect(await read).toEqual([{ n: 0 }])
  })
})
