/**
 * A turn end hands the session's queue on (processNext), whatever its status bookkeeping does.
 *
 * 2026-12-20: tests/e2e/reply-card-attach-read-on.test.ts found the queue never handed on at a
 * replayed turn end after a restart. The runner's SESSION_RESULT handler calls the held session's
 * turn-end hand-over (statusCommitsBefore, noteTurnVerdictWrite) before it reaches processNext, and
 * that test's stand-in session had neither method: the handler threw, the bus dropped the event
 * for the runner, and processNext never ran. A throw there, from any session or any bug in that
 * bookkeeping, now is logged and the turn end still hands the queue on.
 *
 * What's real: SessionRunner (init's bus subscription and its SESSION_RESULT handler) and a
 * ClaudeCodeSession it holds. Stood in: processNext (only counted) and, per case, the hand-over
 * method made to throw.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-turn-end-hands-queue-on'))
vi.mock('../../src/providers/session-manager.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/providers/session-manager.js')>()),
  ensureLocalDaemon: async () => {},
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { resetCache } from '../../src/core/session-message-queue.js'
import { resetLineConsumption } from '../../src/providers/line-consumption.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import { endKeptWork } from '../helpers/end-kept-work.js'

const SID = '10000000-0000-4000-8000-000000000e21'
const TASK = 'queue-on-task'

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  resetLineConsumption()
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  resetCache()
  await createSessionRecord(SID, TASK, 'test', WALNUT_HOME, { initialProcessStatus: 'running' })
})

afterEach(async () => {
  await endKeptWork()
  bus.clear()
  resetLineConsumption()
  resetCache()
  closeDb()
  _resetSessionTrackerForTesting()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 })
})

const ERROR_LINE = 'turn end: the status bookkeeping threw; the queue is still handed on'

describe('a turn end hands the queue on', () => {
  it.each([
    { breaks: null, late: false, name: 'control: a live turn end' },
    { breaks: null, late: true, name: 'control: a turn end read back late (a replay)' },
    { breaks: 'statusCommitsBefore', late: false, name: 'the hand-over\'s wait throws: a live turn end' },
    { breaks: 'statusCommitsBefore', late: true, name: 'the hand-over\'s wait throws: a turn end read back late' },
    { breaks: 'noteTurnVerdictWrite', late: false, name: 'the hand-over throws: a live turn end' },
    { breaks: 'noteTurnVerdictWrite', late: true, name: 'the hand-over throws: a turn end read back late' },
  ] as const)('$name', async ({ breaks, late }) => {
    const runner = new SessionRunner('/bin/true')
    const handedOn = vi.spyOn(runner as unknown as { processNext(sid: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
    const errors = vi.spyOn(log.session, 'error')
    const session = new ClaudeCodeSession(TASK, 'test', '/bin/true')
    ;(session as unknown as { claudeSessionId: string }).claudeSessionId = SID
    if (breaks) vi.spyOn(session, breaks).mockImplementation(() => { throw new TypeError(`${breaks} is not a function`) })
    ;(runner as unknown as { sessions: Map<string, ClaudeCodeSession> }).sessions.set(TASK, session)
    runner.init([])
    try {
      // Init's startup recovery writes the queue (loadQueue) on its own: settled first, so that write
      // lands before this test's store is removed, and a hand-on it made is not taken for the turn end's.
      await runner.startupRecoveryDone
      expect(handedOn).not.toHaveBeenCalled()
      expect(runner.findSessionByClaudeId(SID)).toBe(session)
      bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId: TASK, turnGen: 1, result: 'Done.', isError: false, totalCost: 0, costDelta: 0, duration: 100 },
        ['session-runner'], { source: 'test', ...(late ? { late: true, timestamp: Date.now() - 60_000 } : {}) })
      await vi.waitFor(() => expect(handedOn).toHaveBeenCalledWith(SID))
      const said = errors.mock.calls.filter((c) => c[0] === ERROR_LINE)
      // The throw is said, with its session and its stack; with nothing broken nothing is.
      expect(said.map((c) => (c[1] as { sessionId?: string }).sessionId)).toEqual(breaks ? [SID] : [])
      for (const c of said) expect((c[1] as { stack?: string }).stack).toContain(`${breaks} is not a function`)
    } finally {
      runner.destroyAndKill()
    }
  })
})
