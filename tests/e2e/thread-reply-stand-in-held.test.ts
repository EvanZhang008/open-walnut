/**
 * A reply a test run or a browser under automation wrote on a task's thread, held for the end of the
 * owner's running turn, goes out as that stand-in's own send: it opens no finished task again
 * (src/core/org/thread-message-types.ts ThreadDelivery.standIn, sessions/send-sent-by.ts releasedRowSource).
 *
 * 2026-12-25 (review): such a reply is filed as an agent's (org/thread-caller.ts) and sent later, from
 * the reply's wake, after its request ended: an agent's send lined up for after the turn. Released, it
 * went out as `api-agent`, a task's send, and the owner's task, completed while that turn ran, was
 * opened again. The same reply to an idle owner goes as `agent` and opens nothing.
 *
 *   Orchard VP ─ "Plan the orchard" (lead, Threads on) ─ one owner below it per case (Threads on)
 *
 * What's real: the server with both marks on, as on the user's own install; the bus, the task and
 * threads stores, the queue, the after-turn hold, the session runner. Mocked: constants, the daemon
 * (MockDaemon), the CLI, whose long turn waits on a gate file (tests/providers/mock-claude-turn-gates.mjs).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-stand-in-held'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { openNodeThread, readThreads } from '../../src/core/org/threads-store.js'
import { getQueue, sendMessageToSession } from '../../src/core/session-message-queue.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { holdReplyWakesForTest, replyOnThread } from '../../src/core/org/thread-reply.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { AFTER_TURN_REASON } from '../../src/core/relay-fates.js'
import { sendSourceReopensTerminal } from '../../src/core/phase.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
let server: Server
let daemon: MockDaemon
let port: number
type Node = { taskId: string; sid: string }
let plan: Node
let planId = ''
/** Every send the runner was asked to make, with the source it goes under (what reopens a task reads it). */
const sends: Array<{ sessionId: string; source: string }> = []
const envWas: Record<string, string | undefined> = {}
const ENV = { WALNUT_THREAD_FOLLOW: '0', WALNUT_THREAD_REPLY_GATHER_MS: '0', WALNUT_TEST_RUN_MARK: '1', WALNUT_AUTOMATED_CLIENT_AGENT: '1' }

async function startSessionFor(taskId: string, project: string): Promise<string> {
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project, preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  return sid
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** A task below the lead with a session of its own and Threads on. */
async function ownerBelow(title: string): Promise<Node> {
  const taskId = (await addTask({ title, project: 'Orchard', parent_task_id: planId })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  return { taskId, sid: await startSessionFor(taskId, 'Orchard') }
}

/** A thread of the owner's own that asks nothing: a reply on it is only words for the owner. */
const cardOf = (owner: Node) => openNodeThread(owner.taskId, { title: 'Print the tray labels', text: 'Print the tray labels. They are printed.', from: 'task', state: 'answered', reply: 'They are printed.' }, `task:${owner.taskId}`)

/** A turn runs: the runner's own, or one a launch prompt started (the session record's Running), as queue-after-turn.ts reads it. */
const busy = async (sid: string) => sessionRunner.isTurnRunning(sid) || (await getSessionByClaudeId(sid))?.process_status === 'running'

/** Every line the CLI of `sid` was given: written into its live process, or the prompt of a process started for it. */
const linesTo = (sid: string): string[] => [
  ...daemon.getFifoWrites().filter((w) => w.sid === sid).map((w) => w.message),
  ...daemon.getStartHistory().filter((s) => s.sid === sid).map((s) => s.args.join(' ')),
]

/** The queue's row `id` of `sid` as it stands now: for its hold, never for what the session was told (linesTo). */
const rowOf = async (sid: string, id: string | undefined) => (await getQueue(sid)).find((m) => m.id === id)

const deliveryOf = async (taskId: string, id: string) => (await readThreads(taskId)).threads.flatMap((t) => t.messages).find((m) => m.id === id)?.delivery

type Posted = { message: { id: string }; delivery?: { by?: string; standIn?: string } }

/**
 * The owner runs a long turn; the caller `headers` name posts a reply on a card of the owner's
 * through the lead's Threads, and it is held for that turn's end; the task completes while the turn
 * still runs; then the turn ends. Answers what the route said of the reply, its held row, the source
 * of every send that followed for that session, and the task's phase once the reply's own turn ended.
 */
async function heldThenReleased(owner: Node, headers: Record<string, string>, words: string) {
  const card = await cardOf(owner)
  const gate = path.join(WALNUT_HOME, `gate-${owner.taskId}`)
  await sendMessageToSession(owner.sid, `slow:gate MOCK_GATES:${gate} a long job`, { source: 'agent', taskId: owner.taskId, hinted: true })
  await vi.waitFor(() => expect(fsSync.existsSync(`${gate}-done.held`)).toBe(true), { timeout: 30_000, interval: 50 })
  expect(await busy(owner.sid)).toBe(true)

  const posted = await api<Posted>('POST', `/tasks/${plan.taskId}/threads`, { text: words, thread: card.id }, headers)
  expect(posted.status, JSON.stringify(posted.json)).toBeLessThan(300)
  // Its send runs after the request ended, from the reply's wake: lined up for after the running turn.
  const row = await vi.waitFor(async () => {
    const held = await rowOf(owner.sid, (await deliveryOf(owner.taskId, posted.json.message.id))?.queued)
    expect(held).toMatchObject({ status: 'parked', parkedReason: AFTER_TURN_REASON })
    return held!
  }, { timeout: 20_000, interval: 50 })

  // The task completes while its turn still runs; the reply stays held.
  await updateTask(owner.taskId, { phase: 'COMPLETE' } as never)
  expect((await getTask(owner.taskId)).phase).toBe('COMPLETE')
  expect((await rowOf(owner.sid, row.id))?.status).toBe('parked')

  const from = sends.length
  fsSync.writeFileSync(`${gate}-done`, 'open')
  // The long turn ends, the held reply goes as the next turn, and that one ends too.
  await untilSessionSettled(owner.sid, { timeout: 90_000, interval: 100, what: 'the held reply went and its turn ended' })
  expect(await rowOf(owner.sid, row.id)).toBeUndefined()
  expect(linesTo(owner.sid).filter((l) => l.includes(words))).toHaveLength(1)
  return {
    delivery: posted.json.delivery, row,
    sources: sends.slice(from).filter((s) => s.sessionId === owner.sid).map((s) => s.source),
    phase: (await getTask(owner.taskId)).phase,
  }
}

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) { envWas[k] = process.env[k]; process.env[k] = v }
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  bus.subscribe('test-stand-in-held-sends', (e) => {
    if (e.name !== EventNames.SESSION_SEND) return
    sends.push({ sessionId: (e.data as { sessionId: string }).sessionId, source: e.source })
  }, { global: true, interest: [EventNames.SESSION_SEND] })
  const put = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_pop_up: true, threads_one_card: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow() && oneCardNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  const vpTask = await ensureProjectLead('Orchard')
  planId = (await addTask({ title: 'Plan the orchard', project: 'Orchard', parent_task_id: vpTask.id })).task.id
  await updateTaskRaw(planId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  plan = { taskId: planId, sid: await startSessionFor(planId, 'Orchard') }
}, 150_000)

afterAll(async () => {
  bus.unsubscribe('test-stand-in-held-sends')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  for (const k of Object.keys(ENV)) { if (envWas[k] === undefined) delete process.env[k]; else process.env[k] = envWas[k] }
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a reply on a thread, held for the end of its owner\'s turn, goes out as whoever wrote it', () => {
  const STAND_INS = [
    { name: 'a test run', headers: { 'x-walnut-test-run': 'garden-check' }, source: 'test-run' },
    { name: 'a browser under automation', headers: { 'x-walnut-automated': 'webdriver' }, source: 'browser-automation' },
  ]
  for (const [i, who] of STAND_INS.entries()) {
    it(`${who.name}: its reply is filed as an agent's with the stand-in it is, and released as that stand-in's; the task that completed meanwhile stays completed`, async () => {
      const owner = await ownerBelow(`Order the seed trays, lot ${i + 1}`)
      const r = await heldThenReleased(owner, who.headers, `Is lot ${i + 1} of the trays in yet?`)
      expect(r.delivery).toMatchObject({ by: 'agent', standIn: who.source })
      expect(r.row).toMatchObject({ sentBy: 'agent', standIn: who.source })
      expect(r.sources).toContain(who.source)
      expect(r.sources.filter((s) => sendSourceReopensTerminal(s))).toEqual([])
      expect(r.phase).toBe('COMPLETE')
    }, 180_000)
  }

  it('control: a task\'s reply held the same way is released as the send it was, as the same reply to an idle owner goes: it opens no completed task again', async () => {
    const owner = await ownerBelow('Order the seed trays, lot 9')
    const r = await heldThenReleased(owner, { 'x-walnut-caller-sid': plan.sid }, 'Lot 9 of the trays came in short')
    expect(r.delivery?.by).toBe(`task:${plan.taskId}`)
    expect(r.delivery).not.toHaveProperty('standIn')
    expect(r.row).not.toHaveProperty('standIn')
    expect(r.sources).toContain('agent')
    expect(r.sources.filter((s) => sendSourceReopensTerminal(s))).toEqual([])
    expect(r.phase).toBe('COMPLETE')
  }, 180_000)

  it('a stand-in\'s reply and an agent\'s that wait together go as two messages: one row names one writer', async () => {
    const owner = await ownerBelow('Order the seed trays, lot 7')
    const card = await cardOf(owner)
    const asked = 'Is lot 7 of the trays in yet?'
    const said = 'Lot 7 of the trays is in the shed'
    // Both wait for one wake (a hold, not a gather window: tests/core/thread-reply-gather-guard.test.ts).
    const release = holdReplyWakesForTest()
    let check = ''
    let agent = ''
    try {
      const posted = await api<Posted>('POST', `/tasks/${plan.taskId}/threads`, { text: asked, thread: card.id }, { 'x-walnut-test-run': 'garden-check' })
      expect(posted.status, JSON.stringify(posted.json)).toBeLessThan(300)
      check = posted.json.message.id
      // An agent Walnut cannot name, with no stand-in around it: filed the same way, as `agent`.
      agent = (await replyOnThread({ viewer: plan.taskId, node: owner.taskId, threadId: card.id, text: said, by: 'agent', at: new Date().toISOString() })).message.id
      expect(await deliveryOf(owner.taskId, check)).toMatchObject({ state: 'pending', by: 'agent', standIn: 'test-run' })
      expect(await deliveryOf(owner.taskId, agent)).toMatchObject({ state: 'pending', by: 'agent' })
      expect(await deliveryOf(owner.taskId, agent)).not.toHaveProperty('standIn')
    } finally {
      release()
    }
    await vi.waitFor(async () => {
      const rows = [(await deliveryOf(owner.taskId, check))?.queued, (await deliveryOf(owner.taskId, agent))?.queued]
      expect(rows.every((r) => !!r)).toBe(true)
      expect(rows[0]).not.toBe(rows[1])
    }, { timeout: 30_000, interval: 100 })
    // Each reaches the CLI once, in a line of its own.
    await vi.waitFor(() => {
      const lines = linesTo(owner.sid)
      expect(lines.filter((l) => l.includes(asked))).toHaveLength(1)
      expect(lines.filter((l) => l.includes(said))).toHaveLength(1)
    }, { timeout: 90_000, interval: 100 })
    await untilSessionSettled(owner.sid, { timeout: 90_000, interval: 100, what: 'both replies went' })
    expect(linesTo(owner.sid).some((l) => l.includes(asked) && l.includes(said))).toBe(false)
  }, 180_000)
})
