/**
 * Branch out from one reply of a thread whose other request asks him a decision (QA 2026-12-16),
 * through a real server and the console's send (session:send with the card's box, a Branch out box:
 * src/core/org/box-ref.ts BRANCH_OUT), the CLI played by hand:
 *
 *   #1 his question, answered (A1); #2 his question, then the decision put to him, either as the
 *   node's own thread_update (needs, an ask, two options) or as the task's own question held on the
 *   thread (its report asks). The turn's card line asks it there too but names no kind of decision,
 *   so that line is not written and the session is told so at once (reply-card-told.ts); the report's
 *   question is what waits on him.
 *
 * His words from A1's Branch out open a sub-thread under the thread starting at #1 A1, and the
 * decision still waits on him (the thread in needs, its options kept, #2 in needs, no reply of it
 * acted on), after the node's turn on his words too. The class guard is
 * tests/core/org/decision-stays-doors-guard.test.ts. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-branch-out-open-decision'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { getQueue, markNextProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { BRANCH_OUT } from '../../src/core/org/box-ref.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { opensHisChat } from '../helpers/reply-card-flow.js'
import { decisionNoteTaken } from '../helpers/session-told.js'

let SID = ''
let sids = 0
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
let base = ''
let port = 0
let taskId = ''
let leadId = ''
let ws: WebSocket

async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<{ status: number; json: T }> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T }
}
function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const s = new WebSocket(`ws://localhost:${port}/ws`, { headers: { 'user-agent': SAFARI_UA } })
    s.once('open', () => resolve(s))
    s.once('error', reject)
    setTimeout(() => reject(new Error('ws connect timeout')), 5000)
  })
}
function rpc(method: string, payload: unknown): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve, reject) => {
    const id = `t-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => reject(new Error(`rpc ${method} timed out`)), 20_000)
    const onMessage = (raw: Buffer | string) => {
      const frame = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
      if (frame.type !== 'res' || frame.id !== id) return
      clearTimeout(timer)
      ws.off('message', onMessage)
      resolve({ ok: !!frame.ok, error: frame.error })
    }
    ws.on('message', onMessage)
    ws.send(JSON.stringify({ type: 'req', id, method, payload }))
  })
}
async function send(message: string, extra: Record<string, unknown> = {}): Promise<string> {
  const r = await rpc('session:send', { sessionId: SID, message, ...extra })
  expect(r.ok, r.error).toBe(true)
  let rows: Awaited<ReturnType<typeof markNextProcessing>> = []
  await vi.waitFor(async () => { rows = await markNextProcessing(SID); expect(rows).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
  await removeProcessed(SID, rows.map((x) => x.id))
  expect(await getQueue(SID)).toEqual([])
  return rows[0]!.message
}
let seq = 0
async function turn(asRead: string, reply: string): Promise<void> {
  const rows = [{ type: 'user', text: asRead }, { type: 'assistant', text: reply }] as const
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${SID.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      message: r.type === 'user' ? { role: 'user', content: [{ type: 'text', text: r.text }] } : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, taskId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}
async function all(): Promise<OrgThread[]> {
  const r = await api<{ threads: OrgThread[] }>('GET', `/api/v1/tasks/${taskId}/threads`)
  expect(r.status).toBe(200)
  return r.json.threads
}
const filedUnder = (asRead: string): string => /th-[0-9a-f]{6,32}/.exec(parseHinted(asRead).hints.find((h) => h.kind === 'threads')?.text ?? '')![0]
/** The session opens a thread for his chat message (thread_create from chat): it takes the thread Walnut held the message on. */
async function opensChat(title: string, words: string): Promise<string> {
  const held = (await all()).find((t) => !t.closed && t.messages.some((m) => m.text === words))
  expect(held, 'his chat is held on a thread of its own while the turn runs').toBeDefined()
  const id = await opensHisChat(title, {}, { base, taskId, sid: SID })
  expect(id, 'the open takes the thread his chat was held on').toBe(held!.id)
  return id
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
  const put = await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_layers: true, threads_layers_auto: false, threads_reply_is_card: true, threads_one_card: true, threads_ack_stays: true, threads_box_input: false, threads_modes: true, top_thread: false, threads_reply_tag: true, threads_one_matter: true } })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsRequestsNow() && threadsLayersNow()).toBe(true) }, { timeout: 5000 })
  leadId = (await ensureProjectLead('Garden')).id
  ws = await connect()
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  ws?.close()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/**
 * The decision as the server keeps it: the thread's state and options, and where it waits: #2's status
 * with no decision reply acted on (the node's own decision is a reply of #2), or the task's question
 * held on the thread (it is no reply of #2; a decision held on the thread reads Needs you all the same).
 */
async function decisionOf(id: string): Promise<{ state: string; options: number; status: string; acted: boolean; held: string | null }> {
  const t = (await all()).find((x) => x.id === id)! as OrgThread & { heldAsk?: { ask: string } }
  const r = requestsOf(t as never).find((x) => x.no === 2)!
  return { state: t.state, options: t.options?.length ?? 0, status: r.status, acted: r.replies.some((x) => x.kind === 'ask' && !!x.acted), held: t.heldAsk?.ask ?? null }
}

describe.each([['the node\'s own thread_update', 'thread'], ['the task\'s own question on the card', 'report']] as const)('a decision asked by %s', (_, how) => {
  const WAITS = how === 'thread' ? { state: 'needs', options: 2, status: 'needs', acted: false, held: null } : { state: 'needs', options: 2, status: 'needs', acted: false, held: 'Straw or bark?' }
  it('his words from A1\'s Branch out open a sub-thread from #1 A1, and the decision still waits on him', async () => {
    SID = `77777777-6666-4777-8888-${String(++sids).padStart(12, 'd')}`
    taskId = (await addTask({ title: `Plan the tomato bed ${how}`, project: 'Garden', parent_task_id: leadId })).task.id
    await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
    await updateSessionRecord(SID, { process_status: 'stopped' })
    const q1 = await send('How much sun do tomatoes need?')
    const id = await opensChat('Tomato sun', 'How much sun do tomatoes need?')
    await turn(q1, `Six hours at least.\n\n<walnut-card thread="${id}" state="answered" latest="Six hours of sun."/>`)
    await vi.waitFor(async () => { expect((await all()).find((t) => t.id === id)!.messages[0]?.answer?.text).toContain('Six hours') }, { timeout: 20_000, interval: 300 })
    const q2 = await send('What should I mulch them with?', { threadId: id })
    if (how === 'report') {
      expect((await api('PATCH', `/api/tasks/${taskId}`, { phase: 'NEED_ACTION' })).status).toBe(200)
      const report = await api('PUT', `/api/v1/tasks/${taskId}/report`, { state: 'needs', ask: 'Straw or bark?', ask_kind: 'single', ask_options: [{ id: 'straw', label: 'Straw', recommended: true }, { id: 'bark', label: 'Bark' }] })
      expect(report.status, JSON.stringify(report.json)).toBe(200)
      await turn(q2, `Either works.\n\n<walnut-card thread="${id}" state="needs" ask="Straw or bark?" options="Straw; Bark" latest="Straw or bark?"/>`)
      // The note is the session's next line: taken before he writes again.
      const told = await decisionNoteTaken(SID)
      expect(told).toContain(`the decision on ${id} was not put to him.`)
      expect(told).toContain('user_kind')
    } else {
      await turn(q2, `Either works.\n\n<walnut-card thread="${id}" state="answered" latest="Straw or bark."/>`)
      await vi.waitFor(async () => { expect((await all()).find((t) => t.id === id)!.messages[1]?.answer?.text).toContain('Either') }, { timeout: 20_000, interval: 300 })
      const set = await api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { state: 'needs', ask: 'Straw or bark?', options: [{ id: 'straw', label: 'Straw' }, { id: 'bark', label: 'Bark' }] })
      expect(set.status, JSON.stringify(set.json)).toBe(200)
    }
    await vi.waitFor(async () => { expect(await decisionOf(id)).toEqual(WAITS) }, { timeout: 20_000, interval: 300 })
    const m1 = (await all()).find((t) => t.id === id)!.messages[0]!.id
    const words = 'Do cherry tomatoes need less sun?'
    const asRead = await send(words, { threadId: id, threadRe: m1, threadReplies: `${BRANCH_OUT},A1` })
    const sub = filedUnder(asRead)
    expect(sub, 'the node is told the sub-thread').not.toBe(id)
    const made = (await all()).find((t) => t.id === sub)!
    expect(made.messages.map((m) => m.text)).toEqual([words])
    expect(made.branchOf).toMatchObject({ id, via: 'split', from: { req: 1, name: 'A1' } })
    expect(await decisionOf(id), 'his Branch out answers no decision').toEqual(WAITS)
    // The node's turn on his words, in the sub-thread: the decision still waits.
    await turn(asRead, `A little less.\n\n<walnut-card thread="${sub}" state="answered" latest="A little less sun."/>`)
    await vi.waitFor(async () => { expect((await all()).find((t) => t.id === sub)!.state).toBe('answered') }, { timeout: 20_000, interval: 300 })
    expect(await decisionOf(id)).toEqual(WAITS)
  }, 120_000)
})
