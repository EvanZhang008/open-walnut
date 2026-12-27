/**
 * A first post or an answer that no message says gets a message of its own (src/core/org/thread-text-said.ts, the step
 * `old_texts` of thread-one-shape-run.ts): counted first, read or not as it was, no question of his ends or starts waiting,
 * no word changed, and taken back whole. On both stores, with the switches of daily use. A temp home; invented garden data.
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
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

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

const stored = async (n = 1): Promise<Raw> => (((await storedThreads(N)).stored as Raw).threads as Raw[]).find((t) => t.id === id(n))!
/** What he sees of a card, a closed one too. */
const seen = async (n = 1) => { const { read } = await storedThreads(N), s = status5Of(read(await stored(n)) as unknown as Status5Thread, NOW); return { ...s, unread: Object.values(s.messages).filter((m) => m === 'read').length + Object.values(s.unrecorded ?? {}).filter((m) => m === 'read').length } }
const plan = () => runOneShape({ dryRun: true, step: 'old_texts' })
const run = async () => { const dry = await plan(); return { dry, wrote: await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' }) } }
const back = async (written?: string) => { const o = { step: 'old_texts' as const, ...(written ? { written } : {}) }, dry = await takeOneShapeBack('all', { ...o, dryRun: true }); return takeOneShapeBack('all', { ...o, dryRun: false, dryRunAt: dry.at }) }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: LIVE_THREADS_FLAGS } as never); await refreshPromptInputs()
  })
  const put = async (...threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it('a dry run counts and writes nothing; the write gives an answer and a first post their message, to the letter; one write goes back alone', async () => {
    await put(card(1, { opener: post(), entriesRead: { opener: at(1) }, messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW)] })] }))
    const was = await stored(), before = await seen(), dry = await plan()
    expect([dry.steps, dry.not_adding_up.count, dry.nodes.to_write]).toEqual([['old_texts'], 0, 1])
    expect(dry.texts).toMatchObject({ put: { count: 2 }, first_posts: 1, answers: 1, unread: 1, unread_closed: 0, open: 2, closed: 0, left: { count: 0, why: {} }, copies_apart: { count: 0 } })
    expect(JSON.stringify(dry)).not.toMatch(/beds|soil|larch|boards/i)
    expect(await stored()).toEqual(was)
    const wrote = await runOneShape({ dryRun: false, dryRunAt: dry.at, step: 'old_texts' }), is = await stored()
    expect(is.opener.replies).toEqual([{ name: 'A1', at: at(1), filedAt: at(1), kind: 'update', from: 'opener', text: POST, placed: true, acted: { at: at(1), how: 'legacy' } }])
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

  it.each<[string, () => Raw]>([
    ['his act on a later reply', () => ({ messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, READ)] })] })],
    ['the word of the agent that a later one took its place', () => ({ messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, { acted: { at: at(41), how: 'done', in: at(40) } }), reply(12, 'B2', 40, NEWER)] })] })],
  ])('one that reads as read by %s, with no mark of its own, is never stored read: it stays, named', async (_why, make) => {
    await put(card(1, make()))
    const was = await stored(), { dry } = await run()
    expect(dry.texts).toMatchObject({ put: { count: 0 }, left: { count: 1, why: { read_without_mark: 1 } } })
    expect(await stored()).toEqual(was)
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

  it('one answer under two messages of his is one message, under the newer, naming the other; his count says it once', async () => {
    await put(card(1, { messages: [his(1, 10, { answer: answer(20) }), his(2, 12, { answer: answer(20) })] }))
    const before = await seen(), { dry, wrote } = await run(), is = await stored(), after = await seen()
    expect([dry.not_adding_up.count, wrote.texts!.put.count]).toEqual([0, 1])
    expect(is.messages.map((m: Raw) => (m.replies ?? []).filter((r: Raw) => r.text === OLD).map((r: Raw) => r.for))).toEqual([[], [[2]]])
    expect([before.unread, after.unread, after.thread, after.unanswered]).toEqual([2, 1, before.thread, before.unanswered])
    await back()
    expect((await stored()).messages[0]).toEqual({ ...his(1, 10, { answer: answer(20) }) })
  })

  it('a closed card is counted apart; a text with no number, one under his answer to a letter and one under his press are named and stay', async () => {
    const pressed = { ...his(5, 50, { answer: answer(60, NEWER) }), req: undefined, reactsTo: { req: 2 } }
    await put(card(1, { closed: { how: 'acked', at: at(100), by: 'human' }, messages: [his(1, 10, { answer: answer(20), replies: [reply(11, 'B1', 30, NEW, READ)] })] }))
    expect((await plan()).texts).toMatchObject({ put: { count: 1 }, open: 0, closed: 1 })
    await put(card(2, { messages: [his(1, 10, { via: 'letter', answer: answer(20) }), pressed] }), card(3, { messages: [{ ...his(7, 10, { answer: answer(20) }), req: undefined, round: undefined }] }))
    const was = [await stored(2), await stored(3)], { dry } = await run()
    expect(dry.texts!.put.count).toBe(0)
    expect(dry.texts!.left.first.map(({ thread, under, why, length }) => [thread, under, why, length])).toEqual([[id(2), tm(1), 'letter', OLD.length], [id(2), tm(5), 'on_an_act', NEWER.length], [id(3), tm(7), 'no_number', OLD.length]])
    expect([await stored(2), await stored(3)]).toEqual(was)
  })

  it('one that only his own close of the card read is his to read again when that close is undone', async () => {
    await put(card(1, { closed: { how: 'acked', at: at(100), by: 'human' }, messages: [his(1, 10, { answer: answer(20) })] }))
    expect((await seen()).unread).toBe(0)
    const { wrote } = await run(), mine = (await stored()).messages[0].replies[0]
    expect([wrote.texts!.unread_closed, mine.acted, (await seen()).unread]).toEqual([0, { at: at(100), how: 'close' }, 0])
    const { read } = await storedThreads(N), undone = undoPress(read(await stored())!, { at: at(100) }).thread as Raw
    expect(undone.messages[0].replies[0].acted).toBeUndefined()
  })

  it('two copies of one message that say other words are listed by id and length, and stay', async () => {
    const slot = answer(20), reworded = reply(11, 'B1', 20, 'The boards of larch come on Tuesday.')
    await put(card(1, { opener: post({ replies: [{ ...reply(12, 'A1', 1, 'The beds are dug.', { from: 'opener', kind: 'update', ...READ }), id: undefined, n: undefined }] }), messages: [his(1, 10, { answer: slot, answerFiled: answerMark(slot as never), replies: [reworded] })] }))
    const was = await stored(), { dry } = await run()
    expect(dry.texts!.put.count).toBe(0)
    expect(dry.texts!.copies_apart.first.map(({ at: place, what }) => [place, what])).toEqual(expect.arrayContaining([[tm(1), 'answer']]))
    expect(dry.texts!.copies_apart.first.every((x) => x.stored > 0 && x.drawn > 0)).toBe(true)
    expect(JSON.stringify(dry)).not.toMatch(/larch|beds/i)
    expect(await stored()).toEqual(was)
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

  it('on random cards nothing he sees changes, and every text has a message or is named', async () => {
    let seed = 20261227
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    const pick = <T,>(...of: T[]): T => of[rnd(of.length)]!
    const texts = [OLD, NEW, NEWER, 'The hose reaches every bed.', `${NEW} ${NEWER}`, 'On it.']
    const cards = Array.from({ length: 160 }, (_x, i) => {
      const messages = Array.from({ length: 1 + rnd(4) }, (_y, k) => {
        const n = i * 10 + k + 1, asked = 5 + k * 20 + rnd(10), slot = answer(asked + rnd(12), pick(...texts), pick<Raw>({}, {}, { interim: true })), other = asked + rnd(25)
        const under = pick<Raw>({}, { answer: slot }, { answer: slot, answerFiled: answerMark(slot as never) }, { answer: slot, readAt: at(asked + 30) }, { answer: slot, replies: [reply(n, `${String.fromCharCode(66 + k)}1`, other, pick(...texts), pick<Raw>({}, {}, READ, { kind: 'update' }, { placed: undefined }))] })
        return { ...his(k + 1, asked, under), id: tm(n), round: String.fromCharCode(66 + k), ...pick<Raw>({}, {}, {}, { req: k + 1 }) }
      }).map((m, k, all) => (k && rnd(5) === 0 && all[k - 1]!.answer ? { ...m, answer: all[k - 1]!.answer, replies: undefined } : m))
      const opener = pick<Raw>({}, { opener: post({ id: `rp-${String(9000 + i).padStart(12, '0')}` }) }, { opener: post({ id: `rp-${String(9000 + i).padStart(12, '0')}`, replies: [reply(5000 + i, 'A1', 30, pick(...texts), { kind: 'update', from: 'summary', ...pick({}, READ) })] }) })
      const summary = pick<Raw>({}, {}, { reply: pick(...texts, POST), replyAt: at(pick(1, 60, 95)), reply_by: BY }), mark = pick<Raw>({}, {}, {}, { ackedAt: at(120) }, { entriesRead: { opener: at(1) } }, { closed: { how: 'acked', at: at(190), by: 'human' } })
      return card(i + 1, { messages: JSON.parse(JSON.stringify(messages)), ...opener, ...summary, ...mark, state: pick('answered', 'answered', 'pending', 'working') })
    })
    await put(...cards)
    // The summaries first: a text he has read must not speak for a summary he has not that says it again.
    const first = await runOneShape({ dryRun: true, step: 'summary_reply' }); await runOneShape({ dryRun: false, dryRunAt: first.at, step: 'summary_reply' })
    const all = async () => Object.fromEntries(await Promise.all(cards.map(async (_c, i) => [id(i + 1), await seen(i + 1)] as const)))
    const was = await all(), kept = JSON.parse(JSON.stringify((await storedThreads(N)).stored)) as Raw, { dry, wrote } = await run(), is = await all()
    expect(dry.not_adding_up).toMatchObject({ count: 0, first: [] })
    expect(wrote.texts!.put.count).toBeGreaterThan(80)
    // What is stored read has a mark of his own behind it, and nothing is stored as answering nothing but a summary.
    expect(((await storedThreads(N)).stored as Raw).threads.flatMap((t: Raw) => t.messages.flatMap((m: Raw) => m.replies ?? [])).filter((r: Raw) => r.noAnswer && r.from !== 'summary')).toEqual([])
    for (const c of cards) {
      const [a, b] = [was[c.id]!, is[c.id]!]
      expect([b.thread, b.unanswered], c.id).toEqual([a.thread, a.unanswered])
      expect(b.messages, c.id).toMatchObject(a.messages)
    }
    expect(Object.values(is).flatMap((x) => Object.keys(x.unrecorded ?? {})).filter((k) => k !== 'description').length).toBe(wrote.texts!.left.count)
    expect((await plan()).texts!.put.count).toBe(0)
    await back(wrote.at)
    const plain = (f: Raw) => f.threads.map((t: Raw) => ({ ...t, nextN: 90 }))
    expect(plain((await storedThreads(N)).stored as Raw)).toEqual(plain(kept))
  })
})
