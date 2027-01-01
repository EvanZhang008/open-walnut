/**
 * One answer stored twice, under two requests of his, made one message (src/core/org/thread-one-of-two.ts, the step
 * `one_of_two` of thread-one-shape-run.ts): under the newest of the two, naming the other, read as the two were, no word
 * lost, counted first and taken back whole. On both stores. A temp home; invented garden data.
 */
import { withoutRequests } from '../../helpers/without-requests.js'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-one-of-two'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { exchangesOf } from '../../../src/core/org/thread-view.js'
import { unreadReplyOf } from '../../../src/core/org/thread-answer-facts.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-b', BY = `task:${N}` as const, T = 'th-00000000000c'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const SAID = 'The beans go in after the last frost, two to a pole, and the poles stand eight feet apart.'
const PRESSED = { at: at(50), how: 'ack', by: 'human' }

const reply = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ name: 'A1', id: rp(n), n: n + 50, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', by: BY, ...more })
const his = (n: number, replies: Raw[] = [], more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text: `Question ${n}?`, via: 'chat', req: n, round: 'A', n, ...(replies.length ? { replies, answer: { text: replies[0]!.text, at: replies[0]!.at }, answerFiled: answerMark(replies[0] as never) } : {}), ...more })
/** The answer under request 1 and again under request 2, with another answer beside each. */
const beans = (one: Raw = {}, two: Raw = {}, more: Raw = {}): Raw => ({
  id: T, title: 'Beans', titled: true, state: 'answered', by: BY, tno: 1, nextN: 90, createdAt: at(0), updatedAt: at(60),
  messages: [his(1, [reply(1, 20, SAID, one)]), his(2, [reply(2, 20, SAID, two)]), his(3, [reply(3, 30, 'The compost is in.')])], ...more })
const PAIR = { thread: T, reply: rp(1), other: rp(2) }

const stored = async (): Promise<Raw> => structuredClone((withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads[0])
const dry = (...pairs: Array<Partial<typeof PAIR>>) => runOneShape({ dryRun: true, step: 'one_of_two', pairs: pairs.map((x) => ({ ...PAIR, ...x })) })
const step = async (...pairs: Array<Partial<typeof PAIR>>) => { const plan = await dry(...pairs); return { plan, wrote: await runOneShape({ dryRunAt: plan.at, step: 'one_of_two' }) } }
const undo = async () => takeOneShapeBack('all', { step: 'one_of_two', dryRunAt: (await takeOneShapeBack('all', { step: 'one_of_two', dryRun: true })).at })
const says = (t: Raw) => t.messages.flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.text === SAID).map((r: Raw) => ({ under: m.req, id: r.id, for: r.for })))
const read = async () => { const t = (await readThreads(N)).threads[0]!, s = status5Of(t as never, Date.now()); return { status: s.messages, waits: s.unanswered ?? [], older: exchangesOf(t as never).filter((x) => unreadReplyOf(x)).map((x) => x.messages.at(-1)!.id) } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  })
  const put = async (t: Raw) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it.each([['the older first', {}], ['the newer first', { reply: rp(2), other: rp(1) }]])('named %s: one message under the newest, naming the other; nothing else moves, and it goes back', async (_what, pair) => {
    await put(beans())
    const was = await stored(), before = await read(), plan = await dry(pair)
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    expect(plan.one_of_two).toEqual({ made_one: [{ node: N, thread: T, stays: rp(2), gone: rp(1), answers: [1, 2], read: 'unread' }], refused: [] })
    expect([plan.not_adding_up.count, plan.nodes.to_write, plan.after]).toEqual([0, 1, { ...plan.before, messages: plan.before.messages - 1, unread: plan.before.unread - 1, characters: plan.before.characters - SAID.length, requests_wip: plan.after.requests_wip }])
    expect(JSON.stringify(plan)).not.toMatch(/beans|frost|compost/i)
    const wrote = await runOneShape({ dryRunAt: plan.at, step: 'one_of_two' })
    expect([wrote.after, wrote.one_of_two, wrote.not_adding_up.count]).toEqual([plan.after, plan.one_of_two, 0])
    const want = structuredClone(was)
    want.messages[0].replies = []
    want.messages[1].replies[0].for = [1]
    want.messages[1].replies[0].tookIds = [rp(1)] // a card in the chat that names the one that went finds this one
    const is = await stored()
    if (!is.messages[0].replies) delete want.messages[0].replies
    expect(withoutRequests(is)).toEqual(withoutRequests(want))
    const now = await read()
    expect([now.waits, now.status[rp(2)], now.status[rp(3)]]).toEqual([before.waits, 'read', before.status[rp(3)]])
    expect((await undo()).after).toEqual(plan.before)
    expect(await stored()).toEqual(was)
  })

  it.each([
    ['he pressed on the older', { acted: PRESSED }, {}, 'handled'], ['he pressed on the newer', {}, { acted: PRESSED }, 'handled'], ['he pressed on both', { acted: PRESSED }, { acted: PRESSED }, 'handled'],
    ['the older is his to read, the newer handled by the node', {}, { acted: { at: at(40), how: 'done' } }, 'unread'], ['the older handled by the node, the newer his to read', { acted: { at: at(40), how: 'done' } }, {}, 'unread'],
  ] as const)('%s: it reads as the two did', async (_what, one, two, as) => {
    await put(beans(one, two))
    const { plan, wrote } = await step({}), t = await stored(), r = t.messages[1].replies[0], now = await read()
    expect([plan.one_of_two!.made_one[0]?.read, wrote.not_adding_up.count, says(t)]).toEqual([as, 0, [{ under: 2, id: rp(2), for: [1] }]])
    expect(now.status[rp(2)] === 'read').toBe(as === 'unread')
    if (as === 'handled') { expect(r.acted).toEqual(PRESSED); expect(now.older).not.toContain(tm(2)) }
    expect(now.waits).toEqual([])
    await undo()
    expect((await stored()).messages[0].replies[0].id).toBe(rp(1))
  })

  it('the next writes file nothing of it again, also from a slot no mark says was filed', async () => {
    const t = beans(); delete t.messages[0].answerFiled
    await put(t); await step({})
    await patchThread(N, T, { title: 'The beans' }, BY)
    await patchThread(N, T, { latest: 'In the ground.' } as never, BY)
    expect(says(await stored())).toEqual([{ under: 2, id: rp(2), for: [1] }])
  })

  it('one that answers none of his gives way, and its request is not named', async () => {
    await put(beans({}, { from: 'summary', kind: 'update', noAnswer: true }))
    await step({})
    expect(says(await stored())).toEqual([{ under: 1, id: rp(1), for: undefined }])
  })

  // His message 1 and 3 asked it again (the newest holds the one with a TL;DR); under 2 a slot written again put it, over its first answer.
  const corrected = (newest: Raw = {}, older: Raw = {}): Raw => beans({}, {}, { messages: [
    his(1), his(2, [reply(4, 15, 'The beans go in now.', { acted: { at: at(18), how: 'reply' } }), reply(1, 20, SAID, { name: 'A2', replaces: 'A1', sid: '5e55104a-0000-4000-8000-0000000b0a01', host: '__local__', ...older })], { answer: { text: SAID, at: at(20) }, answerFiled: answerMark({ text: SAID, at: at(20) }) }),
    his(3, [reply(2, 20, SAID, { from: 'summary', for: [1], write: 'w-1', tldr: 'After the frost.', ...newest })]),
  ] })

  it('one that corrects an answer stays by the answer it corrects, names the newer request too, and that answer is still told as replaced', async () => {
    await put(corrected())
    const was = await stored(), before = await read(), { plan, wrote } = await step({}), t = await stored()
    expect(plan.one_of_two).toEqual({ made_one: [{ node: N, thread: T, stays: rp(1), gone: rp(2), answers: [1, 3, 2], read: 'unread' }], refused: [] })
    expect([says(t), wrote.not_adding_up.count]).toEqual([[{ under: 2, id: rp(1), for: [1, 3] }], 0])
    expect(withoutRequests(t.messages[1].replies[0])).toEqual(withoutRequests(was.messages[1].replies[0]))
    expect(withoutRequests(t.messages[1].replies[1])).toEqual({ ...withoutRequests(was.messages[1].replies[1]), for: [1, 3], tldr: 'After the frost.', tookIds: [rp(2)] })
    const now = await read()
    expect([now.waits, now.status[rp(1)], now.status[rp(4)]]).toEqual([before.waits, 'read', before.status[rp(4)]])
    // The next writes leave it there.
    await patchThread(N, T, { title: 'The beans' }, BY)
    expect(says(await stored())).toEqual([{ under: 2, id: rp(1), for: [1, 3] }])
    await undo()
    expect(withoutRequests((await stored()).messages[2].replies[0])).toEqual(withoutRequests(was.messages[2].replies[0]))
  })

  it('a correction of an answer that is not there says nothing: the newest stays', async () => {
    await put(corrected({}, { replaces: 'A7' }))
    expect((await dry({})).one_of_two).toMatchObject({ made_one: [{ stays: rp(2), gone: rp(1), answers: [1, 2, 3] }], refused: [] })
  })

  it('one whose staying message was corrected since stays two: what he has as current goes behind no correction', async () => {
    const t = corrected()
    t.messages[1].replies.push(reply(5, 25, 'The beans go in a week later.', { name: 'A3', replaces: 'A2' }))
    await put(t)
    expect((await dry({})).one_of_two).toMatchObject({ made_one: [], refused: [{ why: 'corrected' }] })
  })

  it('two that each correct an answer of their own request, by the same name too, stay two', async () => {
    const t = corrected({ name: 'A2', replaces: 'A1' })
    t.messages[2].replies.unshift(reply(5, 16, 'Three to a pole.', { acted: { at: at(18), how: 'reply' } }))
    await put(t)
    expect((await dry({})).one_of_two).toMatchObject({ made_one: [], refused: [{ why: 'holds_more' }] })
  })

  // `for` names no request of another node: the two stay, and the step `settled` marks one of them handled, the other still his to read.
  it.each([['filed later', 21, { in: rp(2) }], ['of one time', 20, {}]])("one under another node's request stays two, and `settled` leaves one of them to read (%s)", async (_what, filed, by) => {
    const t = beans({}, {}, { messages: [
      his(9, [reply(4, 15, 'The beans go in now.', { name: 'A1', acted: { at: at(18), how: 'reply' } }), reply(1, 20, SAID, { name: 'A2', replaces: 'A1' })], { reqNode: 'bed-z', answer: { text: SAID, at: at(20) }, answerFiled: answerMark({ text: SAID, at: at(20) }) }),
      his(10, [reply(2, 20, SAID, { from: 'summary', tldr: 'After the frost.', filedAt: at(filed) })]),
    ] })
    await put(t)
    expect((await dry({})).one_of_two!.refused.map((x) => x.why)).toEqual(['another_node'])
    const was = await stored(), before = await read()
    const plan = await runOneShape({ dryRun: true, step: 'settled', settle: [{ thread: T, reply: rp(1), ...by }] }), wrote = await runOneShape({ dryRunAt: plan.at, step: 'settled' })
    expect([plan.settled!.marked.map((x) => x.reply), plan.settled!.refused, wrote.after.unread, wrote.not_adding_up.count]).toEqual([[rp(1)], [], plan.before.unread - 1, 0])
    const is = await stored(), now = await read()
    expect([is.messages[0].replies[1].replaces, is.messages[1]]).toEqual(['A1', was.messages[1]])
    expect([before.status[rp(2)], now.status[rp(2)], now.status[rp(1)] === 'read', now.waits]).toEqual(['read', 'read', false, before.waits])
  })

  // As a line with continues="#1" and its turn's end stored it (one-answer-two-lines.test.ts): the older line of the Request holds the turn's own copy.
  const ACKED = { acted: PRESSED }, lines = (older: Raw = {}, newest: Raw = {}, more: Raw[] = []): Raw => beans({}, {}, { messages: [
    his(1, [reply(1, 20, SAID, { name: 'A2', said: true, placed: true, sid: 'sess-bed', host: 'shed', ...older })], { answerFiled: answerMark({ text: SAID, at: at(20) }) }),
    his(2, [reply(2, 20, SAID, { from: 'summary', said: true, placed: true, at: '2026-12-01T08:20:00.200Z', ...newest })], { req: 1 }), his(3, more) ] })
  it.each([
    ['both unread', {}, {}, true, 1], ['the older read', ACKED, {}, true, 0], ['the newest read', {}, ACKED, true, 0], ['both read', ACKED, ACKED, false, 0],
  ] as const)('under two lines of one Request, %s: one message under the newest line, with the session that said it, his to read unless both were read', async (_what, older, newest, unread, fewer) => {
    await put(lines(older, newest))
    const before = await stored(), was = await read()
    const { plan, wrote } = await step({})
    expect([plan.one_of_two!.refused, plan.not_adding_up.count, wrote.before.unread - wrote.after.unread]).toEqual([[], 0, fewer])
    const t = await stored(), is = await read()
    expect(says(t)).toEqual([{ under: 1, id: rp(2), for: undefined }])
    expect([t.messages[0].replies ?? [], t.messages[1].replies[0]]).toMatchObject([[], { id: rp(2), name: 'A1', sid: 'sess-bed', host: 'shed', at: '2026-12-01T08:20:00.200Z' }])
    expect([is.status[rp(2)] === 'read', is.waits]).toEqual([unread, was.waits])
    // The next write files the copy no more.
    await patchThread(N, T, { latest: 'Beans are planned' } as never, BY)
    expect(says(await stored())).toHaveLength(1)
    await undo()
    expect(withoutRequests((await stored()).messages)).toEqual(withoutRequests(before.messages))
  })

  it('the same words of two turns under two lines of one Request are two answers', async () => {
    await put(lines({ at: at(18), msgId: 'msg-one' }, { msgId: 'msg-two' }))
    expect((await dry({})).one_of_two!.refused.map((x) => x.why)).toEqual(['two_answers'])
  })

  it('refuses with why, by id, and does the rest', async () => {
    const more = beans({}, {}, { messages: [
      his(1, [reply(1, 20, SAID), reply(4, 21, 'The poles are ash.', { name: 'A2' }), reply(5, 22, SAID, { name: 'A3' })]), his(2, [reply(2, 20, SAID)]),
      his(3, [reply(6, 30, SAID, { kind: 'ask', ask: 'Two or three?', options: ['Two', 'Three'] })]), his(4, [reply(7, 40, SAID)], { reqNode: 'bed-z' }), his(5, [reply(8, 41, SAID)], { replyTo: undefined }), his(6, [], { replyTo: { id: rp(8) } }),
    ] })
    await put(more)
    const { plan } = await step({ thread: 'th-0000000000ff' }, { other: rp(99) }, { other: rp(1) }, { other: rp(4) }, { other: rp(5) }, { other: rp(6) }, { other: rp(7) })
    expect(plan.one_of_two!.refused.map((x) => x.why)).toEqual(['no_thread', 'not_found', 'not_found', 'not_the_same_words', 'same_request', 'a_decision', 'another_node'])
    expect(plan.one_of_two!.made_one).toEqual([])
    expect(plan.nodes.to_write).toBe(0)
  })
})
