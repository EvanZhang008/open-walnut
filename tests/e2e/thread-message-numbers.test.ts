/**
 * Message numbers and ids through a real server (experiment threads_requests; stage 1 of his thread
 * design, src/core/org/thread-message-numbers.ts): his message posted on a lead's Threads, the lead's
 * session writing its reply with the thread's one line (thread_update's PATCH), and the thread read
 * back: his message #1, the reply #2 with its rp- id, its writer and its TL;DR; the fields a door
 * sets by id (POST /api/v1/org/thread-items: a snooze, a reply-to, the artifacts) stored and served;
 * thread_get's shape shows "#1" and "#2"; with the switch off that door writes nothing (409); a TL;DR
 * that is no line is refused (400) and the stored one stays; a thread that moved to another node
 * answers 409 naming where it went, never 200 for fields not stored (review r1, findings 1 and 2);
 * one id named twice in a call, or a reply-to naming a message the node does not hold, is refused
 * (400, review r2 D, r3 3).
 * Only the Claude CLI is absent (no session runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-message-numbers'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { threadRead } from '../../src/ops/org-answer-shapes.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { readThreads } from '../../src/core/org/threads-store.js'

const SID = '88888888-7777-4888-9999-000000000001'
let base = ''
let lead = ''

async function api<T = Record<string, unknown>>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T }
}
const asLead = { 'x-walnut-caller-sid': SID }
const getThread = async (id: string): Promise<OrgThread> => {
  const r = await api<{ thread: OrgThread }>('GET', `/api/v1/tasks/${lead}/threads/${id}`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json.thread
}
async function requestsSwitch(on: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_requests: on } })).status).toBe(200)
  await vi.waitFor(() => { expect(threadsRequestsNow()).toBe(on) }, { timeout: 5000 })
}

beforeAll(async () => {
  // Each post its own thread: no join of the one before it (the same-conversation window).
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await requestsSwitch(true)
  lead = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, lead, 'Garden', WALNUT_HOME)
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a thread\'s messages are numbered per thread, each reply with its id', () => {
  it('his message #1, the lead\'s reply #2 (id, writer, TL;DR); fields set by id are served; thread_get reads "#1", "#2"', async () => {
    const posted = await api<{ thread: OrgThread; message: { id: string } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'When do the tulip bulbs go in?' })
    expect(posted.status, JSON.stringify(posted.json)).toBe(201)
    const id = posted.json.thread.id
    const mid = posted.json.message.id
    let t = await getThread(id)
    expect(t.messages[0]).toMatchObject({ id: mid, n: 1 })
    expect(t.nextN).toBe(2)

    const reply = await api('PATCH', `/api/v1/tasks/${lead}/threads/${id}`, { reply: 'October, before the ground freezes, three bulbs deep.', state: 'answered', latest: 'Tulips: October, three bulbs deep' }, asLead)
    expect(reply.status, JSON.stringify(reply.json)).toBe(200)
    t = await getThread(id)
    const r = t.messages[0]!.replies!.find((x) => x.from === 'summary')!
    expect(r).toMatchObject({ n: 2, by: `task:${lead}`, tldr: 'Tulips: October, three bulbs deep' })
    expect(r.id).toMatch(/^rp-/)
    expect(t.nextN).toBe(3)

    const set = await api<{ thread: OrgThread }>('POST', '/api/v1/org/thread-items', {
      node: lead, thread: id,
      replies: [{ id: r.id, snooze: '10m' }],
      messages: [{ id: mid, reply_to: { thread: id, id: r.id } }],
      artifacts: [{ kind: 'link', ref: 'https://example.org/bulbs', title: 'Bulb depth chart' }],
    }, asLead)
    expect(set.status, JSON.stringify(set.json)).toBe(200)
    t = await getThread(id)
    expect(t.messages[0]!.replyTo).toEqual({ thread: id, id: r.id })
    expect(t.messages[0]!.replies!.find((x) => x.id === r.id)!.snoozed).toMatchObject({ by: `task:${lead}` })
    expect(t.artifacts).toEqual([{ kind: 'link', ref: 'https://example.org/bulbs', title: 'Bulb depth chart' }])
    // Numbers move nothing on a write of fields.
    expect(t.messages[0]!.n).toBe(1)
    expect(t.nextN).toBe(3)

    // A name the thread does not hold is refused, nothing written.
    const missing = await api('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: 'rp-abcdef0000-9', tldr: 'x' }] }, asLead)
    expect(missing.status).toBe(404)

    // What an agent reads (thread_get's shape): his message "#1", the reply "#2" with its id under it.
    const read = threadRead(t as never) as { messages_shown: Array<{ n: string; reply_to?: unknown; replies?: Array<{ n: string; id: string; tldr?: string }> }>; artifacts?: unknown[] }
    expect(read.messages_shown[0]!.n).toBe('#1')
    expect(read.messages_shown[0]!.reply_to).toEqual({ thread: id, id: r.id })
    expect(read.messages_shown[0]!.replies).toEqual([expect.objectContaining({ n: '#2', id: r.id, tldr: 'Tulips: October, three bulbs deep' })])
    // Each reply row names what thread_update ack_replies takes: its request's number and its name (review r1, finding 9).
    expect(read.messages_shown[0]!.replies![0]).toMatchObject({ req: t.messages[0]!.req, name: r.name })
    expect(typeof (read.messages_shown[0]!.replies![0] as { req?: unknown }).req).toBe('number')
    expect(read.artifacts).toHaveLength(1)
  }, 60_000)

  it('a TL;DR that is no line: 400 naming the cap, the stored one kept; a thread moved to a task below: set where it lives now', async () => {
    const child = (await addTask({ title: 'Mulch the rose beds', project: 'Garden', parent_task_id: lead })).task.id
    await updateTaskRaw(child, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
    const posted = await api<{ thread: OrgThread }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Which mulch for the roses?' })
    expect(posted.status, JSON.stringify(posted.json)).toBe(201)
    const id = posted.json.thread.id
    expect((await api('PATCH', `/api/v1/tasks/${lead}/threads/${id}`, { reply: 'Straw, five cm deep.', state: 'answered' }, asLead)).status).toBe(200)
    const rid = (await getThread(id)).messages[0]!.replies!.find((x) => x.from === 'summary')!.id!
    expect((await api('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, tldr: 'Straw mulch' }] }, asLead)).status).toBe(200)
    for (const tldr of ['x'.repeat(401), 'Straw\nmulch']) {
      const bad = await api<{ error?: string; message?: string }>('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, tldr }] }, asLead)
      expect(bad.status, JSON.stringify(bad.json)).toBe(400)
      expect(JSON.stringify(bad.json)).toContain('400 characters')
    }
    // One id named twice (review r2, finding D): 400, never a 409 for a write that landed.
    const twice = await api('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, tldr: 'Pine straw' }, { id: rid, tldr: 'Wheat straw' }] }, asLead)
    expect(twice.status, JSON.stringify(twice.json)).toBe(400)
    expect(JSON.stringify(twice.json)).toContain(`${rid} twice`)
    // A reply-to naming a message no thread of the node holds (review r3, finding 3): 400 naming it, nothing stored.
    const nowhere = await api('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, reply_to: { thread: id, id: 'rp-0000000000ff' } }] }, asLead)
    expect(nowhere.status, JSON.stringify(nowhere.json)).toBe(400)
    expect(JSON.stringify(nowhere.json)).toContain('rp-0000000000ff')
    expect((await getThread(id)).messages[0]!.replies!.find((x) => x.id === rid)!.replyTo).toBeUndefined()
    expect((await getThread(id)).messages[0]!.replies!.find((x) => x.id === rid)!.tldr).toBe('Straw mulch')

    const moved = await api('POST', `/api/v1/tasks/${lead}/threads/${id}/move`, { to: child, why: 'The mulching task does this.' }, asLead)
    expect(moved.status, JSON.stringify(moved.json)).toBe(200)
    // Moved to the task below: the call naming the lead's node is set where the thread lives now (2026-12-21).
    const there = await api<{ thread?: { id: string } }>('POST', '/api/v1/org/thread-items', { node: lead, thread: id, replies: [{ id: rid, tldr: 'Bark mulch' }] }, asLead)
    expect(there.status, JSON.stringify(there.json)).toBe(200)
    const below = (await readThreads(child)).threads.find((t) => t.id === id)!
    expect(below.messages[0]!.replies!.find((x) => x.id === rid)!.tldr).toBe('Bark mulch')
  }, 60_000)

  it('with the switch off the door writes nothing (409) and a new message gets no number', async () => {
    await requestsSwitch(false)
    try {
      const posted = await api<{ thread: OrgThread; message: { id: string } }>('POST', `/api/v1/tasks/${lead}/threads`, { text: 'Is the hose drained for winter?' })
      expect(posted.status).toBe(201)
      const t = await getThread(posted.json.thread.id)
      expect(t.messages.find((m) => m.id === posted.json.message.id)!.n).toBeUndefined()
      expect(t.nextN).toBeUndefined()
      const off = await api<{ error?: string; code?: string }>('POST', '/api/v1/org/thread-items', { node: lead, thread: t.id, artifacts: [{ kind: 'cr', ref: 'CR-0007' }] }, asLead)
      expect(off.status, JSON.stringify(off.json)).toBe(409)
      expect((await getThread(t.id)).artifacts).toBeUndefined()
    } finally {
      await requestsSwitch(true)
    }
  }, 60_000)
})
