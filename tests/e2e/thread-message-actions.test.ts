/**
 * His Snooze of one message, on threads a real server stored and served (web/src/components/org/conversation-status.ts
 * boxSnoozeOf): the box is made from the thread's older marks, the message is the stored reply, and the two are written
 * by different code, so the match is proven on rows the store wrote. His question answered: the box offers that
 * reply, to read; put aside by the id the page names it reads Wait until the served time, and back; his Acknowledge
 * of the box makes it Acknowledged, with nothing to snooze. Words that changed since he saw them are refused as his
 * Acknowledge of them is, nothing written. A decision waits the same way, open with its choices. The thread keeps its place (no
 * new time on it). Only the Claude CLI is absent (no session runs). Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-message-actions'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { conversationStatusNow } from '../../src/core/org/conversation-status-switch.js'
import { cardView } from '../../src/core/org/thread-view.js'
import type { Status5 } from '../../src/core/org/thread-status5.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { boxSnoozeOf, cardBoxStatus, conversationsOf } from '../../web/src/components/org/conversation-status'

const SID = '88888888-7777-4888-9999-000000000006'
const SHARED: ReadonlySet<string> = new Set()
const asLead = { 'x-walnut-caller-sid': SID }
type Served = OrgThread & { status5?: Status5 }
let base = ''
let lead = ''

async function api<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  const json = await r.json().catch(() => ({}))
  expect(r.ok, `${method} ${url}: ${r.status} ${JSON.stringify(json)}`).toBe(true)
  return json as T
}
const patch = (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => api<{ thread: Served }>('PATCH', `/api/v1/tasks/${lead}/threads/${id}`, body, headers)
/** The row as the page's list reads it. */
const listed = async (id: string): Promise<Served> => (await api<{ threads: Served[] }>('GET', `/api/v1/tasks/${lead}/threads`)).threads.find((t) => t.id === id)!
const boxesOf = (t: Served, decision = false) => boxesOfCard(t, cardView(t, SHARED, { reply: true }), SHARED, decision, Date.now())
const said = (t: Served, b: ReturnType<typeof boxesOf>['open'][number], decision = false) => {
  const c = conversationsOf(t)!, boxes = boxesOf(t, decision)
  return { says: cardBoxStatus(c, boxes, b, { earlier: false, below: true }), snooze: boxSnoozeOf(c, boxes, [{ b, earlier: false }]) }
}
const asked = async (text: string): Promise<string> => (await api<{ thread: OrgThread }>('POST', `/api/v1/tasks/${lead}/threads`, { text })).thread.id

beforeAll(async () => {
  // Each post its own thread: no join of the one before it (the same-conversation window).
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_conversation_status: true, threads_card_boxes: true, threads_reply_is_card: true, threads_reply_tag: true } })
  await vi.waitFor(() => { expect([threadsRequestsNow(), conversationStatusNow()]).toEqual([true, true]) }, { timeout: 5000 })
  lead = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, lead, 'Garden', WALNUT_HOME)
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his Snooze of a message, on stored threads', () => {
  it('his answered question: to read, put aside and back by the id the page names, then Acknowledged', async () => {
    const id = await asked('Should the apple tree be pruned now?')
    const answer = 'Wait for late winter, while the tree sleeps.'
    await patch(id, { reply: answer, state: 'answered' }, asLead)
    let t = await listed(id)
    const box = boxesOf(t).open.find((b) => b.text === answer)!
    expect(box?.ack, 'the answer\'s box, his to read').toBeTruthy()
    const m = said(t, box)
    expect(m).toEqual({ says: { status: 'read' }, snooze: { items: [{ id: expect.stringMatching(/^rp-/), words: answer }], waits: false, box: box.ack!.id } })
    const [{ id: key }] = m.snooze!.items
    const stood = t.updatedAt

    await patch(id, { snooze_replies: [{ id: key, for: '10m' }] })
    t = await listed(id)
    expect(said(t, box)).toMatchObject({ says: { status: 'wait', until: expect.any(String) }, snooze: { items: [{ id: key }], waits: true } })
    expect(t.updatedAt, 'a snooze is no news').toBe(stood)

    await patch(id, { snooze_replies: [{ id: key, for: null }] })
    t = await listed(id)
    expect(said(t, box)).toEqual(m)

    await patch(id, { ack_answers: [box.ack!] })
    t = await listed(id)
    expect(conversationsOf(t)!.of!.status5.messages[key!]).toBe('acknowledged')
    expect(boxSnoozeOf(conversationsOf(t)!, boxesOf(t), boxesOf(t).earlier.map((b) => ({ b, earlier: true })))).toBeNull()
  })

  it('a press on words that changed since he saw them puts nothing aside', async () => {
    const id = await asked('Which bed gets the red tulips?')
    const answer = 'The south bed, along the path.'
    await patch(id, { reply: answer, state: 'answered' }, asLead)
    let t = await listed(id)
    const item = said(t, boxesOf(t).open.find((b) => b.text === answer)!).snooze!.items[0]!
    const grown = `${answer} Not the first row: that one floods.`
    await patch(id, { reply: grown, state: 'answered' }, asLead)
    t = await listed(id)
    const now = said(t, boxesOf(t).open.find((b) => b.text === grown)!).snooze!.items[0]!
    // The words grew where they stood: the id alone cannot tell.
    expect(now).toEqual({ id: item.id, words: grown })
    const r = await fetch(`${base}/api/v1/tasks/${lead}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ snooze_replies: [{ id: item.id, for: '10m', words: item.words }] }) })
    expect([r.status, ((await r.json()) as { error: { code: string } }).error.code]).toEqual([409, 'thread_changed'])
    expect((await listed(id)).status5!.messages[item.id]).toBe('read')
    await patch(id, { snooze_replies: [{ id: now.id, for: '10m', words: now.words }] })
    expect((await listed(id)).status5!.messages[item.id]).toBe('wait')
  })

  it('a decision with choices waits the same way, open with its choices', async () => {
    const id = await asked('When do we plant the tulips?')
    const why = 'October gives the bulbs their cold months in the ground and flowers in April. March needs bulbs chilled in the fridge first, costs about 12 euros more and flowers in June. The bed is dug and dry either way. I recommend October. Once you pick, I order the bulbs and plant them that week.'
    await patch(id, { state: 'needs', reply: why, ask: 'Plant in October or in March?', options: [{ label: 'October' }, { label: 'March' }], user_kind: 'irreversible', user_kind_why: 'Bulbs once planted cannot be moved before they flower.' }, asLead)
    let t = await listed(id)
    const m = said(t, boxesOf(t, true).decision!, true)
    expect(m).toMatchObject({ says: { status: 'decide' }, snooze: { waits: false } })
    await patch(id, { snooze_replies: m.snooze!.items.map((x) => ({ ...x, for: '10m' })) })
    t = await listed(id)
    expect(said(t, boxesOf(t, true).decision!, true)).toMatchObject({ says: { status: 'wait', until: expect.any(String) }, snooze: { waits: true } })
    expect([t.state, t.options?.length]).toEqual(['needs', 2])
    await patch(id, { snooze_replies: m.snooze!.items.map((x) => ({ id: x.id, for: null })) })
    t = await listed(id)
    expect(said(t, boxesOf(t, true).decision!, true).says).toEqual({ status: 'decide' })
  })
})
