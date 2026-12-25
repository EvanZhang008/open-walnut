/**
 * Whose words a side thread's question and follow-up are, on a server set as the user's own install
 * is (test runs marked, automation an agent's, the local person proof enforced).
 *
 * 2026-12-25: a check's script asked 27 side-thread questions on the user's own Walnut with
 * `x-walnut-test-run` set, and every one went into its session as the user's own typing. The manager
 * named the sender `side-thread` whoever asked. An agent takes such a line for the user's word, so
 * a caller that is not the user must never be able to write one:
 *
 *   the user's own window                    his words, as typed
 *   a script, with or without a label        an agent's, framed (the label named)
 *   a window or CLI that says "test run"     an agent's, framed, the label named
 *   a session (x-walnut-caller-sid)          an agent's, framed as that task's
 *   a marked automation (caller-kind)        an agent's, framed
 *
 * SAFETY: a fake 'session-runner' displaces the real one (as side-thread-routes.test.ts does), so no
 * CLI is ever started and a queued line stays in the queue, where it is read.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-e2e-side-sender'))
vi.mock('../../src/core/sessions/session-lifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  terminateSession: async (sessionId: string) => ({ status: 'terminated' as const, sessionId }),
}))
vi.mock('../../src/model/model.js', () => ({
  sendMessage: vi.fn(async () => ({ content: [{ type: 'text', text: 'Garden' }], stopReason: 'end_turn' })),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask } from '../../src/core/task-manager.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { transcriptSentBy } from '../../src/core/sessions/transcript-sent-by.js'
import { frameStartData } from '../../src/core/sessions/send-frame.js'
import type { SessionStartEvent } from '../../src/core/event-types.js'

const ENV = { WALNUT_TEST_RUN_MARK: '1', WALNUT_AUTOMATED_CLIENT_AGENT: '1', WALNUT_LOCAL_PERSON_PROOF: 'enforce' }
const saved: Record<string, string | undefined> = {}
const PEER = '44444444-4444-4444-8444-444444444444'
const LABEL = 'garden-check'
let base = ''
let started: SessionStartEvent[] = []
let n = 0

/** The Mac app's own native call: a proof of the user's client a test can send (local-person-proof.ts). */
const HIS = { 'user-agent': 'Walnut/900 CFNetwork/3826 Darwin/25.0' }
/** Each caller, and the words its framed line must hold; null: his own, as typed. */
const CALLERS: Record<string, { headers: Record<string, string>; names: string | null }> = {
  'his own window': { headers: HIS, names: null },
  'a script with a test-run label': { headers: { 'user-agent': 'Python-urllib/3.13', 'x-walnut-test-run': LABEL }, names: LABEL },
  'his own client that says it is a test run': { headers: { ...HIS, 'x-walnut-test-run': LABEL }, names: LABEL },
  'a script with no mark at all': { headers: { 'user-agent': 'curl/8.7.1' }, names: 'Walnut' },
  'a session': { headers: { 'x-walnut-caller-sid': PEER }, names: 'Prune the hedge' },
  'an automation the CLI marked': { headers: { 'x-walnut-op-call': '1', 'x-walnut-caller-kind': 'automation', 'x-walnut-sender': 'hedge-script' }, names: 'Walnut' },
}

beforeAll(async () => {
  for (const [k, v] of Object.entries(ENV)) { saved[k] = process.env[k]; process.env[k] = v }
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server = await startServer({ port: 0, dev: true })
  base = `127.0.0.1:${(server.address() as AddressInfo).port}`
  const { task } = await addTask({ title: 'Prune the hedge', category: '', project: 'Garden' } as never)
  await createSessionRecord(PEER, task.id, 'Garden', WALNUT_HOME, { title: 'Prune the hedge' })
}, 90_000)

afterAll(async () => {
  await stopServer()
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => {
  started = []
  bus.subscribe('session-runner', (event: BusEvent) => {
    if (event.name !== EventNames.SESSION_START) return
    const data = event.data as SessionStartEvent
    started.push(data)
    if (data.preassignedSessionId) void updateSessionRecord(data.preassignedSessionId, { process_status: 'idle', outputFile: `/tmp/streams/${data.preassignedSessionId}.jsonl` }).catch(() => {})
  })
})

async function parent(): Promise<string> {
  const sid = `33333333-3333-4333-8333-${String(++n).padStart(12, '0')}`
  await createSessionRecord(sid, '', 'Garden', WALNUT_HOME, { title: 'Plant the beds', cliModel: 'opus[1m]', outputFile: '/tmp/streams/parent.jsonl' })
  return sid
}
async function post(path: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json() as Record<string, unknown> }
}
const ask = async (sid: string, question: string, headers: Record<string, string>): Promise<string> => {
  const r = await post(`/api/sessions/${sid}/side-threads`, { question }, headers)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return (r.json.thread as { threadSessionId: string }).threadSessionId
}
/** The line's sender as every reader takes it, and the words it still holds. */
function expectSender(text: string, words: string, names: string | null): void {
  expect(text).toContain(words)
  expect(transcriptSentBy({ role: 'user', text })).toBe(names === null ? 'person' : 'agent')
  if (names !== null) expect(text).toContain(names)
  // Framed once: a second envelope around the first turns its tag into words.
  expect(text).not.toContain('&lt;walnut-message')
}

describe.each(Object.entries(CALLERS))('%s', (_who, { headers, names }) => {
  it('a question that starts its own copy', async () => {
    await ask(await parent(), 'Which bed is dry?', headers)
    const start = started.at(-1)!
    // What the session (here or on its host) is started with: the emitted text through the runner's net.
    expectSender(frameStartData(start, 'side-thread-fork').message, 'Which bed is dry?', names)
    expect(!!start.attributed).toBe(names === null)
  })

  it('a question a waiting copy takes', async () => {
    const sid = await parent()
    expect((await post(`/api/sessions/${sid}/side-threads/standby`, {}, HIS)).status).toBe(200)
    const standby = await vi.waitFor(async () => {
      const id = started.at(-1)?.preassignedSessionId
      expect(id).toBeTruthy()
      const { getSessionByClaudeId } = await import('../../src/core/session-tracker.js')
      expect((await getSessionByClaudeId(id!))?.outputFile).toBeTruthy()
      return id!
    })
    expect(await ask(sid, 'Which bed is dry?', headers)).toBe(standby)
    const row = (await getQueue(standby)).at(-1)!
    expect(row.sentBy).toBe(names === null ? 'person' : 'agent')
    expectSender(row.message, 'Which bed is dry?', names)
  })

  it('a follow-up over HTTP', async () => {
    const thread = await ask(await parent(), 'Which bed is dry?', HIS)
    const r = await post(`/api/v1/sessions/${thread}/messages`, { text: 'And the second one?' }, headers)
    expect(r.status, JSON.stringify(r.json)).toBe(202)
    const row = (await getQueue(thread)).at(-1)!
    expect(row.sentBy).toBe(names === null ? 'person' : 'agent')
    // A session's own send on this route is named by the route's source, not its task.
    expectSender(row.message, 'And the second one?', names === 'Prune the hedge' ? 'Walnut' : names)
  })
})

async function call(method: string, payload: unknown, headers: Record<string, string>, testRun?: string): Promise<{ ok: boolean }> {
  const ws = new WebSocket(`ws://${base}/ws`, { headers })
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject) })
  try {
    return await new Promise((resolve) => {
      ws.on('message', (d) => { const f = JSON.parse(String(d)) as { type: string; id?: string; ok: boolean }; if (f.type === 'res' && f.id === 'follow-up') resolve(f) })
      ws.send(JSON.stringify({ type: 'req', id: 'follow-up', method, payload, ...(testRun ? { testRun } : {}) }))
    })
  } finally { ws.close() }
}

describe('a follow-up over the socket', () => {
  it.each([
    ['his own window', HIS, undefined, null],
    ['his window with a test-run label', HIS, LABEL, LABEL],
    ['a local process', { 'user-agent': 'Python/3.13 websockets' }, undefined, 'Walnut'],
    ['a local process with a label', { 'user-agent': 'Python/3.13 websockets' }, LABEL, LABEL],
  ] as const)('%s', async (_who, headers, testRun, names) => {
    const thread = await ask(await parent(), 'Which bed is dry?', HIS)
    expect((await call('session:send', { sessionId: thread, message: 'And the third one?' }, headers, testRun)).ok).toBe(true)
    const row = (await getQueue(thread)).at(-1)!
    expect(row.sentBy).toBe(names === null ? 'person' : 'agent')
    expectSender(row.message, 'And the third one?', names)
  })
})

/** Every socket call is scoped where it is dispatched (ws/handler.ts), so a method no test run was thought of for reads it too. */
describe('a queued message of his, changed over the socket', () => {
  async function queued(): Promise<{ thread: string; id: string }> {
    const thread = await ask(await parent(), 'Which bed is dry?', HIS)
    expect((await call('session:send', { sessionId: thread, message: 'Water the third one' }, HIS)).ok).toBe(true)
    const row = (await getQueue(thread)).at(-1)!
    expect(row.sentBy).toBe('person')
    return { thread, id: row.id }
  }
  const rowOf = async (q: { thread: string; id: string }) => (await getQueue(q.thread)).find((m) => m.id === q.id)

  it('a test run neither rewrites nor removes it', async () => {
    const q = await queued()
    await call('session:edit-queued', { sessionId: q.thread, messageId: q.id, text: 'Dig it up' }, HIS, LABEL)
    expect(await rowOf(q)).toMatchObject({ sentBy: 'person', message: expect.stringContaining('Water the third one') })
    await call('session:delete-queued', { sessionId: q.thread, messageId: q.id }, HIS, LABEL)
    expect(await rowOf(q)).toMatchObject({ sentBy: 'person' })
  })

  it('he does both', async () => {
    const q = await queued()
    expect((await call('session:edit-queued', { sessionId: q.thread, messageId: q.id, text: 'Water the fourth one' }, HIS)).ok).toBe(true)
    expect((await rowOf(q))?.message).toContain('Water the fourth one')
    expect((await call('session:delete-queued', { sessionId: q.thread, messageId: q.id }, HIS)).ok).toBe(true)
    expect(await rowOf(q)).toBeUndefined()
  })
})
