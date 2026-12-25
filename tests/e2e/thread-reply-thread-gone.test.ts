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
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions } from '../helpers/choice-card.js'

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
import { holdReplyWakesForTest } from '../../src/core/org/thread-reply.js'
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
  await untilSessionSettled(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const ask = (taskId: string, title: string, ...picks: string[]) => openNodeThread(taskId, {
  title, text: `${title} Either fits the orchard budget.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money',
  ...(picks.length ? { options: choiceOptions(...picks) } : {}),
}, `task:${taskId}`)
const answered = (taskId: string, title: string) => openNodeThread(taskId, { title, text: `${title} It is done.`, from: 'task', state: 'answered', reply: `${title}: it is done.` }, `task:${taskId}`)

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

/**
 * He answers `card` (a thread of the owner) on the lead's Threads, and his words wait on the reply's
 * wake (thread-reply.ts), the one wait his card reply still has: since 2026-12-03 it goes into the
 * owner's running turn at once, as his chat does, never parked for the turn's end. The wake is held
 * while `change` runs, then let go: a gather window held it only while this host was quick.
 */
async function replyHeld(card: string, words: string, change: () => Promise<void>): Promise<{ message: string }> {
  const release = holdReplyWakesForTest()
  let message = ''
  try {
    const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card })
    expect(r.status).toBe(200)
    message = r.json.message.id
    expect((await deliveryOf(trays.taskId, message))?.state).toBe('pending')
    expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(false)
    await change()
  } finally {
    release()
  }
  return { message }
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
    const card = await ask(trays.taskId, 'Paint the trays green or leave them bare?', 'Paint the trays green', 'Leave the trays bare')
    await longTurn(trays, 6000)
    const words = 'Leave the trays bare'
    const { message } = await replyHeld(card.id, words, async () => {
      // Dropped: an Acknowledge keeps a card whose words of his wait for an answer (threads-store.ts owedAckKeepsCard).
      expect((await api('PATCH', `/tasks/${trays.taskId}/threads/${card.id}`, { close: 'dropped' })).status).toBe(200)
    })
    expect((await readThreads(trays.taskId)).threads.find((t) => t.id === card.id)?.closed).toBeTruthy()
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  it('the thread is merged into another of the owner\'s: his words go under the one it joined', async () => {
    const card = await ask(trays.taskId, 'Order 72-cell or 128-cell trays?', 'Order 72-cell trays', 'Order 128-cell trays')
    const other = await answered(trays.taskId, 'Tray sizes for the spring order')
    await longTurn(trays, 6000)
    const words = 'Order the 72-cell trays'
    const { message } = await replyHeld(card.id, words, async () => {
      // Merged one way or the other (the model picks which thread may keep the other); his words stay on this node.
      let merged = await api('PATCH', `/tasks/${trays.taskId}/threads/${card.id}`, { merge_into: other.id })
      if (merged.status !== 200) merged = await api('PATCH', `/tasks/${trays.taskId}/threads/${other.id}`, { merge_into: card.id })
      expect(merged.status, JSON.stringify(merged.json)).toBe(200)
    })
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  // His own Delete of a row of his held for a turn's end (the phone's afterTurn send) is covered by
  // tests/e2e/queue-person-row-delete.test.ts: a card reply from the console is no longer held so.

  it('the thread moves to the lead\'s Threads: his words go to the lead, as his, never to the owner', async () => {
    const card = await ask(trays.taskId, 'Buy the trays from the local shop or online?', 'Buy from the local shop', 'Buy them online')
    await longTurn(trays, 6000)
    const words = 'Buy them at the local shop'
    // The lead is busy too: his words reach it as his, where their sender can be read.
    await longTurn(plan, 6000)
    const { message } = await replyHeld(card.id, words, async () => {
      const moved = await api('POST', `/tasks/${trays.taskId}/threads/${card.id}/move`, { to: plan.taskId })
      expect(moved.status, JSON.stringify(moved.json)).toBe(200)
    })
    await vi.waitFor(async () => expect(['claimed', 'delivered']).toContain((await deliveryOf(plan.taskId, message))?.state), { timeout: 20_000, interval: 50 })
    const row = (await deliveryOf(plan.taskId, message))!.queued!
    await vi.waitFor(async () => expect((await getQueue(plan.sid)).find((m) => m.id === row)).toBeTruthy(), { timeout: 10_000, interval: 50 })
    expect((await getQueue(plan.sid)).find((m) => m.id === row)?.sentBy).toBe('person')
    await vi.waitFor(() => expect(linesTo(plan.sid).some((l) => l.includes(words))).toBe(true), { timeout: 30_000, interval: 100 })
    await vi.waitFor(async () => expect((await deliveryOf(plan.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    // His words never went to the owner.
    await vi.waitFor(async () => expect(await busy(trays.sid)).toBe(false), { timeout: 30_000, interval: 100 })
    await new Promise((r) => setTimeout(r, 1500))
    expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(false)
    const toLead = linesTo(plan.sid).filter((l) => l.includes(words))
    expect(toLead, 'his reply reaches the lead once').toHaveLength(1)
  }, 120_000)
})
