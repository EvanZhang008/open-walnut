/**
 * The phone's Acknowledge on one of several unread replies, through the real server (2026-12-25: it named his
 * message and a time, and the server read every older reply under it too). `GET /api/v1/status` says
 * `thread-ack-by-name`; the press names each reply its box draws (`ack_replies`, ios WalnutAPIThreads.swift
 * ackAnswersBody), only those are read, and its Undo (`unack` with the names the record holds) gives them
 * back. With threads_request_response on and off: the phone asks the capability, never the switch.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-ack-by-name'))

import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { conversationStatusNow } from '../../src/core/org/conversation-status-switch.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'

let base = ''
let leadId = ''
const TWICE = { true: 'th-0000000ac901', false: 'th-0000000ac902' }
const SAID = ['One of three beds gets the noon water.', 'Two of three beds get it.', 'The pipe for the last bed is on order.', 'All three beds get the noon water.']

interface Reply { id: string; name: string; at: string; text: string }
interface Shown { status5: { messages: Record<string, string> }; ackUndo?: Array<{ at: string; boxes: string[] }>; messages: Held[]; opener?: Held }
interface Held { id: string; req: number; replies?: Reply[] }
const url = (id: string) => `${base}/api/v1/tasks/${leadId}/threads/${id}`
const read = async (id: string) => ((await (await fetch(url(id))).json()) as { thread: Shown }).thread
const press = (id: string, body: object) => fetch(url(id), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
/** Each reply of the thread with its request's number, as the phone lists them. */
const replies = (t: Shown) => [...(t.opener ? [t.opener] : []), ...t.messages].flatMap((m) => (m.replies ?? []).map((r) => ({ ...r, req: m.req })))
const unread = (t: Shown) => replies(t).filter((r) => t.status5.messages[r.id] === 'read').map((r) => r.text)

async function thread(): Promise<{ id: string; t: Shown }> {
  const tick = () => new Promise((r) => setTimeout(r, 4))
  const id = (await store.fileThreadMessage(leadId, { text: `Can all three beds get water at noon? ${Math.random()}`, via: 'chat', at: new Date().toISOString() })).thread.id
  for (const reply of SAID) { await tick(); await store.patchThread(leadId, id, { reply, state: 'answered' } as never, `task:${leadId}`) }
  const t = await read(id)
  expect(unread(t), JSON.stringify(t)).toEqual(SAID)
  return { id, t }
}

beforeAll(async () => {
  leadId = (await ensureProjectLead('Allotment')).id
  // One reply filed under both of his questions, as older writers stored it: each its own name there.
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  const asked = (k: number, on: boolean) => ({ id: `tm-0000ac${k}0${on ? 1 : 2}`, at: ago(30 - k), text: k === 1 ? 'Is the gate dry?' : 'And the fence?', via: 'chat', req: (on ? 90 : 94) + k,
    replies: [{ name: 'A1', at: ago(10), filedAt: ago(10), text: 'Both are dry.', kind: 'update', from: 'answer' }] })
  const twice = (id: string, on: boolean) => ({ id, title: `The gate and the fence ${on}`, state: 'answered', createdAt: ago(40), updatedAt: ago(10), by: `task:${leadId}`, messages: [asked(1, on), asked(2, on)] })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [twice(TWICE.true, true), twice(TWICE.false, false)] }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)
afterAll(async () => { await stopServer() })

it('the server says it reads one reply by its name', async () => {
  expect(((await (await fetch(`${base}/api/v1/status`)).json()) as { capabilities: string[] }).capabilities).toContain('thread-ack-by-name')
})

describe.each([true, false])('threads_request_response %s', (on) => {
  beforeAll(async () => {
    const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_requests: true, threads_reply_said: true, threads_conversation_status: true, threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true, threads_request_response: on } }) })
    expect(put.status).toBe(200)
    await vi.waitFor(() => { expect([threadsRequestsNow(), conversationStatusNow(), requestResponseNow()]).toEqual([true, true, on]) }, { timeout: 5000 })
  })

  it('a press on one of four unread replies reads that one alone, and its Undo gives it back', async () => {
    for (const k of SAID.keys()) {
      const { id, t } = await thread()
      const r = replies(t).find((x) => x.text === SAID[k])!
      const res = await press(id, { ack_replies: [{ req: r.req, name: r.name, words: r.text }] })
      expect(res.status).toBe(200)
      const after = await read(id)
      expect(unread(after), `pressed ${r.name}`).toEqual(SAID.filter((_, i) => i !== k))
      const record = after.ackUndo!.at(-1)!
      expect(record.boxes, 'the name the phone knows its box by').toEqual([`#${r.req} ${r.name}`])
      expect((await press(id, { unack: record })).status).toBe(200)
      expect(unread(await read(id))).toEqual(SAID)
    }
  })

  // Phone builds up to 357 ask for `thread-ack-by-reply` and name the reply by its id, with the time it was said.
  it('the older phone: each reply of the list has an id and a key, a press on one reads that one alone, its Undo gives it back', async () => {
    const status = (await (await fetch(`${base}/api/v1/status`)).json()) as { capabilities: string[] }
    expect(status.capabilities).toContain('thread-ack-by-reply')
    for (const k of SAID.keys()) {
      const { id, t } = await thread()
      expect(replies(t).every((r) => r.id.startsWith('rp-')), 'one reply with no id and that phone draws the old boxes').toBe(true)
      const r = replies(t).find((x) => x.text === SAID[k])!
      expect((await press(id, { ack_answers: [{ id: r.id, at: r.at }] })).status).toBe(200)
      const after = await read(id)
      expect(unread(after), `pressed ${r.name}`).toEqual(SAID.filter((_, i) => i !== k))
      const record = after.ackUndo!.at(-1)!
      expect(record.boxes, 'the id that phone knows its box by').toEqual([r.id])
      expect((await press(id, { unack: record })).status).toBe(200)
      expect(unread(await read(id))).toEqual(SAID)
    }
  })

  it('the older phone: Acknowledge all names every reply it draws and leaves none unread', async () => {
    const { id, t } = await thread()
    expect((await press(id, { ack_answers: replies(t).map((r) => ({ id: r.id, at: r.at })) })).status).toBe(200)
    expect(unread(await read(id))).toEqual([])
  })

  it('Acknowledge all takes more than a hundred names; past the limit it says there are too many, and nothing is read', async () => {
    const { id, t } = await thread()
    const names = replies(t).map((r) => ({ id: r.id, at: r.at }))
    const pad = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `rp-0000ad${i}`, at: names[0]!.at }))
    const over = await press(id, { ack_answers: [...names, ...pad(1000)] })
    expect(over.status).toBe(400)
    expect(JSON.stringify(await over.json())).toContain('too_many')
    expect(unread(await read(id))).toEqual(SAID)
    expect((await press(id, { ack_answers: [...names, ...pad(200)] })).status).toBe(200)
    expect(unread(await read(id))).toEqual([])
  })

  it('one reply filed under two of his messages: a press naming both, its Undo, and his words on it read both', async () => {
    const id = TWICE[`${on}`], t = await read(id), both = replies(t)
    expect(unread(t), JSON.stringify(t)).toEqual(['Both are dry.', 'Both are dry.'])
    expect((await press(id, { ack_replies: both.map((r) => ({ req: r.req, name: r.name, words: r.text })) })).status).toBe(200)
    const after = await read(id), record = after.ackUndo!.at(-1)!
    expect(unread(after)).toEqual([])
    expect([...record.boxes].sort()).toEqual(both.map((r) => `#${r.req} ${r.name}`).sort())
    expect((await press(id, { unack: record })).status).toBe(200)
    expect(unread(await read(id))).toEqual(['Both are dry.', 'Both are dry.'])
    // His Reply names the one its box draws: the copy never comes back as news.
    await store.fileThreadMessage(leadId, { text: 'Then paint the gate first, please.', via: 'follow-up', at: new Date().toISOString(), threadId: id, re: t.messages[1]!.id, reAt: both[1]!.at, reReplies: [both[1]!.name] } as never)
    expect(unread(await read(id))).toEqual([])
  })

  it('a reply that says other words than his card drew stays unread, and the answer says so', async () => {
    const { id, t } = await thread()
    const r = replies(t)[0]!
    const res = await press(id, { ack_replies: [{ req: r.req, name: r.name, words: 'The beds were dry.' }] })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { skipped?: unknown }).skipped).toEqual([{ id: `#${r.req} ${r.name}`, code: 'thread_changed' }])
    expect(unread(await read(id))).toEqual(SAID)
  })
})
