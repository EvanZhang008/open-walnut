/**
 * His messages that read as answered by nobody and are not, named by id (src/core/org/thread-answered-list.ts through the one
 * run of thread-one-shape-run.ts, step answered_by): the dry run writes no thread, the write ends the wait of exactly those,
 * no word, act, read mark or time moves, and the way back leaves the store as it was. In both backends; invented words.
 */
import { withoutRequests } from '../../helpers/without-requests.js'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-answered-list'))

import { WALNUT_HOME } from '../../../src/constants.js'
import type { AnsweredItem } from '../../../src/core/org/thread-answered-list.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { storedReplies } from '../../../src/core/org/thread-one-shape.js'
import { asksAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import * as store from '../../../src/core/org/threads-store.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const N = 'bed-a', A = 'th-00000000000a', B = 'th-00000000000b', C = 'th-00000000000c'
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: rp(n), n: 50 + n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', ...more })
const his = (n: number, req: number, text: string, more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text, via: 'chat', n, req, round: String.fromCharCode(64 + req), ...more })
const thread = (id: string, messages: Raw[], more: Raw = {}): Raw => ({ id, title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), messages, opened: { by: 'node', at: at(0) }, ...more })
/** One reply under his first question, written after he had sent three more: each of those reads as answered by nobody. */
const orchard = (more: Raw = {}): Raw[] => [
  thread(A, [
    his(1, 1, 'Are the pears tied?', { replies: [reply(20, 'All six pears are tied, and the hedge is cut too.')] }),
    his(2, 2, 'Is the hedge cut?'), his(3, 3, 'And the one by the'), his(4, 4, 'Who waters the beans?'), his(5, 5, 'Is the gate shut?'), his(6, 5, 'And the shed?'),
  ], more),
  thread(B, [his(7, 1, 'Which wire do we take?', { replies: [reply(30, 'The thin one.')] }), his(8, 2, 'And how much of it?'), his(9, 1, 'How long is the wall?', { reqNode: 'bed-b' })]),
]

const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await store.storedThreads(N)).stored)).threads
const open = async (id = A): Promise<string[]> => [...status5Of((await store.readThreads(N)).threads.find((t) => t.id === id)! as never, Date.now()).unanswered ?? []].sort()
const dry = (answered: Array<Omit<AnsweredItem, 'thread'> & { thread?: string }>) => runOneShape({ dryRun: true, step: 'answered_by', answered: answered.map((x) => ({ thread: A, ...x })) })
const step = async (list: Parameters<typeof dry>[0]) => { const plan = await dry(list); return { plan, wrote: await runOneShape({ dryRunAt: plan.at, step: 'answered_by' }) } }
const undo = async () => takeOneShapeBack('all', { step: 'answered_by', dryRunAt: (await takeOneShapeBack('all', { step: 'answered_by', dryRun: true })).at })

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  const put = async (threads: Raw[]) => {
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads }))
    expect(await useThreadsDb()).toBe(onDb)
  }
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    await fsp.mkdir(WALNUT_HOME, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
  })

  it('ends the wait of exactly the named ones; nothing else of the store moves, and it goes back', async () => {
    await put(orchard())
    const was = await stored(), list = [{ message: tm(2), reply: rp(20) }, { message: tm(3) }]
    expect(await open()).toEqual([tm(2), tm(3), tm(4), tm(5), tm(6)])
    const plan = await dry(list)
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    expect(plan.answered_by).toEqual({ answers: [{ node: N, thread: A, message: tm(2), reply: rp(20) }], no_answer: [{ node: N, thread: A, message: tm(3) }], did_ask: [], not_by: [], early: { count: 0, first: [], more: 0 }, by_words: { count: 0, first: [], more: 0, open: 0 }, refused: [] })
    expect([plan.nodes.to_write, plan.not_adding_up.count, plan.after]).toEqual([1, 0, { ...plan.before, unanswered: plan.before.unanswered - 2, requests_wip: plan.after.requests_wip }])

    const wrote = await runOneShape({ dryRunAt: plan.at, step: 'answered_by' })
    expect([wrote.answered_by, wrote.after, wrote.not_adding_up.count]).toEqual([plan.answered_by, plan.after, 0])
    expect(await open()).toEqual([tm(4), tm(5), tm(6)])
    expect(await open(B)).toEqual([tm(8), tm(9)])
    // The two facts, and nothing else: no word, act, read mark or time, on the thread neither.
    const want = structuredClone(was)
    want[0]!.messages[0].replies[0].for = [2]
    want[0]!.messages[2].asksNothing = { by: 'list', at: expect.any(String) }
    expect(await stored()).toEqual(want)

    const back = await undo()
    expect([back.messages, back.after.unanswered]).toEqual([{ back: 2, kept_as_now: 0 }, plan.before.unanswered])
    expect(await stored()).toEqual(was)
  })

  it('names his messages only their plain words keep from waiting, and marks the named ones of an open thread so', async () => {
    const none = { n: undefined, req: undefined, round: undefined }
    await put([
      thread(A, [
        his(1, 1, 'Are the pears tied?', { replies: [reply(20, 'All six.')] }), his(2, 2, 'ok, thanks'), his(3, 3, 'ok, thanks', { act: true }), his(4, 4, 'ok, thanks', { asksNothing: true }),
        his(5, 5, 'ok, thanks', { ...none, reactsTo: { req: 1 } }), his(6, 6, 'yes'), his(7, 7, 'ok, thanks', none), his(8, 8, 'And the plums?'),
      ]),
      thread(B, [his(9, 1, 'ok, thanks', { replies: [reply(21, 'It rained at noon.')] })]),
      thread(C, [his(10, 1, 'Is the net up?', { replies: [reply(40, 'It is.')] }), his(11, 2, 'got it, thanks')], { updatedAt: new Date().toISOString(), closed: { at: new Date().toISOString(), by: 'human', how: 'acked' } }),
    ])
    const was = await stored(), on = { node: N, thread: A, open: true }, shut = { node: N, thread: C, message: tm(11), at: at(11), open: false }
    expect(await open()).toEqual([tm(8)])
    const look = await dry([])
    expect(look.answered_by!.by_words).toEqual({ count: 5, open: 4, more: 0, first: [{ ...on, message: tm(2), at: at(2) }, { ...on, message: tm(5), at: at(5), no_number: true }, { ...on, message: tm(6), at: at(6) }, { ...on, message: tm(7), at: at(7), no_number: true }, shut] })
    expect([look.nodes.to_write, await stored()], 'it only looks').toEqual([0, was])

    const { plan, wrote } = await step([...[2, 7, 1, 3].map((n) => ({ message: tm(n) })), { thread: B, message: tm(9) }, { thread: C, message: tm(11) }])
    expect([plan.answered_by!.no_answer.map((x) => x.message), plan.answered_by!.refused.map((x) => [x.message, x.why])]).toEqual([[tm(2), tm(7)], [[tm(1), 'not_waiting'], [tm(3), 'not_waiting'], [tm(9), 'not_waiting'], [tm(11), 'closed']]])
    expect([plan.not_adding_up.count, plan.after.unanswered - plan.before.unanswered, plan.answered_by!.by_words.first.map((x) => x.message), wrote.answered_by]).toEqual([0, 0, [tm(5), tm(6), tm(11)], plan.answered_by])
    const want = structuredClone(was)
    for (const n of [1, 6]) want[0]!.messages[n].asksNothing = { by: 'list', at: expect.any(String) }
    expect(await stored()).toEqual(want)
    // Every reader keeps who said it and when; what waits is as before.
    expect((await store.readThreads(N)).threads[0]!.messages[1]!.asksNothing).toEqual({ by: 'list', at: expect.any(String) })
    expect(await open()).toEqual([tm(8)])

    await undo()
    expect(await stored()).toEqual(was)
  })

  it('taken back after more was written: what is new stays, and only the two facts go', async () => {
    await put(orchard())
    await step([{ message: tm(2), reply: rp(20) }, { message: tm(3) }])
    const { message } = await store.fileThreadMessage(N, { text: 'Are the plums next?', via: 'chat', at: new Date().toISOString(), threadId: A })
    await undo()
    const t = (await stored())[0]!
    expect(t.messages.map((m: Raw) => m.id)).toEqual([...[1, 2, 3, 4, 5, 6].map(tm), message.id])
    expect(JSON.stringify(t)).not.toMatch(/asksNothing|"for"/)
  })

  it('refuses by id what is not on the thread, of another numbering, or not waiting, and does the rest', async () => {
    await put([...orchard(), { ...thread(C, [his(10, 1, 'Is the net up?', { replies: [reply(40, 'It is.')] }), his(11, 2, 'All of it?')]), updatedAt: new Date().toISOString(), closed: { at: new Date().toISOString(), by: 'human', how: 'acked' } }])
    const { plan, wrote } = await step([
      { message: tm(8), reply: rp(20) }, { message: tm(2), reply: rp(30) }, { message: tm(1), reply: rp(20) }, { message: tm(1) }, { message: tm(4), reply: rp(20) },
      { message: tm(5), reply: rp(20) }, { thread: B, message: tm(9), reply: rp(30) }, { thread: C, message: tm(11), reply: rp(40) }, { thread: 'th-00000000000f', message: tm(2), reply: rp(20) },
    ])
    expect(plan.answered_by!.refused.map(({ thread: t, message, reply: r, why }) => [t, message, r, why])).toEqual([
      ['th-00000000000f', tm(2), rp(20), 'no_thread'],
      [A, tm(8), rp(20), 'message_not_found'], [A, tm(2), rp(30), 'reply_not_found'], [A, tm(1), rp(20), 'same_request'], [A, tm(1), undefined, 'not_waiting'],
      [A, tm(5), rp(20), 'answers_more'], [B, tm(9), rp(30), 'another_node'], [C, tm(11), rp(40), 'closed'],
    ])
    // One of a thread nobody has is told by the dry run, which keeps only those it found.
    expect(wrote.answered_by!.refused).toEqual(plan.answered_by!.refused.slice(1))
    expect(wrote.answered_by!.answers.map((x) => x.message)).toEqual([tm(4)])
    expect(await open()).toEqual([tm(2), tm(3), tm(5), tm(6)])
    // Both messages of one number named: one answer ends both.
    await step([{ message: tm(5), reply: rp(20) }, { message: tm(6), reply: rp(20) }])
    expect(await open()).toEqual([tm(2), tm(3)])
    expect((await stored())[0]!.messages[0].replies[0].for).toEqual([4, 5])
  })

  it('a reply that only says "on it" answers nothing, and a message on its way waits on', async () => {
    const [a] = orchard({ state: 'working' })
    a!.messages[0].replies.unshift(reply(10, 'Fetching the ladder.', { kind: 'update', told: true, acted: { at: at(10), how: 'told' } }))
    a!.messages[3].delivery = { state: 'pending', at: at(4) }
    await put([a!])
    const plan = await dry([{ message: tm(2), reply: rp(10) }, { message: tm(4), reply: rp(20) }])
    expect(plan.answered_by).toMatchObject({ answers: [], refused: [{ message: tm(2), why: 'still_waits' }, { message: tm(4), why: 'still_waits' }] })
    expect(plan.nodes.to_write).toBe(0)
  })

  it('one refused is not ended by the answer named for another of its number', async () => {
    const [a] = orchard()
    a!.messages[0].replies.unshift(reply(10, 'Fetching the ladder.', { kind: 'update', told: true, acted: { at: at(10), how: 'told' } }))
    await put([a!])
    const { plan, wrote } = await step([{ message: tm(5), reply: rp(10) }, { message: tm(6), reply: rp(20) }])
    expect(plan.answered_by).toMatchObject({ answers: [], refused: [{ message: tm(5), why: 'still_waits' }, { message: tm(6), why: 'answers_more' }] })
    expect([wrote.nodes.written, await open()]).toEqual([0, [tm(2), tm(3), tm(4), tm(5), tm(6)]])
  })

  // 2026-12-29: ten of fifteen messages marked as asking for nothing were read again, and asked: his yes to something, a question.
  it('takes the mark off one that did ask: it waits again, or its reply answers it, and nothing else moves', async () => {
    const mark = { asksNothing: true }
    await put([
      thread(A, [
        his(1, 1, 'Are the pears tied?', { replies: [reply(20, 'All six pears are tied, and the hedge is cut too.')] }),
        his(2, 2, 'Is the hedge cut?', mark), his(3, 3, 'And the one by the', mark), his(4, 4, 'ok, thanks', mark), his(5, 5, 'yes', mark), his(6, 6, 'And the shed?'),
      ]),
      thread(B, [his(12, 1, 'Is the roof on?', { ...mark, replies: [reply(50, 'It is on since noon.')] })]),
      { ...thread(C, [his(10, 1, 'Is the net up?', { replies: [reply(40, 'It is.')] }), his(11, 2, 'All of it?', mark)]), closed: { at: at(50), how: 'dropped', by: 'task:bed-a' } },
    ])
    const was = await stored(), asks = (list: Array<Raw>) => list.map((x) => ({ ...x, did_ask: true as const })) as Parameters<typeof dry>[0]
    expect(await open()).toEqual([tm(6)])
    const { plan, wrote } = await step(asks([
      { message: tm(2), reply: rp(20) }, { message: tm(3) }, { message: tm(4) }, { message: tm(5), reply: rp(20) }, { thread: B, message: tm(12) }, { message: tm(6) }, { thread: C, message: tm(11) }, { message: tm(8) },
    ]))
    expect(plan.answered_by).toEqual({
      answers: [], no_answer: [],
      did_ask: [{ node: N, thread: A, message: tm(2), reply: rp(20) }, { node: N, thread: A, message: tm(3), waits: 'now' }, { node: N, thread: A, message: tm(4), waits: 'by_meaning' }, { node: N, thread: A, message: tm(5), reply: rp(20) }, { node: N, thread: B, message: tm(12) }, { node: N, thread: C, message: tm(11), waits: 'by_meaning' }],
      not_by: [], early: { count: 0, first: [], more: 0 }, by_words: { count: 1, first: [{ node: N, thread: A, message: tm(4), at: at(4), open: true }], more: 0, open: 1 },
      refused: [{ node: N, thread: A, message: tm(6), did_ask: true, why: 'not_marked' }, { node: N, thread: A, message: tm(8), did_ask: true, why: 'message_not_found' }],
    })
    expect([plan.not_adding_up.count, plan.after]).toEqual([0, { ...plan.before, unanswered: plan.before.unanswered + 1, requests_wip: plan.after.requests_wip }])
    expect(wrote.answered_by).toEqual(plan.answered_by)
    expect(await open()).toEqual([tm(3), tm(6)])
    const want = structuredClone(was)
    for (const t of want) for (const m of t.messages) delete m.asksNothing
    want[0]!.messages[0].replies[0].for = [2, 5]
    expect(await stored()).toEqual(want)
    await undo()
    expect(await stored()).toEqual(was)
  })

  it('leaves the mark where the named reply does not answer the message', async () => {
    const [a] = orchard({ state: 'working' })
    a!.messages[0].replies.unshift(reply(10, 'Fetching the ladder.', { kind: 'update', told: true, acted: { at: at(10), how: 'told' } }))
    a!.messages[1].asksNothing = true; a!.messages[1].text = 'yes'
    await put([a!])
    const plan = await dry([{ message: tm(2), reply: rp(10), did_ask: true }])
    expect([plan.answered_by!.did_ask, plan.answered_by!.refused.map((x) => x.why), plan.nodes.to_write]).toEqual([[], ['still_waits'], 0])
  })

  // 2026-12-29, a review: such an answer hid his next question, which is filed in the same request as the one before it.
  it('takes no reply said before the message for its answer, and takes one stored so back: his next question waits', async () => {
    const mark = { asksNothing: true }, A1 = { replies: [reply(20, 'The bed by the wall.')] }
    const lay = (more: Raw, reply1: Raw = {}) => put([thread(A, [his(1, 1, 'Which bed?', { replies: [{ ...A1.replies[0]!, ...reply1 }] }), his(30, 2, 'What about the net?', more)])])
    await lay({})
    expect((await dry([{ message: tm(30), reply: rp(20) }])).answered_by!.refused.map((x) => x.why)).toEqual(['reply_before_message'])
    await lay(mark)
    expect((await dry([{ message: tm(30), reply: rp(20), did_ask: true }])).answered_by!.refused.map((x) => x.why)).toEqual(['reply_before_message'])

    // One with no number, followed by one that was answered: it may wait once the thread's next write numbers it.
    await put([thread(A, [his(1, 1, 'Which bed?'), { ...his(31, 0, 'And the hose?', mark), n: undefined, req: undefined, round: undefined }, his(32, 2, 'And the rake?', { replies: [reply(40, 'In the shed.')] })])])
    expect((await dry([{ message: tm(31), did_ask: true }])).answered_by!.did_ask).toEqual([{ node: N, thread: A, message: tm(31), waits: 'once_numbered' }])

    // As the list left it before: named by the dry run with no list, and taken back by name.
    await lay({}, { for: [2] })
    const was = await stored(), early = { count: 1, first: [{ node: N, thread: A, message: tm(30), reply: rp(20) }] }
    const { message } = await store.fileThreadMessage(N, { text: 'And the hose?', via: 'chat', at: new Date().toISOString(), threadId: A })
    expect(await open(), 'it hides what he asked since').toEqual([])
    expect((await dry([])).answered_by).toMatchObject({ early, not_by: [], refused: [] })
    const { plan, wrote } = await step([{ message: tm(30), reply: rp(20), not_by: true }, { message: tm(1), reply: rp(20), not_by: true }])
    expect(plan.answered_by).toMatchObject({ early: { count: 0 }, not_by: [{ message: tm(30), reply: rp(20), again: [tm(30), message.id].sort() }], refused: [{ message: tm(1), why: 'not_its_answer' }] })
    expect([plan.not_adding_up.count, plan.after.unanswered - plan.before.unanswered, wrote.answered_by]).toEqual([0, plan.answered_by!.not_by[0]!.again!.length, plan.answered_by])
    expect(await open()).toEqual([tm(30), message.id].sort())
    expect(withoutRequests((await stored())[0]!.messages[0].replies[0])).toEqual({ ...withoutRequests(was[0]!.messages[0].replies[0]), for: undefined })
    await undo()
    expect((await stored())[0]!.messages[0].replies[0].for).toEqual([2])
  })

  it('is never made without its name', async () => {
    await put(orchard())
    const plain = await runOneShape({ dryRun: true })
    expect(plain.steps).not.toContain('answered_by')
    await expect(runOneShape({ dryRunAt: plain.at, step: 'answered_by' })).rejects.toThrow()
  })
})

it('the mark is no act of his: every other reading of the message is what it was', () => {
  const m = his(3, 3, 'And the one by the')
  expect(asksAnswer({ ...m, asksNothing: true } as never)).toBe(asksAnswer(m as never))
})

it('made-up threads: any list adds up, and only what it names is changed', () => {
  const random = seeded(23), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  const openOn = (t: Raw): string[] => [...status5Of(read(t) as never, MADE_UP_NOW).unanswered ?? []]
  let answers = 0, nothing = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0))), was = JSON.stringify(kept), before = openOn(kept)
    const replies = storedReplies(kept).map((r) => String(r.id)), messages: string[] = kept.messages.map((m: Raw) => m.id)
    const list = messages.filter(() => random() < 0.6).map((message) => ({ thread: kept.id, message, ...(replies.length && random() < 0.6 ? { reply: replies[Math.floor(random() * replies.length)]! } : {}) }))
    const x = inShape(kept, read, MADE_UP_NOW, ['answered_by'], { named: new Set(), answered: { [kept.id]: list } }), done = x.answered?.done ?? []
    expect([x.faults, JSON.stringify(kept)], String(i)).toEqual([[], was])
    const ended = new Set(done.map((d) => d.message))
    expect(openOn(x.made), String(i)).toEqual(before.filter((id) => !ended.has(id)))
    const bare = (t: Raw) => JSON.parse(JSON.stringify(t), (k, v) => (k === 'for' || k === 'asksNothing' ? undefined : v))
    expect(bare(x.made), String(i)).toEqual(bare(kept))
    for (const d of done) { if (d.reply) answers++; else nothing++ }
  }
  expect([answers > 25, nothing > 50], `${answers} ${nothing}`).toEqual([true, true])
})

it('made-up threads: the mark comes off the listed ones alone, and none but those waits again', () => {
  const random = seeded(29), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  const openOn = (t: Raw): string[] => [...status5Of(read(t) as never, MADE_UP_NOW).unanswered ?? []]
  let off = 0, waits = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
    for (const m of kept.messages) if (random() < 0.7) m.asksNothing = true
    const before = openOn(kept), replies = storedReplies(kept).map((r) => String(r.id))
    const list = kept.messages.filter(() => random() < 0.6).map((m: Raw) => ({ thread: kept.id, message: m.id, did_ask: true, ...(replies.length && random() < 0.4 ? { reply: replies[Math.floor(random() * replies.length)]! } : {}) }))
    const x = inShape(kept, read, MADE_UP_NOW, ['answered_by'], { named: new Set(), answered: { [kept.id]: list } }), done = x.answered?.done ?? []
    expect(x.faults, String(i)).toEqual([])
    // One whose box shows words he has still to read is not named as waiting beside them.
    const boxes = status5Of(read(x.made) as never, MADE_UP_NOW).boxes
    const now = done.filter((d) => d.waits === 'now' && boxes[d.message] !== 'read' && boxes[d.message] !== 'decide').map((d) => d.message)
    expect(openOn(x.made).sort(), String(i)).toEqual([...new Set([...before, ...now])].sort())
    expect(x.made.messages.filter((m: Raw) => m.asksNothing).length, String(i)).toBe(kept.messages.filter((m: Raw) => m.asksNothing).length - new Set(done.map((d) => d.message)).size)
    off += done.length; waits += now.length
  }
  expect([off > 300, waits > 50], `${off} ${waits}`).toEqual([true, true])
})
