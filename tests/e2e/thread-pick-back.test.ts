/**
 * Undo of his pick on a decision through the route his page calls (POST /tasks/:id/threads/:thread/undo, kind `pick`;
 * src/core/org/thread-pick-back.ts), with the queue his pick waits in:
 *   - not read yet: the pick leaves the queue and the agent hears nothing; the question waits on him with its options, and what he
 *     wrote with the pick comes back in the answer, for his field;
 *   - read: the agent is told once, in one sentence, which choice, of which question, and that it waits on him again;
 *   - the agent wrote since: refused, his pick stands;
 *   - a Board choice and a letter have their own ways back: refused here.
 * What's real: server, stores, queue, routes. Mocked: constants, the runner. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import WebSocket from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-pick-back-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file takes the queued rows itself, so the server's runner takes none (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (original) => ({
  ...await original<typeof import('../../src/core/session-message-queue.js')>(),
  markProcessing: async () => [],
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { setBoardHtml } from '../../src/core/boards/board-store.js'
import { patchThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getQueue, markNextProcessing, removeProcessed } from '../../src/core/session-message-queue.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SWITCHES = {
  ask_threads: true, task_threads: true, threads_pop_up: true, threads_one_card: true, threads_card_boxes: true,
  threads_answer_before_ask: true, threads_request_response: true, threads_ack_every_card: true, brief_off: true,
}
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
const SOON = { timeout: 15_000, interval: 100 }
const LABELS = ['Oak', 'Pine', 'Larch'], ASK = 'Which wood for the bench?'
const ago = (min: number): string => new Date(Date.now() - min * 60_000).toISOString()
interface Node { id: string; sid: string; thread: string; ask: string }
interface Undone { status: number; json: { undone?: boolean; sent?: Array<{ pick: string; text: string; images?: string[] }>; thread?: OrgThread } }

let port = 0, n = 0
async function call(method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> }
}
async function node(parent?: string): Promise<Node> {
  n += 1
  const made = await call('POST', '/api/tasks', { title: `Garden ${n}`, source: 'local', ...(parent ? { parent_task_id: parent } : {}) })
  const { id } = made.json.task as { id: string }, sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-eeeeeeeeeeee`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  const suffix = String(n).padStart(4, '0'), thread = `th-00000e2d${suffix}`, ask = `ask-bench${suffix}`, asks = { ask: ASK, askId: ask }
  await writeThreadsFor(id, (cur) => ({ out: null, file: { ...cur, threads: [{
    id: thread, title: 'The bench by the pond', titled: true, state: 'needs', createdAt: ago(60), updatedAt: ago(30), by: 'agent', ...asks, needsAt: ago(30),
    reply: 'Oak lasts the longest.', replyAt: ago(30), options: LABELS.map((label, i) => ({ id: `o${i + 1}`, label })),
    messages: [{ id: `tm-00000e2d${suffix}`, at: ago(60), text: 'build a bench by the pond', via: 'chat', req: 1, round: 'A',
      replies: [{ name: 'A1', id: `rp-00000e2d${suffix}`, at: ago(30), filedAt: ago(30), kind: 'ask', from: 'ask', text: 'Oak lasts the longest.', options: LABELS, by: `task:${id}`, ...asks }] }],
  } as unknown as OrgThread] } }))
  return { id, sid, thread, ask }
}
/** His press of an option in the task's own chat, as the page sends it. */
async function pick(w: Node, option: string, words = ''): Promise<void> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 'r-1', method: 'session:send', payload: { sessionId: w.sid, message: words ? `${option}\n\n${words}` : option, threadId: w.thread, threadAsk: w.ask, threadPick: option } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }; if (f.type === 'res' && f.id === 'r-1') { clearTimeout(timer); if (f.ok) resolve(); else reject(new Error(f.error)) } })
    })
  } finally { ws.close() }
  await vi.waitFor(async () => expect((await stored(w)).messages.some((m) => m.text.startsWith(option))).toBe(true), SOON)
}
const stored = async (w: Node): Promise<OrgThread> => (await readThreads(w.id)).threads.find((t) => t.id === w.thread)!
const undo = (w: Node, through = w.id): Promise<Undone> => call('POST', `/api/v1/tasks/${through}/threads/${w.thread}/undo`, { kind: 'pick', ask_id: w.ask, ...(through === w.id ? {} : { owner: w.id }) }) as Promise<Undone>
const rows = async (w: Node): Promise<string[]> => (await getQueue(w.sid)).map((r) => JSON.stringify(r))
/** The task's session reads all that waits for it. */
const reads = async (w: Node): Promise<void> => { while ((await getQueue(w.sid)).length) { await markNextProcessing(w.sid); await removeProcessed(w.sid) } }
const waits = (t: OrgThread): void => { expect([t.state, t.askId, t.options?.map((o) => o.label)]).toEqual(['needs', t.askId, LABELS]); expect(JSON.stringify(t.messages[0])).not.toMatch(/"acted"/) }

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  port = ((await startServer({ port: 0, dev: true })).address() as AddressInfo).port
  expect((await call('PUT', '/api/config', { experimental: SWITCHES })).status).toBe(200)
  await vi.waitFor(() => expect(eachMessageRead()).toBe(true), { timeout: 10_000 })
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('his Undo of a pick', () => {
  it('not read yet: it leaves the queue, the agent hears nothing, and his words come back', async () => {
    const w = await node()
    await pick(w, 'Oak', 'But only the seat.')
    await vi.waitFor(async () => expect(await rows(w)).toHaveLength(1), SOON)
    const r = await undo(w)
    expect([r.status, r.json.undone, r.json.sent]).toEqual([200, true, [{ pick: 'Oak', text: 'Oak\n\nBut only the seat.' }]])
    waits(await stored(w))
    expect(await rows(w)).toEqual([])
  })

  it('read: the agent is told once, in one sentence', async () => {
    const w = await node()
    await pick(w, 'Oak')
    await vi.waitFor(async () => expect(await rows(w)).toHaveLength(1), SOON)
    await reads(w)
    expect((await undo(w)).json.undone).toBe(true)
    waits(await stored(w))
    const told = await rows(w)
    expect(told).toHaveLength(1)
    expect(told[0]!.replaceAll('\\"', '"')).toContain(`He took back his choice "Oak" of the question "${ASK}" on your card ${w.thread} "The bench by the pond", and that question waits on him again.`)
    // A second Undo finds nothing, and says nothing more.
    expect((await undo(w)).json.undone).toBe(false)
    expect(await rows(w)).toHaveLength(1)
  })

  it('the agent wrote since: refused, his pick stands and nothing is said', async () => {
    const w = await node()
    await pick(w, 'Oak')
    await vi.waitFor(async () => expect(await rows(w)).toHaveLength(1), SOON)
    await reads(w)
    await patchThread(w.id, w.thread, { state: 'working', reply: 'The oak is ordered.' }, `task:${w.id}`)
    const r = await undo(w)
    expect([r.status, r.json.undone, r.json.sent]).toEqual([200, false, []])
    expect(JSON.stringify((await stored(w)).messages[0])).toMatch(/"label":"Oak"/)
    expect(await rows(w)).toEqual([])
  })

  it('made on a card of a lead above, and taken back there', async () => {
    const lead = await node(), w = await node(lead.id)
    const sent = await call('POST', `/api/v1/tasks/${lead.id}/threads`, { text: 'Pine', thread: w.thread, ask_id: w.ask, threadPick: 'Pine', owner: w.id })
    expect(sent.status, JSON.stringify(sent.json).slice(0, 300)).toBeLessThan(300)
    await vi.waitFor(async () => expect(await rows(w)).toHaveLength(1), SOON)
    expect((await undo(w, lead.id)).json.undone).toBe(true)
    waits(await stored(w))
    expect(await rows(w)).toEqual([])
  })

  it('made there and read by the task: the message says it was read', async () => {
    const lead = await node(), w = await node(lead.id)
    await call('POST', `/api/v1/tasks/${lead.id}/threads`, { text: 'Pine', thread: w.thread, ask_id: w.ask, threadPick: 'Pine', owner: w.id })
    await vi.waitFor(async () => expect(await rows(w)).toHaveLength(1), SOON)
    await reads(w)
    expect((await undo(w, lead.id)).json.undone).toBe(true)
    waits(await stored(w))
    expect((await stored(w)).messages.at(-1)!.delivery).toMatchObject({ state: 'dropped', withdrawn: true, wasRead: true })
    expect(await rows(w)).toHaveLength(1)
  })

  it('a Board choice has its own way back: refused, and its answer stands', async () => {
    const w = await node()
    await setBoardHtml(w.id, '<html><body><walnut-choice id="edge" title="What edges the beds?" options="stone:Stone,wood:Wood"></walnut-choice></body></html>', { by: `task:${w.id}` } as never)
    const card = await vi.waitFor(async () => { const t = (await readThreads(w.id)).threads.find((x) => x.choice?.id === 'edge'); expect(t?.state).toBe('needs'); return t! }, SOON)
    expect((await call('PUT', `/api/v1/tasks/${w.id}/board/choices/edge`, { option: 'stone' })).status).toBe(200)
    const asked = async () => (await readThreads(w.id)).threads.find((x) => x.id === card.id)!
    await vi.waitFor(async () => expect(JSON.stringify(await asked())).toMatch(/Stone/), SOON)
    for (const ask of new Set([card.askId, `choice-edge`].filter((x): x is string => !!x))) expect((await undo({ ...w, thread: card.id, ask })).json.undone).toBe(false)
    expect(JSON.stringify((await call('GET', `/api/v1/tasks/${w.id}/board`)).json)).toMatch(/"label":"Stone"/)
  })

  it('a press that names no decision is a bad request', async () => {
    const w = await node()
    expect((await call('POST', `/api/v1/tasks/${w.id}/threads/${w.thread}/undo`, { kind: 'pick' })).status).toBe(400)
  })
})
