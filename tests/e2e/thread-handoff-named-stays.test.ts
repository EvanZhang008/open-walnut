/**
 * A thread named at a hand-off to a task of the node's own team, on a real server (the shape kept
 * when the one-thread-across-a-hand-off experiment was removed, 2026-12-20): Orchard VP hands his thread to the
 * task with task_send `thread`; it stays on the VP and lists the task, the task holds no thread of
 * that id, and the handing message names the thread so the task updates that one (2026-12-22).
 *
 *   Orchard VP ─ "Mend the orchard fence" (Threads on, a session)
 *
 * What's real: server, bus, task store, threads store, the message routes, the queue. Mocked:
 * constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-handoff-named-stays'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, threadTaskIds } from '../../src/core/org/threads-store.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

type Node = { taskId: string; sid: string }
let vp: Node
let fence: Node
const queued = new Map<string, string[]>()

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

type Listed = OrgThread & { owner?: { task_id: string }; carries?: string; shown?: boolean }
async function listOf(taskId: string): Promise<{ threads: Listed[]; shown_count: number }> {
  const r = await api<{ threads: Listed[]; shown_count: number }>('GET', `/tasks/${taskId}/threads`)
  expect(r.status).toBe(200)
  return r.json
}

async function popUpOff(): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_pop_up: false } })).status).toBe(200)
  await vi.waitFor(() => { expect(threadsPopUpNow()).toBe(false) }, { timeout: 30_000, interval: 100 })
}

/** His message on the VP's Threads, as Walnut files what he types. */
async function hisWords(text: string): Promise<OrgThread> {
  const r = await api<{ thread: OrgThread }>('POST', `/tasks/${vp.taskId}/threads`, { text })
  expect(r.status).toBeLessThan(300)
  return r.json.thread
}

type Handoff = { moved: Array<{ id: string; to: { task: string } }>; linked: Array<{ id: string }> }
async function handOn(thread: string, text: string): Promise<Handoff | undefined> {
  const sent = await api<{ thread_handoff?: Handoff }>('POST', '/messages', { to: fence.taskId, title: 'His ask', text, expect_reply: false, thread }, vp.sid)
  expect(sent.status).toBe(202)
  return sent.json.thread_handoff
}

async function copiesOf(id: string): Promise<{ open: string[]; closed: string[] }> {
  const out = { open: [] as string[], closed: [] as string[] }
  for (const node of await threadTaskIds()) {
    for (const t of (await readThreads(node)).threads) if (t.id === id) (t.closed ? out.closed : out.open).push(node)
  }
  return out
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  const fenceId = (await addTask({ title: 'Mend the orchard fence', project: 'Orchard', parent_task_id: vpTask.id })).task.id
  await updateTaskRaw(fenceId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  vp = { taskId: vpTask.id, sid: await startSessionFor(vpTask.id, 'Orchard') }
  fence = { taskId: fenceId, sid: await startSessionFor(fenceId, 'Orchard') }
  bus.subscribe('test-thread-handoff-named-stays', (event) => {
    const d = event.data as { sessionId: string; message?: string }
    queued.set(d.sessionId, [...(queued.get(d.sessionId) ?? []), d.message ?? ''])
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 150_000)

afterAll(async () => {
  bus.unsubscribe('test-thread-handoff-named-stays')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_THREAD_FOLLOW
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a named hand-off to a task of the team', () => {
  it('the thread stays on the VP and lists the task; the task holds no thread of that id', async () => {
    await popUpOff()
    const filed = await hisWords('paint the orchard gate green before spring')
    const handoff = await handOn(filed.id, 'He asked for the gate; please paint it.')
    expect(handoff).toEqual({ moved: [], linked: [{ id: filed.id, title: filed.title }] })
    const mine = (await listOf(vp.taskId)).threads.filter((t) => t.id === filed.id)
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({ tasks: [fence.taskId] })
    expect(mine[0].closed).toBeUndefined()
    expect(mine[0].owner).toBeUndefined()
    expect((await readThreads(fence.taskId)).threads.some((t) => t.id === filed.id)).toBe(false)
    expect(await copiesOf(filed.id)).toEqual({ open: [vp.taskId], closed: [] })
    // The handing message names the thread, where it lives and that the task's result goes there.
    const handed = (queued.get(fence.sid) ?? []).find((m) => m.includes('He asked for the gate')) ?? ''
    expect(handed).toContain(`This work is thread ${filed.id}`)
    expect(handed).toContain('on my Threads, never on a new one')
  }, 60_000)
})
