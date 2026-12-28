/**
 * A session's task changed on the leader by a delete or a merge is told to the host that runs the
 * session (src/core/sessions/host-task-told.ts).
 *
 * 2026-12-28: a task was deleted, the leader took it off its session's row and never told the host.
 * The host sent its whole row three days later, still naming the deleted task, and Walnut Health
 * counted a host that names sessions that are not its own.
 *
 * Real session store against a temp home. No host exists here: the call to it is stood in for by
 * `hostRow`, the task the host's own row names.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const mocks = vi.hoisted(() => ({
  /** What the host's own row names, by session. */
  hostRow: new Map<string, string>(),
  onJudgingHost: vi.fn(),
  refused: vi.fn(),
}))

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-task-told'))
vi.mock('../../../src/core/sessions/host-judged-controls.js', async (orig) => ({
  ...(await orig<object>()),
  onJudgingHost: mocks.onJudgingHost,
}))
vi.mock('../../../src/core/session-channel/refused-sessions.js', async (orig) => ({
  ...(await orig<object>()),
  noteRefusedSessions: mocks.refused,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  _resetSessionTrackerForTesting, applyHostChannelBatch, createSessionRecord, getSessionByClaudeId,
  relinkSessionsToTask, unlinkSessionsFromTasks, updateSessionRecord,
} from '../../../src/core/session-tracker.js'
import { closeDb } from '../../../src/core/session-db.js'
import { _resetHostBindsForTesting, noteHostBindsSessions } from '../../../src/core/sessions/session-binding.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import {
  _hostTasksToldForTesting, _resetHostTaskToldForTesting, hostNamedOtherTask, TELL_TRIES, TOLD_SETTLE_MS,
} from '../../../src/core/sessions/host-task-told.js'

const HOST = 'devbox'
const SID = '22222222-2222-4222-8222-222222222222'
let seq = 0

/** The host sends its row of the session, as it stands there (a restart: the whole row). */
async function hostSendsItsRow(sid = SID) {
  const row = await getSessionByClaudeId(sid)
  const r = await applyHostChannelBatch({
    hostId: HOST, renames: [], cursor: { logId: `L-${HOST}`, seq: ++seq },
    rows: [{ sid, born: true, seq, patch: { ...(row as unknown as Record<string, unknown>), taskId: mocks.hostRow.get(sid) ?? '' } }],
  })
  await _hostTasksToldForTesting()
  await vi.dynamicImportSettled()
  return r
}

beforeEach(async () => {
  mocks.hostRow.clear()
  mocks.refused.mockClear()
  mocks.onJudgingHost.mockReset()
  mocks.onJudgingHost.mockImplementation(async (sid: string, _member: string, [binding]: [{ taskId: string }]) => {
    mocks.hostRow.set(sid, binding.taskId)
    return { lane: null, taskId: binding.taskId, project: 'proj' }
  })
  _resetHostBindsForTesting()
  _resetHostTaskToldForTesting()
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  seq = 0
  await createSessionRecord(SID, 'task-gone', 'proj', '/repo/walnut', { title: 'Runs on the dev box', host: HOST })
  await updateSessionRecord(SID, { judge: 'host' })
  mocks.hostRow.set(SID, 'task-gone')
})

afterEach(async () => {
  await _hostTasksToldForTesting()
  closeDb()
  _resetSessionTrackerForTesting()
})

describe('a task the leader takes from a session its host runs', () => {
  it('deleted: the host is told, and its next whole row names no task', async () => {
    noteHostBindsSessions(HOST, true)
    await unlinkSessionsFromTasks(['task-gone'])
    await _hostTasksToldForTesting()
    expect(mocks.onJudgingHost.mock.calls.map((c) => c.slice(0, 3))).toEqual([[SID, 'bindSession', [{ taskId: '' }]]])
    expect((await hostSendsItsRow()).taskKept).toBeUndefined()
    expect(mocks.refused).not.toHaveBeenCalled()
  })

  it('merged away: the host is told the task that took its place', async () => {
    noteHostBindsSessions(HOST, true)
    await relinkSessionsToTask('task-gone', 'task-kept')
    await _hostTasksToldForTesting()
    expect(mocks.hostRow.get(SID)).toBe('task-kept')
    expect((await getSessionByClaudeId(SID))?.taskId).toBe('task-kept')
  })

  it('while the host is away: told at its next report', async () => {
    await unlinkSessionsFromTasks(['task-gone'])
    await _hostTasksToldForTesting()
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    noteHostBindsSessions(HOST, true)
    await _hostTasksToldForTesting()
    expect(mocks.hostRow.get(SID)).toBe('')
  })

  it('a session this server runs itself asks nobody', async () => {
    noteHostBindsSessions(HOST, true)
    await createSessionRecord('11111111-1111-4111-8111-111111111111', 'task-here', 'proj', '/repo/walnut', { title: 'Runs here' })
    await unlinkSessionsFromTasks(['task-here'])
    await _hostTasksToldForTesting()
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
  })
})

describe('a host whose row still names the old task', () => {
  it('was never told (this server restarted since): told now, the leader\'s row kept, nothing counted', async () => {
    await unlinkSessionsFromTasks(['task-gone'])
    _resetHostTaskToldForTesting()
    noteHostBindsSessions(HOST, true)
    expect((await hostSendsItsRow()).taskKept).toEqual([SID])
    expect((await getSessionByClaudeId(SID))?.taskId ?? '').toBe('')
    expect(mocks.hostRow.get(SID)).toBe('')
    expect((await hostSendsItsRow()).taskKept).toBeUndefined()
    expect(mocks.refused).not.toHaveBeenCalled()
  })

  it('runs a service that cannot take it: asked nothing and not counted', async () => {
    noteHostBindsSessions(HOST, false)
    await unlinkSessionsFromTasks(['task-gone'])
    await hostSendsItsRow()
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect(mocks.refused).not.toHaveBeenCalled()
  })

  it('took the leader\'s task and names another later: told once more, then counted, never asked in a loop', async () => {
    noteHostBindsSessions(HOST, true)
    await unlinkSessionsFromTasks(['task-gone'])
    await _hostTasksToldForTesting()
    const named = async (now?: number) => {
      hostNamedOtherTask(HOST, [{ sid: SID, host: HOST, taskId: '' }], now)
      await _hostTasksToldForTesting()
      await vi.dynamicImportSettled()
    }
    // On its way before the host took it: neither asked again nor counted.
    await named()
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)
    const later = Date.now() + 2 * TOLD_SETTLE_MS
    await named(later)
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(2)
    expect(mocks.refused).not.toHaveBeenCalled()
    await named(later)
    expect(mocks.refused).toHaveBeenCalledWith(HOST, [SID], 'task')
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['refuses every ask', new SessionControlError('Session not found', 404), 1],
    ['never answers (its session side is down)', new Error('the host did not answer in time'), 0],
  ])('%s while it names another task: asked no more than its tries, counted only for a refusal of its own', async (_what, err, counted) => {
    mocks.onJudgingHost.mockRejectedValue(err)
    noteHostBindsSessions(HOST, true)
    for (let i = 0; i < TELL_TRIES; i++) {
      expect(mocks.refused).not.toHaveBeenCalled()
      hostNamedOtherTask(HOST, [{ sid: SID, host: HOST, taskId: 'task-gone' }])
      await _hostTasksToldForTesting()
      await vi.dynamicImportSettled()
    }
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(TELL_TRIES)
    expect(mocks.refused.mock.calls).toEqual(counted ? [[HOST, [SID], 'task']] : [])
  })

  it('does not confirm: asked once a report, and no more after its tries are used up', async () => {
    mocks.onJudgingHost.mockRejectedValue(new Error('the host did not answer in time'))
    noteHostBindsSessions(HOST, true)
    await unlinkSessionsFromTasks(['task-gone'])
    await _hostTasksToldForTesting()
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)
    for (let i = 0; i < TELL_TRIES + 3; i++) {
      noteHostBindsSessions(HOST, true)
      await _hostTasksToldForTesting()
    }
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(TELL_TRIES)
    expect((await getSessionByClaudeId(SID))?.taskId ?? '').toBe('')
    // The leader's own change, never named against it: no word of a broken host.
    expect(mocks.refused).not.toHaveBeenCalled()
  })

  it('is given another task while it is asked: it ends on that one', async () => {
    noteHostBindsSessions(HOST, true)
    const { writingAsHost } = await import('../../../src/core/sessions/session-row-owner.js')
    mocks.onJudgingHost.mockImplementationOnce(async () => {
      await writingAsHost(() => updateSessionRecord(SID, { taskId: 'task-new' }))
    })
    await unlinkSessionsFromTasks(['task-gone'])
    await _hostTasksToldForTesting()
    expect(mocks.hostRow.get(SID)).toBe('task-new')
  })
})
