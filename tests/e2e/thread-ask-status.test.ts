/**
 * A task with Threads on whose thread waits on him reads Needs you as that thread, on a real server
 * (2026-11-30: a node's Needs you list drew such a task as 'Answer the thread "<title>"' and nothing
 * else). Its status names the thread and says what it asks in the thread's own words, the task
 * list and the frozen /api/v1 alike; his reply filed in the thread (the card's own write, a send
 * into the task's chat under that thread) makes it the task's move, and the Needs you is gone.
 * Only the Claude CLI is mocked (no CLI runs: the messages wait in the queue).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-ask-status'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, listTasksByIds } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sendMessageToSession } from '../../src/core/session-message-queue.js'
import { prepareHintedSend } from '../../src/core/hints/hint-send.js'
import { askThreadOf } from '../../src/core/user-status.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '66666666-7777-4888-9999-aaaaaaaaaaaa'
const SUMMARY = 'Raise the north beds this spring or wait for the dry season? They drain slowly after every rain.'
const OPTIONS = [{ id: 'raise', label: 'Raise them this spring', detail: 'Two days of work', recommended: true }, { id: 'wait', label: 'Wait for the dry season' }]
let base = ''
let taskId = ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Drain the north beds', project: 'Garden' })).task.id
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  const on = await fetch(`${base}/api/tasks/${taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
})

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function statusOf() {
  const { syncUserStatuses } = await import('../../src/core/user-status-sync.js')
  await syncUserStatuses(new Set([taskId]))
  return (await listTasksByIds([taskId]))[0]!.user_status
}

describe('a task\'s Needs you that is its thread\'s', () => {
  let thread: OrgThread

  it('names the thread and says what it asks in its own words, on the task list and on /api/v1', async () => {
    const res = await fetch(`${base}/api/v1/tasks/${taskId}/threads/open`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID },
      body: JSON.stringify({ title: 'North beds', text: SUMMARY, reply: SUMMARY, state: 'needs', from: 'node', options: OPTIONS, user_kind: 'user_own', user_kind_why: 'It is his own garden and his own weekend.' }),
    })
    expect(res.status, await res.clone().text()).toBe(201)
    thread = ((await res.json()) as { thread: OrgThread }).thread
    await expect.poll(async () => (await statusOf())?.source, { timeout: 10_000 }).toBe('thread')
    const s = (await statusOf())!
    expect(s.state).toBe('needs')
    expect(s.ask).toBe('Raise the north beds this spring or wait for the dry season?')
    expect(s.ask).not.toMatch(/Answer the thread/)
    expect(askThreadOf(s)).toMatchObject({ id: thread.id, title: 'North beds', more: 0 })
    // The phone's frozen contract carries the same words and the thread's id (additive fields only).
    const v1 = (await (await fetch(`${base}/api/v1/tasks/${taskId}`)).json()) as { task?: { user_status?: { ask?: string; threads?: { id?: string } } }; user_status?: { ask?: string; threads?: { id?: string } } }
    const us = v1.task?.user_status ?? v1.user_status
    expect(us?.ask).toBe(s.ask)
    expect(us?.threads?.id).toBe(thread.id)
  })

  it('his reply filed in the thread makes it the task\'s move, and the Needs you is gone', async () => {
    const record = await getSessionByClaudeId(SID)
    const prepared = await prepareHintedSend(SID, record, OPTIONS[0]!.label, { sentBy: 'person', threadId: thread.id })
    await sendMessageToSession(SID, OPTIONS[0]!.label, { source: 'ui', taskId, enqueueMessage: prepared.enqueueText, hinted: true })
    await prepared.commit()
    const file = (await (await fetch(`${base}/api/v1/tasks/${taskId}/threads`)).json()) as { threads: OrgThread[] }
    const now = file.threads.find((t) => t.id === thread.id)!
    expect(now.state).toBe('working')
    expect(now.messages.map((m) => m.text)).toContain(OPTIONS[0]!.label)
    await expect.poll(async () => (await statusOf())?.source, { timeout: 10_000 }).not.toBe('thread')
    expect(askThreadOf(await statusOf())).toBeNull()
  })
})
