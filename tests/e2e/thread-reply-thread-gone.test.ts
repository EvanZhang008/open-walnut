/**
 * His reply on a card reaches the session that owns the matter, whatever happened to the thread
 * before it went (2026-12-02 audit of the 11-30 loss, item 1).
 *
 *   Orchard VP ─ "Plan the orchard" (lead, Threads on) ─ "Order the seed trays" (owner, Threads on)
 *
 * The owner runs a long turn (the mock CLI's `slow:`); he answers a card of it on the lead's Threads,
 * so his words wait in the owner's queue for the turn's end. Before they go, the thread:
 *   - closes: his words still go to the owner, as his own line;
 *   - is merged into another thread of the owner: they go under the thread they joined;
 *   - moves to the lead's own Threads: the owner's queue gives them back and they go to the lead's
 *     session instead, as his message (sentBy person), and never also to the owner;
 *   - is deleted from the owner's queue: by the owner's session, refused (they still go); by him,
 *     taken back for good (withdrawn), never sent again.
 *
 * What's real: server, bus, task store, threads store, the queue, the after-turn hold, the session
 * runner. Mocked: constants, the daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-thread-gone'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { oneCardNow } from '../../src/core/org/one-card.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let port: number
type Node = { taskId: string; sid: string }
let plan: Node
let trays: Node

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await vi.waitFor(async () => expect((await getSessionByClaudeId(sid))?.process_status).toMatch(/idle|stopped/), { timeout: 20_000 })
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const ask = (taskId: string, title: string) => openNodeThread(taskId, {
  title, text: `${title} Either fits the orchard budget.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money',
}, `task:${taskId}`)
const answered = (taskId: string, title: string) => openNodeThread(taskId, { title, text: `${title} It is done.`, from: 'task', state: 'answered' }, `task:${taskId}`)

const busy = async (sid: string) => sessionRunner.isTurnRunning(sid) || (await getSessionByClaudeId(sid))?.process_status === 'running'
const linesTo = (sid: string): string[] => [
  ...daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message),
  ...daemon.getStartHistory().filter((s) => s.sid === sid).map((s) => s.args.join(' ')),
]
const deliveryOf = async (taskId: string, id: string) => (await readThreads(taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery

/** A long turn of its own on `node`, running before the next step. */
async function longTurn(node: Node, ms: number): Promise<void> {
  await sendMessageToSession(node.sid, `slow:${ms} a long job`, { source: 'agent', taskId: node.taskId, hinted: true })
  await vi.waitFor(async () => expect(await busy(node.sid)).toBe(true), { timeout: 20_000, interval: 50 })
}

/** He answers `card` (a thread of the owner) on the lead's Threads; his words wait in the busy owner's queue. */
async function replyHeld(card: string, words: string): Promise<{ message: string; qm: string }> {
  const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card })
  expect(r.status).toBe(200)
  const message = r.json.message.id
  await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('claimed'), { timeout: 10_000, interval: 50 })
  const qm = (await deliveryOf(trays.taskId, message))!.queued!
  await vi.waitFor(async () => expect(['pending', 'parked']).toContain((await getQueue(trays.sid)).find((m) => m.id === qm)?.status), { timeout: 10_000, interval: 50 })
  expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(false)
  return { message, qm }
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const cfg = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_pop_up: true, threads_one_card: true } }) })
  expect(cfg.status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow() && oneCardNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  const planId = (await addTask({ title: 'Plan the orchard', project: 'Orchard', parent_task_id: vpTask.id })).task.id
  const traysId = (await addTask({ title: 'Order the seed trays', project: 'Orchard', parent_task_id: planId })).task.id
  for (const id of [planId, traysId]) await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  plan = { taskId: planId, sid: await startSessionFor(planId, 'Orchard') }
  trays = { taskId: traysId, sid: await startSessionFor(traysId, 'Orchard') }
}, 150_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  delete process.env.WALNUT_THREAD_FOLLOW
  delete process.env.WALNUT_THREAD_REPLY_GATHER_MS
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('his reply on a thread that changed before it went', () => {
  it('the thread closes while his words wait: they still go to the owner, once', async () => {
    const card = await ask(trays.taskId, 'Paint the trays green or leave them bare?')
    await longTurn(trays, 6000)
    const words = 'Leave the trays bare'
    const { message } = await replyHeld(card.id, words)
    expect((await api('PATCH', `/tasks/${trays.taskId}/threads/${card.id}`, { close: 'acked' })).status).toBe(200)
    expect((await readThreads(trays.taskId)).threads.find((t) => t.id === card.id)?.closed).toBeTruthy()
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  it('the thread is merged into another of the owner\'s: his words go under the one it joined', async () => {
    const card = await ask(trays.taskId, 'Order 72-cell or 128-cell trays?')
    const other = await answered(trays.taskId, 'Tray sizes for the spring order')
    await longTurn(trays, 6000)
    const words = 'Order the 72-cell trays'
    const { message } = await replyHeld(card.id, words)
    // Merged one way or the other (the model picks which thread may keep the other); his words stay on this node.
    let merged = await api('PATCH', `/tasks/${trays.taskId}/threads/${card.id}`, { merge_into: other.id })
    if (merged.status !== 200) merged = await api('PATCH', `/tasks/${trays.taskId}/threads/${other.id}`, { merge_into: card.id })
    expect(merged.status, JSON.stringify(merged.json)).toBe(200)
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  it('the owner deletes his reply from its queue: kept and sent; his own Delete takes it back, never sent again', async () => {
    const card = await ask(trays.taskId, 'Stack the trays in the shed or the barn?')
    await longTurn(trays, 6000)
    const words = 'Stack them in the barn'
    const { message, qm } = await replyHeld(card.id, words)
    const asSession = await fetch(`http://127.0.0.1:${port}/api/v1/sessions/${trays.sid}/queue/${qm}`, { method: 'DELETE', headers: { 'x-walnut-caller-sid': trays.sid } })
    expect(asSession.status).toBe(409)
    expect((await getQueue(trays.sid)).some((m) => m.id === qm)).toBe(true)
    // His own Delete (the phone's, with no session): removed, and the reply is withdrawn, not sent again.
    expect((await api('DELETE', `/sessions/${trays.sid}/queue/${qm}`)).status).toBe(200)
    await vi.waitFor(async () => expect(await deliveryOf(trays.taskId, message)).toMatchObject({ state: 'dropped', withdrawn: true }), { timeout: 10_000, interval: 50 })
    await vi.waitFor(async () => expect(await busy(trays.sid)).toBe(false), { timeout: 30_000, interval: 100 })
    await new Promise((r) => setTimeout(r, 1500))
    expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(false)
  }, 90_000)

  it('the thread moves to the lead\'s Threads: his words leave the owner\'s queue and go to the lead, as his', async () => {
    const card = await ask(trays.taskId, 'Buy the trays from the local shop or online?')
    await longTurn(trays, 6000)
    const words = 'Buy them at the local shop'
    const { message, qm } = await replyHeld(card.id, words)
    // The lead is busy too, so his words wait in its queue where their sender can be read.
    await longTurn(plan, 6000)
    const moved = await api('POST', `/tasks/${trays.taskId}/threads/${card.id}/move`, { to: plan.taskId })
    expect(moved.status, JSON.stringify(moved.json)).toBe(200)
    // Taken back from the owner's queue before its turn ended.
    expect((await getQueue(trays.sid)).some((m) => m.id === qm)).toBe(false)
    await vi.waitFor(async () => expect((await deliveryOf(plan.taskId, message))?.state).toBe('claimed'), { timeout: 20_000, interval: 50 })
    const row = (await deliveryOf(plan.taskId, message))!.queued!
    expect(row).not.toBe(qm)
    expect((await deliveryOf(plan.taskId, message))?.earlierRows).toContain(qm)
    await vi.waitFor(async () => expect((await getQueue(plan.sid)).find((m) => m.id === row)).toBeTruthy(), { timeout: 10_000, interval: 50 })
    expect((await getQueue(plan.sid)).find((m) => m.id === row)?.sentBy).toBe('person')
    await vi.waitFor(() => expect(linesTo(plan.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(plan.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    // The owner's turn ended long since: his words never went there.
    await vi.waitFor(async () => expect(await busy(trays.sid)).toBe(false), { timeout: 30_000, interval: 100 })
    await new Promise((r) => setTimeout(r, 1500))
    expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(false)
    expect(linesTo(plan.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 120_000)
})
