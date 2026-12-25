/**
 * The five statuses through a real server (experiment threads_conversation_status; stage 2 of his
 * thread design, src/core/org/thread-status5.ts): his message on a lead's Threads is WIP and his own
 * message Acknowledged; the lead's reply is Needs you on the thread GET, the list GET and
 * thread_get's view; his Snooze of that reply on the ack route (`snooze_replies: [{ id, for: '10m' }]`)
 * stores the reply's `snoozed` and reads Wait until then, `for: null` takes it off; the lead reading
 * the thread whole (a seen mark) changes nothing; his Acknowledge makes it Acknowledged and the thread
 * WIP, his close Done. The snooze route refuses a bad item (400), a merge beside it (400), a reply the
 * thread does not hold (404), and a call whose other fields are refused stores no snooze either (review
 * r1, 4); every answer carries status5 (the POST of his message, the PATCH, the items door: review r1,
 * 7); his Acknowledge reads the node's question in words (review r1, 2); with the switch off no
 * `status5` is served and the field is not read, as before. Only the Claude CLI is absent (no session
 * runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-status5'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { threadRead } from '../../src/ops/org-answer-shapes.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Status5 } from '../../src/core/org/thread-status5.js'
import { conversationStatusNow } from '../../src/core/org/conversation-status-switch.js'

const SID = '88888888-7777-4888-9999-000000000005'
let base = ''
let lead = ''
type Served = OrgThread & { status5?: Status5 }

async function api<T = Record<string, unknown>>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T }
}
const asLead = { 'x-walnut-caller-sid': SID }
const getThread = async (id: string, headers: Record<string, string> = {}): Promise<Served> => {
  const r = await api<{ thread: Served }>('GET', `/api/v1/tasks/${lead}/threads/${id}`, undefined, headers)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json.thread
}
const listed = async (id: string): Promise<Served> => {
  const r = await api<{ threads: Served[] }>('GET', `/api/v1/tasks/${lead}/threads`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json.threads.find((t) => t.id === id)!
}
const patch = (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => api<{ thread: Served; code?: string; error?: string }>('PATCH', `/api/v1/tasks/${lead}/threads/${id}`, body, headers)
async function switches(on: Record<string, boolean>): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: on })).status).toBe(200)
  if ('threads_requests' in on) await vi.waitFor(() => { expect(threadsRequestsNow()).toBe(on.threads_requests) }, { timeout: 5000 })
  // The answer shaper reads the switch as last read (conversation-status-switch.ts): the config sync sets it.
  if ('threads_conversation_status' in on) await vi.waitFor(() => { expect(conversationStatusNow()).toBe(on.threads_conversation_status) }, { timeout: 5000 })
}
/** His message on the lead's Threads, answered by the lead's session: the thread and the reply's id. */
async function answered(question: string, answer: string): Promise<{ id: string; mid: string; rid: string; t: Served }> {
  const posted = await api<{ thread: OrgThread; message: { id: string } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: question })
  expect(posted.status, JSON.stringify(posted.json)).toBe(201)
  const id = posted.json.thread.id
  const r = await patch(id, { reply: answer, state: 'answered' }, asLead)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  const t = await getThread(id)
  const rid = t.messages[0]!.replies!.find((x) => x.from === 'summary')!.id!
  expect(rid).toMatch(/^rp-/)
  return { id, mid: posted.json.message.id, rid, t }
}

beforeAll(async () => {
  // Each post its own thread: no join of the one before it (the same-conversation window).
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await switches({ threads_requests: true, threads_conversation_status: true })
  lead = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, lead, 'Garden', WALNUT_HOME)
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the five statuses, served', () => {
  it('WIP, then Needs you; his Snooze reads Snoozed and comes off; seeing changes nothing; Acknowledge, then close: Done', async () => {
    const posted = await api<{ thread: OrgThread; message: { id: string } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Should the apple tree be pruned now?' })
    expect(posted.status, JSON.stringify(posted.json)).toBe(201)
    const id = posted.json.thread.id
    const mid = posted.json.message.id
    expect((posted.json.thread as Served).status5, 'the POST\'s own answer carries it').toEqual({ thread: 'wip', messages: { [mid]: 'acknowledged' }, boxes: {}, unanswered: [mid] })
    expect((await getThread(id)).status5).toMatchObject({ thread: 'wip', messages: { [mid]: 'acknowledged' } })

    expect((await patch(id, { reply: 'Wait for late winter, while the tree sleeps.', state: 'answered' }, asLead)).status).toBe(200)
    let t = await getThread(id)
    const r = t.messages[0]!.replies!.find((x) => x.from === 'summary')!
    expect(t.status5).toMatchObject({ thread: 'read', messages: { [mid]: 'acknowledged', [r.id!]: 'read' } })
    expect((await listed(id)).status5, 'the list read says the same').toEqual(t.status5)
    const view = threadRead(t)
    expect(view.status5, 'thread_get says it in the page\'s words').toBe('Needs you')
    expect((view.messages_shown as Array<{ replies?: Array<{ id?: string; status5?: string }> }>)[0]!.replies!.find((x) => x.id === r.id)!.status5).toBe('Needs you')

    const before = Date.now()
    const snoozed = await patch(id, { snooze_replies: [{ id: r.id, for: '10m' }] })
    const after = Date.now()
    expect(snoozed.status, JSON.stringify(snoozed.json)).toBe(200)
    expect(snoozed.json.thread.status5, 'the ack route answers the thread as the reads do').toMatchObject({ thread: 'wait', messages: { [mid]: 'acknowledged', [r.id!]: 'wait' } })
    t = await getThread(id)
    const stored = t.messages[0]!.replies!.find((x) => x.id === r.id)!
    expect(stored.snoozed).toMatchObject({ by: 'human' })
    // Ten minutes from the moment the route read it: between the clock read before the call and the one after.
    const until = Date.parse(stored.snoozed!.until)
    expect(until).toBeGreaterThanOrEqual(before + 10 * 60_000)
    expect(until).toBeLessThanOrEqual(after + 10 * 60_000)
    expect(t.status5!.messages[r.id!]).toBe('wait')
    expect(threadRead(t).status5).toBe('Snoozed')

    // The lead's session reads the thread whole (its seen marks): nothing moves.
    expect((await getThread(id, asLead)).status5).toEqual(t.status5)

    const off = await patch(id, { snooze_replies: [{ id: r.id, for: null }] })
    expect(off.status, JSON.stringify(off.json)).toBe(200)
    expect((await getThread(id)).status5!.messages[r.id!]).toBe('read')

    const head = t.messages[0]!
    const acked = await patch(id, { ack_replies: [{ req: head.req, name: r.name }] })
    expect(acked.status, JSON.stringify(acked.json)).toBe(200)
    t = await getThread(id)
    // His Acknowledge of the last unread answer of an answered card is Done, closed or kept open.
    expect(t.status5).toMatchObject({ thread: 'done', messages: { [mid]: 'acknowledged', [r.id!]: 'acknowledged' } })

    if (!t.closed) expect((await patch(id, { close: 'acked' })).status).toBe(200)
    expect((await getThread(id)).status5!.thread).toBe('done')
  })
})

describe('the snooze route', () => {
  it('refuses a malformed item, an id named twice, a merge beside it, and a reply the thread does not hold; nothing is stored', async () => {
    const { id, rid } = await answered('How often do the ferns need water?', 'Twice a week in summer.')
    for (const bad of [[], [{ id: 'tm-notareply01', for: '10m' }], [{ id: rid, for: 10 }], [{ id: rid, for: 'soon' }], [{ id: rid, for: '10m' }, { id: rid, for: '1h' }]]) {
      const r = await patch(id, { snooze_replies: bad })
      expect(r.status, JSON.stringify(bad)).toBe(400)
    }
    expect((await patch(id, { snooze_replies: [{ id: rid, for: '10m' }], merge_into: id })).status).toBe(400)
    expect((await patch(id, { snooze_replies: [{ id: 'rp-000000000000', for: '10m' }] })).status).toBe(404)
    const t = await getThread(id)
    expect(t.messages[0]!.replies!.find((x) => x.id === rid)!.snoozed).toBeUndefined()
    expect(t.status5!.messages[rid]).toBe('read')
  })

  it('a call whose other fields are refused stores no snooze either', async () => {
    const { id, rid } = await answered('Should the compost be turned?', 'Every two weeks.')
    const r = await patch(id, { snooze_replies: [{ id: rid, for: '10m' }], state: 'blooming' })
    expect(r.status, JSON.stringify(r.json)).toBe(400)
    expect((await getThread(id)).messages[0]!.replies!.find((x) => x.id === rid)!.snoozed).toBeUndefined()
  })

  it('the items door\'s answer carries status5 too', async () => {
    const { id, rid } = await answered('Are the seed trays warm enough?', 'Yes, on the heat mat.')
    const r = await api<{ thread: Served }>('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, snooze: '10m' }] })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.thread.status5!.messages[rid]).toBe('wait')
  })

  /** A question the node puts to him on a thread of his, and the one that stands on it. */
  const asks = async (text: string, question: string, more: Record<string, unknown> = {}) => {
    const posted = await api<{ thread: OrgThread }>('POST', `/api/v1/tasks/${lead}/threads`, { text })
    const id = posted.json.thread.id
    const asked = await patch(id, { state: 'needs', ask: question, reply: question, user_kind: 'user_own', user_kind_why: 'He picks the day himself, for it is his garden.', ...more }, asLead)
    expect(asked.status, JSON.stringify(asked.json)).toBe(200)
    const t = await getThread(id)
    const head = t.messages[0]!
    const ask = head.replies!.filter((x) => x.kind === 'ask').find((x) => t.status5!.messages[x.id!] === 'decide')
    expect(ask, JSON.stringify({ replies: head.replies, status5: t.status5 })).toBeDefined()
    const now = async () => { const a = await getThread(id); return { acted: a.messages[0]!.replies!.find((x) => x.id === ask!.id)!.acted?.how, status: a.status5!.messages[ask!.id!] } }
    return { id, ask: { req: head.req, name: ask!.name }, now }
  }

  it('his Acknowledge reads the node\'s question in words: Acknowledged', async () => {
    // Only a question for a fact he knows goes to him with no choices (needs_options).
    const { id, ask, now } = await asks('Can the hedge be cut this week?', 'How tall is the hedge at the gate now?', { user_kind: 'user_info', user_kind_why: 'Only he stands at the gate and can measure it.' })
    const acked = await patch(id, { ack_replies: [ask] })
    expect(acked.status, JSON.stringify(acked.json)).toBe(200)
    expect(await now()).toEqual({ acted: 'ack', status: 'acknowledged' })
  })

  it('a question with choices is settled by his choice alone: an Acknowledge does not settle it', async () => {
    const { id, ask, now } = await asks('Who paints the fence this spring?', 'Which colour for the fence, green or white?', { options: choiceOptions('Green', 'White') })
    await patch(id, { ack_replies: [ask] })
    expect(await now()).toEqual({ acted: undefined, status: 'decide' })
    const chosen = await api('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Green', thread: id, ask_id: (await getThread(id)).askId })
    expect(chosen.status, JSON.stringify(chosen.json)).toBe(200)
    expect(await now()).toEqual({ acted: 'choice', status: 'acknowledged' })
  })

  it('rides with an Acknowledge in one call: both are written', async () => {
    const { id, rid, t } = await answered('Do the roses need netting?', 'Yes, before the birds find the hips.')
    const head = t.messages[0]!
    const name = head.replies!.find((x) => x.id === rid)!.name
    const r = await patch(id, { snooze_replies: [{ id: rid, for: '1h' }], ack_replies: [{ req: head.req, name }] })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const after = await getThread(id)
    const stored = after.messages[0]!.replies!.find((x) => x.id === rid)!
    expect(stored.snoozed).toBeDefined()
    expect(stored.acted?.how).toBe('ack')
    expect(after.status5!.messages[rid], 'acted on wins over the snooze').toBe('acknowledged')
  })

  it('with the switch off: no status5 served, snooze_replies not read (as before)', async () => {
    const { id, rid } = await answered('When do the dahlias come up?', 'After the first frost.')
    await switches({ threads_conversation_status: false })
    try {
      expect((await getThread(id)).status5).toBeUndefined()
      expect((await listed(id)).status5).toBeUndefined()
      expect((await patch(id, { snooze_replies: [{ id: rid, for: '10m' }] })).status).toBe(400)
      expect((await getThread(id)).messages[0]!.replies!.find((x) => x.id === rid)!.snoozed).toBeUndefined()
    } finally {
      await switches({ threads_conversation_status: true })
    }
  })
})
