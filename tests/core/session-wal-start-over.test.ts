/**
 * The session list a server holds stays valid when its store's WAL begins again off the loop
 * (sqlite-wal-checkpoint.ts startWalOverOffLoop). The worker's empty commit is another connection's,
 * so it moves `PRAGMA data_version`, which the list is judged by: taken for a real one, every full
 * checkpoint (about two an hour on a busy day) would read thousands of rows again. A commit that is not the
 * empty one is still another process's: its rows are read.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-session-wal-start-over'))

import { _resetSessionTrackerForTesting, _sessionStoreStatsForTesting, createSessionRecord, enterSessionStoreServerMode, listSessions, updateSessionRecord } from '../../src/core/session-tracker.js'
import { _setSessionLockBudgetForTesting, closeDb, getDb, SESSION_DB_PATH } from '../../src/core/session-db.js'
import { _forgetWalStartOverForTesting, checkpointRound, startWalCheckpointer, stopWalCheckpointer, walCheckpointsRunning, walCheckpointStats } from '../../src/core/sqlite-wal-checkpoint.js'
import Database, { noteWalStartingOver } from '../../src/lib/sqlite.js'
import { WALNUT_HOME } from '../../src/constants.js'

const scans = () => _sessionStoreStatsForTesting().fullScans
const titled = async (sid: string) => (await listSessions()).find((s) => s.claudeSessionId === sid)?.title

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await createSessionRecord('s1', '', 'p', '/w')
  enterSessionStoreServerMode()
  getDb()!.pragma('wal_autocheckpoint = 20')
  startWalCheckpointer({ everyMs: 3_600_000, gapMs: 0 })
})
afterEach(() => { stopWalCheckpointer(); _forgetWalStartOverForTesting(); closeDb(); _resetSessionTrackerForTesting() })

async function fullCheckpoint(): Promise<void> {
  for (let i = 0; i < 30; i++) await updateSessionRecord('s1', { title: `title ${i}` })
  await listSessions()
  const { runs } = walCheckpointStats()
  await checkpointRound()
  await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(runs + 1)
  await expect.poll(() => walCheckpointsRunning(), { timeout: 20_000 }).toBe(0)
}

it('the list is not read again after the empty commit, and later writes still reach it', async () => {
  await listSessions()
  const before = scans(), { startedOverAlone } = walCheckpointStats()
  await fullCheckpoint()
  expect(walCheckpointStats().startedOverAlone).toBe(startedOverAlone + 1)
  expect(await titled('s1')).toBe('title 29')
  await updateSessionRecord('s1', { title: 'after' })
  expect(await titled('s1')).toBe('after')
  expect(scans()).toBe(before)
})

it('another process\'s commit after it is still read', async () => {
  await fullCheckpoint()
  const before = scans()
  const other = new Database(SESSION_DB_PATH)
  try { other.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run('theirs', 's1') } finally { other.close() }
  await listSessions()
  expect(scans()).toBe(before + 1)
})

it('a commit of another process the list has not read yet is not hidden by the empty one', async () => {
  for (let i = 0; i < 30; i++) await updateSessionRecord('s1', { title: `title ${i}` })
  await listSessions()
  const before = scans(), { runs, startedOverAlone } = walCheckpointStats()
  const other = new Database(SESSION_DB_PATH)
  // Before the count and the version: the empty commit is alone, and the list is already stale.
  try { other.prepare('UPDATE sessions SET title = ? WHERE claude_session_id = ?').run('theirs', 's1') } finally { other.close() }
  await checkpointRound()
  await expect.poll(() => walCheckpointStats().runs, { timeout: 20_000 }).toBe(runs + 1)
  expect(walCheckpointStats().startedOverAlone).toBe(startedOverAlone + 1)
  await listSessions()
  expect(scans()).toBe(before + 1)
})

it('a write that waits while the worker syncs does not give up at the lock budget', async () => {
  _setSessionLockBudgetForTesting(100)
  const at = performance.now()
  const other = new Database(SESSION_DB_PATH)
  try {
    other.exec('BEGIN IMMEDIATE')
    noteWalStartingOver(SESSION_DB_PATH, true)
    const late = updateSessionRecord('s1', { title: 'late' })
    await vi.waitFor(() => expect(performance.now() - at).toBeGreaterThan(400), { timeout: 5_000 })
    other.exec('COMMIT')
    noteWalStartingOver(SESSION_DB_PATH, false)
    await late
    expect(await titled('s1')).toBe('late')
    // Another writer's hold still ends it.
    other.exec('BEGIN IMMEDIATE')
    await expect(updateSessionRecord('s1', { title: 'never' })).rejects.toMatchObject({ code: 'SQLITE_BUSY' })
    other.exec('ROLLBACK')
  } finally {
    noteWalStartingOver(SESSION_DB_PATH, false)
    _setSessionLockBudgetForTesting(null)
    other.close()
  }
})
