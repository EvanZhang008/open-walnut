/**
 * The session reads that find their rows on a worker thread (session-tracker.ts getSessionsInFolder,
 * resolveSessionByIdOrPrefix) answer with the rows as they are when they answer, not as the worker's
 * snapshot held them.
 *
 * The worker's scan takes 60 ms on a warm file and seconds on a cold one, and the loop runs while it
 * scans. The workspace check (workspaces/still-working.ts) decides a teardown on what the folder read
 * answers: a session resumed in the folder during the scan must read running, or the teardown runs
 * under it. Each test lands a write while the worker's read is in flight: the session store's worker
 * read is wrapped so the write runs after the worker read its snapshot and before the read answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const hooks = vi.hoisted(() => ({
  /** Runs once, after the worker read whose SQL it matches and before that read answers. */
  during: null as null | { match: RegExp; run: () => Promise<void> | void },
  /** Each worker read: its SQL and options. */
  calls: [] as Array<{ sql: string; opts?: { deadlineMs?: number } }>,
}))

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-folder-read-live'))
vi.mock('../../../src/core/session-db.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-db.js')>()
  return {
    ...real,
    readSessionRowsOffLoop: async (sql: string, args?: readonly unknown[], opts?: { deadlineMs?: number }) => {
      hooks.calls.push({ sql, opts })
      const rows = await real.readSessionRowsOffLoop(sql, args, opts)
      const during = hooks.during
      if (during && during.match.test(sql)) {
        hooks.during = null
        await during.run()
      }
      return rows
    },
  }
})

import { closeDb } from '../../../src/core/session-db.js'
import { createSessionRecord, getSessionsInFolder, resolveSessionByIdOrPrefix, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { realStillWorkingIo } from '../../../src/core/workspaces/still-working.js'
import { WALNUT_HOME } from '../../../src/constants.js'

const ROOT = '/home/u/.open-walnut-worktrees/open-walnut/threads-e7a5ea6a'
const PREFIX_ID = 'abcdef12-3456-4789-8abc-def012345678'

beforeEach(async () => {
  hooks.during = null
  hooks.calls = []
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(() => {
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('reads that find their rows on a worker answer with the rows as they are now', () => {
  it('the folder read: a session resumed while the scan ran reads running', async () => {
    await createSessionRecord('s-live', 'task-gone', 'Walnut', `${ROOT}/web`)
    await updateSessionRecord('s-live', { process_status: 'stopped' })
    hooks.during = { match: /cwd LIKE/, run: async () => { await updateSessionRecord('s-live', { process_status: 'running' }) } }
    const found = await getSessionsInFolder(ROOT)
    expect(hooks.during, 'the write landed during the folder read').toBeNull()
    expect(found.map((s) => [s.claudeSessionId, s.process_status])).toEqual([['s-live', 'running']])
  })

  it('the folder read: a session deleted while the scan ran is left out', async () => {
    await createSessionRecord('s-gone', 'task-gone', 'Walnut', ROOT)
    const { deleteSessionRecords } = await import('../../../src/core/session-tracker.js')
    hooks.during = { match: /cwd LIKE/, run: async () => { await deleteSessionRecords(new Set(['s-gone']), 'test') } }
    expect(await getSessionsInFolder(ROOT)).toEqual([])
  })

  it('the workspace check: the task\'s own session, outside the folder, resumed while the folder scan ran, reads running', async () => {
    await createSessionRecord('s-own', 'task-own', 'Walnut', '/home/u/elsewhere')
    await updateSessionRecord('s-own', { process_status: 'stopped' })
    hooks.during = { match: /cwd LIKE/, run: async () => { await updateSessionRecord('s-own', { process_status: 'running' }) } }
    const found = await realStillWorkingIo.sessions('task-own', ROOT)
    expect(hooks.during, 'the write landed during the folder read').toBeNull()
    expect(found.map((s) => [s.claudeSessionId, s.process_status])).toEqual([['s-own', 'running']])
  })

  it('the id prefix read: its worker has a deadline of 2 s, past which it reads on the loop', async () => {
    await createSessionRecord(PREFIX_ID, 'task-p', 'Walnut', ROOT)
    const answer = await resolveSessionByIdOrPrefix(PREFIX_ID.slice(0, 8))
    expect(answer.status).toBe('found')
    const read = hooks.calls.filter((c) => /claude_session_id LIKE/.test(c.sql))
    expect(read.map((c) => c.opts?.deadlineMs)).toEqual([2_000])
  })

  it('the id prefix read: a store closed while the worker read answers from the store as it is now', async () => {
    await createSessionRecord(PREFIX_ID, 'task-p', 'Walnut', ROOT)
    hooks.during = { match: /claude_session_id LIKE/, run: () => { closeDb() } }
    const answer = await resolveSessionByIdOrPrefix(PREFIX_ID.slice(0, 8))
    expect(hooks.during, 'the store closed during the prefix read').toBeNull()
    expect(answer.status).toBe('found')
    expect(answer.status === 'found' ? answer.session.claudeSessionId : null).toBe(PREFIX_ID)
  })
})
