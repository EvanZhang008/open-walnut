/**
 * A row's end that clears its pid, then the runner's next record persist (persistSessionRecord ->
 * createSessionRecord) naming that same pid: the runner still holds the pid of the process the end was
 * about (an outside writer cannot null it), and every turn end persists it. createSessionRecord read
 * any pid other than the row's as a new process: it wrote the ended process's pid back and said the
 * row 'running' again. The tracker now keeps the pid an end cleared (endedPid, on the row's payload)
 * and reads that same pid on a still-ended row as the ended process's echo, not a new one. A pid it
 * never saw (a resume's new process) is a new process, as before.
 *
 * Real: the tracker and its SQLite store. Faked: the daemon a task completion asks to stop the CLI,
 * which only records the ask, and the runner it tells of the teardown.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ended-pid'))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getConnectedDaemonConnection: () => ({
    connected: true,
    hasCapability: () => true,
    async send() { return { ok: true, stopped: true } },
  }),
  isDaemonConnected: () => true,
  getDaemonDisconnectedSince: () => null,
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { markExpectedTeardown: () => () => {} },
}))
vi.mock('../../../src/web/terminal/dtach-lifecycle.js', () => ({
  conditionalReap: async () => 'kept',
}))

import {
  batchUpdateSessionRecords, completeTaskSessions, createSessionRecord, getSessionByClaudeId,
  renameSessionId, updateSessionRecord, updateSessionRecordConditionally, _resetSessionTrackerForTesting,
} from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/session-db.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import type { SessionRecord } from '../../../src/core/types.js'

const SID = '7b000000-0000-4000-8000-0000000000c1'
const NEW = '7b000000-0000-4000-8000-0000000000c2'
const ENDED = 999_999_801
const NEXT = 999_999_802

beforeEach(async () => {
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** The runner's persist at a turn end: the record's settings and the pid the runner holds. */
const persist = (pid: number) => createSessionRecord(SID, 'task-ended-pid', 'proj', '/repo/walnut', { pid, mode: 'bypass' })

/** A live session: running, its process ENDED. */
async function liveRow(): Promise<void> {
  await createSessionRecord(SID, 'task-ended-pid', 'proj', '/repo/walnut', { pid: ENDED, initialProcessStatus: 'running' })
  expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: ENDED })
}

const stopPatch = { process_status: 'stopped', pid: undefined, activity: undefined, status_reason: 'user_terminated', status_changed_by: 'user' } as const

/** Each writer that ends a row and clears its pid. */
const enders: Array<{ name: string; end: () => Promise<unknown>; status: SessionRecord['process_status'] }> = [
  { name: 'a person\'s stop (the stop coordinator\'s confirm)', status: 'stopped',
    end: () => updateSessionRecordConditionally(SID, stopPatch as never, () => true) },
  { name: 'a stop written as a plain update', status: 'stopped',
    end: () => updateSessionRecord(SID, stopPatch as never) },
  { name: 'a stop written to a batch of rows', status: 'stopped',
    end: () => batchUpdateSessionRecords([SID], stopPatch as never) },
  { name: 'an error, whose pid the tracker clears itself', status: 'error',
    end: () => updateSessionRecord(SID, { process_status: 'error', errorMessage: 'Process exited without result', status_reason: 'process_exited_no_result', status_changed_by: 'health-monitor' } as never) },
  { name: 'the completion of its task', status: 'stopped',
    end: () => completeTaskSessions([SID]) },
]

describe('a record persist naming the pid an end cleared', () => {
  for (const { name, end, status } of enders) {
    it(`after ${name}: leaves the row ended with no pid`, async () => {
      await liveRow()
      await end()
      expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: status })
      await persist(ENDED)
      const row = await getSessionByClaudeId(SID)
      expect(row?.process_status).toBe(status)
      expect(row?.pid).toBeUndefined()
      // The rest of the persist still lands.
      expect(row?.mode).toBe('bypass')
    })

    it(`after ${name}: a new process's pid is written and the row runs`, async () => {
      await liveRow()
      await end()
      await persist(NEXT)
      expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: NEXT })
    })
  }

  it('a row a later process ran forgets the pid an earlier end cleared', async () => {
    await liveRow()
    await updateSessionRecord(SID, stopPatch as never)
    // A resume: a new process, then a stop that keeps its pid (the health monitor's normal completion).
    await persist(NEXT)
    await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'normal_completion', status_changed_by: 'health-monitor' } as never)
    // A later process the host happens to give the first one's pid number: a new process.
    await persist(ENDED)
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: ENDED })
  })

  it('a row whose live pid was written by a plain update forgets the pid an earlier end cleared', async () => {
    await liveRow()
    await updateSessionRecord(SID, stopPatch as never)
    await updateSessionRecord(SID, { process_status: 'running', pid: NEXT } as never)
    await updateSessionRecord(SID, { process_status: 'stopped', status_reason: 'normal_completion', status_changed_by: 'health-monitor' } as never)
    await persist(ENDED)
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: ENDED })
  })

  it('a row running again keeps any pid a persist names', async () => {
    await liveRow()
    await updateSessionRecord(SID, stopPatch as never)
    // A send resumed the session; its status is written before the new process's persist.
    await updateSessionRecord(SID, { process_status: 'running', status_reason: 'session_started', status_changed_by: 'session-runner' } as never)
    await persist(ENDED)
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'running', pid: ENDED })
  })
})

describe('a rename naming the pid an end cleared', () => {
  it('moves the ended row to its new id with no pid', async () => {
    await liveRow()
    await updateSessionRecordConditionally(SID, stopPatch as never, () => true)
    await renameSessionId(SID, NEW, { pid: ENDED })
    expect(await getSessionByClaudeId(SID)).toBeNull()
    const row = await getSessionByClaudeId(NEW)
    expect(row?.process_status).toBe('stopped')
    expect(row?.pid).toBeUndefined()
  })

  it('carries the cleared pid to the new id: a later persist of it there is an echo too', async () => {
    await liveRow()
    await updateSessionRecordConditionally(SID, stopPatch as never, () => true)
    await renameSessionId(SID, NEW)
    await createSessionRecord(NEW, 'task-ended-pid', 'proj', '/repo/walnut', { pid: ENDED })
    const row = await getSessionByClaudeId(NEW)
    expect(row?.process_status).toBe('stopped')
    expect(row?.pid).toBeUndefined()
  })

  it('writes a new process\'s pid', async () => {
    await liveRow()
    await updateSessionRecordConditionally(SID, stopPatch as never, () => true)
    await renameSessionId(SID, NEW, { pid: NEXT })
    expect((await getSessionByClaudeId(NEW))?.pid).toBe(NEXT)
  })
})
