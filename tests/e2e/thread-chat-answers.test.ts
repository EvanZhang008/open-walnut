/**
 * The chat's own answer filed under a message of his that stands on a card with nothing under it, through the route
 * (POST /org/threads-one-shape, step `chat_answers`; src/core/org/thread-chat-answers.ts): the server reads the words from
 * the session's chat at the time named, counts first, writes them read, and takes them back whole.
 *
 * Real server, store, routes and transcript read; only the Claude CLI is mocked. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-chat-answers'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { chat, writeChat } from '../helpers/reply-turn-chat.js'

const SID = '77777777-6666-4777-8888-eeeeeeeeeee1', CARD = 'th-c10000000001', OTHER = 'th-c10000000002'
const SHAPE = '/api/v1/org/threads-one-shape'
const ANSWER = 'Six hours of sun a day.\n\nSo the tomatoes go in **row four**.'
type Raw = Record<string, any>
const call = async (body: unknown): Promise<{ status: number; body: Raw }> => { const r = await fetch(`${chat.base}${SHAPE}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as Raw } }
const line = (id: string) => `<walnut-card thread="${id}" state="wip" latest="Row four"/>`
let rows: Record<'his' | 'answer' | 'both' | 'work', string>

const card = async () => (await readThreads(chat.leadId)).threads.find((t) => t.id === CARD)! as unknown as Raw
const message = (n: number, at: string, more: Raw = {}): Raw => ({ id: `tm-c1000000000${n}`, at, text: `Question ${n}?`, via: 'chat', sid: SID, readsNothing: true, req: n, round: 'A', n, ...more })
const MINE = 'tm-c10000000001', DONE = 'tm-c10000000002'
const item = (at: string, over: Raw = {}): Raw => ({ thread: CARD, message: MINE, at, ...over })
const dry = async (...items: Raw[]) => (await call({ step: 'chat_answers', dry_run: true, chat: items })).body

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  chat.sid = SID; chat.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  expect((await fetch(`${chat.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_requests: true, threads_reply_is_card: true, threads_card_stream: true, threads_reply_tag: true } }) })).status).toBe(200)
  chat.leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, chat.leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  await writeChat([{ type: 'user', text: 'Question 1?' }])
  await writeChat([{ type: 'assistant', text: 'Reading the bed plan.', op: 'task_get', call: 'c1' }])
  await writeChat([{ type: 'assistant', text: `${ANSWER}\n\n<walnut-card open="${CARD}"/>\n${line(CARD)}\n<walnut-about tasks="none"/>` }])
  await writeChat([{ type: 'user', text: 'And the posts?' }])
  await writeChat([{ type: 'assistant', text: `The sun is fine.\n\n<walnut-card open="${OTHER}"/>\nThe posts are in.\n${line(OTHER)}\n${line(CARD)}` }])
  const file = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME), `${SID}.jsonl`)
  const [his, work, answer, , both] = (await fs.readFile(file, 'utf8')).trim().split('\n').map((l) => (JSON.parse(l) as { timestamp: string }).timestamp)
  rows = { his: his!, work: work!, answer: answer!, both: both! }
  const old = { name: 'A1', id: 'rp-c10000000001', n: 3, from: 'answer', kind: 'answer', at: his, filedAt: his, text: 'The posts are in.', acted: { at: his, how: 'ack', by: 'human' } }
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${chat.leadId}.json`), JSON.stringify({ version: 1, taskId: chat.leadId, threads: [
    { id: CARD, title: 'The big bed', titled: true, state: 'working', by: `task:${chat.leadId}`, tno: 1, nextN: 9, createdAt: his, updatedAt: his, messages: [message(1, his!), message(2, his!, { replies: [old] })] },
  ] }))
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the chat\'s own answer, filed under the message it answered', () => {
  it('is counted first, filed whole and read at its own time with nothing new for him, and taken back whole', async () => {
    const was = await card(), unread = status5Of(was as never, Date.now()).messages
    const plan = await dry(item(rows.answer))
    expect(plan.chat_answers).toEqual({ filed: [{ node: chat.leadId, thread: CARD, message: MINE, reply: expect.stringMatching(/^rp-/), characters: ANSWER.length }], refused: [] })
    expect([plan.not_adding_up.count, plan.after.messages - plan.before.messages, plan.after.unread - plan.before.unread]).toEqual([0, 1, 0])
    expect(JSON.stringify(plan)).not.toContain('tomatoes')
    expect(await card()).toEqual(was)

    const wrote = (await call({ step: 'chat_answers', dry_run_at: plan.at })).body
    expect([wrote.nodes.written, wrote.not_adding_up.count]).toEqual([1, 0])
    const is = await card()
    expect(is.messages[0].replies).toEqual([expect.objectContaining({ kind: 'answer', text: ANSWER, at: rows.answer, filedAt: rows.answer, sid: SID, n: 9, acted: { at: rows.answer, how: 'legacy' } })])
    expect([is.updatedAt, is.messages[1]]).toEqual([was.updatedAt, was.messages[1]])
    expect(status5Of(is as never, Date.now()).messages.unread).toEqual(unread.unread)
    // A second run finds it answered.
    expect((await dry(item(rows.answer))).chat_answers.refused).toMatchObject([{ message: MINE, why: 'has_answer' }])

    const back = (await call({ restore: 'all', step: 'chat_answers', dry_run: true })).body
    expect((await call({ restore: 'all', step: 'chat_answers', dry_run_at: back.at })).status).toBe(200)
    expect((await card()).messages).toEqual(was.messages)
  }, 60_000)

  it('is refused with why, where the words are not certain', async () => {
    const later = new Date(Date.parse(rows.answer) + 1).toISOString()
    const plan = await dry(item(rows.answer, { message: 'tm-c10000000009' }), item(rows.answer, { message: DONE }), item('soon'), item(rows.his), item(rows.work), item(later), item(rows.both), item(rows.answer, { thread: 'th-c1000000000f' }))
    expect(plan.chat_answers.filed).toEqual([])
    expect(plan.chat_answers.refused.map((x: Raw) => x.why)).toEqual(['no_thread', 'message_not_found', 'has_answer', 'bad_time', 'before_message', 'no_words_then', 'no_words_then', 'names_another_card'])
  }, 60_000)

  it('takes a full list, for its own dry run alone', async () => {
    const one = item(rows.answer)
    for (const o of [{}, { chat: [] }, { chat: [{ thread: CARD, message: MINE }] }, { chat: [{ ...one, reply: 'rp-1' }] }, { dry_run: false, chat: [one] }, { step: 'said_once', chat: [one] }]) {
      const r = await call({ dry_run: true, step: 'chat_answers', ...o })
      expect([r.status, r.body.error?.code], JSON.stringify(o)).toEqual([400, 'bad_input'])
    }
  })
})
