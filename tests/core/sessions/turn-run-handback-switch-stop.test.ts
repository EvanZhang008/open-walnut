/**
 * A held hand-back under a leader switch's stop (src/core/sessions/turn-run.ts releaseHeldHandBack).
 *
 * Its replay writes the task's phase. Once the stop began (lib/leader-clocks.ts) neither a retrier's end nor the
 * recheck timer may write it: the final batch is copying the home. The hold is kept and its recheck armed again, so a
 * server that runs on (the stop was given up) still hands the task back. Found 2026-12-06: the timer was armed by an
 * event and belonged to no table of the switch stop's ratchet.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('turn-run-handback-switch-stop'))
import { WALNUT_HOME } from '../../../src/constants.js'
import { closeDb } from '../../../src/core/session-db.js'
import { _resetSessionTrackerForTesting, createSessionRecord, updateSessionRecord, updateSessionRecordConditionally } from '../../../src/core/session-tracker.js'
import { addTask, updateTask, getTask } from '../../../src/core/task-manager.js'
import { applySessionPhase } from '../../../src/core/phase.js'
import { __resetTurnRunForTesting, __setHeldHandBackRecheckForTesting, turnRetryEnded } from '../../../src/core/sessions/turn-run.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'

beforeEach(async () => {
  closeDb(); _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(() => { resumeLeaderClocks(); __resetTurnRunForTesting(); __setHeldHandBackRecheckForTesting(null); closeDb(); _resetSessionTrackerForTesting() })

async function heldTask(sid: string) {
  const { task } = await addTask({ title: 'Held turn' })
  await updateTask(task.id, { phase: 'IN_PROGRESS' })
  await createSessionRecord(sid, task.id, 'demo')
  await updateSessionRecord(sid, {
    process_status: 'error', errorMessage: 'API Error: 500',
    usageLimit: { state: 'waiting', engine: 'claude', since: new Date().toISOString(), resumes: 0, tries: 0 },
  })
  await applySessionPhase(task.id, 'session:error', 'server.ts:session-error', { sessionId: sid })
  return task
}

describe('a held hand-back under a leader switch\'s stop', () => {
  it('a retrier\'s end writes no phase once the stop began, and the hold is kept', async () => {
    const task = await heldTask('sid-stop')
    await updateSessionRecordConditionally('sid-stop', { usageLimit: undefined }, () => true)
    stopLeaderClocks()
    turnRetryEnded('sid-stop', 'usage_limit')
    // Nothing hands it back within the time a replay takes (a few ms without the gate).
    await expect(vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('NEED_ACTION') }, { timeout: 300, interval: 10 })).rejects.toThrow()
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    // The hold was kept, not dropped: the same release goes ahead once writes run again.
    resumeLeaderClocks()
    turnRetryEnded('sid-stop', 'usage_limit')
    await vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('NEED_ACTION') }, { timeout: 5000, interval: 10 })
  })

  it('the recheck timer writes no phase once the stop began, and hands back by itself when the server runs on', async () => {
    __setHeldHandBackRecheckForTesting([20])
    const task = await heldTask('sid-stop-timer')
    await updateSessionRecordConditionally('sid-stop-timer', { usageLimit: undefined }, () => true)
    stopLeaderClocks()
    // Several rechecks fire in this time; none writes.
    await expect(vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('NEED_ACTION') }, { timeout: 300, interval: 10 })).rejects.toThrow()
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    // No retrier and no send says anything: the recheck that was armed again does it.
    resumeLeaderClocks()
    await vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('NEED_ACTION') }, { timeout: 5000, interval: 10 })
  })
})
