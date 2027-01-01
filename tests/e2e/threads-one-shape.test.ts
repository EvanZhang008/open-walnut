/**
 * Older threads brought to today's shape on a real server (src/web/routes/thread-one-shape-v1.ts): the numbers, the
 * refusal of a write nobody counted, the write, the last report on GET, and the way back, with no word of a thread in
 * any answer. The thread's words and its place in the lists stay. Mocked: constants.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-one-shape-e2e'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { refreshPromptInputs } from '../../src/core/sessions/prompt-inputs.js'
import { BEFORE_DIR } from '../../src/core/org/thread-one-shape-run.js'
import { readCopy } from '../../src/core/org/thread-copies-file.js'
import { answerMark } from '../../src/core/org/answer-mark.js'
import { fileThreadMessage, patchThread, readThreads, rewriteThreads, setThreadAnswers, storedThreads } from '../../src/core/org/threads-store.js'
import { withoutWhichMessage } from '../helpers/without-which-message.js'

let server: Server
let root = ''
let task = ''
const SHAPE = '/api/v1/org/threads-one-shape'
const call = async (method: string, to: string, body?: unknown) => {
  const res = await fetch(`${root}${to}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const text = await res.text()
  return { status: res.status, text, body: JSON.parse(text) as Record<string, any> }
}
const thread = async (id: string) => (await call('GET', `/api/v1/tasks/${task}/threads`)).body.threads.find((t: { id: string }) => t.id === id)

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  root = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  // Two tasks: a project of one has no lead of its own, and only a lead keeps threads.
  for (const title of ['Look after the orchard', 'Mend the ladder']) await addTask({ title, source: 'local', project: 'Orchard' })
  task = (await call('POST', '/api/v1/org/contact', { to: 'Orchard' })).body.task.id
}, 120_000)
afterAll(async () => { await stopServer() })

it('counts, writes only what was counted, and takes it back', async () => {
  const opened = await call('POST', `/api/v1/tasks/${task}/threads/open`, { title: 'Pruning the pears', text: 'The pears are bare now and can be pruned.', from: 'node', state: 'answered' })
  expect(opened.status, opened.text).toBeLessThan(300)
  const id = opened.body.thread.id as string
  const { message } = await fileThreadMessage(task, { text: 'Are the plums next?', via: 'chat', at: new Date().toISOString(), threadId: id })
  await setThreadAnswers(task, new Map([[message.id, { text: 'Fetching the ladder.', at: new Date().toISOString(), interim: true }]]))
  await call('PATCH', `/api/v1/tasks/${task}/threads/${id}`, { state: 'answered' })
  const words = async () => { const t = await thread(id); return JSON.stringify([t.state, t.title, t.messages.map((m: any) => [m.text, (m.replies ?? []).map((r: any) => r.text)])]) }
  const before = await words()

  expect((await call('POST', SHAPE, { dry: true })).status).toBe(400)
  // What a run leaves out is named by whole ids, or by enough of one, and only to a run.
  for (const o of [{ skip: [] }, { skip: ['short'] }, { skip: 'task-garden-1' }, { skip: ['task-garden-1'], restore: 'all' }]) expect((await call('POST', SHAPE, { dry_run: true, ...o })).body.error.code, JSON.stringify(o)).toBe('bad_input')
  const unknown = await call('POST', SHAPE, { dry_run: true, step: 'copies_joined', skip: ['no-such-task'] })
  expect([unknown.status, unknown.body.error.code]).toEqual([404, 'unknown_skip'])
  const refused = await call('POST', SHAPE, {})
  expect([refused.status, refused.body.error.code]).toEqual([409, 'dry_run_first'])
  const dry = await call('POST', SHAPE, { dry_run: true })
  expect(dry.status, dry.text).toBe(200)
  expect(dry.body).toMatchObject({ dry_run: true, nodes: { refused: 0, written: 0 }, not_adding_up: { count: 0 } })
  const wrote = await call('POST', SHAPE, { dry_run_at: dry.body.at })
  expect(wrote.status, wrote.text).toBe(200)
  expect(wrote.body).toMatchObject({ dry_run: false, before: dry.body.before, after: dry.body.after, not_adding_up: { count: 0 } })
  expect((await call('GET', SHAPE)).body).toEqual({ running: false, report: wrote.body })
  // Nothing of this node changed, so no copy of it was kept.
  expect([wrote.body.nodes.written, await readCopy(path.join(WALNUT_HOME, BEFORE_DIR, `${task}.json`))]).toEqual([0, null])
  expect(await words()).toBe(before)

  expect((await call('POST', SHAPE, { restore: 'all' })).body.error.code).toBe('dry_run_first')
  const plan = await call('POST', SHAPE, { restore: 'all', dry_run: true })
  const back = await call('POST', SHAPE, { restore: 'all', dry_run_at: plan.body.at })
  expect(back.status, back.text).toBe(200)
  expect(back.body.after).toEqual(dry.body.before)
  expect(await words()).toBe(before)
  // What a merge took from him is looked for only when it is named, and a folder outside Walnut's is never read.
  const lost = await call('POST', SHAPE, { dry_run: true, step: 'merged_replies' })
  expect([lost.status, lost.body.steps, lost.body.lost.merges.all, lost.body.back.replies]).toEqual([200, ['merged_replies'], 0, 0])
  expect((await call('POST', SHAPE, { dry_run_at: lost.body.at, step: 'merged_replies' })).body.nodes.written).toBe(0)
  for (const settle of [undefined, [], [{ thread: 'th-1' }], [{ thread: 'th-1', reply: 'rp-1', word: 'x' }], [{ thread: 'th-1', reply: 'rp-1', unread: 'yes' }], [{ thread: 'th-1', reply: 'rp-1', unread: true, in: 'rp-2' }], [{ thread: 'th-1', reply: 'rp-1', closed: 'yes' }], [{ thread: 'th-1', reply: 'rp-1', closed: true, unread: true }], [{ thread: 'th-1', reply: 'opener', unread: true }]]) expect((await call('POST', SHAPE, { dry_run: true, step: 'settled', settle })).body.error.code).toBe('bad_input')
  expect((await call('POST', SHAPE, { dry_run: true, step: 'said_once', settle: [{ thread: 'th-1', reply: 'rp-1' }] })).body.error.code).toBe('bad_input')
  expect((await call('POST', SHAPE, { dry_run: true, step: 'settled', settle: [{ thread: 'th-1', reply: 'opener', in: 'rp-2', closed: true }] })).status).toBe(200)
  const none = await call('POST', SHAPE, { dry_run: true, step: 'settled', settle: [{ thread: 'th-1', reply: 'rp-1', unread: true }] })
  expect([none.status, none.body.settled]).toEqual([200, { marked: [], folded: [], unread: [], asks: [], refused: [{ thread: 'th-1', reply: 'rp-1', why: 'no_thread' }] }])
  // The list of his messages that were answered elsewhere: for its own dry run alone, each named in full.
  for (const o of [{ answers: [] }, { answers: [{ thread: 'th-1', message: 'tm-1' }] }, { no_answer: [{ thread: 'th-1', message: 'tm-1', reply: 'rp-1' }] }, { dry_run: false, no_answer: [{ thread: 'th-1', message: 'tm-1' }] }, { step: 'settled', answers: [{ thread: 'th-1', message: 'tm-1', reply: 'rp-1' }] }]) expect((await call('POST', SHAPE, { dry_run: true, step: 'answered_by', ...o })).body.error.code, JSON.stringify(o)).toBe('bad_input')
  // With no list it only looks.
  expect((await call('POST', SHAPE, { dry_run: true, step: 'answered_by' })).body).toMatchObject({ dry_run: true, nodes: { to_write: 0 }, answered_by: { early: { count: 0 } } })
  const nobody = await call('POST', SHAPE, { dry_run: true, step: 'answered_by', answers: [{ thread: 'th-1', message: 'tm-1', reply: 'rp-1' }], no_answer: [{ thread: 'th-1', message: 'tm-2' }] })
  expect([nobody.status, nobody.body.answered_by]).toEqual([200, { answers: [], no_answer: [], did_ask: [], not_by: [], early: { count: 0, first: [], more: 0 }, refused: [{ thread: 'th-1', message: 'tm-1', reply: 'rp-1', why: 'no_thread' }, { thread: 'th-1', message: 'tm-2', why: 'no_thread' }] }])
  // Requests with no title: only counted, and never written.
  const bare = await call('POST', SHAPE, { dry_run: true, step: 'requests_untitled' })
  expect([bare.status, bare.body.nodes.to_write, typeof bare.body.requests_untitled.untitled, typeof bare.body.requests_untitled.last_24h.no_request]).toEqual([200, 0, 'number', 'number'])
  // The list of words to put otherwise: at most 50, each named in full, for its own dry run alone.
  const word = { thread: 'th-1', reply: 'rp-1', from: 'a pear', to: 'a plum' }
  for (const o of [{}, { reword: [] }, { reword: [{ ...word, to: '' }] }, { reword: [{ ...word, at: 'now' }] }, { reword: Array.from({ length: 51 }, () => word) }, { dry_run: false, reword: [word] }, { step: 'settled', reword: [word] }]) {
    const r = await call('POST', SHAPE, { dry_run: true, step: 'reword', ...o })
    expect([r.status, r.body.error.code], JSON.stringify(o).slice(0, 80)).toEqual([400, 'bad_input'])
  }
  const unworded = await call('POST', SHAPE, { dry_run: true, step: 'reword', reword: Array.from({ length: 50 }, () => word) })
  expect([unworded.status, unworded.body.reword.changed, unworded.body.reword.refused.length, unworded.body.reword.refused[0]]).toEqual([200, [], 50, { thread: 'th-1', reply: 'rp-1', why: 'no_thread' }])
  // One of them really put otherwise: on the message and in the summary the card is served with, and back.
  const said = 'The net.\n\n**What you have to do: hang the net**\n\nIt hangs.', put = said.replace('What you have to do:', 'You asked me to:')
  await patchThread(task, id, { state: 'answered', reply: said }, `task:${task}`)
  const served = async () => { const t = await thread(id), r = [t.opener, ...t.messages].filter(Boolean).flatMap((m: any) => m.replies ?? []).filter((x: any) => [said, put].includes(x.text)); return { summary: t.reply, words: r.map((x: any) => x.text), id: r[0]?.id } }
  const net = await served()
  expect(net).toMatchObject({ summary: said, words: [said] })
  const plans = await call('POST', SHAPE, { dry_run: true, step: 'reword', reword: [{ thread: id, reply: net.id, from: 'What you have to do:', to: 'You asked me to:' }] })
  expect([plans.status, plans.body.reword]).toEqual([200, { changed: [{ node: task, thread: id, reply: net.id, places: expect.arrayContaining(['message', 'summary']), still: [] }], refused: [] }])
  expect((await call('POST', SHAPE, { dry_run_at: plans.body.at, step: 'reword' })).body.nodes.written).toBe(1)
  expect(await served()).toEqual({ summary: put, words: [put], id: net.id })
  const undo = await call('POST', SHAPE, { restore: 'all', dry_run: true, step: 'reword' })
  expect((await call('POST', SHAPE, { restore: 'all', dry_run_at: undo.body.at, step: 'reword' })).status).toBe(200)
  expect(await served()).toEqual(net)
  // One write alone, by the time it answered: with its step, for a way back only, and a time no write has is refused.
  for (const o of [{ restore: 'all', written: 'x' }, { step: 'reword', written: 'x' }, { restore: 'all', step: 'reword', written: 7 }]) expect((await call('POST', SHAPE, { dry_run: true, ...o })).body.error.code, JSON.stringify(o)).toBe('bad_input')
  const never = await call('POST', SHAPE, { restore: 'all', step: 'reword', written: plans.body.at, dry_run: true })
  expect([never.status, never.body.error.code]).toEqual([404, 'unknown_write'])
  const anew = await call('POST', SHAPE, { dry_run: true, step: 'reword', reword: [{ thread: id, reply: net.id, from: 'What you have to do:', to: 'You asked me to:' }] })
  const alone = { restore: 'all', step: 'reword', written: (await call('POST', SHAPE, { dry_run_at: anew.body.at, step: 'reword' })).body.at }
  const only = await call('POST', SHAPE, { ...alone, dry_run_at: (await call('POST', SHAPE, { ...alone, dry_run: true })).body.at })
  expect([only.status, only.body.written, only.body.nodes.taken_back]).toEqual([200, alone.written, 1])
  expect(await served()).toEqual(net)
  // Pairs of one answer stored under two requests: each named in full, for its own dry run alone.
  const pair = { thread: 'th-1', reply: 'rp-1', other: 'rp-2' }
  for (const o of [{}, { pairs: [] }, { pairs: [{ thread: 'th-1', reply: 'rp-1' }] }, { pairs: [{ ...pair, in: 'rp-3' }] }, { dry_run: false, pairs: [pair] }, { step: 'said_once', pairs: [pair] }]) {
    const r = await call('POST', SHAPE, { dry_run: true, step: 'one_of_two', ...o })
    expect([r.status, r.body.error.code], JSON.stringify(o)).toEqual([400, 'bad_input'])
  }
  const apart = await call('POST', SHAPE, { dry_run: true, step: 'one_of_two', pairs: [pair] })
  expect([apart.status, apart.body.one_of_two]).toEqual([200, { made_one: [], refused: [{ ...pair, why: 'no_thread' }] }])
  // A reply under the wrong Request, put under the message it answers: each named in full, for its own dry run alone.
  const item = { thread: 'th-1', reply: 'rp-1', message: 'tm-1' }
  for (const o of [{}, { place: [] }, { place: [{ thread: 'th-1', reply: 'rp-1' }] }, { place: [{ ...item, to: 2 }] }, { dry_run: false, place: [item] }, { step: 'said_once', place: [item] }]) {
    const r = await call('POST', SHAPE, { dry_run: true, step: 'placed', ...o })
    expect([r.status, r.body.error.code], JSON.stringify(o)).toEqual([400, 'bad_input'])
  }
  const fig = (await fileThreadMessage(task, { text: 'Is the fig pruned?', via: 'chat', at: new Date().toISOString(), threadId: id })).message
  await patchThread(task, id, { state: 'answered', reply: 'I look at it at noon.' }, `task:${task}`)
  await fileThreadMessage(task, { text: 'Is the hedge cut?', via: 'chat', at: new Date().toISOString(), threadId: id })
  await patchThread(task, id, { state: 'answered', reply: 'The fig was pruned on Monday.' }, `task:${task}`)
  const over = async () => { const m = (await thread(id)).messages.find((x: any) => (x.replies ?? []).some((r: any) => r.text === 'The fig was pruned on Monday.')); return [m.text, m.replies.find((r: any) => r.text.startsWith('The fig')).id] }
  const [wrong, moved] = await over()
  expect(wrong).toBe('Is the hedge cut?')
  const where = await call('POST', SHAPE, { dry_run: true, step: 'placed', place: [item, { thread: id, reply: moved, message: fig.id }] })
  expect([where.status, where.body.not_adding_up.count, where.body.placed.moved, where.body.placed.refused]).toEqual([200, 0, [{ node: task, thread: id, reply: moved, message: fig.id, from: expect.any(Number), to: expect.any(Number) }], [{ ...item, why: 'no_thread' }]])
  expect(await over()).toEqual([wrong, moved])
  const placed = await call('POST', SHAPE, { dry_run_at: where.body.at, step: 'placed' })
  expect([placed.status, placed.body.placed]).toEqual([200, { ...where.body.placed, refused: [] }])
  expect(await over()).toEqual(['Is the fig pruned?', moved])
  const home = { restore: 'all', step: 'placed', written: placed.body.at }
  expect((await call('POST', SHAPE, { ...home, dry_run_at: (await call('POST', SHAPE, { ...home, dry_run: true })).body.at })).status).toBe(200)
  expect(await over()).toEqual([wrong, moved])
  // Two Requests of his that are one question, made one: each pair named in full, for its own dry run alone.
  const two = { thread: 'th-1', keep: 'tm-1', join: 'tm-2' }
  for (const o of [{}, { join: [] }, { join: [{ thread: 'th-1', keep: 'tm-1' }] }, { join: [{ ...two, title: '' }] }, { join: [{ ...two, about: 'x' }] }, { dry_run: false, join: [two] }, { step: 'placed', join: [two] }]) {
    const r = await call('POST', SHAPE, { dry_run: true, step: 'one_request', ...o })
    expect([r.status, r.body.error.code], JSON.stringify(o)).toEqual([400, 'bad_input'])
  }
  // As the phone is sent them: the grouping is served with the whole set on.
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  const [a, b] = (await thread(id)).messages.slice(-2).map((m: any) => m.id)
  for (const [m, title] of [[a, 'The fig'], [b, 'The hedge']]) {
    const r = await call('PATCH', `/api/v1/tasks/${task}/threads/${id}`, { request: { in: (await thread(id)).messages.find((x: any) => x.id === m).req, title } })
    expect(r.status, r.text).toBe(200)
  }
  // The two of his; the thread's first post is a Request too (request-groups.ts FIRST_POST), and no step here touches it.
  const drawn = async () => ((await thread(id)).requests ?? []).filter((r: any) => !r.ids.includes('opener')).map((r: any) => [r.ids, r.title])
  const apartNow = await drawn()
  expect(apartNow).toEqual([[[a], 'The fig'], [[b], 'The hedge']])
  const pairOf = await call('POST', SHAPE, { dry_run: true, step: 'one_request', join: [two, { thread: id, keep: a, join: b }] })
  expect([pairOf.status, pairOf.body.not_adding_up.count, pairOf.body.one_request.joined, pairOf.body.one_request.refused]).toEqual([200, 0, [{ node: task, thread: id, keep: a, join: b, into: expect.any(Number), from: expect.any(Number), messages: 2 }], [{ ...two, why: 'no_thread' }]])
  const oneNow = await call('POST', SHAPE, { dry_run_at: pairOf.body.at, step: 'one_request' })
  expect([oneNow.status, oneNow.body.nodes.written]).toEqual([200, 1])
  expect(await drawn()).toEqual([[[a, b], 'The fig']])
  const two2 = { restore: 'all', step: 'one_request', written: oneNow.body.at }
  expect((await call('POST', SHAPE, { ...two2, dry_run_at: (await call('POST', SHAPE, { ...two2, dry_run: true })).body.at })).status).toBe(200)
  expect(await drawn()).toEqual(apartNow)
  // The question of a waiting decision, stored where only its words hold it: each named in full, for its own dry run alone.
  const unasked = { thread: 'th-1', reply: 'rp-1', ask: 'Now?' }
  for (const o of [{}, { asks: [] }, { asks: [{ thread: 'th-1', reply: 'rp-1' }] }, { asks: [{ ...unasked, ask: '' }] }, { asks: [{ ...unasked, card: 'x' }] }, { dry_run: false, asks: [unasked] }, { step: 'placed', asks: [unasked] }]) {
    const r = await call('POST', SHAPE, { dry_run: true, step: 'question_given', ...o })
    expect([r.status, r.body.error.code], JSON.stringify(o)).toEqual([400, 'bad_input'])
  }
  const asked = await call('POST', SHAPE, { dry_run: true, step: 'question_given', asks: [unasked] })
  expect([asked.status, asked.body.given]).toEqual([200, { stored: [], refused: [{ thread: 'th-1', reply: 'rp-1', why: 'no_thread' }] }])
  for (const history of ['/', 'aside', path.dirname(WALNUT_HOME)]) expect((await call('POST', SHAPE, { dry_run: true, step: 'merged_replies', history })).body.error.code).toBe('bad_input')
  expect((await call('POST', SHAPE, { dry_run: true, history: WALNUT_HOME })).body.error.code).toBe('bad_input')
  expect((await call('POST', SHAPE, { dry_run: true, step: 'questions', history: '/' })).body.error.code).toBe('bad_input')
  const gone = await call('POST', SHAPE, { dry_run: true, step: 'questions', history: WALNUT_HOME })
  expect([gone.status, gone.body.questions_lost.picks.no_source.count, gone.body.questions]).toMatchObject([200, 0, { asked: 0, choices: 0 }])
  for (const r of [dry, wrote, back, where, placed, pairOf, oneNow]) expect(r.text).not.toMatch(/pear|plum|ladder|fig|hedge/i)
})

it('the repairs of old cards, beside a card that was moved, one that was merged away and one decision asked on two cards', async () => {
  type Raw = Record<string, any>
  const T = Date.now() - 5 * 3600_000, at = (min: number) => new Date(T + min * 60_000).toISOString(), BY = `task:${task}`, th = (n: number) => `th-0000000009${n}0`
  const OPTIONS = [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], ASK = 'Larch or oak for the frame?'
  const reply = (n: number, name: string, min: number, text: string, more: Raw = {}): Raw => ({ name, id: `rp-0000000009${n}`, n, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', placed: true, ...more })
  const his = (n: number, min: number, more: Raw): Raw => ({ id: `tm-0000000009${n}`, at: at(min), text: 'How far is it?', via: 'chat', req: n, round: 'A', n: n + 100, ...more })
  const card = (n: number, more: Raw): Raw => ({ id: th(n), title: 'The frame', titled: true, state: 'answered', by: BY, tno: 900 + n, createdAt: at(0), updatedAt: at(200), messages: [], ...more })
  const slot = { text: 'The posts stand since Monday.', at: at(20) }, twice = { ...slot, text: 'The rails are cut.' }
  const asks = (n: number): Raw => card(n, { state: 'needs', needsAt: at(60), askId: `wood-${n}`, ask: ASK, options: OPTIONS, reply: ASK, replyAt: at(60), reply_by: BY, messages: [his(50 + n, 10, { answer: slot, replies: [reply(50 + n, 'A1', 30, 'The rails are cut.', { acted: { at: at(40), how: 'ack' } })] })] })
  const cards = [
    card(1, { messages: [his(41, 10, { answer: slot, replies: [reply(41, 'A1', 30, 'The rails are cut.')] })] }),
    card(2, { messages: [his(42, 10, { answer: twice, answerFiled: answerMark(twice as never), replies: [reply(42, 'A1', 20, 'The rails are cut and planed.')] })] }),
    card(3, { state: 'answered', closed: { how: 'dropped', at: at(100), by: BY }, movedTo: { task: 'task-shed-1', title: 'Mend the shed', at: at(100) } }),
    card(4, { closed: { how: 'dropped', at: at(100), by: BY }, mergedInto: { id: th(1), title: 'The frame', at: at(100) }, messages: [his(44, 10, { answer: slot })] }),
    asks(5), asks(6),
    card(7, { tno: undefined, messages: [his(47, 10, { req: undefined, round: undefined, n: undefined, answer: slot })] }),
    card(8, { state: 'working', messages: [his(48, 10, { text: 'ok, thanks', asksNothing: true })] }),
  ].map((c) => JSON.parse(JSON.stringify(c)) as Raw)
  await rewriteThreads(task, (stored) => ({ file: { ...(stored as object), threads: [...(stored as { threads: Raw[] }).threads, ...cards] } as never, ids: new Set(cards.map((c) => c.id)) }))
  await readThreads(task)
  const kept = async () => Object.fromEntries((withoutWhichMessage((await storedThreads(task)).stored) as { threads: Raw[] }).threads.filter((t) => cards.some((c) => c.id === t.id)).map((t) => { const { nextN: _n, ...x } = t; return [t.id, x] }))
  const drawn = async () => Object.fromEntries(((await call('GET', `/api/v1/tasks/${task}/threads`)).body.threads as Raw[]).filter((t) => cards.some((c) => c.id === t.id)).map((t) => [t.id, [t.state, t.closed?.at, t.ask, t.options, t.status5?.thread, t.status5?.unanswered, t.movedTo, t.mergedInto]]))
  const was = await kept(), seen = await drawn()
  expect(Object.keys(was)).toHaveLength(cards.length)
  const writes: string[] = [], said: string[] = []
  for (const [step, part] of [['old_texts', 'texts'], ['copies_joined', 'copies'], ['asks_filed', 'asks'], ['answered_by', 'answered_by']] as const) {
    const dry = await call('POST', SHAPE, { dry_run: true, step, nodes: [task], ...(step === 'answered_by' ? { did_ask: [{ thread: th(8), message: 'tm-000000000948' }] } : {}) })
    expect([dry.status, dry.body.not_adding_up.count], dry.text).toEqual([200, 0])
    const wrote = await call('POST', SHAPE, { dry_run_at: dry.body.at, step, nodes: [task] })
    // The message of a decision only its card shows would be one less to read, so those two cards stay (thread-step-check.ts standsOtherwise).
    expect([wrote.status, wrote.body.nodes.written, wrote.body[part], wrote.body.status_otherwise.first.map((x: Raw) => [x.thread, x.what])], wrote.text).toEqual([200, step === 'asks_filed' ? 0 : 1, dry.body[part], step === 'asks_filed' ? [5, 6].map((n) => [th(n), 'unread']) : []])
    writes.push(wrote.body.at); said.push(dry.text, wrote.text)
    // His "ok, thanks" with the mark off is words as any: it waits, and nothing else he sees moves.
    expect(await drawn(), step).toEqual(step !== 'answered_by' ? seen : { ...seen, [th(8)]: seen[th(8)]!.map((x: unknown, i: number) => (i === 5 ? ['tm-000000000948'] : x)) })
  }
  const now = await kept()
  expect(now[th(1)]!.messages[0].replies.map((r: Raw) => r.text)).toEqual(['The rails are cut.', slot.text])
  expect([now[th(2)]!.messages[0].answer.text, now[th(2)]!.messages[0].replies[0].text]).toEqual(Array(2).fill(now[th(2)]!.messages[0].replies[0].text))
  // A card that was moved away or merged away is a sign to where it went: it stays as it is.
  expect([now[th(3)], now[th(4)]]).toEqual([was[th(3)], was[th(4)]])
  for (const n of [5, 6]) { const has = now[th(n)]!.messages[0].replies.map((r: Raw) => r.text); expect([has.includes(slot.text), has.includes(ASK)]).toEqual([true, false]) }
  // From before numbers: numbered as the next write would, its answer a message.
  expect(now[th(7)]).toMatchObject({ tno: expect.any(Number), messages: [{ req: expect.any(Number), round: 'A', replies: [{ name: 'A1', text: slot.text }] }] })
  // Marked as asking for nothing, and it does ask: the mark is off, and nothing else moved.
  const { asksNothing: _mark, ...asked } = was[th(8)]!.messages[0]
  expect(now[th(8)]).toEqual({ ...was[th(8)], messages: [asked] })
  for (const [step, written] of [['answered_by', writes[3]], ['copies_joined', writes[1]], ['old_texts', writes[0]]] as const) {
    const o = { restore: 'all', step, written }, dry = await call('POST', SHAPE, { ...o, dry_run: true })
    expect((await call('POST', SHAPE, { ...o, dry_run_at: dry.body.at })).status, dry.text).toBe(200)
  }
  expect(await kept()).toEqual(was)
  for (const text of said) expect(text).not.toMatch(/posts stand|rails|larch|frame/i)
})

it('an older first post takes the title an agent wrote for it, and nothing else moves; the way back takes it off', async () => {
  const opened = await call('POST', `/api/v1/tasks/${task}/threads/open`, { title: 'Roof', text: 'The roof of the shed leaks.', from: 'node', state: 'answered' }), id = opened.body.thread.id as string
  const kept = async () => ((await storedThreads(task)).stored as { threads: Array<Record<string, any>> }).threads.find((t) => t.id === id)!
  const was = structuredClone(await kept()), seen = await thread(id), step = 'posts_titled'
  const titles = [{ thread: id, title: 'Find the leak in the shed roof', about: 'Water came in' }, { thread: 'th-1', title: 'Nothing' }]
  expect((await call('POST', SHAPE, { dry_run: true, step })).status).toBe(400)
  const dry = await call('POST', SHAPE, { dry_run: true, step, titles })
  expect([dry.status, dry.body.posts_titled], dry.text).toMatchObject([200, { titled: [{ thread: id }], refused: [{ thread: 'th-1', why: 'no_thread' }] }])
  expect(await kept()).toEqual(was)
  const wrote = await call('POST', SHAPE, { dry_run_at: dry.body.at, step })
  // What named no thread was left with the dry run.
  expect([wrote.status, wrote.body.posts_titled], wrote.text).toEqual([200, { titled: dry.body.posts_titled.titled, refused: [] }])
  expect(await kept()).toEqual({ ...was, opener: { ...was.opener, asks: titles[0]!.title, asksAbout: 'Water came in' } })
  expect((await thread(id)).status5).toEqual(seen.status5)
  expect((await call('POST', SHAPE, { dry_run: true, step, titles: titles.slice(0, 1) })).body.posts_titled).toMatchObject({ titled: [], refused: [{ thread: id, why: 'has_title' }] })
  const o = { restore: 'all', step, written: wrote.body.at }, back = await call('POST', SHAPE, { ...o, dry_run: true })
  expect((await call('POST', SHAPE, { ...o, dry_run_at: back.body.at })).status, back.text).toBe(200)
  expect(await kept()).toEqual(was)
  // How many Requests would be left, were each question in the Request it was linked to: only counted.
  const count = await call('POST', SHAPE, { dry_run: true, step: 'follows_joined' })
  expect([count.status, count.body.nodes.to_write, typeof count.body.follows_joined.requests, typeof count.body.follows_joined.left], count.text).toEqual([200, 0, 'number', 'number'])
  expect((await call('POST', SHAPE, { dry_run: false, step: 'follows_joined' })).status, 'no write without a dry run first').toBe(409)
  for (const r of [dry, wrote, count]) expect(r.text).not.toMatch(/leak|roof/i)
})
