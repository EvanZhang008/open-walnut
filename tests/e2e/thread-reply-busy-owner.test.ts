/**
 * His reply on a card reaches a BUSY owner as his own message, written into its running turn, even
 * when the owner reads its Threads meanwhile (2026-11-30), and counts as read only once the CLI took it.
 *
 * The report: he answered two cards of one task within 22 seconds while its turn ran. The first
 * started that turn; the second ("re-cut the video ending") was held for the turn's end. Eleven
 * seconds later the turn called thread_list for the FIRST card's thread only; the server marked
 * every open thread's reply read and took the held row back, so the session never saw his words.
 *
 *   Orchard VP ─ "Plan the orchard" (lead, Threads on) ─ "Order the seed trays" (owner, Threads on)
 *
 * Here the owner runs a long turn (the mock CLI's `slow:`); he replies on the card of one of its two
 * threads; the owner reads its Threads list and the OTHER thread whole while the turn runs. His
 * words are written into the turn at once as their own line, stay unread until the CLI takes them,
 * and reach it once.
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

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-busy-owner'))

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
import { holdReplyWakesForTest } from '../../src/core/org/thread-reply.js'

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

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const ask = (taskId: string, title: string, ...picks: string[]) => openNodeThread(taskId, {
  title, text: `${title} Either fits the orchard budget.`, from: 'task', state: 'needs', user_kind: 'spending', user_kind_why: 'It buys orchard supplies with real money',
  options: [{ label: 'The first', recommended: true }, { label: 'The second' }],
  ...(picks.length ? { options: choiceOptions(...picks) } : {}),
}, `task:${taskId}`)

/** A thread of the task's own that asks him nothing (answered) (one open ask per task: the other card is the one he answers). */
const answered = (taskId: string, title: string) => openNodeThread(taskId, { title, text: `${title} The labels are printed.`, from: 'task', state: 'answered', reply: 'The labels are printed.' }, `task:${taskId}`)

/** A turn runs: the runner's own, or one a launch prompt started (the session record's Running), as queue-after-turn.ts reads it. */
const busy = async (sid: string) => sessionRunner.isTurnRunning(sid) || (await getSessionByClaudeId(sid))?.process_status === 'running'

/** Every line the CLI of `sid` was given: written into its live process, or the prompt of a process started for it. */
const linesTo = (sid: string): string[] => [
  ...daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message),
  ...daemon.getStartHistory().filter((s) => s.sid === sid).map((s) => s.args.join(' ')),
]

/**
 * The session is done with row `id`: its turns ended and the row left the queue, with time for a
 * write that would follow (a line the CLI never ran goes again, to the next process).
 */
async function settled(sid: string, id: string): Promise<void> {
  await vi.waitFor(async () => {
    expect(await busy(sid)).toBe(false)
    expect((await getQueue(sid)).find((m) => m.id === id)).toBeUndefined()
  }, { timeout: 30_000, interval: 100 })
  await new Promise((r) => setTimeout(r, 1500))
  expect(await busy(sid)).toBe(false)
}

const deliveryOf = async (taskId: string, id: string) => (await readThreads(taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await api('PUT', '/api/config', { experimental: { threads_pop_up: true, threads_one_card: true } })).status).toBe(200)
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

describe('his reply to a busy owner', () => {
  // 2026-12-02: his card reply "need to wait after i alignwiht design" waited 936 s for the end of
  // the owner's running turn while it wrote code for 15 minutes. His words go into the running turn
  // at once, as his chat does (session-message-queue.ts: his console words never wait for a turn).
  it('goes into the running turn at once, survives the owner reading its Threads, and goes once', async () => {
    const other = await answered(trays.taskId, 'Commit the tray labels and push them')
    const card = await ask(trays.taskId, 'Re-cut the ending of the tray video?')
    const words = 'Re-cut the ending, please'

    // The owner is busy: a long turn of its own.
    await sendMessageToSession(trays.sid, 'slow:6000 a long job', { source: 'agent', taskId: trays.taskId, hinted: true })
    await vi.waitFor(async () => expect(await busy(trays.sid)).toBe(true), { timeout: 20_000, interval: 50 })

    // He answers the card on the lead's Threads (the box under a thread below).
    const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card.id })
    expect(r.status).toBe(200)
    const message = r.json.message.id
    // His words reach the CLI while its turn still runs: never parked for the turn's end.
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 10_000, interval: 50 })
    expect(await busy(trays.sid)).toBe(true)
    const qm = (await deliveryOf(trays.taskId, message))?.queued
    expect(qm).toBeTruthy()
    expect((await getQueue(trays.sid)).find((m) => m.id === qm)?.status).not.toBe('parked')

    // Mid-turn, the owner reads its Threads: the list, then the other thread whole (the report's call).
    expect((await api('GET', `/tasks/${trays.taskId}/threads?open=1`, undefined, trays.sid)).status).toBe(200)
    expect((await api('GET', `/tasks/${trays.taskId}/threads/${other.id}`, undefined, trays.sid)).status).toBe(200)

    // Written, not yet taken (the CLI queued it behind its turn): unread, so what the owner writes on
    // that thread in this turn answers nothing of his (2026-12-03 review: the write alone marked it delivered).
    expect(await busy(trays.sid)).toBe(true)
    const midTurn = await deliveryOf(trays.taskId, message)
    expect(midTurn?.state).toBe('claimed')
    expect(midTurn?.seen).toBeFalsy()
    const early = await api<{ error?: string; code?: string }>('PATCH', `/tasks/${trays.taskId}/threads/${card.id}`, { state: 'answered', summary: 'Re-cut it' }, trays.sid)
    expect(early.status, JSON.stringify(early.json)).toBe(200)
    expect((await readThreads(trays.taskId)).threads.find((t) => t.id === card.id)!.messages.find((m) => m.id === message)?.answer).toBeUndefined()

    // Once, as a line of its own, and the reply is delivered once the CLI took it.
    const lines = linesTo(trays.sid).filter((l) => l.includes(words))
    expect(lines).toHaveLength(1)
    expect(lines[0]).not.toContain('slow:6000')
    await vi.waitFor(async () => expect((await deliveryOf(trays.taskId, message))?.state).toBe('delivered'), { timeout: 20_000, interval: 100 })
    // Past the turn's end too: the CLI runs the line it queued, and nothing writes it again.
    await settled(trays.sid, qm!)
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  // The same for his plain chat line written into a running turn (the queue's mid-turn write).
  it('his chat line written into a running turn reaches the CLI once', async () => {
    const words = 'Order two spare trays as well'
    await sendMessageToSession(trays.sid, 'slow:6000 another long job', { source: 'agent', taskId: trays.taskId, hinted: true })
    await vi.waitFor(async () => expect(await busy(trays.sid)).toBe(true), { timeout: 20_000, interval: 50 })
    const row = await sendMessageToSession(trays.sid, words, { source: 'ui', taskId: trays.taskId })
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes(words))).toBe(true), { timeout: 10_000, interval: 50 })
    expect(await busy(trays.sid)).toBe(true)
    await settled(trays.sid, row.id)
    expect(linesTo(trays.sid).filter((l) => l.includes(words))).toHaveLength(1)
  }, 90_000)

  // 2026-12-01 review: his reply still waiting to be sent when its thread closed was dropped, never sent.
  it('his reply waiting to go when its thread closes still goes to the task', async () => {
    const t = await ask(trays.taskId, 'Paint the trays green or leave them bare?', 'Paint the trays green', 'Leave the trays bare')
    // His reply's wake is held, so the thread closes while it is still pending (a gather window
    // of a few seconds held it only while this host was quick).
    const release = holdReplyWakesForTest()
    let message: string
    try {
      const r = await api<{ message: { id: string } }>('POST', `/tasks/${plan.taskId}/threads`, { text: 'Leave them bare', thread: t.id })
      expect(r.status).toBe(200)
      message = r.json.message.id
      expect((await api('PATCH', `/tasks/${trays.taskId}/threads/${t.id}`, { close: 'dropped' })).status).toBe(200)
      expect((await deliveryOf(trays.taskId, message))?.state).toBe('pending')
    } finally {
      release()
    }
    expect((await readThreads(trays.taskId)).threads.find((x) => x.id === t.id)?.closed).toBeTruthy()
    await vi.waitFor(async () => expect(['claimed', 'delivered']).toContain((await deliveryOf(trays.taskId, message))?.state), { timeout: 20_000, interval: 100 })
    await vi.waitFor(() => expect(linesTo(trays.sid).some((l) => l.includes('Leave them bare'))).toBe(true), { timeout: 30_000, interval: 100 })
  }, 60_000)
})
