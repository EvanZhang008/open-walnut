/**
 * Several questions on ONE thread, each sent from the card's Follow up after the turn before it
 * ended, each answered in its own turn with one opening line and one end line: every turn's words
 * are the answer of that turn's question, and the thread reads answered after each (2026-12-05, the
 * boxed card's recording: on the stand-in CLI the third turn's words reached no card, its question
 * stayed without an answer and the thread stayed Working, 4 of 4 takes; the first two turns were
 * filed only because their lines were refused as "he wrote since" and the held path filed them).
 *
 * One rule says whether the turn saw his message: did the CLI take its queue row (org/reply-queued.ts).
 * Real server, the real runner and the stand-in CLI (tests/providers/mock-claude.mjs, its
 * `stream-partial-say:` turn) behind a mock daemon. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-turns-one-thread'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'

let server: Server
let daemon: MockDaemon
let port: number
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

/** A reply as the session writes it: words between its thread's opening line and its end line (`{thread}`: the card his message went on, which its hint names). */
const reply = (words: string, latest: string) => ['Here is the answer.', '', '<walnut-card open="{thread}"/>', words, `<walnut-card thread="{thread}" state="answered" latest="${latest}"/>`, '', 'That is all.'].join('\n')
/** His message whose turn the stand-in CLI answers with `said`; with `gate`, the reply stops at `[[gate]]` until that file exists. */
const asking = (said: string, gate?: string) => `stream-partial-say:${Buffer.from(said).toString('base64url')}${gate ? ` gate:${gate}` : ''}`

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
}, 120_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

/** A task that keeps Threads, its session started and idle. */
async function idleSession(title: string): Promise<{ taskId: string; sid: string }> {
  const taskId = (await addTask({ title, project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const sid = (await sessionRunner.startSession({ taskId, cwd: WALNUT_HOME, message: 'Ready', project: 'Garden', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid, { timeout: 30_000 })
  return { taskId, sid }
}

/** The turn is over: the session idle and its queue empty (the next question goes after it, never during it). */
async function turnOver(sid: string): Promise<void> {
  // Its queue empty, parked rows included: every question this test asks is answered.
  await untilSessionSettled(sid, { timeout: 30_000, interval: 100, queueEmpty: true })
}

const QUESTIONS = [
  { words: 'The raised bed wants forty centimetres of soil: two parts topsoil to one of compost.', latest: 'forty centimetres' },
  { words: 'Water it once a day in hot weather, every other day when it is cool.', latest: 'once a day' },
  { words: 'Lay cardboard first, then the topsoil, then the compost on top.', latest: 'cardboard first' },
  { words: 'Plant the lettuce at the north end so the beans do not shade it.', latest: 'lettuce at the north end' },
]

describe('several questions on one thread, each answered in its own turn', () => {
  it.each([
    { n: 3, held: false }, { n: 4, held: false },
    // The last turn's reply held open mid-reply, then ended (the recording's second case).
    { n: 3, held: true },
  ])('$n turns (the last one held open mid-reply: $held): each question has its own turn\'s words, and the thread reads answered after each', async ({ n, held }) => {
    const { taskId, sid } = await idleSession(`Build the raised bed (${n} turns${held ? ', held' : ''})`)
    const gate = path.join(WALNUT_HOME, `gate-${n}-${randomUUID()}`)
    // The first question on the card the session opened for the subject, and the reply answers it there.
    const threadId = await sessionCard(taskId, sid, 'Raised bed')
    const first = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking(reply(QUESTIONS[0].words, QUESTIONS[0].latest)), threadId })
    expect(first.status, JSON.stringify(first.json)).toBe(202)
    await vi.waitFor(async () => {
      const t = (await readThreads(taskId)).threads.find((x) => x.messages.some((m) => m.text.startsWith('stream-partial-say:')))
      expect(t, 'his first message filed in a thread').toBeTruthy()
      expect(t!.id).toBe(threadId)
      expect(t!.messages[0]!.answer).toMatchObject({ text: QUESTIONS[0].words, part: true })
      expect(t!.state).toBe('answered')
    }, { timeout: 40_000, interval: 250 })
    await turnOver(sid)
    // Each next question from the card's Follow up, after the turn before it ended.
    for (let k = 1; k < n; k++) {
      const q = QUESTIONS[k]
      const holds = held && k === n - 1
      // Held: the reply stops after its first clause (the stand-in CLI writes the rest once the gate is there).
      const said = reply(holds ? q.words.replace(', ', ', [[gate]]') : q.words, q.latest)
      const sent = await api('POST', `/api/v1/sessions/${sid}/messages`, { text: asking(said, holds ? gate : undefined), threadId })
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
      if (holds) {
        // The CLI took his row and is mid-reply: then the reply goes on and ends.
        await vi.waitFor(async () => { expect((await getQueue(sid)).some((r) => r.status === 'processing')).toBe(true) }, { timeout: 30_000, interval: 100 })
        await fs.writeFile(gate, '')
      }
      await vi.waitFor(async () => {
        const t = (await readThreads(taskId)).threads.find((x) => x.id === threadId)!
        const his = t.messages.filter((m) => m.via !== 'letter')
        expect(his, `turn ${k + 1}: his questions on the one thread`).toHaveLength(k + 1)
        expect(his[k]!.answer, `turn ${k + 1}: his question's answer`).toMatchObject({ text: q.words, part: true })
        expect(his[k]!.answer?.interim).toBeUndefined()
        // Every earlier question keeps its own turn's words.
        for (let j = 0; j < k; j++) expect(his[j]!.answer?.text, `turn ${k + 1}: question ${j + 1} kept`).toBe(QUESTIONS[j].words)
        expect(t.state, `turn ${k + 1}: the thread`).toBe('answered')
      }, { timeout: 40_000, interval: 250 })
      await turnOver(sid)
    }
  }, 240_000)
})
