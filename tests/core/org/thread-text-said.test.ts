/**
 * A first post or an answer that no message says gets a message of its own (src/core/org/thread-text-said.ts, the step
 * `old_texts` of thread-one-shape-run.ts): counted first, read or not as it was, no question of his ends or starts waiting,
 * no word changed, and taken back whole; and the step `asks_filed` (thread-ask-said.ts) beside it. On both stores, with the switches of daily use. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-text-said'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { undoPress } from '../../../src/core/org/thread-ack-undo.js'
import { replyKeyOf } from '../../../src/core/org/thread-reply-view.js'
import { withReadMarks } from '../../helpers/marked-cards.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { textsSaid } from '../../../src/core/org/thread-text-said.js'
import { askSaid, type AskSaid } from '../../../src/core/org/thread-ask-said.js'
import { seesOf, type Sees } from '../../../src/core/org/thread-step-check.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { unrecordedOf } from '../../../src/core/org/thread-unrecorded.js'
import { says, standsIn } from '../../../src/core/org/thread-text-stands.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { groupThreads, threadsForHim } from '../../../src/core/org/thread-groups.js'
import { hasThreadNews, hasUnreadReply } from '../../../src/core/org/thread-view.js'
import { closedKept } from '../../../src/core/org/threads-model.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { unnumbered } from '../../helpers/numbered-threads.js'
import { _forgetNumberMarks, readNumberMarks, threadNumbersPath } from '../../../src/core/org/thread-numbers.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const, SID = '5e55104a-0000-4000-8000-0000000b0a01'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString(), NOW = Date.parse(at(600))
const dir = path.join(WALNUT_HOME, 'org', 'threads'), id = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const POST = 'The beds are dug and the soil is in.', OLD = 'The larch boards come on Monday,  at noon.\n', NEW = 'The boards came; the bed stands.', NEWER = 'The lid is on as well.'
const READ = { acted: { at: at(90), how: 'ack', by: 'human' } }
const reply = (n: number, name: string, min: number, text: string, more: Raw = {}): Raw => ({ name, id: `rp-${String(n).padStart(12, '0')}`, n, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', placed: true, ...more })
const his = (n: number, min: number, more: Raw = {}): Raw => ({ id: tm(n), at: at(min), text: `Question ${n}?`, via: 'chat', req: n + 1, round: String.fromCharCode(65 + n), n: n + 40, ...more })
const post = (more: Raw = {}): Raw => ({ id: 'rp-0000000000f1', text: POST, at: at(1), from: 'node', by: BY, req: 1, round: 'A', n: 1, ...more })
const card = (n: number, more: Raw): Raw => ({ id: id(n), title: 'Raised bed', titled: true, state: 'answered', by: BY, tno: n, nextN: 90, createdAt: at(0), updatedAt: at(200), messages: [], ...more })
const answer = (min: number, text = OLD, more: Raw = {}): Raw => ({ text, at: at(min), sid: SID, host: '__local__', ...more })

/** Cards of every old shape, by chance; `shut`: the closes some have. */
function randomCards(from = 20261227, shut: Raw[] = [{ closed: { how: 'acked', at: at(190), by: 'human' } }]): Raw[] {
  let seed = from
  const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
  const pick = <T,>(...of: T[]): T => of[rnd(of.length)]!
  const texts = [OLD, NEW, NEWER, 'The hose reaches every bed.', `${NEW} ${NEWER}`, 'On it.']
  // A decision kept on the card alone, with no message asking it; older words kept beside the summary.
  const own = (): Raw => pick<Raw>({}, {}, {}, {}, { closed: undefined, state: 'needs', needsAt: at(130), askId: 'wood', ask: 'Larch or oak?', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }], reply: 'Both are in stock.', replyAt: at(130), reply_by: BY }, { reply: NEWER, replyAt: at(95), reply_by: BY, replyEarlier: 'The posts are in the ground.', replyKey: replyKeyOf(NEWER) })
  return Array.from({ length: 160 }, (_x, i) => {
    const messages = Array.from({ length: 1 + rnd(4) }, (_y, k) => {
      const n = i * 10 + k + 1, asked = 5 + k * 20 + rnd(10), slot = answer(asked + rnd(12), pick(...texts), pick<Raw>({}, {}, { interim: true })), other = asked + rnd(25)
      const under = pick<Raw>({}, { answer: slot }, { answer: slot, answerFiled: answerMark(slot as never) }, { answer: slot, readAt: at(asked + 30) }, { answer: slot, replies: [reply(n, `${String.fromCharCode(66 + k)}1`, other, pick(...texts), pick<Raw>({}, {}, READ, { kind: 'update' }, { placed: undefined }))] })
      return { ...his(k + 1, asked, under), id: tm(n), round: String.fromCharCode(66 + k), ...pick<Raw>({}, {}, {}, { req: k + 1 }) }
    }).map((m, k, all) => (k && rnd(5) === 0 && all[k - 1]!.answer ? { ...m, answer: all[k - 1]!.answer, replies: undefined } : m))
      // His act on the answer before it, as an older release stored it: marked (act), and in no Request (reactsTo).
      .map((m, k, all) => (k && rnd(5) === 0 && all[k - 1]!.req !== undefined ? { ...m, text: 'ok', act: true, req: undefined, round: undefined, replies: undefined, reactsTo: { req: all[k - 1]!.req } } : m))
    const opener = pick<Raw>({}, { opener: post({ id: `rp-${String(9000 + i).padStart(12, '0')}` }) }, { opener: post({ id: `rp-${String(9000 + i).padStart(12, '0')}`, replies: [reply(5000 + i, 'A1', 30, pick(...texts), { kind: 'update', from: 'summary', ...pick({}, READ) })] }) })
    const summary = pick<Raw>({}, {}, { reply: pick(...texts, POST), replyAt: at(pick(1, 60, 95)), reply_by: BY }), mark = pick<Raw>({}, {}, {}, { ackedAt: at(120) }, { entriesRead: { opener: at(1) } }, ...shut)
    return card(i + 1, { messages: JSON.parse(JSON.stringify(messages)), ...opener, ...summary, ...mark, state: pick('answered', 'answered', 'pending', 'working'), ...own() })
  })
}

/** The random cards as they are, and with every second one from before numbers: no number and no filed reply. */
const ROWS: Array<[string, (t: Raw, i: number) => Raw]> = [['numbered', (t) => t], ['half with no number', (t, i) => (i % 2 ? unnumbered(t as never) : t)]]

const stored = async (n = 1): Promise<Raw> => withoutWhichMessage(its((await storedThreads(N)).stored, n)), its = (file: unknown, n: number): Raw => ((file as Raw).threads as Raw[]).find((t) => t.id === id(n))!
/** What he sees of a card, a closed one too. */
const seenIn = ({ stored: file, read }: Awaited<ReturnType<typeof storedThreads>>, n: number) => { const s = status5Of(read(its(file, n)) as unknown as Status5Thread, NOW); return { ...s, unread: Object.values(s.messages).filter((m) => m === 'read').length + Object.values(s.unrecorded ?? {}).filter((m) => m === 'read').length } }
const seen = async (n = 1) => seenIn(await storedThreads(N), n)
/** The same of the first `n` cards, from one read of the node. */
const seenOf = async (n: number) => { const file = await storedThreads(N); return Object.fromEntries(Array.from({ length: n }, (_x, i) => [id(i + 1), seenIn(file, i + 1)] as const)) }
type Step = 'old_texts' | 'asks_filed'
const plan = (step: Step = 'old_texts') => runOneShape({ dryRun: true, step })
const run = async (step: Step = 'old_texts') => { const dry = await plan(step); return { dry, wrote: await runOneShape({ dryRun: false, dryRunAt: dry.at, step }) } }
const back = async (written?: string, step: Step = 'old_texts') => { const o = { step, ...(written ? { written } : {}) }, dry = await takeOneShapeBack('all', { ...o, dryRun: true }); return takeOneShapeBack('all', { ...o, dryRun: false, dryRunAt: dry.at }) }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const fresh = async () => {
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
  }
  beforeEach(fresh)
  const put = async (...threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: threads.map(withReadMarks) })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it('a dry run counts and writes nothing; the write gives an answer and a first post their message, to the letter; one write goes back alone', async () => {
    await put(card(1, { opener: post(), entriesRead: { opener: at(1) }, messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }))
    const was = await stored(), before = await seen(), dry = await plan()
    expect([dry.steps, dry.not_adding_up.count, dry.nodes.to_write]).toEqual([['old_texts'], 0, 1])
    expect(dry.texts).toMatchObject({ put: { count: 2 }, first_posts: 1, answers: 1, unread: 1, unread_closed: 0, open: 2, closed: 0, left: { count: 0, why: {} }, copies_apart: { count: 0 } })
    expect(JSON.stringify(dry)).not.toMatch(/beds|soil|larch|boards/i)
    expect(await stored()).toEqual(was)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' }), is = await stored()
    expect(is.opener.replies).toEqual([{ name: 'A1', id: is.opener.id, at: at(1), filedAt: at(1), kind: 'update', from: 'opener', text: POST, placed: true, acted: { at: at(1), how: 'legacy' } }])
    expect(is.messages[0].replies).toEqual([was.messages[0].replies[0], { name: 'B2', id: expect.stringMatching(/^rp-[0-9a-f]{12}$/), n: 90, at: at(20), filedAt: at(20), kind: 'answer', from: 'answer', text: OLD, sid: SID, host: '__local__', placed: true }])
    expect(is.messages[0].answerFiled).toBe(answerMark(was.messages[0].answer))
    expect(wrote.after).toEqual({ ...wrote.before, messages: wrote.before.messages + 2, characters: wrote.before.characters + OLD.length + POST.length })
    const after = await seen()
    expect([after.unread, after.thread, after.unanswered, after.unrecorded]).toEqual([before.unread, before.thread, before.unanswered, undefined])
    expect((await plan()).texts).toMatchObject({ put: { count: 0 }, left: { count: 0 } })
    await back(wrote.at)
    expect(await stored()).toEqual({ ...was, nextN: 91 })
  })

  it.each<[string, () => Raw, string]>([
    ['his old mark on it', () => ({ messages: [his(1, 10, { readAt: at(25), answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }), 'legacy'],
    ['his Acknowledge of the card', () => ({ ackedAt: at(45), messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }), 'legacy'],
    ['a short line that only told', () => ({ messages: [his(1, 10, { answer: answer(20, 'On it.', { interim: true }), replies: [reply(11, 'B1', 30, NEW)] })] }), 'told'],
  ])('one he need not read by %s stays so', async (_why, make, how) => {
    await put(card(1, make()))
    const before = await seen(), { wrote } = await run(), after = await seen(), mine = (await stored()).messages[0].replies.at(-1)
    expect(wrote.texts).toMatchObject({ put: { count: 1 }, unread: 0 })
    expect([mine.text === OLD || mine.text === 'On it.', mine.acted?.how]).toEqual([true, how])
    expect([after.unread, after.thread, after.unanswered]).toEqual([before.unread, before.thread, before.unanswered])
    expect(after.messages[mine.id]).toBe('acknowledged')
  })

  it.each<[string, () => Raw, Raw, string]>([
    ['his act on a later reply', () => ({ messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, READ)] })] }), { at: at(20), how: 'legacy' }, 'rule'],
    ['the word of the agent that a later one took its place', () => ({ messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, { acted: { at: at(41), how: 'done', in: at(40) } }), reply(12, 'B2', 40, NEWER)] })] }), { at: at(41), how: 'done', in: at(40) }, 'newer'],
  ])('one that reads as read by %s, with no mark of its own, is kept as read by that, never as an act of his', async (_why, make, acted, by) => {
    await put(card(1, make()))
    const before = await seen(), { wrote } = await run(), after = await seen(), mine = (await stored()).messages[0].replies.at(-1)
    expect(wrote.texts).toMatchObject({ put: { count: 1 }, unread: 0, by: { [by]: 1 }, left: { count: 0 } })
    expect([mine.text, mine.acted]).toEqual([OLD, acted])
    expect([after.unread, after.thread, after.unanswered, after.messages[mine.id]]).toEqual([before.unread, before.thread, before.unanswered, 'acknowledged'])
  })

  const press = (more: Raw = {}): Raw => ({ ...his(5, 50, { text: 'ok', answer: answer(60, NEWER), ...more }), req: undefined, round: undefined, reactsTo: { req: 2 } })

  it('one said under a press of his is of the Request he pressed on, under the message it can answer, and read as its box is', async () => {
    await put(card(1, { messages: [his(1, 10, { replies: [reply(11, 'B1', 30, NEW, READ)] }), press({ readAt: at(70) }), { ...his(6, 80, { replies: [reply(13, 'B2', 85, 'The hose is in.', READ)] }), req: 2, round: 'B' }] }))
    const before = await seen(), { wrote } = await run(), is = await stored(), after = await seen()
    expect(wrote.texts).toMatchObject({ put: { count: 1 }, unread: 0, left: { count: 0 } })
    expect(is.messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => [r.name, r.text, r.placed, r.acted?.how]))).toEqual([[['B1', NEW, true, 'ack'], ['B3', NEWER, undefined, 'legacy']], [], [['B2', 'The hose is in.', true, 'ack']]])
    expect(is.messages[1].answerFiled).toBe(answerMark(is.messages[1].answer))
    expect([after.unread, after.thread, after.unanswered]).toEqual([before.unread, before.thread, before.unanswered])
    // The next write of the node files it no second time.
    await patchThread(N, id(1), { title: 'The raised bed' } as never, BY)
    expect((await stored()).messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.text === NEWER)).toHaveLength(1)
  })

  it('one said under a press of his that the page says no status of, and counts nowhere, asks nothing of him after it either', async () => {
    await put(card(1, { messages: [his(1, 10, { replies: [reply(11, 'B1', 30, NEW, READ)] }), press()] }))
    const was = await seen(), silent = await run(), now = await seen()
    expect(silent.wrote.texts).toMatchObject({ put: { count: 1, first: [{ by: 'no_status' }] }, unread: 0, by: { no_status: 1 } })
    expect([now.unread, now.thread, now.unanswered]).toEqual([was.unread, was.thread, was.unanswered])
  })

  it.each<[string, Raw]>([
    ['the agent that owns it, with its reason', { by: BY, why: 'Both beds are dug.' }], ['another agent', { by: 'task:bed-b', how: 'dropped' }], ['Walnut', { by: 'agent', settled: 'chat' }], ['a reaction of his elsewhere', { by: 'human', reacted: true }],
  ])('one he has not read on a card closed by %s: the card stays closed, is done, and is in no count, then and after the next writes', async (who, by) => {
    // Closed today: an old one with nothing kept for him is no longer in the list at all.
    const shut = { at: new Date(Date.now() - 3600_000).toISOString(), how: 'acked', ...by }
    await put(card(1, { closed: shut, opener: post(), messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }), card(2, { title: 'Path', messages: [his(3, 10, { replies: [reply(12, 'D1', 20, NEW, READ)] })] }))
    // Every count a page or a phone takes of the threads, the group it stands in, and what decides that it is kept.
    const page = async () => {
      const f = (await readThreads(N)).threads, t = f.find((x) => x.id === id(1))!
      return { closed: f.map((x) => x.closed), counted: threadsForHim(f).some((x) => x.id === t.id), kept: closedKept(t), group: Object.entries(groupThreads([t])).filter(([, l]) => l.length).map(([g]) => g), left: [hasUnreadReply(t as never), hasThreadNews(t as never)], ...(({ thread, unread }) => ({ status: thread, unread }))(await seen()) }
    }
    const before = await page(), { wrote } = await run()
    expect(wrote.texts).toMatchObject({ put: { count: 2 }, unread: 0, unread_closed: who.startsWith('a reaction') ? 0 : 1 })
    expect(await page()).toEqual(before)
    expect([before.closed.filter(Boolean).length, before.status, before.counted]).toEqual([1, 'done', false])
    await patchThread(N, id(2), { title: 'The path' } as never, BY)
    await patchThread(N, id(2), { reply: 'The path is laid.', state: 'answered' } as never, BY)
    const after = await page()
    expect({ ...after, closed: after.closed.map((c) => c?.at) }).toEqual({ ...before, closed: before.closed.map((c) => c?.at) })
  })

  it('one under a question that reads as waiting stays, named: the next write of the node files it as the answer it is, and the wait ends', async () => {
    await put(card(1, { messages: [his(1, 10, { answer: answer(20) }), his(2, 40)] }), card(2, { title: 'Path', messages: [his(3, 10, { replies: [reply(12, 'D1', 20, NEW, READ)] })] }))
    const was = await stored(), before = await seen(), { dry } = await run()
    expect(before.unanswered).toEqual([tm(1), tm(2)])
    expect(dry.texts!.left).toMatchObject({ why: { question_waits: 1 }, first: [{ thread: id(1), under: tm(1), length: OLD.length }] })
    expect(await stored()).toEqual(was)
    await patchThread(N, id(2), { title: 'The path' } as never, BY)
    const after = await seen()
    expect([after.unanswered, (await stored()).messages[0].replies.map((r: Raw) => [r.text, r.kind, r.noAnswer])]).toEqual([[tm(2)], [[OLD, 'answer', undefined]]])
  })

  it('one answer under two messages of his that he has not read is two he has to read: the card stays as it is, and is counted', async () => {
    await put(card(1, { messages: [his(1, 10, { answer: answer(20) }), his(2, 12, { answer: answer(20) })] }))
    const was = await stored(), { dry, wrote } = await run()
    for (const r of [dry, wrote]) expect([r.texts!.put.count, r.status_otherwise.count, r.status_otherwise.first[0]]).toEqual([0, 1, { node: N, thread: id(1), step: 'old_texts', what: 'unread, waits' }])
    expect([wrote.before, await stored()]).toEqual([wrote.after, was])
    // What it would be: one message, under the newer, naming the other.
    const { read } = await storedThreads(N), one = textsSaid(was, (x) => read(x as never), NOW)
    expect([one.put.length, (one.made as Raw).messages.map((m: Raw) => (m.replies ?? []).map((r: Raw) => [r.text, r.for]))]).toEqual([1, [[], [[OLD, [2]]]]])
  })

  it('a closed card is counted apart; one under his answer to a letter and one under a press on a Request that is elsewhere are named and stay', async () => {
    const pressed = { ...his(5, 50, { answer: answer(60, NEWER) }), req: undefined, reactsTo: { req: 9 } }
    await put(card(1, { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' }, messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, READ)] })] }))
    expect((await plan()).texts).toMatchObject({ put: { count: 1 }, open: 0, closed: 1 })
    await put(card(2, { messages: [his(1, 10, { via: 'letter', answer: answer(20) }), pressed] }))
    const was = await stored(2), { dry } = await run()
    expect(dry.texts!.put.count).toBe(0)
    expect(dry.texts!.left.first.map(({ thread, under, why, length }) => [thread, under, why, length])).toEqual([[id(2), tm(1), 'letter', OLD.length], [id(2), tm(5), 'no_request', NEWER.length]])
    expect(await stored(2)).toEqual(was)
  })

  it('one that only his own close of the card read is his to read again when that close is undone', async () => {
    await put(card(1, { closed: { how: 'acked', at: at(100), by: 'human' }, messages: [his(1, 10, { answer: answer(20), asksNothing: true })] }))
    expect((await seen()).unread).toBe(0)
    const { wrote } = await run(), mine = (await stored()).messages[0].replies[0]
    expect([wrote.texts!.unread_closed, mine.acted, (await seen()).unread]).toEqual([0, { at: at(100), how: 'close' }, 0])
    const { read } = await storedThreads(N), undone = undoPress(read(await stored())!, { at: at(100) }).thread as Raw
    expect(undone.messages[0].replies[0].acted).toBeUndefined()
  })

  it('two copies of one message that are not alike are listed by kind and length, never by a word, and stay', async () => {
    const LONG = 'The larch boards come on Monday at noon, on the cart from the mill.', two = (n: number, copy: string, now: string): Raw => { const slot = answer(20, copy); return card(n, { ...(n === 2 ? { closed: { how: 'dropped', at: at(100), by: 'agent' } } : {}), messages: [his(n, 10, { answer: slot, answerFiled: answerMark(slot as never), replies: [reply(10 + n, 'B1', 20, now)] })] }) }
    const kinds: Array<[string, string, string]> = [['reworded', LONG, 'They come on Tuesday.'], ['reworded', `${LONG.slice(0, 50)}\u2026`, LONG], ['reply_has_more', LONG, `${LONG}\n\nThe bed stands.`], ['copy_has_more', `${LONG}\n\nThe bed stands.`, LONG]]
    await put(...kinds.map(([, copy, now], i) => two(i + 1, copy, now)))
    const was = await Promise.all(kinds.map((_k, i) => stored(i + 1))), { dry } = await run(), apart = dry.texts!.copies_apart
    expect(dry.texts!.put.count).toBe(0)
    expect(apart.first.map((x) => [x.thread, x.at, x.copy, x.kind, x.copy_length, x.reply_length])).toEqual(kinds.map(([kind, copy, now], i) => [id(i + 1), `rp-${String(11 + i).padStart(12, '0')}`, 'answer', kind, copy.length, now.length]))
    expect([apart.kinds, apart.kinds_open]).toEqual([{ reworded: 2, reply_has_more: 1, copy_has_more: 1 }, { reworded: 1, reply_has_more: 1, copy_has_more: 1 }])
    expect(JSON.stringify(dry)).not.toMatch(/larch|beds/i)
    expect(await Promise.all(kinds.map((_k, i) => stored(i + 1)))).toEqual(was)
  })

  it('his Acknowledge of the new message reads it alone, and it stays when the step is taken back', async () => {
    await put(card(1, { opener: post(), entriesRead: { opener: at(1) }, messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }))
    await run()
    const mine = (await stored()).messages[0].replies[1]
    await patchThread(N, id(1), { ack_answer: mine.id, ack_answer_at: mine.at } as never, 'human')
    const after = await seen()
    expect([after.messages[mine.id], after.unread]).toEqual(['acknowledged', 1])
    await back()
    const is = await stored()
    expect([is.messages[0].replies.map((r: Raw) => r.text), is.opener.replies]).toEqual([[NEW, OLD], undefined])
  })

  it('a message with no number gets the one the next write would give it, with its text, and the ones of the node count on from there', async () => {
    const old = (n: number, min: number, more: Raw = {}): Raw => unnumbered(card(n, { createdAt: at(min), messages: [his(7, min + 10, { id: tm(n * 10), answer: answer(min + 20) })], ...more }) as never)
    _forgetNumberMarks(); await fsp.rm(threadNumbersPath(), { force: true })
    await put(old(1, 30), old(2, 5, { opener: post() }), card(9, { messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 20, OLD, READ)] })] }), old(3, 40, { messages: [his(7, 50, { id: tm(30) })] }))
    const was = [await stored(1), await stored(2), await stored(9), await stored(3)], { dry, wrote } = await run()
    expect(dry.texts).toMatchObject({ numbered: 3, put: { count: 3 }, left: { count: 0 } })
    const now = [await stored(1), await stored(2), await stored(9), await stored(3)], head = (m: Raw) => [m.req, m.round, (m.replies ?? []).map((r: Raw) => [r.name, r.text])]
    // Threads and Requests by their own times, after the highest number that stands on the node.
    expect(now.map((t) => t.tno)).toEqual([11, 10, 9, 12])
    expect(now.map((t) => [...(t.opener ? [head(t.opener)] : []), ...t.messages.map(head)])).toEqual([
      [[5, 'A', [['A1', OLD]]]], [[3, 'A', [['A1', POST]]], [4, 'B', [['B1', OLD]]]], [[2, 'B', [['B1', OLD]]]], [[6, 'A', []]],
    ])
    expect(now[2]).toEqual(was[2])
    // The next write of the node gives none of them another, and the number after them to what comes.
    await patchThread(N, id(9), { title: 'The path' } as never, BY)
    expect((await Promise.all([1, 2, 3].map((n) => stored(n)))).map((t) => t.messages[0].req)).toEqual([5, 4, 6])
    expect(await readNumberMarks(N)).toEqual({ req: 7, thread: 13 })
    await fresh(); await put(...was)
    const again = await run()
    expect(again.wrote.texts).toMatchObject({ numbered: 3, put: { count: 3 } })
    await back(again.wrote.at)
    expect([await stored(1), await stored(2), await stored(9), await stored(3)]).toEqual(was)
  })

  it.each<[string, (t: Raw, i: number) => Raw]>(ROWS)('%s: on random cards nothing he sees changes, and every text has a message or is named', async (_how, as) => {
    const cards = randomCards().map(as)
    await put(...cards)
    // The summaries first: a text he has read must not speak for a summary he has not that says it again.
    const first = await runOneShape({ dryRun: true, step: 'summary_reply' }); await runOneShape({ dryRun: false, dryRunAt: first.at, step: 'summary_reply' })
    const all = () => seenOf(cards.length)
    const was = await all(), kept = JSON.parse(JSON.stringify(withoutWhichMessage((await storedThreads(N)).stored))) as Raw, { dry, wrote } = await run(), is = await all()
    expect(dry.not_adding_up).toMatchObject({ count: 0, first: [] })
    expect(wrote.texts!.put.count).toBeGreaterThan(80)
    // Nothing is stored as answering nothing but a summary.
    expect((withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads.flatMap((t: Raw) => t.messages.flatMap((m: Raw) => m.replies ?? [])).filter((r: Raw) => r.noAnswer && r.from !== 'summary')).toEqual([])
    for (const c of cards) {
      const [a, b] = [was[c.id]!, is[c.id]!]
      expect([b.thread, b.unanswered], c.id).toEqual([a.thread, a.unanswered])
      const { decision: _asked, ...messages } = a.messages as Raw
      expect(b.messages, c.id).toMatchObject(messages)
    }
    // Those with none are named, each, with why.
    const { stored: now, read } = await storedThreads(N), bare = (now as Raw).threads.flatMap((t: Raw) => {
      const said = [t.opener, ...t.messages].flatMap((m: Raw) => m?.replies ?? []).map((r: Raw) => r.text)
      return [...unrecordedOf(read(t) as never), ...t.messages.filter((m: Raw) => m.reactsTo && m.answer && !said.some((x: string) => standsIn(m.answer.text, x) || says(m.answer.text, x)))].map(() => ({ thread: t.id }))
    })
    const held = new Set(wrote.status_otherwise.first.map((x) => x.thread)), bareOn = (on: boolean) => bare.filter((x) => held.has(x.thread) === on).length
    expect([bareOn(false), wrote.status_otherwise.more, held.size]).toEqual([wrote.texts!.left.count, 0, wrote.status_otherwise.count])
    expect(bareOn(true)).toBeGreaterThanOrEqual(held.size)
    expect(wrote.texts!.by).toMatchObject({ rule: expect.any(Number), no_status: expect.any(Number) })
    expect((await plan()).texts!.put.count).toBe(0)
    await back(wrote.at)
    const plain = (f: Raw) => f.threads.map((t: Raw) => ({ ...t, nextN: 90 }))
    expect(plain(withoutWhichMessage((await storedThreads(N)).stored) as Raw)).toEqual(plain(kept))
  })

  it.each<[string, (t: Raw, i: number) => Raw]>(ROWS)('%s: the next ordinary write of the node opens no closed card after it, and moves nothing it would not move without it', async (_how, as) => {
    const today = new Date(Date.now() - 3600_000).toISOString(), other = card(900, { title: 'Path' }), quiet = { ...other, messages: [his(3, 10, { id: tm(9001), replies: [reply(9001, 'D1', 20, NEW, READ)] })] }
    const cards = randomCards(7, [{ closed: { how: 'acked', at: today, by: 'human' } }, { closed: { how: 'acked', at: today, by: BY, why: 'All beds are dug.' } }, { closed: { how: 'dropped', at: today, by: 'task:bed-b' } }]).map(as)
    const all = async () => { const file = await storedThreads(N); return Object.fromEntries(cards.map((_c, i) => { const s = seenIn(file, i + 1), t = its(file.stored, i + 1); return [id(i + 1), { thread: s.thread, unread: s.unread, waits: s.unanswered?.join() ?? '', closed: t.closed?.at ?? '', again: !!t.openedAgain, decision: JSON.stringify([t.state === 'needs', t.ask, t.options]) }] as const })) }
    const asked: number[] = []
    const go = async (step: boolean) => {
      await fresh(); await put(...cards, quiet)
      const was = await all(); let made = 0
      if (step) { const { wrote } = await run(); made = wrote.texts!.put.count; expect(wrote.after.unread).toBe(wrote.before.unread); expect(await all()).toEqual(Object.fromEntries(Object.entries(was).map(([k, v]) => [k, { ...v, unread: expect.any(Number) }]))) }
      await patchThread(N, id(900), { title: 'The path' } as never, BY)
      // And one that says its reply holds what the unread ones say, on each card that asks him something.
      const asks = (await readThreads(N)).threads.filter((t) => t.state === 'needs' && !t.closed)
      for (const t of asks) await patchThread(N, t.id, { reply: 'Both are in stock till Friday.', covers: at(150) } as never, BY).catch(() => {})
      asked.push(asks.length)
      return { was, made, is: await all() }
    }
    const without = await go(false), withIt = await go(true)
    expect(withIt.made).toBeGreaterThan(60)
    expect(asked[0]).toBeGreaterThan(5); expect(asked[1]).toBe(asked[0])
    for (const [k, was] of Object.entries(withIt.was)) {
      const is = withIt.is[k]!, not = without.is[k]!
      expect([is.closed, is.again], k).toEqual([was.closed, false])
      for (const f of ['thread', 'waits', 'decision'] as const) expect([was[f], not[f]], `${k} ${f}`).toContain(is[f])
    }
  }, 60_000)

  // The card's words, or its first post, are the decision's own and are counted as one more to read beside it. With a message that asks it they are not, so every such card stays as it is.
  it('a decision only its card shows: its message would be one less to read, so the card stays, and is counted', async () => {
    const wood: Raw = { state: 'needs', needsAt: at(130), askId: 'wood', ask: 'Larch or oak?', options: [{ id: 'a', label: 'Larch' }, { id: 'b', label: 'Oak' }] }
    await put(card(1, { ...wood, reply: 'Both are in stock.', replyAt: at(130), reply_by: BY, messages: [his(1, 10, { replies: [reply(11, 'B1', 20, NEW, READ)] }), his(2, 40, { text: 'And the lid?' })] }), card(2, { ...wood, opener: post() }), card(3, { messages: [his(1, 10)] }))
    const was = [await stored(1), await stored(2), await stored(3)], { dry, wrote } = await run('asks_filed')
    expect([dry.not_adding_up.count, wrote.nodes.written, wrote.asks!.put.count, wrote.asks!.left.count]).toEqual([0, 0, 0, 0])
    expect(wrote.status_otherwise).toMatchObject({ count: 2, first: [1, 2].map((n) => ({ thread: id(n), step: 'asks_filed', what: 'unread' })), what: { unread: 2 } })
    expect([await stored(1), await stored(2), await stored(3)]).toEqual(was)
    // The message it would be, where the write would file it, and everything else he sees the same.
    const { read } = await storedThreads(N), [one, two] = was.map((t) => askSaid(t, (x) => read(x as never), Date.now())) as [AskSaid, AskSaid]
    expect([one.put, two.put]).toMatchObject([{ under: tm(2), choices: 2, fewer: 1 }, { under: 'opener', choices: 2, fewer: 1 }])
    expect((one.made as Raw).messages[1].replies[0]).toMatchObject({ name: 'C1', kind: 'ask', from: 'ask', at: at(130), text: 'Both are in stock.', ask: 'Larch or oak?', askId: 'wood', options: ['Larch', 'Oak'], placed: true })
    expect((two.made as Raw).opener.replies.at(-1)).toMatchObject({ kind: 'ask', text: 'Larch or oak?', askId: 'wood' })
  })

  it.each<[string, (t: Raw, i: number) => Raw]>(ROWS)('%s: on random cards each decision only its card shows would get its message, and stays for that one less to read', async (_how, as) => {
    const cards = randomCards().map(as)
    await put(...cards)
    await run()
    const alone = (t: Raw) => t.state === 'needs' && !t.closed && ![t.opener, ...t.messages].some((h: Raw) => h?.replies?.some((r: Raw) => r.kind === 'ask' && r.askId === t.askId))
    const { stored: before, read } = await storedThreads(N), were = (before as Raw).threads.filter(alone) as Raw[], { dry, wrote } = await run('asks_filed')
    expect(dry.not_adding_up).toMatchObject({ count: 0, first: [] })
    if (_how === 'numbered') expect(were.length).toBeGreaterThan(10)
    expect([wrote.nodes.written, wrote.status_otherwise.count + wrote.asks!.left.count]).toEqual([0, were.length])
    for (const t of were) {
      const made = askSaid(t, (x) => read(x as never), Date.now()), [a, b] = [t, made.made].map((x) => seesOf(read(x as never)! as never, Date.now())) as [Sees, Sees]
      const { decision: _asked, ...words } = a.words
      if (made.put) { expect([b.thread, b.waits, a.unread - b.unread], t.id).toEqual([a.thread, a.waits, made.put.fewer]); expect(b.words, t.id).toMatchObject(words) }
    }
  }, 60_000)

  it('of two answers of which one holds the other, a card an agent closed is left as it is when filing the first would open it at the next write', async () => {
    const told = 'The boards came; the bed stands.', whole = `${told} The lid is on as well.`, today = new Date(Date.now() - 3600_000).toISOString()
    const press: Raw = { ...his(5, 24, { text: 'ok', answer: answer(33, whole), replies: undefined }), req: undefined, round: undefined, reactsTo: { req: 2 } }
    await put(card(1, { closed: { how: 'acked', at: today, by: BY, why: 'Done.' }, messages: [his(1, 6, { answer: answer(15, told, { interim: true }) }), press] }), card(2, { title: 'Path', messages: [his(3, 10, { replies: [reply(12, 'D1', 20, NEW, READ)] })] }))
    const { wrote } = await run()
    await patchThread(N, id(2), { title: 'The path' } as never, BY)
    const t = await stored()
    expect([t.closed?.at, t.openedAgain]).toEqual([today, undefined])
    expect(wrote.texts!.put.count + wrote.texts!.left.count).toBeGreaterThan(0)
  })

  it('what a run is told to leave out is not read and not written, by its dry run and by its write, and is counted', async () => {
    const one = (n: number) => card(n, { messages: [his(n, 10, { answer: answer(20), replies: [reply(10 + n, 'B1', 30, NEW)] })] })
    await put(one(1), one(2))
    await fsp.writeFile(path.join(dir, 'bed-private-1.json'), JSON.stringify({ version: 1, taskId: 'bed-private-1', threads: [one(3)] })); if (onDb) await readThreads('bed-private-1')
    const was = await stored(2), theirs = JSON.stringify(withoutWhichMessage((await storedThreads('bed-private-1')).stored)), skip = [` ${id(2).toUpperCase()} `, 'BED-priv']
    // A name that is of nothing stops the run: the card it was meant for would be read and changed.
    for (const wrong of [id(8), 'bed-privat3', '  ']) await expect(runOneShape({ dryRun: true, step: 'old_texts', skip: [...skip, wrong] })).rejects.toMatchObject({ status: 404, code: 'unknown_skip' })
    await expect(runOneShape({ dryRun: true, step: 'old_texts', skip: [id(3), 'bed-private-1'] })).rejects.toThrow(/left out whole/)
    const dry = await runOneShape({ dryRun: true, step: 'old_texts', skip })
    expect([dry.left_out, dry.texts!.put.count, dry.nodes.all, dry.before.threads]).toEqual([{ named: 2, tasks: 1, threads: 1 }, 1, 1, 1])
    await expect(runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts', skip: [id(2)] })).rejects.toThrow(/numbers first/)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' })
    expect([wrote.left_out, wrote.texts!.put.count, wrote.nodes.written]).toEqual([{ named: 2, tasks: 1, threads: 1 }, 1, 1])
    expect([await stored(2), JSON.stringify(withoutWhichMessage((await storedThreads('bed-private-1')).stored))]).toEqual([was, theirs])
    await back(wrote.at)
    expect([(await stored(1)).messages[0].replies.length, await stored(2)]).toEqual([1, was])
  })
})
