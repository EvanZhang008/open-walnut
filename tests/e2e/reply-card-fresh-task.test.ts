/**
 * A turn end reads its card lines with the task as it is now, never a copy the hooks cached before
 * Threads were turned on (2026-12-12, the browser spec thread-room-lets-go.spec.ts, once in 25 on a
 * test server): the task's first turn ended with Threads off; the start's "reports a restart lost"
 * pass announced that turn settled again after its session:ended (sessions/report-phase.ts
 * askMissedReports), and that settle's hooks cached the task, Threads off, for 10 s
 * (session-hooks/payload.ts); he turned Threads on and asked; the reply's end came 8 s later, read
 * the cached task, and its card line was never read: no "reply card lines" row, the card stayed in
 * Pending triage.
 *
 * Real server, the real runner and the stand-in CLI (tests/providers/mock-claude.mjs, its
 * `stream-partial-say:` turn) behind a mock daemon. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-fresh-task'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { untilSessionSettled } from '../helpers/session-settled.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { getSessionHookDispatcher } from '../../src/core/session-hooks/index.js'
import type { Task } from '../../src/core/types.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const ended = new Map<string, number>()

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const WORDS = 'Sow the carrots thirty centimetres apart once the soil thaws.'
/** The reply: its thread's opening line, the words, its end line (`{thread}`: the card his message went on, which its hint names). */
const said = ['Here is when to sow.', '', '<walnut-card open="{thread}"/>', WORDS, '<walnut-card thread="{thread}" state="answered" latest="after the thaw"/>', '', 'Ask me about the peas next.'].join('\n')
const asking = `stream-partial-say:${Buffer.from(said).toString('base64url')}`

/**
 * The session opens the subject's card itself (thread_create, its own; his question on it makes it working) before he asks: his chat is
 * held as chat until a thread takes it, and the stand-in CLI cannot call thread_create mid-turn, so his
 * question goes on the card (its Follow up) and its hint names the thread the reply's lines write.
 */
async function sessionCard(taskId: string, sid: string, title: string): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1/tasks/${taskId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid },
    body: JSON.stringify({ title, text: `${title}: his question comes next.`, description: `${title}, asked in the chat.`, state: 'answered', reply: `${title}: his question comes next.` }),
  })
  const body = await res.text()
  expect(res.status, body).toBe(201)
  return (JSON.parse(body) as { thread: { id: string } }).thread.id
}

/** What the session hooks cached for `sid` (session-hooks/payload.ts), when anything. */
function cachedTask(sid: string): Task | undefined {
  const builder = (getSessionHookDispatcher() as unknown as { payloadBuilder: { cache: Map<string, { task?: Task }> } }).payloadBuilder
  return builder.cache.get(sid)?.task
}

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await api('PUT', '/api/config', { experimental: { threads_reply_tag: true, threads_kept_by_walnut: true, threads_reply_is_card: true, threads_card_stream: true, threads_one_matter: true } })).status).toBe(200)
  await vi.waitFor(() => { expect(replyTagNow()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 30_000, interval: 100 })
  bus.subscribe('test-fresh-task-ended', (e) => {
    const sid = (e.data as { sessionId?: string }).sessionId
    if (sid) ended.set(sid, (ended.get(sid) ?? 0) + 1)
  }, { global: true, interest: [EventNames.SESSION_ENDED] })
}, 120_000)

afterAll(async () => {
  bus.unsubscribe('test-fresh-task-ended')
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a turn end after Threads were turned on reads the task as it is now', () => {
  it('a settle of the turn before cached the task with Threads off: the next turn\'s card line is still read', async () => {
    const taskId = (await addTask({ title: 'Sow the carrot row', project: 'Garden' })).task.id
    await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
    // The first turn is over, its session:ended said (which clears the hooks' cache).
    await untilSessionSettled(sid)
    await vi.waitFor(() => { expect(ended.get(sid) ?? 0).toBeGreaterThanOrEqual(1) }, { timeout: 30_000, interval: 100 })
    // That turn announced settled again, as the start's lost-reports pass does (sessions/report-phase.ts):
    // its hooks cache the task, Threads still off.
    bus.emit(EventNames.SESSION_TURN_SETTLED, { sessionId: sid, taskId, source: 'restart' }, ['*'], { source: 'report-phase' })
    await vi.waitFor(() => { expect(cachedTask(sid)?.id).toBe(taskId) }, { timeout: 10_000, interval: 50 })
    expect(cachedTask(sid)?.threads_on).toBeFalsy()
    // He turns Threads on and asks, well inside the cache's 10 s.
    expect((await api('PATCH', `/api/tasks/${taskId}`, { threads_on: true })).status).toBe(200)
    const card = await sessionCard(taskId, sid, 'Carrot row')
    const sent = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking, threadId: card })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    // The reply's line is read at its end: his question has the turn's words, and the thread reads answered.
    await vi.waitFor(async () => {
      const t = (await readThreads(taskId)).threads.find((x) => x.messages.some((m) => m.text.startsWith('stream-partial-say:')))
      expect(t, 'his message filed in a thread').toBeTruthy()
      expect(t!.messages.find((m) => m.text.startsWith('stream-partial-say:'))!.answer).toMatchObject({ text: WORDS, part: true })
      expect(t!.state).toBe('answered')
    }, { timeout: 30_000, interval: 250 })
    await vi.waitFor(async () => { expect(await getQueue(sid)).toEqual([]) }, { timeout: 30_000, interval: 100 })
  }, 120_000)
})
