/**
 * What a session is bound to (its lane, its task, its project) is written where its row is written
 * (src/core/sessions/session-binding.ts).
 *
 * On a session its host's own service judges, those are the host's fields: a leader's own write of
 * them is left out. 2026-12-25: a side question renamed the lane of a prewarmed copy on the leader
 * only, the host's row kept "standby", and the next prewarm retired the thread under its question.
 * So the leader writes its own copy as the host's writer, asks the host, and takes its write back
 * when the host did not confirm.
 *
 * Real session store against a temp home. No host exists here: the call to it is stood in for and
 * only its arguments are read. The session runner is a stub that records what it was told.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

const mocks = vi.hoisted(() => ({
  syncLane: vi.fn(),
  syncTask: vi.fn(),
  onJudgingHost: vi.fn(async (
    _sessionId: string, _member: string, _args?: unknown[], _opts?: { timeoutMs?: number },
  ): Promise<unknown> => ({ lane: null, taskId: '', project: '' })),
  /** This server is a host's own service (a replica named by WALNUT_HOST_KEY). */
  asHost: { on: false },
}))

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-session-binding'))
vi.mock('../../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { syncLane: mocks.syncLane, syncTask: mocks.syncTask },
}))
vi.mock('../../../src/core/sessions/host-judged-controls.js', async (orig) => ({
  ...(await orig<object>()),
  onJudgingHost: mocks.onJudgingHost,
}))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<object>()),
  isHostReplica: () => mocks.asHost.on,
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import {
  createSessionRecord, getSessionByClaudeId, updateSessionRecord, updateSessionRecordConditionally, _resetSessionTrackerForTesting,
} from '../../../src/core/session-tracker.js'
import {
  _resetHostBindsForTesting, bindOwnSession, bindSession, hostBindingOf, hostBindsSessions,
  noteHostBindsSessions, readBinding,
} from '../../../src/core/sessions/session-binding.js'
import { SessionControlError } from '../../../src/core/sessions/session-controls.js'
import { HostCallError, NOT_OWN_SESSION } from '../../../src/core/session-channel/host-api.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../../src/core/sessions/judge-of.js'

const OWN = '11111111-1111-4111-8111-111111111111'
const HOSTED = '22222222-2222-4222-8222-222222222222'
const STANDBY = `side:${OWN}:standby`
const THREAD = `side:${OWN}:sth-1`
const hostKeyBefore = process.env.WALNUT_HOST_KEY

beforeEach(async () => {
  mocks.syncLane.mockClear()
  mocks.syncTask.mockClear()
  mocks.onJudgingHost.mockClear()
  mocks.asHost.on = false
  _resetJudgeOfForTesting()
  _resetHostBindsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const sessionDb = await import('../../../src/core/session-db.js')
  sessionDb.closeDb()
  _resetSessionTrackerForTesting()
  await createSessionRecord(OWN, '', 'proj', '/repo/walnut', { title: 'Runs here', lane: STANDBY })
  await createSessionRecord(HOSTED, '', 'proj', '/repo/walnut', { title: 'Runs on the dev box', lane: STANDBY, host: 'devbox' })
  // As the start's hand-over leaves it: the row is its host's from here on.
  await updateSessionRecord(HOSTED, { judge: 'host' })
})

afterEach(async () => {
  setHostJudgeProbe(null)
  mocks.asHost.on = false
  if (hostKeyBefore === undefined) delete process.env.WALNUT_HOST_KEY
  else process.env.WALNUT_HOST_KEY = hostKeyBefore
  ;(await import('../../../src/core/session-db.js')).closeDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

describe('a binding as a call carries it', () => {
  it('names a lane, no lane, a task, no task or a project, and nothing else', () => {
    expect(readBinding({ lane: 'side:p:t' })).toEqual({ lane: 'side:p:t' })
    expect(readBinding({ lane: null })).toEqual({ lane: null })
    expect(readBinding({ taskId: 'task-9', project: '' })).toEqual({ taskId: 'task-9', project: '' })
    expect(readBinding({ taskId: '' })).toEqual({ taskId: '' })
    // Any other field of a row is not a binding: it never rides this call.
    expect(readBinding({ lane: 'side:p:t', mode: 'bypass', archived: true })).toEqual({ lane: 'side:p:t' })
  })

  it('that names none of the three changes nothing: a read', () => {
    expect(readBinding({})).toEqual({})
    expect(readBinding({ mode: 'bypass' })).toEqual({})
  })

  it('is refused when it is no object or names a key wrongly', () => {
    for (const bad of [undefined, null, 'lane', [], { lane: '' }, { lane: 7 }, { taskId: null }, { taskId: 7 },
      { project: 3 }, { lane: 'x'.repeat(401) }]) {
      expect(readBinding(bad), JSON.stringify(bad)).toBeNull()
    }
  })
})

describe('a session this server judges', () => {
  it('takes a new lane on its row and its live session', async () => {
    expect(await bindOwnSession(OWN, { lane: THREAD })).toEqual({ lane: THREAD, taskId: '', project: 'proj' })
    expect((await getSessionByClaudeId(OWN))?.lane).toBe(THREAD)
    expect(mocks.syncLane).toHaveBeenCalledWith(OWN, THREAD)
    expect(mocks.syncTask).not.toHaveBeenCalled()
  })

  it('loses its lane and takes a task and a project', async () => {
    const row = await bindSession(OWN, { lane: null, taskId: 'task-9', project: 'Marina' })
    expect(row.lane).toBeUndefined()
    expect(row.taskId).toBe('task-9')
    expect(row.project).toBe('Marina')
    expect(mocks.syncLane).toHaveBeenCalledWith(OWN, undefined)
    expect(mocks.syncTask).toHaveBeenCalledWith(OWN, 'task-9')
    // No host is asked about a row written here.
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect(await hostBindingOf(OWN)).toBeNull()
  })

  it('says what it is bound to when asked with a binding that names nothing, and writes nothing', async () => {
    expect(await bindOwnSession(OWN, {})).toEqual({ lane: STANDBY, taskId: '', project: 'proj' })
    expect((await bindSession(OWN, {})).lane).toBe(STANDBY)
    expect(mocks.syncLane).not.toHaveBeenCalled()
  })

  it('refuses what is no binding, and a session nobody knows', async () => {
    await expect(bindOwnSession(OWN, 'lane')).rejects.toMatchObject({ statusCode: 400, extra: { code: 'bad_binding' } })
    await expect(bindOwnSession('33333333-3333-4333-8333-333333333333', { lane: 'x' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(bindSession('33333333-3333-4333-8333-333333333333', { lane: 'x' })).rejects.toMatchObject({ statusCode: 404 })
    await expect(hostBindingOf('33333333-3333-4333-8333-333333333333')).rejects.toMatchObject({ statusCode: 404 })
    expect((await getSessionByClaudeId(OWN))?.lane).toBe(STANDBY)
  })
})

describe('a session its host judges, on the leader', () => {
  it('keeps the lane it has when this server writes one itself (why the host is asked)', async () => {
    await updateSessionRecord(HOSTED, { lane: THREAD })
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
  })

  it('is not asked while its host has not reported since this server started: not connected', async () => {
    expect(hostBindsSessions('devbox')).toBe(false)
    await expect(bindSession(HOSTED, { lane: THREAD })).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_unreachable' } })
    await expect(hostBindingOf(HOSTED)).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_unreachable' } })
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
  })

  it('is not asked while its host reports no such change: it needs an update', async () => {
    noteHostBindsSessions('devbox', true)
    noteHostBindsSessions('devbox', false)
    await expect(bindSession(HOSTED, { lane: THREAD })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
    await expect(hostBindingOf(HOSTED)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_needs_update' } })
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
  })

  it('is bound on this server\'s copy first, then by its host', async () => {
    noteHostBindsSessions('devbox', true)
    const binding = { lane: null, taskId: 'task-9', project: 'Marina' }
    // The host's records of the row never move the task on the leader's copy, so a record that
    // names the new task must find it here already.
    let copyWhenAsked: string | undefined
    mocks.onJudgingHost.mockImplementationOnce(async () => {
      copyWhenAsked = (await getSessionByClaudeId(HOSTED))?.taskId
      return { lane: null, taskId: 'task-9', project: 'Marina' }
    })

    const row = await bindSession(HOSTED, binding)

    expect(copyWhenAsked).toBe('task-9')
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)
    expect(mocks.onJudgingHost.mock.calls[0]!.slice(0, 3)).toEqual([HOSTED, 'bindSession', [binding]])
    expect(mocks.onJudgingHost.mock.calls[0]![3]?.timeoutMs).toBeGreaterThan(0)
    expect(row.lane).toBeUndefined()
    const kept = await getSessionByClaudeId(HOSTED)
    expect(kept?.lane).toBeUndefined()
    expect(kept?.taskId).toBe('task-9')
    expect(kept?.project).toBe('Marina')
    // The live session is the host's: nothing is told to a runner here.
    expect(mocks.syncLane).not.toHaveBeenCalled()
    expect(mocks.syncTask).not.toHaveBeenCalled()
  })

  it('says again what it said before when its host did not confirm', async () => {
    noteHostBindsSessions('devbox', true)
    mocks.onJudgingHost.mockRejectedValueOnce(new Error('the host did not answer in time'))
    await expect(bindSession(HOSTED, { lane: null, taskId: 'task-9', project: 'Marina' }))
      .rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_unconfirmed' } })
    const kept = await getSessionByClaudeId(HOSTED)
    expect(kept?.lane).toBe(STANDBY)
    expect(kept?.taskId ?? '').toBe('')
    expect(kept?.project).toBe('proj')
  })

  it('reads a host that does not hold the session as not ready, and passes on a refusal the host worded', async () => {
    noteHostBindsSessions('devbox', true)
    mocks.onJudgingHost.mockRejectedValueOnce(new HostCallError('lifecycle.bindSession', 'devbox', NOT_OWN_SESSION))
    await expect(bindSession(HOSTED, { lane: THREAD })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    mocks.onJudgingHost.mockRejectedValueOnce(new SessionControlError('Session not found', 404))
    await expect(bindSession(HOSTED, { lane: THREAD })).rejects.toMatchObject({ statusCode: 404, message: 'Session not found' })
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
  })

  it('is read on its host with a binding that names nothing, and nothing is written', async () => {
    noteHostBindsSessions('devbox', true)
    mocks.onJudgingHost.mockResolvedValueOnce({ lane: THREAD, taskId: '', project: 'proj' })
    expect(await hostBindingOf(HOSTED)).toEqual({ lane: THREAD, taskId: '', project: 'proj' })
    expect(mocks.onJudgingHost.mock.calls[0]!.slice(0, 3)).toEqual([HOSTED, 'bindSession', [{}]])
    // This server's copy is not changed by a read.
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
    // And a change that names nothing asks nobody.
    await bindSession(HOSTED, {})
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)
  })
})

describe('a session whose start is still on its way to its host', () => {
  const ON_ITS_WAY = '44444444-4444-4444-8444-444444444444'

  beforeEach(async () => {
    // A start on devbox is that host's to run; this row is seeded here and not handed over yet.
    setHostJudgeProbe((host) => host === 'devbox')
    await createSessionRecord(ON_ITS_WAY, '', 'proj', '/repo/walnut', {
      title: 'Starting on the dev box', lane: THREAD, host: 'devbox',
      initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn',
    })
    noteHostBindsSessions('devbox', true)
  })

  it('is bound by nobody: a binding written here would be overwritten by the row its host sends', async () => {
    await expect(bindSession(ON_ITS_WAY, { lane: null, taskId: 'task-9' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    await expect(hostBindingOf(ON_ITS_WAY)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    const row = await getSessionByClaudeId(ON_ITS_WAY)
    expect(row?.lane).toBe(THREAD)
    expect(row?.taskId || '').toBe('')
  })

  it('is its host\'s to bind once handed over, and this server\'s own once its start is known not to go there', async () => {
    await updateSessionRecord(ON_ITS_WAY, { judge: 'host' })
    await bindSession(ON_ITS_WAY, { lane: null, taskId: 'task-9' })
    expect(mocks.onJudgingHost).toHaveBeenCalledTimes(1)

    // A session of this machine in the same seeded state is this server's own from the start.
    setHostJudgeProbe(() => false)
    const here = '55555555-5555-4555-8555-555555555555'
    await createSessionRecord(here, '', 'proj', '/repo/walnut', {
      title: 'Starting here', lane: THREAD, initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn',
    })
    expect((await bindSession(here, { lane: null })).lane).toBeUndefined()
  })
})

describe('a session its host judges, on that host', () => {
  it('takes the binding on its own row and its live session', async () => {
    mocks.asHost.on = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    _resetJudgeOfForTesting()

    expect(await bindOwnSession(HOSTED, { lane: null, taskId: 'task-9', project: 'Marina' }))
      .toEqual({ lane: null, taskId: 'task-9', project: 'Marina' })

    const row = await getSessionByClaudeId(HOSTED)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe('task-9')
    expect(row?.project).toBe('Marina')
    expect(mocks.syncLane).toHaveBeenCalledWith(HOSTED, undefined)
    expect(mocks.syncTask).toHaveBeenCalledWith(HOSTED, 'task-9')
    // It is this server's own: nobody else is asked.
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
  })

  it('that names a task alone (one deleted or merged away) is no activity in the session', async () => {
    const before = '2026-01-02T03:04:05.000Z'
    await updateSessionRecordConditionally(OWN, { title: 'Quiet for months' }, () => true, { setLastActiveAt: before })
    await bindOwnSession(OWN, { taskId: 'task-9' })
    const row = await getSessionByClaudeId(OWN)
    expect(row).toMatchObject({ taskId: 'task-9', lastActiveAt: before })
  })

  it('refuses a row that is another host\'s', async () => {
    mocks.asHost.on = true
    process.env.WALNUT_HOST_KEY = 'otherbox'
    _resetJudgeOfForTesting()

    await expect(bindOwnSession(HOSTED, { lane: THREAD })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'host_not_ready' } })
    expect(mocks.syncLane).not.toHaveBeenCalled()
    expect((await getSessionByClaudeId(HOSTED))?.lane).toBe(STANDBY)
  })
})

describe('a task that already has its active session', () => {
  const HOLDER = '66666666-6666-4666-8666-666666666666'

  beforeEach(async () => {
    await createSessionRecord(HOLDER, 'task-9', 'proj', '/repo/walnut', { title: 'Works task 9' })
  })

  it('is not given a second one, here or on a host, and says so in words a person can act on', async () => {
    await expect(bindSession(OWN, { lane: null, taskId: 'task-9' })).rejects.toMatchObject({
      statusCode: 409, extra: { code: 'task_has_session' }, message: expect.stringContaining('already has its active session'),
    })
    noteHostBindsSessions('devbox', true)
    await expect(bindSession(HOSTED, { lane: null, taskId: 'task-9' })).rejects.toMatchObject({ statusCode: 409, extra: { code: 'task_has_session' } })
    // Refused on this server's copy, before its host was asked.
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    for (const sid of [OWN, HOSTED]) {
      const row = await getSessionByClaudeId(sid)
      expect(row?.lane).toBe(STANDBY)
      expect(row?.taskId || '').toBe('')
    }
  })
})
