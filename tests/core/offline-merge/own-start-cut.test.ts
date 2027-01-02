/**
 * This server's own start, cut by its absence, gives way to the session its host made of the task meanwhile
 * (own-start-cut.ts). A start of another engine has no session row until its worker is up: only the task's
 * `last_start` names it, by the worker's runtime id. Real processes: tests/e2e/keyed-create-cut-e2e.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-own-start-cut'))
const m = vi.hoisted(() => ({
  getTask: vi.fn(), getProjectMetadata: vi.fn(), linkSession: vi.fn(), updateTaskRaw: vi.fn(), getSessionsForTask: vi.fn(), getSessionByClaudeId: vi.fn(),
  createSessionRecord: vi.fn(), updateSessionRecord: vi.fn(), deleteSessionRecords: vi.fn(), resolveCaller: vi.fn(), startSession: vi.fn(), send: vi.fn(), hasCapability: vi.fn(),
}))
vi.mock('../../../src/core/task-manager.js', () => ({ getTask: m.getTask, getProjectMetadata: m.getProjectMetadata, linkSession: m.linkSession, updateTaskRaw: m.updateTaskRaw }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: m.getSessionsForTask, getSessionByClaudeId: m.getSessionByClaudeId, createSessionRecord: m.createSessionRecord, updateSessionRecord: m.updateSessionRecord, deleteSessionRecords: m.deleteSessionRecords,
}))
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({ resolveCaller: m.resolveCaller, performSessionSend: vi.fn() }))
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: { startSession: m.startSession } }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getConnectedDaemonConnection: () => ({ send: m.send, hasCapability: m.hasCapability }), getDaemonConnection: vi.fn() }))

import { startIsTheHosts, yieldOwnStart } from '../../../src/core/offline-merge/own-start-cut.js'
import { yieldedTo } from '../../../src/core/sessions/yielded-starts.js'
import { startSessionForTask } from '../../../src/core/sessions/task-start.js'
import type { Task } from '../../../src/core/types.js'

const HOSTS = '22222222-2222-4222-8222-222222222222'
let row: Record<string, unknown>
const task = () => row as unknown as Task
const attempt = (over: Record<string, unknown>) => ({ id: 'try-1', at: '2026-12-20T12:00:00.000Z', state: 'starting', host: 'devbox', engine: 'codex', ...over })

beforeEach(() => {
  vi.resetAllMocks()
  row = { id: 'bed-1', title: 'Rake bed A', project: 'Garden beds', cwd: '/tmp/garden' }
  m.getTask.mockImplementation(async () => row)
  m.getSessionsForTask.mockResolvedValue([])
  m.updateSessionRecord.mockResolvedValue({})
  m.updateTaskRaw.mockImplementation(async (_id: string, patch: unknown) => { row = { ...row, ...(typeof patch === 'function' ? (patch as (t: unknown) => object | null)(row) : patch as object) }; return { changed: true, task: row } })
  m.hasCapability.mockReturnValue(true)
  m.resolveCaller.mockResolvedValue({ kind: 'human' })
  m.send.mockResolvedValue({ ok: true, cancelled: true, alive: false })
})

describe('an engine\'s start with no session row yet', () => {
  it('is called off on its machine by its worker\'s id, and the start that still waits is answered with the host\'s session', async () => {
    let refuse!: (err: Error) => void
    m.startSession.mockImplementation(() => new Promise((_, reject) => { refuse = reject }))
    const start = startSessionForTask({ taskIdPrefix: 'bed-1', message: 'rake bed A', source: 'test', engine: 'codex', withCreate: true } as never)
    await vi.waitFor(() => expect(m.startSession).toHaveBeenCalled(), { timeout: 10_000 })
    const runtimeId = task().last_start!.runtime_id!
    expect(runtimeId).toMatch(/^acp-/)
    expect(task().last_start!.session_id).toBeUndefined()
    await yieldOwnStart(task(), HOSTS)
    expect(m.send.mock.calls.map((c) => c.slice(0, 2))).toEqual([['cancelPendingStart', { sid: runtimeId }]])
    // The drain takes the host's session over (apply-session.ts).
    m.getSessionByClaudeId.mockImplementation(async (sid: string) => (sid === HOSTS ? { claudeSessionId: HOSTS, taskId: 'bed-1' } : undefined))
    await startIsTheHosts('bed-1', HOSTS, 'devbox', Date.now())
    // Its `acpStart` comes to the machine late and is refused there: no failed start, and no second session.
    refuse(new Error('Initial start was cancelled; retry task_start on the same task'))
    expect(await start).toMatchObject({ taskId: 'bed-1', sessionId: HOSTS, started: true })
    expect(task().last_start).toMatchObject({ state: 'started', session_id: HOSTS, host: 'devbox' })
  })

  it('one that runs is never touched, and one that ended or is the host\'s own is not asked about', async () => {
    row.last_start = attempt({ runtime_id: 'acp-up', state: 'unconfirmed' })
    m.send.mockResolvedValue({ ok: true, cancelled: false, alive: true })
    await yieldOwnStart(task(), HOSTS)
    expect(yieldedTo('acp-up')).toBeUndefined()
    m.send.mockClear()
    for (const over of [{ runtime_id: 'acp-failed', state: 'failed' }, { runtime_id: 'acp-ran', state: 'started' }, { session_id: HOSTS, state: 'started' }]) {
      row.last_start = attempt(over)
      await yieldOwnStart(task(), HOSTS)
    }
    expect(m.send).not.toHaveBeenCalled()
  })
})
