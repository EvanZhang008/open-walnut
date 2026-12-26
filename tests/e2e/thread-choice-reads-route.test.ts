/**
 * His option click on a decision, through the real route, reads the decision's own box only
 * (experiment threads_choice_reads_box; src/core/org/choice-reads.ts).
 *
 *   Garden VP - "Plan the beds" (lead, Threads on) - "Stake the tomatoes" (task below, Threads on)
 *
 * The task below holds a card waiting on his decision with three boxes he has not read: its opening
 * post, the answer to his question, and an update. He clicks an option on the lead's Threads (POST
 * /api/v1/tasks/:lead/threads with the card's thread and ask id, core/org/thread-reply.ts): the thread
 * in the route's answer is answered (no longer needs) and still has those three boxes unread, and so
 * does the stored thread. An older client's list of what its card drew at his press (`card_seen` here,
 * `threadSeen` on a session's send) is ignored: one act of his touches one message
 * (core/org/choice-reads-seen.ts). With the switch off the same click reads them all, as before.
 *
 * What's real: server, task store, threads store, the route, the switches. Mocked: constants. No
 * CLI runs (the runner takes no row; his reply waits pending for the owner's session). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-choice-reads-route'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { choiceReadsNow } from '../../src/core/org/choice-reads-switch.js'
import { cardBoxesNow } from '../../src/core/org/holding-ack-switch.js'
import { patchThread } from '../../src/core/org/threads-store.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

let server: Server
let port: number
let lead = ''
const below: string[] = []
const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

/** A card waiting on his decision (asked after its update), its three boxes unread. */
const card = (k: string) => ({
  id: `th-0000c4e${k}0001`, title: 'Tomato stakes', titled: true, createdAt: at(0), updatedAt: at(6), state: 'needs', askId: `ask-stake${k}`,
  ask: 'Bamboo canes or steel spirals for the tomatoes?', needsAt: at(6),
  options: [{ id: 'o-cane', label: 'Bamboo canes', recommended: true }, { id: 'o-spiral', label: 'Steel spirals' }],
  opener: { text: 'The tomatoes are a foot tall and leaning.', at: at(0), from: 'node' },
  reply: 'Canes are cheaper; spirals last longer.', replyAt: at(5),
  messages: [{ id: `tm-c4e${k}01`, at: at(1), text: 'How tall do they get?', via: 'chat', readsNothing: true, answer: { text: 'About six feet by August.', at: at(3), part: true } }],
})
const unread = (t: OrgThread) => (cardView(t, new Set(), { reply: true }).entries ?? []).map((e) => e.ackId ?? e.kind)

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}
/** Every entry the task's card draws now, as an older client named them at his press. */
const drawnOn = async (task: string) => (cardView((await readThreads(task)).threads[0]!, new Set(), { reply: true }).entries ?? []).map((e) => ({ id: e.ackId ?? e.kind, at: e.at ?? '' }))
async function sendOverRest(sid: string, text: string, extra: object): Promise<void> {
  const r = await api('POST', `/api/v1/sessions/${sid}/messages`, { text, ...extra })
  expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
}
async function sendOverSocket(sid: string, message: string, extra: object): Promise<void> {
  // A browser's own socket: the person's send.
  const ws = new WebSocket(`ws://localhost:${port}/ws`, { headers: { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' } })
  try {
    const answer = await new Promise<{ ok?: boolean; error?: string }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('session:send timed out')), 20_000)
      ws.once('error', reject)
      ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: 't-1', method: 'session:send', payload: { sessionId: sid, message, ...extra } })))
      ws.on('message', (raw) => { const f = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }; if (f.type === 'res' && f.id === 't-1') { clearTimeout(timer); resolve(f) } })
    })
    expect(answer.ok, answer.error).toBe(true)
  } finally { ws.close() }
}
const flags = (choice: boolean) => api('PUT', '/api/config', { experimental: { threads_pop_up: true, threads_one_card: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_working_by_task: true, threads_choice_reads_box: choice } })
/** The card with his question read already and its decision drawn from the update: after his choice only the opening post is left. */
const openerOnly = (k: string) => {
  const c = card(k)
  return { ...c, needsAt: at(4), messages: c.messages.map((m) => ({ ...m, readAt: at(4) })) }
}
type Listed = { id: string; state: string; shown?: boolean; counted?: boolean; group?: string; why?: string }
const listOf = async (task: string) => (await api<{ threads: Listed[]; shown_count: number }>('GET', `/api/v1/tasks/${task}/threads`)).json

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_REPLY_GATHER_MS = '0'
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  expect((await flags(true)).status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow() && replyIsCardNow() && choiceReadsNow() && cardBoxesNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  const vp = await ensureProjectLead('Garden')
  lead = (await addTask({ title: 'Plan the beds', project: 'Garden', parent_task_id: vp.id })).task.id
  await updateTaskRaw(lead, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  for (const k of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const id = (await addTask({ title: `Stake the tomatoes ${k}`, project: 'Garden', parent_task_id: lead })).task.id
    await updateTaskRaw(id, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${id}.json`), JSON.stringify({ version: 1, taskId: id, threads: [k === 'c' ? openerOnly(k) : card(k)] }))
    below.push(id)
  }
}, 120_000)

afterAll(async () => {
  if (server) await stopServer()
  vi.restoreAllMocks()
})

describe('his option click through the route', () => {
  it('switch on: the decision is answered and the three boxes stay unread, in the answer and in the store', async () => {
    const c = card('a')
    expect(unread((await readThreads(below[0]!)).threads[0]!)).toEqual(['opener', c.messages[0]!.id, 'description'])
    const r = await api<{ thread: OrgThread; message: { chose?: boolean } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Bamboo canes', thread: c.id, ask_id: c.askId })
    expect(r.status).toBe(200)
    expect(r.json.message.chose).toBe(true)
    expect(r.json.thread.state).not.toBe('needs')
    expect(unread(r.json.thread)).toEqual(['opener', c.messages[0]!.id, 'description'])
    expect(unread((await readThreads(below[0]!)).threads[0]!)).toEqual(['opener', c.messages[0]!.id, 'description'])
  })

  it('switch on: a card whose only box left is the opening post is listed, counted and in the results group until he acknowledges it', async () => {
    const c = openerOnly('c')
    const r = await api<{ thread: OrgThread }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Steel spirals', thread: c.id, ask_id: c.askId })
    expect(r.status).toBe(200)
    expect(unread(r.json.thread)).toEqual(['opener'])
    const after = await listOf(below[2]!)
    expect(after.threads.find((t) => t.id === c.id)).toMatchObject({ state: 'working', shown: true, counted: true, group: 'read' })
    expect(after.shown_count).toBe(1)
    await patchThread(below[2]!, c.id, { ack_answers: [{ id: 'opener', at: at(0) }] }, 'human')
    const read = await listOf(below[2]!)
    expect(read.threads.find((t) => t.id === c.id)).toMatchObject({ shown: false, counted: false, group: 'working' })
    expect(read.shown_count).toBe(0)
  })

  it('switch on, an older client that names all its card drew at his press (card_seen): the list is ignored, the three boxes stay unread', async () => {
    const c = card('d')
    const r = await api<{ thread: OrgThread; message: { chose?: boolean } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Bamboo canes', thread: c.id, ask_id: c.askId, card_seen: await drawnOn(below[3]!) })
    expect(r.status).toBe(200)
    expect(r.json.message.chose).toBe(true)
    expect(unread(r.json.thread)).toEqual(['opener', c.messages[0]!.id, 'description'])
    expect(unread((await readThreads(below[3]!)).threads[0]!)).toEqual(['opener', c.messages[0]!.id, 'description'])
  })

  // The same list on the two sends into the task's own session, as one string (`threadSeen`).
  it.each([
    ['the console\'s session:send', 'e', 4, 'Bamboo canes', sendOverSocket],
    ['POST /api/v1/sessions/:id/messages', 'f', 5, 'Canes, and tie them loosely', sendOverRest],
  ] as const)('switch on, %s with threadSeen: the decision is answered, the three boxes stay unread', async (_what, k, i, words, go) => {
    const c = card(k)
    const node = below[i]!
    const sid = `77777777-6666-4777-8888-0000000000${k}${k}`
    await createSessionRecord(sid, node, 'Garden', WALNUT_HOME)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    const threadSeen = (await drawnOn(node)).map((s) => `${s.id}@${s.at}`).join(',')
    expect(threadSeen).toContain(`${c.messages[0]!.id}@`)
    await go(sid, words, { threadId: c.id, threadSeen })
    const stored = async () => (await readThreads(node)).threads[0]!
    await vi.waitFor(async () => expect((await stored()).messages.at(-1)).toMatchObject({ text: words, chose: true }), { timeout: 15_000, interval: 200 })
    expect((await stored()).state).toBe('working')
    expect(unread(await stored())).toEqual(['opener', c.messages[0]!.id, 'description'])
  })

  it('switch off: the same click reads every box before it, as before', async () => {
    expect((await flags(false)).status).toBe(200)
    const c = card('b')
    const r = await api<{ thread: OrgThread; message: { chose?: boolean } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Bamboo canes', thread: c.id, ask_id: c.askId })
    expect(r.status).toBe(200)
    expect(r.json.message.chose).toBeUndefined()
    expect(unread(r.json.thread)).toEqual([])
  })
})
