/**
 * A leader holds its tasks' threads and hears his words on them in batches, on a real server
 * (experiment threads_below: src/core/org/thread-below-list.ts, thread-below-notice.ts and
 * thread-reply.ts tellAbove; 2026-12-08, the user: the leader must contain all the threads of its
 * subtasks, filterable, and get a notification of his reply there, batched by minutes or messages).
 *
 *   Orchard VP ─ "Plan the orchard" (Threads on) ─ "Order the seed trays" (Threads on, owner)
 *
 *   1. off: `below=all` adds nothing; a reply at the leader gives each leader one riding line;
 *   2. on: `below=all` lists the owner's open threads that wait on nobody, with their owner, outside
 *      the counts; a plain read does not; closed ones never;
 *   3. on: his reply at the leader goes to the owner, and its nearest leader alone holds his words in
 *      ONE batched notice (no riding line, no message of its own until it falls due); the VP and Main
 *      above it hold nothing (2026-12-09: telling all of them woke Main and the VPs on every reply).
 *
 * What's real: server, bus, task store, threads store, held notices, the queue, the session runner.
 * Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-below'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, patchThread, readThreads } from '../../src/core/org/threads-store.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { threadsBelowNow, BELOW_NOTICE_KEY } from '../../src/core/org/thread-below-notice.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import { ANSWERED_KEY } from '../../src/core/org/thread-answered-notes.js'
import { held } from '../../src/core/sessions/held-notices-store.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { OrgThread, ThreadMessage } from '../../src/core/org/threads-model.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

type Node = { taskId: string; sid: string }
let main: Node
let vp: Node
let plan: Node
let trays: Node

const queued = new Map<string, Array<{ messageId: string; message?: string }>>()
const queuedCount = (sids: string[]) => sids.reduce((n, sid) => n + (queued.get(sid)?.length ?? 0), 0)

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => {
    expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/)
  }, { timeout: 20_000 })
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

type Listed = OrgThread & { owner?: { task_id: string; title: string } }
type BelowRow = { id: string; title: string; state: string; owner: { task_id: string; title: string }; message_count: number; last?: { at: string; text: string } }
type ListRead = { threads: Listed[]; shown_count: number; below_threads?: BelowRow[]; below_more?: number }
async function listOf(taskId: string, query = ''): Promise<ListRead> {
  const r = await api<ListRead>('GET', `/tasks/${taskId}/threads${query}`)
  expect(r.status).toBe(200)
  return r.json
}

async function flags(below: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_pop_up: true, threads_below: below } })).status).toBe(200)
  await vi.waitFor(() => { expect(threadsPopUpNow()).toBe(true); expect(threadsBelowNow()).toBe(below) }, { timeout: 5000 })
}

async function ask(taskId: string, title: string): Promise<OrgThread> {
  return openNodeThread(taskId, { title, text: `${title} The orchard budget covers one of them.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money',
    separate_reason: 'Each one is its own orchard supply decision' }, `task:${taskId}`)
}

async function messageOf(owner: string, messageId: string): Promise<ThreadMessage | undefined> {
  return (await readThreads(owner)).threads.flatMap((t) => t.messages).find((m) => m.id === messageId)
}

/** His reply at the leader on the owner's needs thread, delivered to the owner. */
async function replyAtLeader(t: OrgThread, text: string): Promise<ThreadMessage> {
  const askId = (await listOf(plan.taskId)).threads.find((x) => x.id === t.id)!.askId
  const r = await api<{ message: ThreadMessage }>('POST', `/tasks/${plan.taskId}/threads`, { text, thread: t.id, ...(askId ? { ask_id: askId } : {}) })
  expect(r.status).toBe(200)
  await vi.waitFor(async () => {
    expect((await messageOf(trays.taskId, r.json.message.id))?.delivery).toMatchObject({ state: 'delivered', told: true })
  }, { timeout: 20_000, interval: 300 })
  return r.json.message
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '800'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const mainTask = await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  const planId = (await addTask({ title: 'Plan the orchard', project: 'Orchard', parent_task_id: vpTask.id })).task.id
  const traysId = (await addTask({ title: 'Order the seed trays', project: 'Orchard', parent_task_id: planId })).task.id
  for (const id of [planId, traysId]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  main = { taskId: mainTask.id, sid: await startSessionFor(mainTask.id, '') }
  vp = { taskId: vpTask.id, sid: await startSessionFor(vpTask.id, 'Orchard') }
  plan = { taskId: planId, sid: await startSessionFor(planId, 'Orchard') }
  trays = { taskId: traysId, sid: await startSessionFor(traysId, 'Orchard') }
  bus.subscribe('test-threads-below', (event) => {
    const d = event.data as { sessionId: string; messageId: string; message?: string }
    queued.set(d.sessionId, [...(queued.get(d.sessionId) ?? []), { messageId: d.messageId, message: d.message }])
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 150_000)

afterAll(async () => {
  bus.unsubscribe('test-threads-below')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_THREAD_FOLLOW
  delete process.env.WALNUT_THREAD_REPLY_GATHER_MS
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

let working: OrgThread

describe('a leader holds its tasks\' threads (threads_below)', () => {
  it('off: below=all adds nothing; a reply at the leader rides one line on each leader', async () => {
    await flags(false)
    working = await openNodeThread(trays.taskId, { title: 'Count the seed packets', text: 'Counted what is left from spring: forty packets.', from: 'node', state: 'answered' }, `task:${trays.taskId}`)
    const off = await listOf(plan.taskId, '?below=all')
    expect(off.below_threads).toBeUndefined()
    const t = await ask(trays.taskId, 'Buy the 72-cell trays or the 128-cell ones?')
    await replyAtLeader(t, 'Get the 72-cell trays, two boxes.')
    for (const node of [plan, vp, main]) {
      expect(ridingLine(node.sid, ANSWERED_KEY)).toContain('Buy the 72-cell trays or the 128-cell ones?')
      expect(held.get(node.sid)?.get(BELOW_NOTICE_KEY)).toBeUndefined()
    }
  }, 60_000)

  it('on: below=all lists the open threads below with their owner, outside the counts; a plain read does not', async () => {
    await flags(true)
    const plain = await listOf(plan.taskId)
    expect(plain.below_threads).toBeUndefined()
    expect(plain.threads.map((t) => t.id)).not.toContain(working.id)
    const all = await listOf(plan.taskId, '?below=all')
    const row = all.below_threads?.find((t) => t.id === working.id)
    // A summary row: its words stay in the thread (one read of it gives them whole).
    expect(row).toMatchObject({ state: 'answered', owner: { task_id: trays.taskId, title: 'Order the seed trays' }, message_count: 0 })
    expect(row).not.toHaveProperty('reply')
    expect(all.shown_count).toBe(plain.shown_count)
    // Main, two levels up, holds it too; the owner itself does not list its own thread as below.
    expect((await listOf(main.taskId, '?below=all')).below_threads?.map((t) => t.id)).toContain(working.id)
    expect((await listOf(trays.taskId, '?below=all')).below_threads?.map((t) => t.id) ?? []).not.toContain(working.id)
    // Closed: gone from it.
    await patchThread(trays.taskId, working.id, { close: 'dropped', user_words: 'done' }, `task:${trays.taskId}`)
    expect((await listOf(plan.taskId, '?below=all')).below_threads?.map((t) => t.id) ?? []).not.toContain(working.id)
  }, 60_000)

  it('on: his words, wherever he wrote them on a thread below, are held for the nearest leader alone in ONE batched notice; an agent\'s never', async () => {
    const leaders = [plan, vp, main]
    const before = queuedCount(leaders.map((n) => n.sid))
    const ridingBefore = leaders.map((n) => ridingLine(n.sid, ANSWERED_KEY) ?? '')
    const a = await ask(trays.taskId, 'Which week do the trays arrive?')
    const b = await ask(trays.taskId, 'Ship them to the barn or the shed?')
    await replyAtLeader(a, 'The first week of March.')
    await replyAtLeader(b, 'To the barn, by the side door.')
    // His post on the task's own Threads counts too, at once; an agent's post there and an agent's reply from a card do not.
    expect((await api('POST', `/tasks/${trays.taskId}/threads`, { text: 'Label each tray with the variety.', thread: a.id })).status).toBeLessThan(300)
    expect((await api('POST', `/tasks/${trays.taskId}/threads`, { text: 'Trays counted: forty.', thread: a.id }, trays.sid)).status).toBeLessThan(300)
    const c = await ask(trays.taskId, 'Paint the tray racks or leave them bare?')
    await vi.waitFor(async () => expect((await listOf(plan.taskId)).threads.map((t) => t.id)).toContain(c.id), { timeout: 5000 })
    expect((await api('POST', `/tasks/${plan.taskId}/threads`, { text: 'Plan says: leave them bare.', thread: c.id }, plan.sid)).status).toBe(200)
    await vi.waitFor(() => expect(held.get(plan.sid)?.get(BELOW_NOTICE_KEY)?.parts).toHaveLength(3), { timeout: 10_000, interval: 200 })
    // Only the nearest leader: the VP and Main above it are not told.
    for (const node of [vp, main]) expect(held.get(node.sid)?.get(BELOW_NOTICE_KEY), node.taskId).toBeUndefined()
    for (const [i, node] of leaders.entries()) {
      if (node !== plan) continue
      const notice = held.get(node.sid)?.get(BELOW_NOTICE_KEY)
      expect(notice?.parts, node.taskId).toHaveLength(3)
      expect(notice!.text).toContain('3 messages of his on threads of tasks below you')
      expect(notice!.text).toContain('> Label each tray with the variety.')
      expect(notice!.text).not.toContain('Trays counted: forty.')
      expect(notice!.text).not.toContain('Plan says: leave them bare.')
      expect(notice!.text).toContain('> The first week of March.')
      expect(notice!.text).toContain('> To the barn, by the side door.')
      expect(notice!.text).toContain('Order the seed trays')
      // No riding line of its own for these.
      expect(ridingLine(node.sid, ANSWERED_KEY) ?? '').toBe(ridingBefore[i])
      expect(ridingKeys(node.sid).filter((k) => k === BELOW_NOTICE_KEY)).toEqual([])
    }
    expect(queuedCount(leaders.map((n) => n.sid))).toBe(before)
  }, 90_000)
})
