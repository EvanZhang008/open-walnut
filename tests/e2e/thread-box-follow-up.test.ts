/**
 * A Follow up typed in one box of a boxed card, through a real server with only the CLI faked
 * (experiment threads_box_input; src/core/org/thread-box-follow-up.ts). The console's own door, the
 * `session:send` RPC over /ws, with `threadId` and the box (`threadRe`, `threadReAt`):
 *
 *   1. two questions of his on one card, each answered, both unread: two boxes;
 *   2. a Follow up from the first box: filed in the thread with the box it follows, it reads that box
 *      alone; the second box keeps its Acknowledge and the card stays listed for him, answered;
 *   3. the note the node's session gets names the question it follows, and nothing else in it moved
 *      (a send naming no box reads byte for byte as the same send always read);
 *   4. a box this thread does not hold is refused: the send still files, and reads nothing (it was
 *      typed in a box: it never reads more than that box, here none);
 *   5. a merge keeps the box id his message names, and a move to another node keeps it too;
 *   6. with the switch off the box is refused the same way: the send files and reads nothing.
 * No CLI runs: the test takes his message out of the queue as a CLI does, writes the chat as a CLI
 * writes its transcript, and gives the turn's end to the bus as the session's runner does. Invented
 * baking data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-box-follow-up'))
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
import { getQueue, markNextProcessing, removeProcessed, type QueuedMessage } from '../../src/core/session-message-queue.js'
import { parseHinted } from '../../src/core/hints/hint-format.js'
import { filedUnderNow } from '../helpers/reply-card-flow.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cardView } from '../../src/core/org/thread-view.js'
import { fileMessage, type OrgThread } from '../../src/core/org/threads-model.js'
import { readsNothingOnItsThread } from '../../src/core/org/reads-nothing.js'

/** His message typed in a box, the box refused: filed, marked so it reads nothing here and on the release before. */
function readsNothingFiled(m: OrgThread['messages'][number] | undefined, text: string): void {
  expect(m).toMatchObject({ text, via: 'follow-up', inBox: true, notLive: true, readsNothing: true })
  expect(m!.re).toBeUndefined()
  expect(readsNothingOnItsThread(m!)).toBe(true)
}

const LEAD_SID = '88888888-6666-4777-8888-dddddddddddd'
const SAFARI_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
let base = ''
let port = 0
let leadId = ''
let ws: WebSocket

/** Long enough that a question typed right after it was not typed after reading it (thread-view.ts readAfter). */
const PROOF = 'Let the dough prove for twelve hours in the fridge, then one hour on the counter: the cold slows the yeast, so the crumb gets the open, glossy holes and the crust its deep colour, and the loaf still holds its shape when it goes into the hot pot.'
const OVEN = 'Two hundred and fifty degrees, with the lid on for the first twenty minutes and off for the last twenty-five, until the crust sounds hollow when you tap the bottom.'

async function switches(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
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
  const r = await rpc('session:send', { sessionId: LEAD_SID, message, ...extra })
  expect(r.ok, r.error).toBe(true)
  return taken()
}
/** The row waiting in the queue leaves it as when a CLI takes it: what the CLI read. */
async function taken(): Promise<string> {
  let rows: Awaited<ReturnType<typeof markNextProcessing>> = []
  await vi.waitFor(async () => { rows = await markNextProcessing(LEAD_SID); expect(rows).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
  await removeProcessed(LEAD_SID, rows.map((x) => x.id))
  expect(await getQueue(LEAD_SID)).toEqual([])
  return rows[0]!.message
}

let seq = 0
/** The chat as a CLI writes it, and the turn's end as the runner gives it to the bus. */
async function turn(rows: Array<{ type: 'user' | 'assistant'; text: string }>): Promise<void> {
  const lines = rows.map((r) => {
    seq += 1
    return {
      type: r.type, uuid: `${LEAD_SID.slice(0, 8)}-0000-4000-8000-${String(seq).padStart(12, '0')}`, timestamp: new Date(Date.now() + seq).toISOString(),
      message: r.type === 'user' ? { role: 'user', content: [{ type: 'text', text: r.text }] } : { id: `msg-${seq}`, role: 'assistant', content: [{ type: 'text', text: r.text }] },
    }
  })
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME))
  await fs.mkdir(dir, { recursive: true })
  await fs.appendFile(path.join(dir, `${LEAD_SID}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const reply = rows.filter((r) => r.type === 'assistant').map((r) => r.text).join('\n\n')
  bus.emit(EventNames.SESSION_RESULT, { sessionId: LEAD_SID, taskId: leadId, result: reply, isError: false }, ['main-ai', 'session-runner'], { source: 'session-runner' })
}

type Listed = OrgThread & { shown: boolean; counted: boolean; group?: string }
async function listedOn(node: string, id: string): Promise<Listed> {
  const res = await fetch(`${base}/api/v1/tasks/${node}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads.find((t) => t.id === id || t.was?.includes(id))!
}
const listed = (id: string) => listedOn(leadId, id)
const hintOf = (asRead: string): string => parseHinted(asRead).hints.find((h) => h.kind === 'threads')?.text ?? ''
/** The thread his message went to: the hint's id, else the open thread whose messages hold his words (his chat held while the turn runs names no id; tests/helpers/reply-card-flow.ts filedUnderNow). */
const filedUnder = (asRead: string): Promise<string> => filedUnderNow({ message: asRead } as QueuedMessage, leadId)
const entries = (t: OrgThread) => cardView(t, new Set(), { reply: true }).entries!.map((e) => e.ackId)

/** Two questions on one card, each answered in a turn of its own, the second sent before the first answer: two unread boxes. */
async function twoBoxes(q1Text: string, q2Text: string): Promise<{ id: string; q1: string; q2: string }> {
  const asked1 = await send(q1Text)
  const id = await filedUnder(asked1)
  // The second waits in the queue while the turn answering the first runs (core/org/turn-queued.ts).
  const r = await rpc('session:send', { sessionId: LEAD_SID, message: q2Text, threadId: id })
  expect(r.ok, r.error).toBe(true)
  await vi.waitFor(async () => { expect(await getQueue(LEAD_SID)).toHaveLength(1) }, { timeout: 10_000, interval: 100 })
  await turn([{ type: 'user', text: asked1 }, { type: 'assistant', text: `${PROOF}\n\n<walnut-card thread="${id}" state="answered" summary="Prove it overnight."/>` }])
  await vi.waitFor(async () => { expect((await listed(id)).messages[0]?.answer?.text).toBe(PROOF) }, { timeout: 20_000, interval: 300 })
  const asked2 = await taken()
  await turn([{ type: 'user', text: asked2 }, { type: 'assistant', text: `${OVEN}\n\n<walnut-card thread="${id}" state="answered" summary="Hot oven, lid on."/>` }])
  await vi.waitFor(async () => { expect((await listed(id)).messages[1]?.answer?.text).toBe(OVEN) }, { timeout: 20_000, interval: 300 })
  const t = await listed(id)
  expect(entries(t)).toEqual([t.messages[0]!.id, t.messages[1]!.id])
  return { id, q1: t.messages[0]!.id, q2: t.messages[1]!.id }
}

/**
 * The thread as it is now reads exactly as today's filing of the same Follow up with no box on the
 * thread as it stood (threads-model.ts fileMessage, its branch with no box): the same reads, the same state.
 */
async function expectFiledAsToday(before: OrgThread, text: string): Promise<void> {
  const t = await listed(before.id)
  const mine = t.messages[t.messages.length - 1]!
  expect(mine).toMatchObject({ text, via: 'follow-up' })
  expect(mine.re).toBeUndefined()
  const today = fileMessage({ version: 1, taskId: leadId, threads: [before] }, { text, via: 'follow-up', at: mine.at, threadId: before.id, messageId: mine.id }).thread
  expect(t.state).toBe(today.state)
  expect(t.messages.map((m) => [m.id, m.readAt ?? null])).toEqual(today.messages.map((m) => [m.id, m.readAt ?? null]))
  expect(entries(t)).toEqual(entries(today))
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}`
  leadId = (await ensureProjectLead('Bakery')).id
  await createSessionRecord(LEAD_SID, leadId, 'Bakery', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
  ws = await connect()
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  ws?.close()
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a Follow up from one box of a card', () => {
  let bread = { id: '', q1: '', q2: '' }
  let followed = ''

  it('two unread boxes; a Follow up from the first reads it alone, the second keeps its Acknowledge, the card stays listed for him', async () => {
    await switches(true)
    bread = await twoBoxes('How long should the sourdough prove?', 'And how hot should the oven be?')
    const before = await listed(bread.id)
    const asRead = await send('Can it prove in a basket?', { threadId: bread.id, threadRe: bread.q1, threadReAt: before.messages[0]!.answer!.at })
    const t = await listed(bread.id)
    const mine = t.messages[t.messages.length - 1]!
    followed = mine.id
    expect(mine).toMatchObject({ text: 'Can it prove in a basket?', via: 'follow-up', re: bread.q1, readsNothing: true })
    expect(t.messages[0]!.readAt).toBeTruthy()
    expect(t.messages[1]!.readAt).toBeUndefined()
    expect(entries(t)).toEqual([bread.q2])
    expect(t).toMatchObject({ state: 'answered', shown: true, counted: true })
    // The note names the question it follows, in its first words; the rest of it is the plain Follow up's.
    const hint = hintOf(asRead)
    expect(hint).toContain(' It follows his question "How long should the sourdough prove?".')
    const clause = ' It follows his question "How long should the sourdough prove?".'
    expect(hint.replace(clause, '')).toMatch(new RegExp(`^a follow-up in thread ${bread.id} "[^"]+", filed there as #\\d+\\. End your reply with: `))
    // The bytes it adds: the clause alone.
    expect(Buffer.byteLength(hint) - Buffer.byteLength(hint.replace(clause, ''))).toBe(Buffer.byteLength(clause))
  }, 120_000)

  it('a Reply on one reply names it by its id (threadReply), on both sends: that reply is read, not what its box says; an id the thread does not hold files as before', async () => {
    const pie = await twoBoxes('Which apples for the pie?', 'And how thick a crust?')
    const before = await listed(pie.id)
    const crust = before.messages[1]!.replies!.find((r) => r.kind !== 'ask')!
    await send('Is butter better than lard?', { threadId: pie.id, threadRe: pie.q1, threadReAt: crust.at, threadReply: crust.id })
    const t = await listed(pie.id)
    expect(t.messages.at(-1)).toMatchObject({ text: 'Is butter better than lard?', re: pie.q1, replyTo: { thread: pie.id, id: crust.id } })
    expect(t.messages.slice(0, 2).map((m) => !!m.readAt)).toEqual([false, true])
    const v1 = async (text: string, extra: Record<string, unknown>) => {
      const res = await fetch(`${base}/api/v1/sessions/${LEAD_SID}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, threadId: pie.id, ...extra }) })
      expect(res.status, await res.clone().text()).toBe(202)
      await taken()
      return (await listed(pie.id)).messages.at(-1)!
    }
    const unknown = await v1('Can the peel stay on?', { threadRe: pie.q2, threadReply: 'rp-ffffffffffff' })
    expect([unknown.text, unknown.re, unknown.replyTo], 'as a send with the box alone: the reply its box shows').toEqual(['Can the peel stay on?', pie.q2, { thread: pie.id, id: crust.id }])
    expect((await listed(pie.id)).messages[0]!.readAt).toBeUndefined()
    const apples = before.messages[0]!.replies!.find((r) => r.kind !== 'ask')!
    const named = await v1('Do they need sugar?', { threadRe: pie.q2, threadReAt: apples.at, threadReply: apples.id })
    expect(named.replyTo).toEqual({ thread: pie.id, id: apples.id })
    expect((await listed(pie.id)).messages[0]!.readAt).toBeTruthy()
  }, 120_000)

  it('a send that names no box files as it always did: the note has no question in it, the same reads and the same state', async () => {
    const rye = await twoBoxes('Which flour for a rye loaf?', 'And how much water?')
    const before = await listed(rye.id)
    const asRead = await send('Thanks, that helps.', { threadId: rye.id })
    const hint = hintOf(asRead)
    expect(hint).not.toContain('It follows')
    expect(hint).toMatch(new RegExp(`^a follow-up in thread ${rye.id} "[^"]+", filed there as #\\d+\\. End your reply with: `))
    await expectFiledAsToday(before, 'Thanks, that helps.')
  }, 120_000)

  it('a box this thread does not hold is refused: the send still files, and reads nothing', async () => {
    const before = await listed(bread.id)
    const asRead = await send('Should I score it deeper?', { threadId: bread.id, threadRe: 'tm-0123456789ab', threadReAt: new Date().toISOString() })
    expect(hintOf(asRead)).not.toContain('It follows')
    const t = await listed(bread.id)
    readsNothingFiled(t.messages[t.messages.length - 1], 'Should I score it deeper?')
    // Nothing on the card was read by it: the box still unread stays so, the state stays.
    expect(entries(t)).toEqual(entries(before))
    expect(t.messages.filter((m) => m.readAt).map((m) => m.id)).toEqual(before.messages.filter((m) => m.readAt).map((m) => m.id))
    expect(t.state).toBe(before.state)
  })

  it('a merge keeps the box his message names; a move to another node keeps it too', async () => {
    const other = await filedUnder(await send('When should I feed the starter?'))
    const merged = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${bread.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ merge_into: other }) })
    expect(merged.status, await merged.clone().text()).toBe(200)
    const into = await listed(other)
    expect(into.messages.find((m) => m.id === followed)?.re).toBe(bread.q1)
    const pastry = (await ensureProjectLead('Pastry')).id
    const moved = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${other}/move`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: pastry }) })
    expect(moved.status, await moved.clone().text()).toBe(200)
    const there = await listedOn(pastry, other)
    expect(there.messages.find((m) => m.id === followed)?.re).toBe(bread.q1)
    // Never a dangling id: every box a message names is one of its thread's messages.
    for (const m of there.messages) if (m.re) expect(there.messages.some((x) => x.id === m.re)).toBe(true)
  }, 60_000)

  it('with the switch off the box is refused: the send files and reads nothing', async () => {
    await switches(false)
    const cake = await twoBoxes('How long does the cake bake?', 'And at what heat?')
    const before = await listed(cake.id)
    const asRead = await send('Should the tin be greased?', { threadId: cake.id, threadRe: cake.q1, threadReAt: before.messages[0]!.answer!.at })
    expect(hintOf(asRead)).not.toContain('It follows')
    const t = await listed(cake.id)
    readsNothingFiled(t.messages[t.messages.length - 1], 'Should the tin be greased?')
    expect(entries(t)).toEqual([cake.q1, cake.q2])
    expect(t.messages.slice(0, 2).map((m) => m.readAt ?? null)).toEqual([null, null])
  }, 120_000)

  it('threads_requests: two messages sharing a number each hold their own answer, and two updates a moment apart are both kept', async () => {
    await switches(true)
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_requests: true, reply_turn_threads: true } }) })
    expect(put.status).toBe(200)
    await new Promise((r) => setTimeout(r, 1500))
    type Kept = { req?: number; replies?: Array<{ name: string; text: string }> }
    const tart = await twoBoxes('How long should the tart rest?', 'And how hot should its oven be?')
    const kept = async () => (await listed(tart.id)).messages as Kept[]
    let [a, b] = await kept()
    expect(b!.req).toBe(a!.req)
    expect(a!.replies!.map((r) => r.text)).toEqual([PROOF])
    expect(b!.replies!.map((r) => r.text)).toEqual([OVEN])
    const updates = ['The tart rests on the rack; the cream goes on once it is cold.', 'The cherries came in; I pit them while the base cools.']
    for (const reply of updates) {
      const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads/${tart.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID }, body: JSON.stringify({ state: 'answered', reply }) })
      expect(res.status, await res.clone().text()).toBe(200)
    }
    ;[a, b] = await kept()
    expect(a!.replies!.map((r) => r.text)).toEqual([PROOF])
    expect(b!.replies!.map((r) => r.text)).toHaveLength(3)
    expect(b!.replies!.slice(1).map((r) => r.text.split('\n')[0])).toEqual(updates)
  }, 120_000)
})
