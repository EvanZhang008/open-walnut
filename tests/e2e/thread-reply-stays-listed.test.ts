/**
 * A card he replied to in a lead's list stays in that list until he read its answer (2026-12-12:
 * in a lead's Threads he replied on a subtask's decision card, the answer came, and at his next
 * press elsewhere the card left the list, "Nothing open yet", its answer unread; thread-popup.ts
 * poppedIndex skipped the subtask at a prefilter that did not know an unread answer lists a thread).
 *
 *   Main ... Orchard lead (Threads) ─ "Seed trays" (a subtask, Threads on, owns the thread)
 *
 * His reply goes through the lead's list (POST /tasks/:lead/threads with the thread's id), the
 * subtask's answer is filed on the thread, and the lead's GET .../threads lists it with that answer,
 * counted in its header; his Acknowledge there takes it out of the list.
 *
 * What's real: server, task store, threads store, routes, status sync. Mocked: constants, the daemon
 * file reader; the subtask's answer is filed straight into its threads (no CLI turn).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-reply-stays-listed'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { setAnswers, type OrgThread } from '../../src/core/org/threads-model.js'
import { byMessage, partAnswers } from '../../src/core/org/reply-part-answers.js'
import { readCardTags } from '../../src/lib/card-tag.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { DONE_TASK_REASONS, decidesHere, listedForHim } from '../../src/core/org/thread-view.js'
import { threadCounts, threadGroupOf } from '../../src/core/org/thread-groups.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'

let base = ''
const ids = { lead: '', sub: '', thread: '', reply: '' }
const RESULT = 'Sowed the basil in the south trays; they get the morning sun first there.'

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

type Listed = OrgThread & { owner?: { task_id: string }; shown?: boolean; counted?: boolean; group?: string }
async function leadList(): Promise<{ rows: Listed[]; count: number }> {
  const read = await api<{ threads: Listed[]; shown_count: number }>('GET', `/tasks/${ids.lead}/threads`)
  expect(read.status).toBe(200)
  return { rows: read.json.threads.filter((t) => t.id === ids.thread), count: read.json.shown_count }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const flags = { threads_pop_up: true, threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true }
  expect((await api('PUT', '/api/config', { experimental: flags })).status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow() && replyIsCardNow()).toBe(true), { timeout: 5000 })
  ids.lead = (await ensureProjectLead('Orchard')).id
  ids.sub = (await addTask({ title: 'Seed trays', project: 'Orchard', parent_task_id: ids.lead })).task.id
  await updateTaskRaw(ids.sub, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  // The subtask's decision card, waiting on him, stored as its threads file holds it.
  const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()
  ids.thread = 'th-e9b7a5100000'
  const card = {
    id: ids.thread, title: 'Basil trays', titled: true, state: 'needs', createdAt: at(60), updatedAt: at(10),
    ask: 'Which trays should the basil go in?', replyAt: at(10), replyIs: 'reply', needsAt: at(10),
    reply: 'The north trays sit by the shed and get sun only after noon; the south trays get the morning sun and dry out faster, so they need watering twice a day. I would sow in the south trays.',
    messages: [{ id: 'tm-e9b7a5100001', at: at(30), text: 'Sow the basil this week', via: 'chat', readsNothing: true }],
  }
  await fs.mkdir(path.join(WALNUT_HOME, 'org', 'threads'), { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'org', 'threads', `${ids.sub}.json`), JSON.stringify({ version: 1, taskId: ids.sub, threads: [card] }))
  await vi.waitFor(async () => expect((await readThreads(ids.sub)).threads.map((t) => t.state)).toEqual(['needs']), { timeout: 10_000 })
}, 90_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('his reply on a subtask\'s card in the lead\'s list, answered', () => {
  it('the card waits on him in the lead\'s list', async () => {
    const { rows, count } = await leadList()
    expect(rows.map((t) => t.state)).toEqual(['needs'])
    expect(count).toBeGreaterThanOrEqual(1)
  })

  it('after his reply there and the answer, the lead lists it with the answer, in To read, counted', async () => {
    const sent = await api<{ message?: { id: string } }>('POST', `/tasks/${ids.lead}/threads`, { text: 'South trays, please', thread: ids.thread })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    const mine = (await readThreads(ids.sub)).threads.find((t) => t.id === ids.thread)!.messages.find((m) => m.text === 'South trays, please')!
    expect(mine.delivery?.via).toBe(ids.lead)
    ids.reply = mine.id
    // The subtask took his reply and answered it (its turn's card line), the reply delivered.
    const now = new Date().toISOString()
    await writeThreadsFor(ids.sub, (cur) => {
      const delivered = { ...cur, threads: cur.threads.map((t) => (t.id !== ids.thread ? t : { ...t, messages: t.messages.map((m) => (m.id === ids.reply ? { ...m, delivery: { ...m.delivery!, state: 'delivered' as const, at: now, seen: now } } : m)) })) }
      const reply = `${RESULT}\n<walnut-card thread="${ids.thread}" state="answered" summary="Basil sown in the south trays."/>`
      return { file: setAnswers(delivered, byMessage(partAnswers(delivered, readCardTags(reply, { reply: true }).cards, () => true, { after: new Date(Date.parse(mine.at) - 1000).toISOString(), upTo: now }, now), { sid: 'S1', host: '__local__' })).file, out: undefined }
    })
    const stored = (await readThreads(ids.sub)).threads.find((t) => t.id === ids.thread)!
    expect(stored.messages.map((m) => ({ id: m.id, via: m.via, delivery: m.delivery, answer: m.answer?.text, part: m.answer?.part })), 'his reply delivered and answered').toContainEqual(expect.objectContaining({ id: ids.reply, answer: RESULT, part: true }))
    await vi.waitFor(async () => {
      const { rows, count } = await leadList()
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ owner: { task_id: ids.sub }, shown: true, counted: true })
      // To read, by the web's own rule (the groups OrgThreadsByState draws).
      expect(threadGroupOf(rows[0]!, listedForHim(rows).includes(rows[0]!))).toBe('read')
      expect(rows[0]!.messages.find((m) => m.id === ids.reply)?.answer?.text).toBe(RESULT)
      expect(count).toBe(1)
    }, { timeout: 10_000, interval: 300 })
  })

  it('his Acknowledge of the answer in the lead\'s list takes it out of the list', async () => {
    const t = (await leadList()).rows[0]!
    const answer = t.messages.find((m) => m.id === ids.reply)!.answer!
    const ack = await api('PATCH', `/tasks/${ids.lead}/threads/${ids.thread}`, { ack_answers: [{ id: ids.reply, at: answer.at }] })
    expect(ack.status).toBe(200)
    await vi.waitFor(async () => {
      const { rows, count } = await leadList()
      expect(rows).toEqual([])
      expect(count).toBe(0)
    }, { timeout: 10_000, interval: 300 })
  })
})

describe('the same on a subtask that completed, its decision still reading needs (review F2)', () => {
  it('the lead lists it in To read, counted, never Needs you, its row naming the reasons it may be listed for', async () => {
    const asked = new Date(Date.now() - 5_000).toISOString()
    const now = new Date().toISOString()
    await updateTaskRaw(ids.sub, { phase: 'COMPLETE', status: 'done', completed_at: now } as never, { emitEvent: true })
    const id = 'th-e9b7a5100002', reply = 'tm-e9b7a5100003'
    await writeThreadsFor(ids.sub, (cur) => {
      const t = {
        id, title: 'Basil labels', titled: true, state: 'needs', createdAt: asked, updatedAt: asked, ask: 'Which labels go on the trays?', needsAt: asked,
        options: [{ id: 'o1', label: 'Slate' }, { id: 'o2', label: 'Wood' }],
        messages: [{ id: reply, at: asked, text: 'Slate labels, please', via: 'follow-up', delivery: { state: 'delivered', at: asked, via: ids.lead, seen: asked } }],
      } as unknown as OrgThread
      const file = { ...cur, threads: [...cur.threads, t] }
      const card = `Slate labels are on the south trays now.\n<walnut-card thread="${id}" state="answered" summary="Slate labels on."/>`
      const answered = setAnswers(file, byMessage(partAnswers(file, readCardTags(card, { reply: true }).cards, () => true, { after: new Date(Date.parse(asked) - 1000).toISOString(), upTo: now }, now), { sid: 'S1', host: '__local__' })).file
      // Its state as the task left it when it completed: still asking him.
      return { file: { ...answered, threads: answered.threads.map((x) => (x.id === id ? { ...x, state: 'needs' as const } : x)) }, out: undefined }
    })
    await vi.waitFor(async () => {
      const read = await api<{ threads: Listed[]; shown_count: number }>('GET', `/tasks/${ids.lead}/threads`)
      expect(read.status).toBe(200)
      const below = read.json.threads.filter((t) => !!t.owner)
      const row = below.find((t) => t.id === id)
      expect(row, JSON.stringify({ below: below.map((t) => t.id), stored: (await readThreads(ids.sub)).threads.find((t) => t.id === id) })).toBeDefined()
      expect(row).toMatchObject({ state: 'needs', owner: { task_id: ids.sub }, above: [...DONE_TASK_REASONS], shown: true, counted: true })
      expect(threadGroupOf(row!, listedForHim(below).includes(row!))).toBe('read')
      expect(threadCounts(below)).toMatchObject({ needs: 0, below: 1 })
      expect(read.json.shown_count).toBe(1)
      // No client is handed a choice to press on it (the phone and an older page do not read `above`).
      expect(row).not.toHaveProperty('options')
    }, { timeout: 10_000, interval: 300 })
  })

  it('the one-thread read gives the same row: the reasons it may be listed for, no choices, To read (review 2, R1)', async () => {
    // The read the page makes for a card it holds after his press (the list no longer has it) and the answer of a write.
    const one = await api<{ thread: Listed }>('GET', `/tasks/${ids.lead}/threads/th-e9b7a5100002`)
    expect(one.status).toBe(200)
    const row = one.json.thread
    expect(row).toMatchObject({ id: 'th-e9b7a5100002', state: 'needs', owner: { task_id: ids.sub }, above: [...DONE_TASK_REASONS] })
    expect(row).not.toHaveProperty('options')
    expect(decidesHere(row)).toBe(false)
    expect(threadGroupOf(row, listedForHim([row]).includes(row))).toBe('read')
    // The stored thread keeps its choices: only the row above leaves them out.
    expect((await readThreads(ids.sub)).threads.find((t) => t.id === 'th-e9b7a5100002')?.options).toHaveLength(2)
  })
})
