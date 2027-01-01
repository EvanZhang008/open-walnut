/**
 * A card's summary that no message says gets a message of its own (src/core/org/thread-summary-said.ts, the step
 * `summary_reply` of thread-one-shape-run.ts): counted first, nothing new asked of him, read by either name a client
 * presses, and taken back whole. And no write leaves such a summary any more (thread-requests-write.ts summariesSaid).
 * On both stores, with the switches of daily use. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-summary-said'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { splitBack } from '../../../src/core/org/thread-merge-back.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { outlastsNextWrite, seesOf } from '../../../src/core/org/thread-step-check.js'
import { status5Of, summaryUnsaid, statusItemsOf, unansweredOf } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { flushThreadsExports } from '../../../src/core/org/threads-sync.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { mergeThread, patchThread, readThreads, setThreadAnswers, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-a', BY = `task:${N}` as const
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), id = (x: string) => `th-00000000000${x}`
const SAID = 'The posts stand along the north side, and the wire is up.', NOTE = 'The gate is ordered for Monday, in oak.'
const LONG = Array.from({ length: 80 }, (_, i) => `Post ${i} stands deep in dry sand.`).join(' ')
const SID = '5e55104a-0000-4000-8000-0000000b0a01'
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: `rp-${String(n).padStart(12, '0')}`, n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', ...more })
const msg = (n: number, min: number, replies: Raw[] = [], more: Raw = {}): Raw => ({ id: `tm-${String(n).padStart(12, '0')}`, at: at(min), text: `Question ${n}?`, via: 'chat', req: n, round: 'A', n: n + 50, ...(replies.length ? { replies, answer: { text: replies[0]!.text, at: replies[0]!.at }, answerFiled: 'x' } : {}), ...more })
/** A card whose summary, of minute 30, was written before its replies were kept. */
const card = (x: string, messages: Raw[], more: Raw = {}): Raw => ({ id: id(x), title: 'Fence', titled: true, state: 'answered', by: BY, tno: x.charCodeAt(0), nextN: 90, createdAt: at(0), updatedAt: at(60), reply: SAID, replyAt: at(30), reply_by: BY, reply_sid: SID, reply_host: '__local__', messages, ...more })
const read = { acted: { at: at(5), how: 'ack' } }
const opener = { id: 'rp-0000000000f1', text: 'The fence is old.', at: at(1), from: 'node', by: BY, req: 9, round: 'A', n: 1, replies: [] }

const live = async (more: Raw = {}) => { await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS, ...more } } as never); await refreshPromptInputs() }
const stored = async (x = 'a'): Promise<Raw> => withoutWhichMessage((((await storedThreads(N)).stored as Raw).threads as Raw[]).find((t) => t.id === id(x))!)
const all = (t: Raw): Array<{ head: string; r: Raw }> => [t.opener, ...t.messages].filter(Boolean).flatMap((h: Raw) => (h.replies ?? []).map((r: Raw) => ({ head: h.id, r })))
const said = (t: Raw) => all(t).filter(({ r }) => r.text === SAID)
const unread = async (x = 'a') => { const t = (await readThreads(N)).threads.find((y) => y.id === id(x))!; return statusItemsOf(t as never).filter((i) => i.item.author === 'node' && !i.item.acted && !i.item.told).flatMap((i) => i.boxes ?? []) }
const run = async () => { const plan = await runOneShape({ dryRun: true, step: 'summary_reply' }); return { plan, wrote: await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'summary_reply' }) } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    // The last case's write of its cards to the file may be under way (threads-sync.ts scheduleExport): it would land over what this one puts there.
    await flushThreadsExports()
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await live()
  })
  const put = async (...threads: Raw[]) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it('a dry run counts and writes nothing; the write gives it its message and nothing else; it goes back', async () => {
    await put(card('a', [msg(1, 10, [reply(12, NOTE, read)]), msg(2, 40, [reply(41, 'It is oiled.', read)], { readsNothing: true })]))
    const was = await stored(), plan = await runOneShape({ dryRun: true, step: 'summary_reply' })
    expect([plan.steps, plan.not_adding_up.count, plan.nodes.to_write]).toEqual([['summary_reply'], 0, 1])
    expect(plan.summaries).toMatchObject({ put: { count: 1 }, unread: 1, unread_closed: 0, open: 1, closed: 0, left: { count: 0 } })
    expect(JSON.stringify(plan)).not.toMatch(/fence|posts|wire|gate/i)
    expect(await stored()).toEqual(was)
    expect(await unread()).toEqual(['description'])
    const wrote = await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'summary_reply' }), is = await stored(), [mine] = said(is)
    // Under what he had asked by then, not under his later question.
    expect(mine).toEqual({ head: 'tm-000000000001', r: { id: expect.stringMatching(/^rp-[0-9a-f]{12}$/), name: 'A13', n: 90, at: at(30), filedAt: at(30), kind: 'update', from: 'summary', text: SAID, by: BY, sid: SID, host: '__local__', placed: true, noAnswer: true } })
    expect(wrote.after).toEqual({ ...wrote.before, messages: wrote.before.messages + 1, characters: wrote.before.characters + SAID.length })
    expect({ ...is, nextN: 90, messages: is.messages.map((m: Raw) => ({ ...m, ...(m.replies ? { replies: m.replies.filter((r: Raw) => r.id !== mine!.r.id) } : {}) })) }).toEqual(was)
    expect((await unread()).length).toBe(1)
    expect((await runOneShape({ dryRun: true, step: 'summary_reply' })).summaries!.put.count).toBe(0)
    const back = await takeOneShapeBack('all', { step: 'summary_reply', dryRun: true })
    await takeOneShapeBack('all', { step: 'summary_reply', dryRun: false, dryRunAt: back.at })
    // The number the next message gets never goes back, or one would be given twice.
    expect(await stored()).toEqual({ ...was, nextN: 91 })
  })

  it.each([
    ['its first post alone', () => card('a', [], { opener }), opener.id],
    ['his one question, asked after it', () => card('a', [msg(1, 40)]), undefined],
    ['his question with no answer, and the first post', () => card('a', [msg(1, 40)], { opener }), opener.id],
    ['his question before it, with no answer', () => card('a', [msg(1, 10)]), undefined],
  ] as const)('on a card with %s: as many unread and as many questions with no answer as before', async (_what, make, head) => {
    await put(make())
    const { plan, wrote } = await run()
    expect(plan.not_adding_up).toMatchObject({ count: 0, first: [] })
    expect([wrote.after.unread, wrote.after.unanswered, wrote.after.decisions]).toEqual([wrote.before.unread, wrote.before.unanswered, wrote.before.decisions])
    expect(plan.summaries).toMatchObject({ put: { count: 1 }, left: { count: 0 } })
    const [mine] = said(await stored())
    if (head) expect(mine!.head).toBe(head)
    expect((await unread()).filter((b) => b !== 'opener').length).toBeLessThanOrEqual(1)
  })

  it('one he has read gets a read message, one he would find unread on a closed card waits, his own words get none', async () => {
    await put(card('a', [msg(1, 10, [reply(12, NOTE, read)])], { ackedAt: at(45), known: { through: 'tm-000000000001', at: at(45), by: 'human' } }), card('b', [msg(2, 10, [reply(13, NOTE, read)])], { closed: { how: 'acked', at: at(50), by: BY } }),
      card('c', [msg(3, 10, [reply(14, NOTE, read)])], { reply_by: 'human' }), card('d', [msg(4, 10, [reply(15, SAID, read)])]))
    const items = await unread()
    const { plan } = await run()
    expect(plan.summaries).toMatchObject({ put: { count: 1 }, open: 1, closed: 0, unread_closed: 0, left: { first: [{ thread: id('b'), why: 'would_change_more' }] } })
    expect(said(await stored('a'))[0]!.r.acted ? 0 : 1).toBe(items.length)
    expect(said(await stored('b')), 'a closed card that asks nothing asks nothing after it').toHaveLength(0)
    expect(said(await stored('c'))).toHaveLength(0)
    expect(said(await stored('d'))).toHaveLength(1)
  })

  const owed = async (x = 'a') => { const t = (await readThreads(N)).threads.find((y) => y.id === id(x))!; return statusItemsOf(t as never).filter((i) => i.owed).length }

  describe.each([true, false])('with threads_request_response %s', (on) => {
    it.each(['description', 'its id'])('beside his one question with no answer: his Acknowledge of %s reads the message, answers nothing and closes nothing; the answer that comes later does', async (name) => {
      await live({ threads_request_response: on })
      // At work the summary tells how it goes and answers nothing; on a card the node called answered it would answer the question (thread-status5.ts).
      await put(card('a', [msg(1, 10)], { state: 'working' }))
      expect([await owed(), await unread()]).toEqual([1, ['description']])
      await run()
      expect([await owed(), (await unread()).length]).toEqual([1, 1])
      const mine = said(await stored())[0]!.r
      await patchThread(N, id('a'), { ack_answer: name === 'description' ? 'description' : mine.id, ack_answer_at: mine.at } as never, 'human')
      expect(said(await stored())[0]!.r.acted).toMatchObject({ how: 'ack' })
      expect([await owed(), await unread(), (await stored()).closed]).toEqual([1, [], undefined])
      await patchThread(N, id('a'), { state: 'answered', reply: 'It stands since Friday.' } as never, BY)
      expect([await owed(), (await unread()).length]).toEqual([0, 1])
    })

    it.each([['other words', 'It stands since Friday.'], ['the very same words', SAID]])('the answer written with %s while the message is unread answers his question', async (_how, words) => {
      await live({ threads_request_response: on })
      await put(card('a', [msg(1, 10)]))
      await run()
      await setThreadAnswers(N, new Map([['tm-000000000001', { text: words, at: new Date().toISOString(), sid: SID } as never]]))
      expect(all(await stored()).filter((x) => x.r.text === words && !x.r.noAnswer)).toHaveLength(1)
      expect(await owed()).toBe(0)
    })

    it.each(['description', 'its id'])('his Acknowledge of %s reads it, once and for all', async (name) => {
      await live({ threads_request_response: on })
      await put(card('a', [msg(1, 10, [reply(12, NOTE, read)])]))
      await run()
      const mine = said(await stored())[0]!.r
      await patchThread(N, id('a'), { ack_answer: name === 'description' ? 'description' : mine.id, ack_answer_at: mine.at } as never, 'human')
      expect(said(await stored())[0]!.r.acted).toMatchObject({ how: 'ack' })
      expect(await unread()).toEqual([])
    })
  })

  it('on random cards the step changes no word of a card: its status, each box and what he still waits for stay, but for the message it files', async () => {
    let seed = 20261226
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n) }
    const pick = <T,>(...of: T[]): T => of[rnd(of.length)]!
    const HOLD = { text: 'On it.', part: true, interim: true }
    const cards = Array.from({ length: 120 }, (_x, i) => {
      const messages = Array.from({ length: 1 + rnd(4) }, (_y, k) => {
        const n = i * 10 + k + 1, asked = 2 + k * 10 + rnd(8), told = asked + 1 + rnd(25), t = { at: at(told), filedAt: at(told) }
        const under = pick<Raw>({}, {}, { replies: [reply(n, 'The wire is measured.', { ...t, ...pick({}, read) })] }, { replies: [reply(n, HOLD.text, { ...t, kind: 'update', told: true, acted: { at: at(told), how: 'told' } })], answer: { ...HOLD, at: at(told) } },
          { replies: [reply(n, HOLD.text, { ...t, kind: 'update', told: true, acted: { at: at(told), how: 'told' } })], answer: { ...HOLD, at: at(told), handedTo: ['task-posts'], ...pick({}, { handedAsks: ['rq-0000000000f1'], handedSettledAt: at(told + rnd(20)) }) } })
        return { ...msg(k + 1, asked), id: `tm-${String(n).padStart(12, '0')}`, round: String.fromCharCode(65 + k), ...under }
      })
      return { ...card('a', messages, { state: pick('answered', 'answered', 'pending', 'working'), replyAt: at(5 + rnd(50)), ...pick<Raw>({}, {}, { entriesRead: { description: at(90) } }) }), id: `th-${String(i + 1).padStart(12, '0')}`, tno: i + 1 }
    })
    await put(...cards)
    const NOW = Date.parse(at(600))
    // The summary's own word in the boxes and among the words no message holds goes with its message.
    const words = async () => Object.fromEntries((await readThreads(N)).threads.map((t) => { const { messages, boxes, ...rest } = status5Of(t as never, NOW); const { description: _d, ...drawn } = boxes; const { unanswered: _u, unrecorded: _alone, ...status } = rest; return [t.id, { status, drawn, messages, waits: unansweredOf(t as never) }] }))
    const before = await words(), { wrote } = await run(), after = await words()
    expect([wrote.summaries!.put.count > 60, wrote.summaries!.left.count]).toEqual([true, 0])
    expect(Object.values(before).filter((x) => x.waits.length).length).toBeGreaterThan(20)
    for (const t of cards) {
      const [was, is] = [before[t.id]!, after[t.id]!]
      const mine = Object.keys(is.messages).filter((k) => !(k in was.messages))
      expect(mine.length, t.id).toBeLessThanOrEqual(1)
      expect([is.status, is.waits], t.id).toEqual([was.status, was.waits])
      // The box the message is drawn in says it is his to read, while it is; before, the summary's own box did.
      const boxes = Object.keys(is.drawn).filter((b) => is.drawn[b] !== was.drawn[b])
      expect(boxes.map((b) => is.drawn[b]), t.id).toEqual(boxes.map(() => 'read'))
      if (boxes.length) expect(is.messages[mine[0]!], t.id).toBe('read')
      expect(Object.keys(was.drawn).filter((b) => !(b in is.drawn)), t.id).toEqual([])
      expect(is.messages, t.id).toMatchObject(was.messages)
    }
  })

  it('on older cards of every shape: what he sees stays, now and after the next write of their task', async () => {
    const random = seeded(77), cards = [...new Map(Array.from({ length: 400 }, (_, i) => JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 > 0))) as Raw).map((t) => [t.id, t])).values()]
    await put(...cards)
    const asks = await runOneShape({ dryRun: true, step: 'asks_filed' })
    await runOneShape({ dryRunAt: asks.at, step: 'asks_filed' })
    const now = Date.now(), all = async () => new Map((await readThreads(N)).threads.map((t) => [t.id, t])), before = await all(), { wrote } = await run(), after = await all()
    for (const t of after.values()) if (t.closed && summaryUnsaid(t as never)) expect(seesOf(t, now), t.id).toEqual(seesOf(before.get(t.id)!, now))
    expect(wrote.summaries!.put.count).toBeGreaterThan(40)
    let under = 0
    for (const { thread, reply: mine } of wrote.summaries!.put.first) {
      const t = before.get(thread)!, is = after.get(thread)!, { waits, ...was } = seesOf(t, now), { waits: waitsNow, ...sees } = seesOf(is, now)
      expect({ ...sees, words: Object.fromEntries(Object.entries(sees.words).filter(([k]) => k !== mine)) }, thread).toEqual(was)
      expect(outlastsNextWrite(t, is, now), thread).toBe(true)
      // Under a question nobody answered yet: that one reads Needs you while the summary is unread, and is owed an answer all the same, also once he has read it.
      expect(unansweredOf(is as never), thread).toEqual(unansweredOf(t as never))
      if (waits.join() === waitsNow.join()) continue
      under++
      await patchThread(N, thread, { ack_answers: [{ id: mine, at: now }] } as never, 'human')
      expect(unansweredOf((await all()).get(thread) as never), thread).toEqual(expect.arrayContaining([...unansweredOf(t as never)]))
    }
    expect(under).toBeGreaterThan(0)
  })

  it('taken back once the card says something newer: the message stays, for nothing else says its words', async () => {
    const NEWER = 'The gate hangs, and it closes by itself.'
    await put(card('a', [msg(1, 10, [reply(12, NOTE, read)])]), card('b', [msg(2, 10, [reply(13, NOTE, read)])]))
    await run()
    const mine = said(await stored())[0]!.r
    await patchThread(N, id('a'), { state: 'answered', reply: NEWER } as never, BY)
    const plan = await takeOneShapeBack('all', { step: 'summary_reply', dryRun: true })
    await takeOneShapeBack('all', { step: 'summary_reply', dryRun: false, dryRunAt: plan.at })
    expect(said(await stored('a')).map((x) => [x.r.id, x.r.acted])).toEqual([[mine.id, undefined]])
    expect(all(await stored('a')).map((x) => x.r.text)).toContain(NEWER)
    expect(said(await stored('b'))).toEqual([])
  })

  it.each([
    ['The gate is open', ['The gate is opened on Mondays only, by the neighbour.']],
    ['No', ['Not before Monday, the wood is wet.']],
    ['Done\u2026', ['Done with the posts, two are left.']],
    ['Done\n\nThe wire is new.', ['Done with the posts, two are left.', 'The wire is new. It is steel.']],
  ])('a message that only begins as the summary does (%j) does not say it: his to read, and it gets its own', async (words, others) => {
    await put(card('a', [msg(1, 10, others.map((text, i) => reply(12 + i, text, read)))], { reply: words }))
    expect(await unread()).toEqual(['description'])
    const { wrote } = await run()
    expect(wrote.summaries).toMatchObject({ put: { count: 1 }, unread: 1 })
    expect((await unread()).length).toBe(1)
    expect(all(await stored()).at(-1)!.r.text).toBe(words)
  })

  describe('no write leaves one', () => {
    const unsaid = async () => (await readThreads(N)).threads.filter((t) => !t.closed && !t.mergedInto && summaryUnsaid(t as never)).map((t) => t.id)
    const whole = (x: string, n: number, text: string) => card(x, [msg(n, 10, [reply(n + 11, text, { from: 'summary', at: at(30), filedAt: at(30) })])], { reply: text })

    it('a merge that says what is left, and the merge taken back', async () => {
      await put(whole('a', 1, SAID), whole('b', 2, NOTE))
      await mergeThread(N, id('b'), id('a'), BY, { left: 'Two joiners sent a price.', undo: true } as never)
      expect(await unsaid()).toEqual([])
      await splitBack(N, id('a'), id('b'), 'human')
      expect(await unsaid()).toEqual([])
      expect(said(await stored('a'))).toHaveLength(1)
    })

    it('a merge of a card that had such a summary says it; taken back, the card is as it was, and the step gives it its message', async () => {
      await put(card('a', [msg(1, 10, [reply(12, 'It is measured.', read)])]), whole('b', 2, NOTE))
      await mergeThread(N, id('b'), id('a'), 'human', { carry: true, undo: true } as never)
      expect(await unsaid()).toEqual([])
      expect(said(await stored('a'))).toHaveLength(1)
      await splitBack(N, id('a'), id('b'), 'human')
      expect([await unsaid(), said(await stored('a'))]).toEqual([[id('a')], []])
      await run()
      expect(await unsaid()).toEqual([])
      expect(said(await stored('a')).map((x) => [x.head, x.r.at])).toEqual([['tm-000000000001', at(30)]])
    })

    it.each([['whole', `${NOTE}\n\n${SAID}`], ['the older one cut to the card\'s room', `${LONG.slice(0, 1930)}\u2026\n\n${SAID}`, LONG], ['that one with no mark', `${LONG.slice(0, 1935)}\n\n${SAID}`, LONG]])('two answers joined on the card (%s) are said by their own messages: once both are read nothing is left to read, and the step makes none', async (_how, joined, older = NOTE) => {
      const answers = (more: Raw) => [msg(1, 10, [reply(12, older, { at: at(30), ...more })]), msg(2, 11, [reply(13, SAID, { at: at(30), ...more })], { round: 'B' })]
      await put(card('a', answers({}), { reply: joined }), card('b', answers(read), { reply: joined }), card('c', answers(read), { reply: `${SAID}\n\nThe latch is still missing.` }))
      expect([await unread('a'), await unread('b'), await unread('c')]).toEqual([['tm-000000000001', 'tm-000000000002'], [], ['description']])
      const { wrote } = await run()
      expect(wrote.summaries).toMatchObject({ put: { count: 1 } })
      expect([all(await stored('a')).length, all(await stored('b')).length, all(await stored('c')).length]).toEqual([2, 2, 3])
    })

    it('an older card nobody changed stays as it is until the step', async () => {
      await put(card('a', [msg(1, 10, [reply(12, NOTE, read)])]))
      await patchThread(N, id('a'), { latest: 'Digging on' }, BY)
      expect(await unsaid()).toEqual([id('a')])
    })
  })
})
