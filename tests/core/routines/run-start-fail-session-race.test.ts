/**
 * A routine start that did not come up in time marks its session failed (run-start-deps.ts
 * failSession), unless the session came up after all. That was judged on a read of the row
 * outside the write's section: a start whose pid and status were still queued behind the write
 * lock read as not started, and the failure was written over the session that ran (Error shown
 * while it worked). Now the write judges the row in its own section.
 *
 * Real: the tracker and its SQLite store, defaultRunStartDeps().failSession. The tracker module is
 * the real one, wrapped only to see when failSession has read the row or gone to its write, so the
 * write lock is let go after that and not before.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-run-start-fail-session-race'))

const seen = vi.hoisted(() => ({ steps: [] as string[], wake: null as null | (() => void) }))
vi.mock('../../../src/core/session-tracker.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/session-tracker.js')>()
  const note = (step: string) => { seen.steps.push(step); seen.wake?.() }
  return {
    ...real,
    getSessionByClaudeId: async (...args: Parameters<typeof real.getSessionByClaudeId>) => {
      const row = await real.getSessionByClaudeId(...args)
      note('read')
      return row
    },
    updateSessionRecordConditionally: (...args: Parameters<typeof real.updateSessionRecordConditionally>) => {
      note('conditional')
      return real.updateSessionRecordConditionally(...args)
    },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  createSessionRecord, getSessionByClaudeId, updateSessionRecord,
  _resetSessionTrackerForTesting, _withSessionWriteLockForTesting,
} from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/session-db.js'
import { defaultRunStartDeps } from '../../../src/core/routines/run-start-deps.js'

const SID = '7b000000-0000-4000-8000-0000000000b1'

/** failSession has made its decision: it read the row, or it went to the conditional write. */
function decided(): Promise<void> {
  return new Promise((resolve) => {
    const check = () => { if (seen.steps.length > 0) { seen.wake = null; resolve() } }
    seen.wake = check
    check()
  })
}

beforeEach(async () => {
  seen.steps = []
  seen.wake = null
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a routine start marked failed', () => {
  it('is not written over a session whose start still waits for the write lock', async () => {
    await createSessionRecord(SID, 'task-routine-race', 'proj', '/tmp', { initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    let open!: () => void
    const held = _withSessionWriteLockForTesting(() => new Promise<void>((r) => { open = r }))
    let failing: Promise<'came_up' | void> | undefined
    try {
      // The session came up: its pid and status are written, and wait behind the held lock.
      void updateSessionRecord(SID, { pid: 4242, process_status: 'running', status_reason: 'message_sent' } as never).catch(() => {})
      seen.steps = []
      failing = defaultRunStartDeps().failSession(SID, 'its start never came')
      await decided()
    } finally {
      open()
      await held
    }
    // The caller is told, so it neither retries the attempt nor records it failed.
    expect(await failing).toBe('came_up')
    expect(await getSessionByClaudeId(SID)).toMatchObject({ pid: 4242, process_status: 'running', status_reason: 'message_sent' })
  })

  it('still marks a session that never came up', async () => {
    await createSessionRecord(SID, 'task-routine-race', 'proj', '/tmp', { initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn' })
    expect(await defaultRunStartDeps().failSession(SID, 'its start never came')).toBeUndefined()
    expect(await getSessionByClaudeId(SID)).toMatchObject({ process_status: 'error', status_reason: 'api_error', errorMessage: 'its start never came' })
  })
})
