/**
 * A card that holds its task's ask, with two follow-ups of his typed in its decision field, through a
 * real server with only the CLI faked (2026-12-07: such a card drew his first follow-up's answer flat
 * under the decision, where it never left, and its boxes had no Follow up field):
 *
 *   1. two follow-ups on a task's thread, each answered by the session's reply card, the first read
 *      by his Acknowledge, the second unread; then the task asks him (its report): the thread holds
 *      the ask, its summary the first answer;
 *   2. the list read and the one-thread read draw it as the web does: the ask above, the read answer
 *      behind Earlier, the unread one a box with its own Follow up field, the summary never flat;
 *   3. a Follow up from that box (session:send with its box): filed under the box, it reads that box
 *      alone; the thread still holds the ask with its options, and its new question is a waiting box
 *      at the bottom; while the session's turn answers that question (the status shows no ask then)
 *      the card keeps the decision, after the turn too, until his choice answers it;
 *   4. a task's ask with a detail, then the session's reply whose card line hands the thread to him:
 *      the card's description is that reply, whole, and the ask's detail is not drawn beside it;
 *   5. a thread's own decision (the node's thread_update: needs, an ask, three options) after read
 *      exchanges, then his follow-up typed in its description box and its answer: the decision box
 *      first, his follow-up a box with its own field, the thread still waiting on his decision.
 * No CLI runs: the test takes his message out of the queue as a CLI does, writes the chat as a CLI
 * writes its transcript, and gives the turn's end to the bus as the session's runner does. Invented
 * gardening data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-decision-box-follow-up'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself (it takes the queued rows), so the server's runner takes
// no row here (tests/core/hand-played-cli-guard.test.ts).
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
import { getQueue, markNextProcessing, removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { filedUnderNow } from '../helpers/reply-card-flow.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { cardView, exchangesOf } from '../../src/core/org/thread-view.js'
import { heldReplyHost } from '../../src/core/org/thread-reply-view.js'
import { heldDecisionOf } from '../../web/src/components/org/thread-decision-words.js'
import { boxesOfCard, replyBoxOf, storedOfHeld, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model.js'
import { filesUnderOf, sendTargetOf } from '../../web/src/components/org/card-field-target.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { withAfterPick } from '../helpers/choice-card.js'
// Where the card's one field files a send no keystroke locked (thread-card-field.tsx calls sendTargetOf at his send).
const routed = (b: Pick<CardBoxes<any>, 'decision' | 'open'>): string => filesUnderOf(sendTargetOf(null, b.decision ? { id: 'own', question: 'Which mulch?' } : null, b))

const SID = '77777777-6666-4777-8888-cccccccccccc'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
let base = ''
let port = 0
let taskId = ''
let ws: WebSocket

const ASK = 'Spread the compost now or wait for spring?'
const TOMATO = 'Spread it on the tomato beds first, two inches deep, then water it in well so it settles before the next frost comes.'
const BEANS = 'The bean rows can take what is left, but only after the last frost, or the young roots burn in the fresh heat of it.'
const frame = (words: string) => `Answer to "${ASK}": ${words}`

/** `sid`: the session that writes; without one the words are his own, never his to read. */
async function api<T = unknown>(method: string, url: string, body?: unknown, sid?: string): Promise<{ status: number; json: T }> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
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
/** His send from the console (session:send), then the line leaves the queue as when a CLI takes it: what the CLI read. */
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
/** The chat as a CLI writes it, and the turn's end as the runner gives it to the bus. */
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

type Listed = OrgThread & { heldAsk?: { id: string; ask: string; reply?: string; was: string }; reportAsk?: { ask?: string } }
async function listed(id: string): Promise<Listed> {
  const r = await api<{ threads: Listed[] }>('GET', `/api/v1/tasks/${taskId}/threads`)
  expect(r.status).toBe(200)
  return r.json.threads.find((t) => t.id === id)!
}
async function readOne(id: string): Promise<Listed> {
  const r = await api<{ thread: Listed }>('GET', `/api/v1/tasks/${taskId}/threads/${id}`)
  expect(r.status).toBe(200)
  return r.json.thread
}
/** The thread his message went to: the one its hint names, else the open thread holding his words (his chat held while the turn runs names none). */
const filedUnder = (asRead: string): Promise<string> => filedUnderNow({ message: asRead } as QueuedMessage, taskId)
/** The boxes the web draws for the row (OrgThreads.tsx: a held card draws the thread as stored). */
function drawnBoxes(t: Listed) {
  const stored = storedOfHeld(t as never) as Listed
  return boxesOfCard(stored as never, cardView(stored as never, new Set(), { reply: true }), new Set(), false, Date.now())
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
  const put = await api('PUT', '/api/config', { experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true } })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow() && oneCardNow()).toBe(true) }, { timeout: 5000 })
  const lead = await ensureProjectLead('Garden')
  taskId = (await addTask({ title: 'Plan the compost', project: 'Garden', parent_task_id: lead.id })).task.id
  await updateTaskRaw(taskId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  ws = await connect()
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  ws?.close()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a card holding its task\'s ask with two follow-ups of his', () => {
  let id = ''
  let q1 = ''
  let q2 = ''
  let boxAsked = ''

  it('the task asks after both were answered: the thread holds the ask, its summary the first answer', async () => {
    const asked1 = await send(frame('Which beds first?'))
    id = await filedUnder(asked1)
    await turn(asked1, `${TOMATO}\n\n<walnut-card thread="${id}" state="answered" latest="Tomato beds first."/>`)
    await vi.waitFor(async () => { expect((await listed(id)).messages[0]?.answer?.text).toBe(TOMATO) }, { timeout: 20_000, interval: 300 })
    q1 = (await listed(id)).messages[0]!.id
    const asked2 = await send(frame('And the beans?'), { threadId: id })
    await turn(asked2, `${BEANS}\n\n<walnut-card thread="${id}" state="answered" latest="Beans after the frost."/>`)
    await vi.waitFor(async () => { expect((await listed(id)).messages[1]?.answer?.text).toBe(BEANS) }, { timeout: 20_000, interval: 300 })
    q2 = (await listed(id)).messages[1]!.id
    // He read the first answer (its Acknowledge); the second is unread.
    const first = (await listed(id)).messages[0]!
    expect((await api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { ack_answers: [{ id: q1, at: first.answer!.at }] })).status).toBe(200)
    // The summary is the first answer, as on his card; then the task asks him.
    expect((await api('PATCH', `/api/v1/tasks/${taskId}/threads/${id}`, { reply: TOMATO })).status).toBe(200)
    expect((await api('PATCH', `/api/tasks/${taskId}`, { phase: 'NEED_ACTION' })).status).toBe(200)
    const report = await api('PUT', `/api/v1/tasks/${taskId}/report`, {
      state: 'needs', ask: ASK, ask_kind: 'single',
      ask_options: [{ id: 'now', label: 'Spread it now', recommended: true }, { id: 'spring', label: 'Wait for spring' }],
    })
    expect(report.status, JSON.stringify(report.json)).toBe(200)
    await vi.waitFor(async () => { expect((await listed(id)).heldAsk?.ask).toBe(ASK) }, { timeout: 20_000, interval: 300 })
  }, 120_000)

  it('the list read and the one-thread read draw it all as boxes: the read answer behind Earlier, the unread one with its field, the summary never flat', async () => {
    for (const t of [await listed(id), await readOne(id)]) {
      expect(t.state).toBe('needs')
      expect(t.heldAsk).toMatchObject({ ask: ASK, reply: TOMATO })
      // The summary is the first follow-up's answer: drawn in its box alone (behind Earlier), never under the ask.
      expect(heldReplyHost(t as never, exchangesOf(t as never))?.messages.map((m) => m.id)).toEqual([q1])
      const b = drawnBoxes(t)
      expect(b.decision).toBeNull()
      expect(b.open.map((x) => [x.kind, x.ackId])).toEqual([['answer', q2]])
      expect(b.earlier.map((x) => x.key)).toEqual([q1])
      expect(replyBoxOf(b)?.ackId).toBe(q2)
    }
  }, 30_000)

  it('a Follow up from the unread box reads it alone; the ask, its options and its state stay, the question a waiting box at the bottom', async () => {
    const before = await listed(id)
    const reAt = before.messages[1]!.answer!.at
    boxAsked = await send('How deep for the beans?', { threadId: id, threadRe: q2, threadReAt: reAt })
    const t = await listed(id)
    const mine = t.messages[t.messages.length - 1]!
    expect(mine).toMatchObject({ text: 'How deep for the beans?', via: 'follow-up', re: q2 })
    expect(t.messages[1]!.readAt).toBeTruthy()
    // The decision is still his: the card holds the ask with its options, in needs.
    expect(t.state).toBe('needs')
    expect(t.heldAsk?.ask).toBe(ASK)
    expect((t.options ?? []).map((o) => o.label)).toEqual(['Spread it now', 'Wait for spring'])
    const b = drawnBoxes(t)
    expect(b.open.map((x) => x.kind).pop()).toBe('waiting')
    expect(b.open[b.open.length - 1]!.messages.map((m) => m.id)).toEqual([mine.id])
  }, 60_000)

  it('while the session answers his box question the card keeps the decision; his choice lets it go (review C2)', async () => {
    // The session takes his box question: its turn runs, and the task's status shows no ask meanwhile.
    await updateSessionRecord(SID, { process_status: 'running' })
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: SID, process_status: 'running' }, ['*'], { source: 'session-tracker' })
    const status = async () => ((await api<{ task: { user_status?: { state?: string; actions?: unknown[] } } }>('GET', `/api/tasks/${taskId}`)).json.task.user_status)
    await vi.waitFor(async () => { expect((await status())?.state).toBe('working') }, { timeout: 20_000, interval: 300 })
    for (const t of [await listed(id), await readOne(id)]) {
      expect(t.state, JSON.stringify(await status())).toBe('needs')
      expect(t.heldAsk?.ask).toBe(ASK)
      expect((t.options ?? []).map((o) => o.label)).toEqual(['Spread it now', 'Wait for spring'])
    }
    // The turn ends with the answer to his box question; the report still asks the same decision.
    await updateSessionRecord(SID, { process_status: 'stopped' })
    await turn(boxAsked, `About three inches for the beans.\n\n<walnut-card thread="${id}" state="answered" latest="Three inches for the beans."/>`)
    await vi.waitFor(async () => { expect((await listed(id)).messages.at(-1)?.answer?.text).toContain('three inches') }, { timeout: 20_000, interval: 300 })
    expect((await listed(id)).heldAsk?.ask).toBe(ASK)
    // His choice is his answer: the card lets the decision go.
    await send('Spread it now', { threadId: id })
    await vi.waitFor(async () => { expect((await listed(id)).heldAsk).toBeUndefined() }, { timeout: 20_000, interval: 300 })
  }, 90_000)

  it('a reply whose card line hands it to him is the description; the ask\'s detail is not drawn beside it', async () => {
    const SHED = 'Should the shed roof get new felt or tin?'
    const MORE = 'Felt - tin - shingles; felt is cheapest - tin lasts longest - shingles need a frame.'
    const REPLY = withAfterPick('**The shed roof leaks at the ridge.** Why it matters: the tools rust by spring.\n\n- Felt: one day, cheapest\n- Tin: two days, lasts twenty years\n\nMy pick is tin; the quotes are in notes/shed.md.')
    const asked = await send('The shed roof leaks again.')
    const shed = await filedUnder(asked)
    const report = await api('PUT', `/api/v1/tasks/${taskId}/report`, { state: 'needs', ask: SHED, ask_more: MORE, ask_kind: 'single', ask_options: [{ id: 'tin', label: 'Tin', recommended: true }, { id: 'felt', label: 'Felt' }] })
    expect(report.status, JSON.stringify(report.json)).toBe(200)
    await turn(asked, `${REPLY}\n\n<walnut-card thread="${shed}" state="needs" ask="${SHED}" options="Tin; Felt" kind="spending" why="It buys roofing with real money" latest="Tin or felt for the shed roof?"/>`)
    // The report alone has the row wait on him: what is drawn is read once the turn's end wrote its reply.
    await vi.waitFor(async () => { expect(JSON.stringify(await readOne(shed))).toContain('The shed roof leaks at the ridge.') }, { timeout: 20_000, interval: 300 })
    const t = await listed(shed)
    expect(t.state).toBe('needs')
    if (t.heldAsk) {
      const d = heldDecisionOf(t as never, t.heldAsk.ask)
      expect(d.detail).toContain('The shed roof leaks at the ridge.')
      expect(d.detail).not.toContain('shingles need a frame')
    } else {
      // Not held (the thread's own decision): its card draws the reply as the decision box's words.
      const b = boxesOfCard(t as never, cardView(t as never, new Set(), { reply: true }), new Set(), true, Date.now())
      expect([b.decision?.text, ...b.open.map((x) => x.text)].join('\n')).toContain('The shed roof leaks at the ridge.')
    }
  }, 60_000)

  it('a thread\'s own decision with a follow-up typed in its description box: every box with its field', async () => {
    const asked = await send('Which seed trays should we order?')
    const trays = await filedUnder(asked)
    await turn(asked, `Deep or flat trays; I will ask you.\n\n<walnut-card thread="${trays}" state="answered" latest="Deep or flat trays."/>`)
    await vi.waitFor(async () => { expect((await listed(trays)).messages[0]?.answer).toBeTruthy() }, { timeout: 20_000, interval: 300 })
    // Left unread: his Acknowledge of its only answer would close the thread (nothing else on it then).
    // The node's description on the card (in review), his follow-up typed in its box, and the answer
    // whose card line puts the decision to him on the thread (as the node's thread_update would).
    const DESC = 'Deep trays hold more soil and the seedlings root better; flat trays fit the lower shelf. My pick is deep.'
    expect((await api('PATCH', `/api/v1/tasks/${taskId}/threads/${trays}`, { reply: DESC }, SID)).status).toBe(200)
    // As the description box's field sends it (thread-card-boxes-model.ts boxRefOf): the box and its Acknowledge's time.
    const box = boxesOfCard((await listed(trays)) as never, cardView((await listed(trays)) as never, new Set(), { reply: true }), new Set(), false, Date.now()).open.find((x) => x.ackId === 'description')
    expect(box, 'the description is a box of its own in review').toBeTruthy()
    const q = await send('Do the deep ones fit the shelf?', { threadId: trays, threadRe: 'description', ...(box!.ack ? { threadReAt: box!.ack.at } : {}) })
    const where = async () => (await api<{ threads: Listed[] }>('GET', `/api/v1/tasks/${taskId}/threads`)).json.threads.filter((x) => x.messages.some((m) => m.text === 'Do the deep ones fit the shelf?')).map((x) => x.id)
    expect(await where(), `filed under the box's thread (${parseHinted(q).hints.map((h) => h.text).join(' | ').slice(0, 300)})`).toEqual([trays])
    await turn(q, `Yes: the deep trays are 7 cm and the shelf takes 9.\n\n<walnut-card thread="${trays}" state="answered" latest="The deep trays fit the shelf."/>`)
    await vi.waitFor(async () => { expect((await listed(trays)).messages.find((m) => m.text === 'Do the deep ones fit the shelf?')?.answer).toBeTruthy() }, { timeout: 20_000, interval: 300 })
    // Then the node puts the decision to him on its own thread (its thread_update: needs, an ask, three options).
    const set = await api('PATCH', `/api/v1/tasks/${taskId}/threads/${trays}`, { state: 'needs', ask: 'Deep or flat seed trays?', reply: DESC, options: [{ id: 'deep', label: 'Deep', recommended: true }, { id: 'flat', label: 'Flat' }, { id: 'both', label: 'Some of each' }] })
    expect(set.status, JSON.stringify(set.json)).toBe(200)
    await vi.waitFor(async () => { expect((await listed(trays)).state).toBe('needs') }, { timeout: 20_000, interval: 300 })
    const t = await listed(trays)
    expect(t.state).toBe('needs')
    const b = boxesOfCard(t as never, cardView(t as never, new Set(), { reply: true }), new Set(), true, Date.now())
    expect(b.decision?.kind).toBe('decision')
    const mine = t.messages.find((m) => m.text === 'Do the deep ones fit the shelf?')!
    expect(b.open.map((x) => x.ackId)).toContain(mine.id)
    // The card's one field files under the decision while it is open, then under his box (thread-card-field.tsx).
    expect(routed(b)).toBe('decision')
    expect(replyBoxOf(b)?.ackId).toBe(mine.id)
  }, 90_000)
})
