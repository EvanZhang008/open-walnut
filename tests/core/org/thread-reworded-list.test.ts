/**
 * A few words of one stored message of the node put otherwise (src/core/org/thread-reworded-list.ts, the step `reword` of
 * thread-one-shape-run.ts): in that message and wherever the thread keeps that same message, and nothing else moves; never
 * his own words nor a decision another record holds too; counted first and taken back whole. On both stores, with the switches of daily use.
 * A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reworded-list'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { rewordList, type RewordItem } from '../../../src/core/org/thread-reworded-list.js'
import { clipTo, THREAD_ANSWER_MAX, THREAD_REPLY_MAX } from '../../../src/core/org/thread-answer-max.js'
import { EARLIER_LABEL, replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { status5Of, statusItemsOf } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, setThreadAnswers, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, SID = '5e55104a-0000-4000-8000-0000000b0a01'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), A = 'th-00000000000a', B = 'th-00000000000b'
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const FROM = 'What you have to do:', TO = 'You asked me to:', body = 'oil the hinge.'
const OLD = `${FROM} ${body} Done.`, NEW = OLD.replace(FROM, TO)
const LONG = `${OLD} ${Array.from({ length: 200 }, (_, i) => `Post ${i} stands deep in dry sand.`).join(' ')}`

const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: rp(n), n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', by: BY, ...more })
const his = (n: number, replies: Raw[] = [], more: Raw = {}): Raw => {
  const last = replies.at(-1), answer = last && { text: last.text, at: last.at }
  return { id: tm(n), at: at(n), text: `${FROM} question ${n}?`, via: 'chat', req: n, round: 'A', n: n + 50, ...(answer ? { replies, answer, answerFiled: answerMark(answer) } : {}), ...more }
}
const card = (messages: Raw[], more: Raw = {}): Raw => ({ id: A, title: 'Gate', titled: true, state: 'answered', by: BY, tno: 1, nextN: 90, createdAt: at(0), updatedAt: at(60), messages, ...more })
/** One answer, kept in every place a thread keeps it, beside another message of the node. */
const gate = (text = OLD, more: Raw = {}): Raw => card(
  [his(1, [reply(5, 'The gate is oak.', { acted: { at: at(6), how: 'ack' } })]), his(2, [reply(20, text, { tldr: OLD })])],
  { reply: clipTo(text, THREAD_REPLY_MAX), ...(text.length > THREAD_REPLY_MAX ? { replyWhole: text } : {}), replyKey: replyKeyOf(clipTo(text, THREAD_REPLY_MAX)), replyAt: at(20), reply_by: BY, reply_sid: SID, reply_host: '__local__', latest: OLD, latestAt: at(20), ...more })

const live = async () => { await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs() }
const stored = async (): Promise<Raw[]> => withoutWhichMessage(((await storedThreads(N)).stored as Raw).threads)
const unread = async () => statusItemsOf((await readThreads(N)).threads.find((t) => t.id === A)! as never).filter((i) => i.item.author === 'node' && !i.item.acted && !i.item.told).flatMap((i) => i.boxes ?? [])
type Item = Partial<RewordItem>
const list = (items: Item[]): RewordItem[] => items.map((x) => ({ thread: A, reply: rp(20), from: FROM, to: TO, ...x }))
const dry = (...items: Item[]) => runOneShape({ dryRun: true, step: 'reword', reword: list(items) })
const step = async (...items: Item[]) => { const plan = await dry(...items); return { plan, wrote: await runOneShape({ dryRunAt: plan.at, step: 'reword' }) } }
const undo = async () => takeOneShapeBack('all', { step: 'reword', dryRunAt: (await takeOneShapeBack('all', { step: 'reword', dryRun: true })).at })
const swap = <T,>(x: T): T => JSON.parse(JSON.stringify(x))

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await live()
  })
  const put = async (...threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it('changes those words in the message and every place that keeps it, nothing else, and goes back', async () => {
    await put(gate())
    const was = await stored(), waits = await unread(), plan = await dry({})
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    const more = TO.length - FROM.length
    expect(plan.reword).toEqual({ changed: [{ node: N, thread: A, reply: rp(20), places: ['message', 'tldr', 'answer', 'summary', 'latest'], still: [] }], refused: [] })
    // Counted where the words are counted: the message, its slot and the summary.
    expect([plan.steps, plan.nodes.to_write, plan.not_adding_up.count, plan.after]).toEqual([['reword'], 1, 0, { ...plan.before, characters: plan.before.characters + 3 * more }])
    expect(JSON.stringify(plan), 'a report holds no word of a thread').not.toMatch(/oil|hinge|gate|have to do|asked me/i)

    const wrote = await runOneShape({ dryRunAt: plan.at, step: 'reword' })
    expect([wrote.after, wrote.reword, wrote.not_adding_up.count]).toEqual([plan.after, plan.reword, 0])
    const want = swap(was), m = want[0]!.messages[1]
    Object.assign(m.replies[0], { text: NEW, tldr: NEW })
    Object.assign(m, { answer: { ...m.answer, text: NEW }, answerFiled: answerMark({ at: at(20), text: NEW }) })
    Object.assign(want[0]!, { reply: NEW, replyKey: replyKeyOf(NEW), latest: NEW })
    expect(await stored()).toEqual(want)
    expect(await unread()).toEqual(waits)

    const back = await undo()
    expect(back.after).toEqual(plan.before)
    expect(await stored()).toEqual(was)
  })

  it('the next writes take the new words for what is there: no message twice, nothing unread again', async () => {
    const seen = gate()
    seen.messages[1].replies[0].acted = { at: at(30), how: 'ack' }
    await put({ ...seen, state: 'answered', seenNote: replyKeyOf(OLD), ackedAt: at(30) })
    const waits = await unread()
    await step({})
    expect(await unread()).toEqual(waits)
    await patchThread(N, A, { title: 'The gate' }, BY)
    await setThreadAnswers(N, [{ threadId: A, messageId: tm(2), text: NEW, at: at(20) }] as never)
    const [t] = await stored()
    expect(t!.messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => r.id))).toEqual([[rp(5)], [rp(20)]])
    expect(t!.seenNote).toBe(replyKeyOf(NEW))
    expect(await unread()).toEqual(waits)
  })

  // The words the step was made for: a bold line's opening, in a script with no spaces, on a card whose summary is that message.
  it('a bold opening after other lines changes on the message and in the summary a client is served', async () => {
    const [from, to] = ['\u4f60\u8981\u505a\u7684\uff1a', '\u4f60\u8ba9\u6211\u505a\u7684\uff1a']
    const said = (words: string) => `The gate.\n\n**${words}oil the hinge**\n\nDone, it closes.`
    await put(gate(said(from), { latest: 'The hinge is oiled.' }))
    const { wrote } = await step({ from, to }), t = (await readThreads(N)).threads[0] as Raw
    expect(wrote.reword).toMatchObject({ changed: [{ places: ['message', 'answer', 'summary'], still: [] }], refused: [] })
    expect([t.reply, t.messages[1].replies[0].text, t.messages[1].answer.text]).toEqual([said(to), said(to), said(to)])
    await undo()
    expect((await stored())[0]!.reply).toBe(said(from))
  })

  it('a summary cut for the card is cut anew, and its whole text changes too', async () => {
    await put(gate(LONG))
    const { wrote } = await step({}), [t] = await stored()
    const now = LONG.replace(FROM, TO)
    expect([t!.replyWhole, t!.reply, t!.messages[1].replies[0].text]).toEqual([now, clipTo(now, THREAD_REPLY_MAX), now])
    expect([t!.reply.length <= THREAD_REPLY_MAX, wrote.not_adding_up.count]).toEqual([true, 0])
  })

  it('the first post of a thread changes with the copy it is read from and the description it was written from', async () => {
    const post = { id: 'rp-0000000000f1', text: OLD, at: at(1), from: 'node', by: BY, req: 9, round: 'A', n: 1, replies: [{ ...reply(1, OLD), id: 'rp-0000000000f1', from: 'opener' }] }
    await put(card([his(2, [reply(20, 'It is oak.')])], { opener: post, description: OLD }))
    const { wrote } = await step({ reply: post.id }), [t] = await stored()
    expect([t!.opener.text, t!.opener.replies[0].text, t!.description, wrote.not_adding_up.count]).toEqual([NEW, NEW, NEW, 0])
    expect(wrote.reword!.changed[0]!.places).toEqual(['first post', 'message', 'description'])
    expect(t!.messages[0].replies[0].text).toBe('It is oak.')
  })

  it('an older note under the summary keeps its own words', async () => {
    const note = `\n\n${EARLIER_LABEL.en} ${FROM} paint the posts.`
    await put(gate(OLD, { reply: OLD + note, replyKey: replyKeyOf(OLD + note) }))
    const { plan } = await step({})
    expect((await stored())[0]!.reply).toBe(NEW + note)
    expect(plan.reword!.changed[0]!.still).toEqual(['earlier note'])
  })

  it('refuses with why, by id, and does the rest of the list', async () => {
    const twice = reply(30, `${FROM} dig. ${FROM} plant.`), ask = reply(31, `${FROM} pick the wood.`, { kind: 'ask', ask: 'Oak or pine?', options: ['Oak', 'Pine'] })
    const mine = reply(32, `${FROM} wait for me.`, { by: 'human', from: 'summary' }), full = reply(33, `${FROM}${'x'.repeat(THREAD_ANSWER_MAX - FROM.length)}`)
    await put(card([his(1, [twice, ask, mine, full, reply(20, OLD)])], { askThread: { id: 'ask-00000001', at: at(1) } }), { ...card([his(7)]), id: B, tno: 2 })
    const was = await stored()
    const { plan, wrote } = await step({ thread: 'th-0000000000ff' }, { thread: B }, { reply: tm(1) }, { reply: rp(99) }, { reply: rp(30) }, { reply: rp(31) }, { reply: rp(32) }, { reply: rp(33), to: `${FROM} now` }, { from: 'the fence' }, { to: FROM }, {})
    const no = (reply: string, why: string, thread = A) => ({ node: N, thread, reply, why })
    expect(plan.reword!.refused).toHaveLength(10)
    expect(plan.reword!.refused).toEqual(expect.arrayContaining([
      { thread: 'th-0000000000ff', reply: rp(20), why: 'no_thread' }, no(rp(20), 'reply_not_found', B), no(tm(1), 'his_words'), no(rp(99), 'reply_not_found'), no(rp(30), 'more_than_once'),
      no(rp(31), 'decision'), no(rp(32), 'his_words'), no(rp(33), 'no_room'), no(rp(20), 'not_there'), no(rp(20), 'same_words'),
    ]))
    expect(wrote.reword!.changed.map((x) => x.reply)).toEqual([rp(20)])
    const want = swap(was)
    want[0]!.messages[0].replies[4].text = NEW
    want[0]!.messages[0].answer.text = NEW
    want[0]!.messages[0].answerFiled = answerMark({ at: at(20), text: NEW })
    expect(await stored()).toEqual(want)
  })

  const ID = 'ask-00000000000d', PICKS = [{ id: 'o1', label: 'Oak', detail: 'It lasts.' }, { id: 'o2', label: 'Pine' }]
  /** The card's own decision: two choices, its words in the card's summary too, waiting on him. */
  const wood = (more: Raw = {}, its: Raw = {}): Raw => card(
    [his(1, [reply(20, OLD, { from: 'summary', kind: 'ask', ask: 'Oak or pine?', options: ['Oak', 'Pine'], choices: PICKS, askId: ID, ...its })], { answer: undefined, answerFiled: undefined })],
    { state: 'needs', ask: 'Oak or pine?', options: PICKS, askId: ID, needsAt: at(20), reply: OLD, replyKey: replyKeyOf(OLD), replyAt: at(20), reply_by: BY, ...more })

  it("the card's own decision: only its words change, it is the same question and waits on him as before", async () => {
    await put(wood())
    const was = await stored(), status = async () => status5Of((await readThreads(N)).threads[0]! as never, Date.now()), before = await status()
    expect(before.messages[rp(20)], 'it waits on him').toBe('decide')
    const { plan, wrote } = await step({}), want = swap(was)
    want[0]!.messages[0].replies[0].text = NEW
    Object.assign(want[0]!, { reply: NEW, replyKey: replyKeyOf(NEW) })
    expect(plan.reword).toEqual({ changed: [{ node: N, thread: A, reply: rp(20), places: ['message', 'summary'], still: [] }], refused: [] })
    expect([plan.after.decisions, wrote.after, wrote.not_adding_up.count]).toEqual([1, plan.after, 0])
    expect(await stored()).toEqual(want)
    expect(await status()).toEqual(before)
    // The node's next write is about the same question: not asked anew.
    await patchThread(N, A, { title: 'The gate wood' }, BY)
    const [t] = await stored()
    expect([t!.askId, t!.needsAt, t!.messages[0].replies.map((r: Raw) => [r.id, r.askId, r.at])]).toEqual([ID, at(20), [[rp(20), ID, at(20)]]])
    await undo()
    expect((await stored())[0]!.messages[0].replies[0].text).toBe(OLD)
  })

  it.each([
    ['reportAsk', { id: ID, at: at(20) }], ['askThread', { id: ID, at: at(20) }], ['heldAsk', { id: ID }], ['askOwner', { task: 'bed-z', at: at(20) }], ['letter', { id: 'lt-00000001' }], ['choice', { board: 'b', id: 'c' }],
  ])('a decision on a card with %s is another record\'s too: refused', (k, v) => {
    expect(rewordList(wood({ [k]: v }), list([{}]))).toMatchObject({ done: [], refused: [{ reply: rp(20), why: 'decision' }] })
  })

  it.each([['letter', { id: 'lt-00000001', done: true }], ['choice', { board: 'b', id: 'c', done: true }]])('a %s that is over holds nothing of what the card asks now: changed', (k, v) => {
    expect(rewordList(wood({ [k]: v }), list([{}]))).toMatchObject({ done: [{ reply: rp(20) }], refused: [] })
  })

  it('a question or a choice that says those words itself is named, not changed', () => {
    const t = wood({ ask: `${FROM} pick.` }, { ask: `${FROM} pick.`, choices: [{ label: 'Oak', detail: `${FROM} saw it.` }, { label: 'Pine' }] })
    const { made, done } = rewordList(t, list([{}])), r = (made.messages as Raw[])[0]!.replies[0]
    expect(done[0]!.still).toEqual(['question', 'choices'])
    expect([made.ask, r.ask, r.choices, r.text]).toEqual([t.ask, t.ask, t.messages[0].replies[0].choices, NEW])
  })

  it('two changes of one message, and a line of its own words is named, not changed', async () => {
    await put(gate(OLD, { latest: `${FROM} nothing more.` }))
    const { plan, wrote } = await step({}, { from: 'the hinge', to: 'both hinges' }), [t] = await stored()
    expect(t!.messages[1].replies[0].text).toBe(NEW.replace('the hinge', 'both hinges'))
    expect([t!.reply, t!.latest]).toEqual([t!.messages[1].replies[0].text, `${FROM} nothing more.`])
    expect(plan.reword!.changed.map((x) => x.still)).toEqual([['latest'], []])
    expect(wrote.not_adding_up.count).toBe(0)
  })

  it('taken back after more was written: what is new stays', async () => {
    await put(gate())
    await step({})
    await patchThread(N, A, { title: 'The oak gate' }, BY)
    await undo()
    const [t] = await stored()
    expect([t!.title, t!.messages[1].replies[0].text, t!.messages[1].answer.text]).toEqual(['The oak gate', OLD, OLD])
  })
})

it('the marks of a combined part, of the message its node was told of and of his Undo of an unread mark follow the words', () => {
  const [was, now] = [replyKeyOf(OLD), replyKeyOf(NEW)]
  const t = gate(OLD, { compact: { at: at(40), parts: [{ id: 'x', at: at(20), h: was }, { id: 'y', at: at(5), h: was }] }, unseenTold: { at: at(41), batch: `x@${at(20)}#${was}` } })
  const unread = (words: string) => ({ at: at(42), by: 'human', was: { acted: { at: at(30), how: 'ack' }, words } })
  t.messages[1].replies[0].unread = unread(was)
  const { made } = rewordList(t, list([{}]))
  expect(made.messages[1].replies[0].unread).toEqual(unread(now))
  expect(t.messages[1].replies[0].unread).toEqual(unread(was))
  expect([made.compact, made.unseenTold]).toEqual([{ at: at(40), parts: [{ id: 'x', at: at(20), h: now }, { id: 'y', at: at(5), h: was }] }, { at: at(41), batch: `x@${at(20)}#${now}` }])
  expect(t.messages[1].replies[0].text, 'what it was given is not touched').toBe(OLD)
})
