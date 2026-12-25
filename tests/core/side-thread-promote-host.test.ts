/**
 * A side thread of a session a host runs becomes a task with its session bound to it.
 *
 * The task, its project and the lane are the host's fields of that session's row
 * (src/core/sessions/session-row-owner.ts): written by the leader they were left out, so the
 * "promoted" session stayed a hidden side thread with no task, and a second try answered
 * "already promoted" (2026-12-25, read at the source). The host is asked to bind it
 * (session-binding.ts), and is asked what the session is bound to before anything is written, so
 * a thread whose host cannot answer stays a side thread with no task made. A bind the host did not
 * confirm after the task was made is finished by the next promote, with that same task.
 *
 * Real task, session and side-question stores against a temp home. No host exists here: the call
 * to it is stood in for and only its arguments are read.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { endKeptWork } from '../helpers/end-kept-work.js'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

const mocks = vi.hoisted(() => ({
  syncLane: vi.fn(),
  syncTask: vi.fn(),
  onJudgingHost: vi.fn(async (
    _sessionId: string, _member: string, _args?: unknown[], _opts?: { timeoutMs?: number },
  ): Promise<unknown> => ({ lane: null, taskId: '', project: '' })),
}))

vi.mock('../../src/constants.js', () => createMockConstants('walnut-promote-host'))
vi.mock('../../src/core/fork-title.js', () => ({
  summarizeForkPrompt: vi.fn(async () => 'Retry Backoff'),
  summarizeGroupLabel: vi.fn(async () => 'Reaper Work'),
}))
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { syncLane: mocks.syncLane, syncTask: mocks.syncTask },
}))
vi.mock('../../src/core/sessions/host-judged-controls.js', async (orig) => ({
  ...(await orig<object>()),
  onJudgingHost: mocks.onJudgingHost,
}))

import { bus } from '../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../src/constants.js'
import {
  createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'
import { addTask, getTask, listTasks, _resetForTesting } from '../../src/core/task-manager.js'
import { closeDb as closeTaskDb } from '../../src/core/task-db.js'
import { addSideThread, getSideQuestion, markThreadPromoted } from '../../src/core/side-questions.js'
import { promoteSideThread } from '../../src/core/sessions/side-thread-promote.js'
import { sideThreadManager } from '../../src/core/sessions/side-thread-manager.js'
import { _resetHostBindsForTesting, noteHostBindsSessions } from '../../src/core/sessions/session-binding.js'
import { _resetJudgeOfForTesting, setHostJudgeProbe } from '../../src/core/sessions/judge-of.js'

const PARENT = '11111111-1111-4111-8111-111111111111'
const THREAD_SID = '22222222-2222-4222-8222-222222222222'
const THREAD_ID = 'sth-1757550000-abcd'
const LANE = `side:${PARENT}:${THREAD_ID}`

beforeEach(async () => {
  bus.clear()
  for (const m of Object.values(mocks)) m.mockClear()
  _resetJudgeOfForTesting()
  _resetHostBindsForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const sessionDb = await import('../../src/core/session-db.js')
  sessionDb.closeDb()
  _resetSessionTrackerForTesting()
  closeTaskDb()
  _resetForTesting()
})

afterEach(async () => {
  setHostJudgeProbe(null)
  await endKeptWork()
  bus.clear()
  closeTaskDb();
  (await import('../../src/core/session-db.js')).closeDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
})

/** A parent session working a task and a named thread forked off it; `hosted`: both rows are their host's. */
async function seedThread(hosted: boolean): Promise<string> {
  const { task } = await addTask({ title: 'Cluster rearchitecture', project: 'Marina', pinned: true })
  await createSessionRecord(PARENT, task.id, 'Marina', '/repo/marina', {
    title: 'Session: marina', host: 'devbox', outputFile: '/tmp/streams/parent.jsonl',
  })
  await createSessionRecord(THREAD_SID, '', 'Marina', '/repo/marina', {
    title: 'Side: Session: marina', host: 'devbox', lane: LANE, forkedFromSessionId: PARENT,
  })
  await addSideThread(PARENT, { id: THREAD_ID, question: 'Why does the retry back off twice?', threadSessionId: THREAD_SID, title: 'Retry backoff' })
  if (hosted) {
    // As a start's hand-over leaves them: each row is its host's from here on.
    await updateSessionRecord(PARENT, { judge: 'host' })
    await updateSessionRecord(THREAD_SID, { judge: 'host' })
  }
  return task.id
}

const taskCount = async () => (await listTasks()).length
const hostCalls = () => mocks.onJudgingHost.mock.calls.map((c) => [c[0], c[1], c[2]])
const listedStamp = async () => (await sideThreadManager.listThreads(PARENT)).threads.find((t) => t.id === THREAD_ID)?.promotedTaskId
const lost = () => new Error('the host did not answer in time')

describe('a side thread of a session a host runs, made a task', () => {
  it('has its session bound to the task by that host, after the host said what it is bound to', async () => {
    noteHostBindsSessions('devbox', true)
    const parentTaskId = await seedThread(true)

    const res = await promoteSideThread(PARENT, THREAD_ID)

    const task = await getTask(res.taskId)
    expect(res.siblingOfTaskId).toBe(parentTaskId)
    expect(hostCalls()).toEqual([
      // A read first: it changes nothing and proves the host can be asked.
      [THREAD_SID, 'bindSession', [{}]],
      [THREAD_SID, 'bindSession', [{ lane: null, taskId: res.taskId, project: task.project ?? '' }]],
    ])
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe(res.taskId)
    expect(row?.title).toBe(task.title)
    expect((await getSideQuestion(PARENT, THREAD_ID))?.promotedTaskId).toBe(res.taskId)
    expect(await listedStamp()).toBe(res.taskId)
    // The live session is the host's: no runner is told here.
    expect(mocks.syncLane).not.toHaveBeenCalled()
    // A second ask makes no second task.
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'already_promoted' } })
  })

  it('stays a side thread, with no task made, while its host is from before the change', async () => {
    noteHostBindsSessions('devbox', false)
    await seedThread(true)
    const before = await taskCount()

    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({
      statusCode: 409, extra: { code: 'host_needs_update' }, message: expect.stringMatching(/Nothing was promoted\.$/),
    })

    expect(await taskCount()).toBe(before)
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect((await getSideQuestion(PARENT, THREAD_ID))?.promotedTaskId).toBeUndefined()
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBe(LANE)
    expect(row?.taskId || '').toBe('')
  })

  it('stays a side thread, with no task made, while its host is not connected or does not answer the read', async () => {
    await seedThread(true)
    const before = await taskCount()
    // No report since this server started.
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 503, extra: { code: 'host_unreachable' } })

    noteHostBindsSessions('devbox', true)
    mocks.onJudgingHost.mockRejectedValueOnce(lost())
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({
      statusCode: 503, extra: { code: 'host_unconfirmed' }, message: expect.stringMatching(/Nothing was promoted\.$/),
    })

    expect(await taskCount()).toBe(before)
    expect((await getSideQuestion(PARENT, THREAD_ID))?.promotedTaskId).toBeUndefined()
    expect((await getSessionByClaudeId(THREAD_SID))?.lane).toBe(LANE)
  })

  it('asks the host a second time when its answer to the bind was lost', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const before = await taskCount()
    mocks.onJudgingHost.mockResolvedValueOnce({ lane: LANE, taskId: '', project: 'Marina' }).mockRejectedValueOnce(lost())

    const res = await promoteSideThread(PARENT, THREAD_ID)

    expect(await taskCount()).toBe(before + 1)
    expect(hostCalls().map((c) => c[2])).toEqual([[{}], [expect.objectContaining({ taskId: res.taskId })], [expect.objectContaining({ taskId: res.taskId })]])
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe(res.taskId)
  })

  it('is finished by the next promote, with the same task, when its host did not confirm the bind', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const before = await taskCount()
    mocks.onJudgingHost.mockResolvedValueOnce({ lane: LANE, taskId: '', project: 'Marina' })
      .mockRejectedValueOnce(lost()).mockRejectedValueOnce(lost())

    const failed = await promoteSideThread(PARENT, THREAD_ID).catch((err: unknown) => err as { statusCode: number; message: string; extra: { code: string; taskId: string } })

    expect(failed).toMatchObject({ statusCode: 503, extra: { code: 'host_unconfirmed' }, message: expect.stringMatching(/press Promote again/) })
    const made = (failed as { extra: { taskId: string } }).extra.taskId
    // The task is made once and the thread stamped with it; the session is still a side thread here.
    expect(await taskCount()).toBe(before + 1)
    expect((await getSideQuestion(PARENT, THREAD_ID))?.promotedTaskId).toBe(made)
    const still = await getSessionByClaudeId(THREAD_SID)
    expect(still?.lane).toBe(LANE)
    expect(still?.taskId || '').toBe('')
    // So the list offers Promote again.
    expect(await listedStamp()).toBeUndefined()

    mocks.onJudgingHost.mockClear()
    const res = await promoteSideThread(PARENT, THREAD_ID)

    expect(res.taskId).toBe(made)
    expect(await taskCount()).toBe(before + 1)
    // No read this time: the task exists already, and the bind itself refuses a host it cannot ask.
    expect(hostCalls()).toEqual([[THREAD_SID, 'bindSession', [expect.objectContaining({ lane: null, taskId: made })]]])
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe(made)
    expect(await listedStamp()).toBe(made)
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'already_promoted' } })
  })

  it('finishes a promote made before the host was asked: stamped, its session still a side thread', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const { task: old } = await addTask({ title: 'Retry backoff', project: 'Marina', pinned: true })
    await markThreadPromoted(PARENT, THREAD_ID, old.id)
    const before = await taskCount()
    expect(await listedStamp()).toBeUndefined()

    const res = await promoteSideThread(PARENT, THREAD_ID)

    expect(res.taskId).toBe(old.id)
    expect(await taskCount()).toBe(before)
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe(old.id)
    expect(await listedStamp()).toBe(old.id)
  })

  it('stays promoted when the task it was stamped with is gone', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    await markThreadPromoted(PARENT, THREAD_ID, 'task-that-is-gone')
    const before = await taskCount()

    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'already_promoted' } })

    expect(await taskCount()).toBe(before)
    expect(await listedStamp()).toBe('task-that-is-gone')
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
  })

  it('is refused, with no task made, while the thread\'s start is still on its way to its host', async () => {
    noteHostBindsSessions('devbox', true)
    setHostJudgeProbe((host) => host === 'devbox')
    const { task } = await addTask({ title: 'Cluster rearchitecture', project: 'Marina', pinned: true })
    await createSessionRecord(PARENT, task.id, 'Marina', '/repo/marina', { title: 'Session: marina', host: 'devbox', outputFile: '/tmp/streams/parent.jsonl' })
    await updateSessionRecord(PARENT, { judge: 'host' })
    // Asked a moment ago: seeded here, not handed to its host yet. Bound now, the binding would be
    // written here only and overwritten by the row its host is about to send.
    await createSessionRecord(THREAD_SID, '', 'Marina', '/repo/marina', {
      title: 'Side: Session: marina', host: 'devbox', lane: LANE, forkedFromSessionId: PARENT,
      initialProcessStatus: 'idle', initialStatusReason: 'awaiting_spawn',
    })
    await addSideThread(PARENT, { id: THREAD_ID, question: 'Why does the retry back off twice?', threadSessionId: THREAD_SID, title: 'Retry backoff' })
    const before = await taskCount()

    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({
      statusCode: 409, extra: { code: 'host_not_ready' }, message: expect.stringMatching(/Nothing was promoted\.$/),
    })

    expect(await taskCount()).toBe(before)
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect((await getSideQuestion(PARENT, THREAD_ID))?.promotedTaskId).toBeUndefined()
    expect((await getSessionByClaudeId(THREAD_SID))?.lane).toBe(LANE)
  })

  it('stays promoted once its session was taken off the task by a merge or a split', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const res = await promoteSideThread(PARENT, THREAD_ID)
    // As a merge leaves the session of the task that went away.
    const { writingAsHost } = await import('../../src/core/sessions/session-row-owner.js')
    await writingAsHost(() => updateSessionRecord(THREAD_SID, { taskId: '', legacyTaskId: res.taskId }))

    expect(await listedStamp()).toBe(res.taskId)
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'already_promoted' } })
  })

  it('owes nothing once the task it was stamped with has taken another session', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const { task: old } = await addTask({ title: 'Retry backoff', project: 'Marina', pinned: true })
    await markThreadPromoted(PARENT, THREAD_ID, old.id)
    // The task was started on its own since: a task has one active session.
    await createSessionRecord('77777777-7777-4777-8777-777777777777', old.id, 'Marina', '/repo/marina', { title: 'Retry backoff' })
    const before = await taskCount()

    expect(await listedStamp()).toBe(old.id)
    await expect(promoteSideThread(PARENT, THREAD_ID)).rejects.toMatchObject({ statusCode: 409, extra: { code: 'already_promoted' } })

    expect(await taskCount()).toBe(before)
    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    expect((await getSessionByClaudeId(THREAD_SID))?.lane).toBe(LANE)
  })

  it('makes one task when two promotes of it are asked side by side', async () => {
    noteHostBindsSessions('devbox', true)
    await seedThread(true)
    const before = await taskCount()

    const both = await Promise.allSettled([promoteSideThread(PARENT, THREAD_ID), promoteSideThread(PARENT, THREAD_ID)])

    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(both.find((r) => r.status === 'rejected')).toMatchObject({ reason: { statusCode: 409, extra: { code: 'already_promoted' } } })
    expect(await taskCount()).toBe(before + 1)
  })

  it('asks no host for a thread this server judges, and tells its live session', async () => {
    await seedThread(false)

    const res = await promoteSideThread(PARENT, THREAD_ID)

    expect(mocks.onJudgingHost).not.toHaveBeenCalled()
    const row = await getSessionByClaudeId(THREAD_SID)
    expect(row?.lane).toBeUndefined()
    expect(row?.taskId).toBe(res.taskId)
    expect(mocks.syncLane).toHaveBeenCalledWith(THREAD_SID, undefined)
    expect(mocks.syncTask).toHaveBeenCalledWith(THREAD_SID, res.taskId)
  })
})
