/**
 * The chat's own answer filed under a message of his that stands on a card with nothing under it, through the route
 * (POST /org/threads-one-shape, step `chat_answers`; src/core/org/thread-chat-answers.ts): the server reads the words from
 * the session's chat at the time named, counts first, writes them read, and takes them back whole.
 *
 * Real server, store, routes and transcript read; only the Claude CLI is mocked. Invented garden data.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
import { waitsForAnswer } from '../../src/core/org/thread-answer-facts.js'
import { settleVerdict } from '../../src/core/org/thread-settle.js'
import { answerMark } from '../../src/core/org/answer-mark.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { chat, writeChat } from '../helpers/reply-turn-chat.js'

const SID = '77777777-6666-4777-8888-eeeeeeeeeee1', CARD = 'th-c10000000001', OTHER = 'th-c10000000002'
const SHAPE = '/api/v1/org/threads-one-shape'
const ANSWER = 'Six hours of sun a day.\n\nSo the tomatoes go in **row four**.'
type Raw = Record<string, any>
const call = async (body: unknown): Promise<{ status: number; body: Raw }> => { const r = await fetch(`${chat.base}${SHAPE}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, body: await r.json() as Raw } }
const line = (id: string) => `<walnut-card thread="${id}" state="wip" latest="Row four"/>`
let rows: Record<'his' | 'answer' | 'both' | 'work' | 'yes' | 'yesAgain', string>

const card = async () => (await readThreads(chat.leadId)).threads.find((t) => t.id === CARD)! as unknown as Raw
const message = (n: number, at: string, more: Raw = {}): Raw => ({ id: `tm-c1000000000${n}`, at, text: `Question ${n}?`, via: 'chat', sid: SID, readsNothing: true, req: n, round: 'A', n, ...more })
const MINE = 'tm-c10000000001', DONE = 'tm-c10000000002'
const item = (at: string, over: Raw = {}): Raw => ({ thread: CARD, message: MINE, at, ...over })
const dry = async (...items: Raw[]) => (await call({ step: 'chat_answers', dry_run: true, chat: items })).body

/** The card as an older turn left it: `messages` as given, stored anew. */
const lay = async (messages: Raw[]) => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads'), his = rows.his
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${chat.leadId}.json`), JSON.stringify({ version: 1, taskId: chat.leadId, threads: [
    { id: CARD, title: 'The big bed', titled: true, state: 'answered', by: `task:${chat.leadId}`, tno: 1, nextN: 9, createdAt: his, updatedAt: his, messages },
  ] }))
}
/** An hour before his message. */
const early = (): string => new Date(Date.parse(rows.his) - 3_600_000).toISOString()
const old = (over: Raw = {}): Raw => ({ name: 'A1', id: 'rp-c10000000001', n: 3, from: 'answer', kind: 'answer', at: early(), filedAt: early(), text: 'The posts are in.', acted: { at: early(), how: 'ack', by: 'human' }, ...over })
/** His other message, answered long ago. */
const settled = (n: number, r: Raw): Raw => message(n, early(), { replies: [r], answer: { text: r.text, at: r.at }, answerFiled: answerMark(r as never), ...(r.acted ? { readAt: r.at } : {}) })
const file = async (...items: Raw[]) => { const plan = await dry(...items); expect(plan.not_adding_up).toEqual({ count: 0, first: [], more: 0 }); return { plan, wrote: (await call({ step: 'chat_answers', dry_run_at: plan.at })).body } }
const undo = async () => { const back = (await call({ restore: 'all', step: 'chat_answers', dry_run: true })).body; expect((await call({ restore: 'all', step: 'chat_answers', dry_run_at: back.at })).status).toBe(200) }
const waits = (t: Raw): string[] => t.messages.filter((m: Raw) => waitsForAnswer(t as never, m as never)).map((m: Raw) => m.id)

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
  await writeChat([{ type: 'user', text: 'Is the hose long enough?' }])
  await writeChat([{ type: 'assistant', text: 'Yes.' }])
  await writeChat([{ type: 'user', text: 'And the ladder?' }])
  await writeChat([{ type: 'assistant', text: 'Yes.' }])
  const file = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(WALNUT_HOME), `${SID}.jsonl`)
  const [his, work, answer, , both, , yes, , yesAgain] = (await fs.readFile(file, 'utf8')).trim().split('\n').map((l) => (JSON.parse(l) as { timestamp: string }).timestamp)
  rows = { his: his!, work: work!, answer: answer!, both: both!, yes: yes!, yesAgain: yesAgain! }
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

beforeEach(() => lay([message(1, rows.his), settled(2, old())]))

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

    await undo()
    expect((await card()).messages).toEqual(was.messages)
  }, 60_000)

  it('is his message\'s answer as a write of the node makes it, so the card can close', async () => {
    await lay([settled(2, old()), message(1, rows.his)])
    const was = await card(), closes = async (): Promise<Raw> => settleVerdict(await card() as never, await readThreads(chat.leadId), { now: Date.now() })
    expect([waits(was), await closes()]).toEqual([[MINE], { closes: false, why: 'unanswered' }])
    await file(item(rows.answer))
    const is = await card()
    expect(is.messages[1]).toMatchObject({ answer: { text: ANSWER, at: rows.answer, sid: SID }, answerFiled: answerMark({ at: rows.answer, text: ANSWER }) })
    expect([waits(is), (await closes()).closes]).toEqual([[], true])
    await undo()
    const [, m] = (await card()).messages
    expect([m.answer, m.answerFiled, m.readAt, m.replies]).toEqual([undefined, undefined, undefined, undefined])
  }, 60_000)

  it('is stored once for two of his messages it answered, under the newest, naming the other', async () => {
    await lay([message(1, rows.his), settled(2, old()), message(3, rows.his)])
    const was = await card(), THIRD = 'tm-c10000000003', { plan } = await file(item(rows.answer), item(rows.answer, { message: THIRD }))
    expect(plan.chat_answers.filed.map((x: Raw) => [x.message, x.characters])).toEqual([[MINE, 0], [THIRD, ANSWER.length]])
    const is = await card(), holds = is.messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.text === ANSWER).map((r: Raw) => [m.id, r.for]))
    expect([holds, waits(is), is.nextN]).toEqual([[[THIRD, [1]]], [], 10])
    expect([0, 2].map((i) => is.messages[i].answer.text)).toEqual([ANSWER, ANSWER])
    await undo()
    expect((await card()).messages).toEqual(was.messages)
  }, 60_000)

  it('is only linked where its words stand on the card already, read or not as they are', async () => {
    const end = new Date(Date.parse(rows.answer) + 2_000).toISOString(), { acted: _read, ...unread } = old({ text: ANSWER, at: end, filedAt: end })
    await lay([message(1, rows.his), settled(2, unread)])
    const was = await card(), { plan } = await file(item(rows.answer)), is = await card()
    expect([plan.chat_answers.filed, plan.after.messages - plan.before.messages, plan.after.unread - plan.before.unread]).toEqual([[expect.objectContaining({ message: MINE, reply: unread.id, characters: 0 })], 0, 0])
    expect([is.messages[0].replies, is.messages[1].replies, waits(is), is.nextN]).toEqual([undefined, [{ ...was.messages[1].replies[0], for: [1] }], [], was.nextN])
    await undo()
    expect((await card()).messages).toEqual(was.messages)
  }, 60_000)

  it('is not the same words of another time: an old "Yes." stays another question\'s, and two of them are two answers', async () => {
    const THIRD = 'tm-c10000000003', yes = (t: Raw) => t.messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => [r.text, r.at, r.for]))
    // One from before he asked, one after he asked but of another turn.
    for (const at of [early(), new Date(Date.parse(rows.yes) + 120_000).toISOString()]) {
      const other = old({ text: 'Yes.', at, filedAt: at })
      await lay([settled(2, other), message(1, rows.his)])
      await file(item(rows.yes))
      expect(yes(await card()), at).toEqual([[['Yes.', at, undefined]], [['Yes.', rows.yes, undefined]]])
      await undo()
    }
    await lay([message(1, rows.his), message(3, rows.his)])
    await file(item(rows.yes), item(rows.yesAgain, { message: THIRD }))
    const is = await card()
    expect([yes(is), is.messages.map((m: Raw) => m.answer.at)]).toEqual([[[['Yes.', rows.yes, undefined]], [['Yes.', rows.yesAgain, undefined]]], [rows.yes, rows.yesAgain]])
    await undo()
  }, 60_000)

  it('is refused where the words stand as news of the work, which answers nothing', async () => {
    await lay([settled(2, old({ at: early(), filedAt: early() })), message(1, rows.his, { replies: [old({ id: 'rp-c10000000005', n: 5, kind: 'update', told: true, text: ANSWER, at: rows.answer, filedAt: rows.answer, acted: { at: rows.answer, how: 'told' } })] })])
    const was = await card(), plan = await dry(item(rows.answer))
    expect([plan.chat_answers, await card()]).toEqual([{ filed: [], refused: [expect.objectContaining({ message: MINE, why: 'still_waits' })] }, was])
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
