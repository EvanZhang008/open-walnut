/**
 * A reply to the message he just sent, on the thread Walnut filed it in, is that thread's card: its
 * line's state and latest apply, not only its words, while the row of his message is still in the
 * queue because the CLI took it and its removal is still to come (2026-12-05, the live card's
 * recording, D1: on the stand-in CLI every first reply to a newly filed thread stayed Working, the
 * line refused as "he wrote since"; on production 4 of 489 turn ends that day).
 *
 * One rule says whether the turn saw his message: did the CLI take its queue row (org/reply-queued.ts).
 * A taken row was seen, so neither the line nor the words read it as written since. Real server, the
 * real runner and the stand-in CLI (tests/providers/mock-claude.mjs, its `stream-partial-say:` turn)
 * behind a mock daemon. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-taken-row-line'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { cardTagLine } from '../../src/lib/card-tag.js'

let server: Server
let daemon: MockDaemon
let port: number
let taskId = ''
let sid = ''
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const ANSWER = 'The tulip bulbs go in next week, once the soil has cooled below ten degrees.'

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** His message whose turn the stand-in CLI answers with `reply` (`{thread}`: the card it went on, which its hint names). */
const asking = (reply: string) => `stream-partial-say:${Buffer.from(reply).toString('base64url')}`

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

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await api('PUT', '/api/config', { experimental: { threads_reply_tag: true, threads_kept_by_walnut: true, threads_reply_is_card: true, threads_card_stream: true, threads_one_matter: true } })).status).toBe(200)
  await vi.waitFor(() => { expect(replyTagNow()).toBe(true); expect(replyIsCardNow()).toBe(true) }, { timeout: 30_000, interval: 100 })
  taskId = (await addTask({ title: 'Plant the spring bulbs', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid, { timeout: 30_000 })
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a reply to the message he just sent, its row still in the queue because the CLI took it', () => {
  it('the new thread reads answered with the reply\'s words under his message, and the line is not refused as written since', async () => {
    const card = await sessionCard(taskId, sid, 'Tulip bulbs')
    const sent = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking(`${ANSWER}\n\n${cardTagLine('{thread}', 'answered')}`), threadId: card })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    await vi.waitFor(async () => {
      const t = (await readThreads(taskId)).threads.find((x) => x.messages.some((m) => m.text.startsWith('stream-partial-say:')))
      expect(t, 'his message filed in a thread').toBeTruthy()
      expect(t!.id).toBe(card)
      const his = t!.messages.find((m) => m.text.startsWith('stream-partial-say:'))!
      expect(his.answer).toMatchObject({ text: ANSWER, part: true })
      expect(his.answer?.interim).toBeUndefined()
      expect(t!.state).toBe('answered')
    }, { timeout: 40_000, interval: 250 })
  }, 90_000)
})
