/**
 * A reply under the wrong Request of his, put under the message it answers (src/core/org/thread-placed-list.ts, the step
 * `placed` of thread-one-shape-run.ts): the same message, moved as a write moves one, counted first and taken back whole.
 * On both stores. A temp home; invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-placed-list'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { answerMark } from '../../../src/core/org/answer-mark.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { answerSig } from '../../../src/core/org/thread-answer-off.js'
import { requestKey } from '../../../src/core/org/thread-requests.js'
import { placedUnder } from '../../../src/core/org/thread-requests-replies.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
const N = 'bed-p', BY = `task:${N}` as const, T = 'th-0000000000a1'
const T0 = Date.parse('2026-12-01T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads')
const tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const abc = (n: number) => String.fromCharCode(64 + n)
const PRESSED = { at: at(50), how: 'ack', by: 'human' }
const SAID = 'The hose is mended with a new clamp.'

const reply = (n: number, min: number, text: string, more: Raw = {}): Raw => ({ name: 'A1', id: rp(n), n: n + 50, from: 'answer', at: at(min), filedAt: at(min), text, kind: 'answer', by: BY, ...more })
const slot = (r: Raw): Raw => ({ answer: { text: r.text, at: r.at }, answerFiled: answerMark(r as never) })
const his = (n: number, replies: Raw[] = [], more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text: `Question ${n}?`, via: 'chat', req: n, round: abc(n), asks: `Part ${n}`, n, ownAnswer: true, ...(replies.length ? { replies, ...slot(replies.at(-1)!) } : {}), ...more })
/** The answer to question 2 stands under question 3, which has an answer of its own too; 1 is answered, 2 waits. */
const hose = (its: Raw = {}, over: { two?: Raw[]; three?: Raw[]; more?: Raw[]; thread?: Raw } = {}): Raw => ({
  id: T, title: 'The hose', titled: true, state: 'answered', by: BY, tno: 1, nextN: 90, createdAt: at(0), updatedAt: at(60),
  messages: [his(1, [reply(1, 10, 'The compost is in.', { acted: PRESSED })]), his(2, over.two), his(3, over.three ?? [reply(3, 20, 'The gate is oiled.', { name: 'C1' }), reply(4, 21, SAID, { name: 'C2', ...its })]), ...(over.more ?? [])], ...over.thread })
const ITEM = { thread: T, reply: rp(4), message: tm(2) }

const stored = async (): Promise<Raw> => structuredClone((withoutWhichMessage((await storedThreads(N)).stored) as Raw).threads[0])
const dry = (...xs: Array<Partial<typeof ITEM>>) => runOneShape({ dryRun: true, step: 'placed', place: xs.map((x) => ({ ...ITEM, ...x })) })
const step = async (...xs: Array<Partial<typeof ITEM>>) => { const plan = await dry(...xs); return { plan, wrote: await runOneShape({ dryRunAt: plan.at, step: 'placed' }) } }
const undo = async (written?: string) => { const o = { step: 'placed' as const, ...(written ? { written } : {}) }; return takeOneShapeBack('all', { ...o, dryRunAt: (await takeOneShapeBack('all', { ...o, dryRun: true })).at }) }
/** Where each reply stands, and whole. */
const under = (t: Raw): Record<string, number> => Object.fromEntries(t.messages.flatMap((m: Raw) => (m.replies ?? []).map((r: Raw) => [r.id, m.req])))
const one = (t: Raw, id = rp(4)): Raw => t.messages.flatMap((m: Raw) => m.replies ?? []).find((r: Raw) => r.id === id)
const read = async () => { const t = (await readThreads(N)).threads[0]!, s = status5Of(t as never, Date.now()); return { status: s.messages, waits: s.unanswered ?? [] } }

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const fresh = async () => {
    closeThreadsDb(); _resetThreadsBackendForTesting(false)
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true })
    await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
  }
  beforeEach(fresh)
  const put = async (t: Raw) => { await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: [t] })); if (onDb) { _resetThreadsBackendForTesting(true); await readThreads(N) } }

  it.each([
    ['unread', {}], ['acknowledged by him', { acted: PRESSED }], ['told', { told: true, kind: 'update', acted: { at: at(21), how: 'told' } }],
    ['one that answered none of his', { noAnswer: true }], ['the card\'s summary', { from: 'summary' }],
  ])('a reply that is %s goes under the message it answers, the same message, and is taken back', async (_what, its: Raw) => {
    await put(hose(its))
    const before = await stored(), was = await read()
    const { plan, wrote } = await step({})
    expect(plan.not_adding_up.count).toBe(0)
    expect(plan.placed).toEqual({ moved: [{ node: N, ...ITEM, from: 3, to: 2 }], waits_again: [], waits_no_more: its.told ? [] : [{ node: N, thread: T, message: tm(2) }], copies: 0, refused: [] })
    expect({ ...plan.after, unanswered: 0, requests_wip: 0 }).toEqual({ ...plan.before, unanswered: 0, requests_wip: 0 })
    expect(wrote.placed).toEqual(plan.placed)
    const after = await stored(), is = await read()
    expect(under(after)).toEqual({ [rp(1)]: 1, [rp(3)]: 3, [rp(4)]: 2 })
    const { name: _a, noAnswer: _no, ...same } = one(before)
    expect(one(after)).toEqual({ ...same, name: 'B1' })
    // What waited no more before is handled now, and served so; nothing else he sees changes.
    expect(is.status).toEqual({ ...was.status, ...Object.fromEntries(plan.placed.waits_no_more.map((w: { message: string }) => [w.message, 'acknowledged'])) })
    if (!its.told) expect(is.waits).toEqual([])
    // The copy of its words went with it: his message holds it as its answer, the other one no more.
    expect([after.messages[1].answer?.text, after.messages[2].answer]).toEqual([SAID, undefined])
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('the question it stood under waits again where nothing else answers it, and is named', async () => {
    await put(hose({}, { three: [reply(4, 21, SAID, { name: 'C1' })] }))
    const before = await stored(), { plan, wrote } = await step({})
    expect(plan.placed).toMatchObject({ waits_again: [{ message: tm(3) }], waits_no_more: [{ message: tm(2) }] })
    expect([plan.not_adding_up.count, plan.after.unanswered - plan.before.unanswered]).toEqual([0, 0])
    expect((await read()).waits).toEqual([tm(3)])
    await undo(wrote.at)
    expect(await stored()).toEqual(before)
  })

  it('beside an answer that is there it is named next, and only the second copy of its words goes, counted', async () => {
    await put(hose({}, { two: [reply(2, 15, 'I look at the hose at noon.', { name: 'B1', acted: PRESSED })] }))
    const { plan } = await step({}), t = await stored()
    expect([plan.not_adding_up.count, plan.placed!.copies, plan.before.characters - plan.after.characters]).toEqual([0, SAID.length, SAID.length])
    expect(t.messages[1].replies.map((r: Raw) => [r.id, r.name])).toEqual([[rp(2), 'B1'], [rp(4), 'B2']])
    expect(t.messages[1].answer.text).toBe('I look at the hose at noon.')
  })

  it('one that named the message in `for` too names it no more; the others it answers stay named', async () => {
    await put(hose({ for: [1, 2] }))
    await step({})
    expect(one(await stored()).for).toEqual([1])
  })

  it('the agent\'s next write leaves it where it was put', async () => {
    await put(hose())
    await step({})
    await patchThread(N, T, { latest: 'Hose and gate are done' } as never, BY)
    await patchThread(N, T, { state: 'answered', reply: 'The pond is clean too.' } as never, BY)
    expect(under(await stored())).toMatchObject({ [rp(3)]: 3, [rp(4)]: 2 })
    expect((await stored()).messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.text === SAID)).toHaveLength(1)
  })

  it('taken back after he read it and the card went on: nothing is lost and nothing is there twice', async () => {
    await put(hose({ from: 'summary' }, { thread: { reply: SAID, replyAt: at(21) } }))
    const { wrote } = await step({})
    await patchThread(N, T, { state: 'answered', reply: 'The pond is clean too.' } as never, BY)
    await undo(wrote.at)
    const t = await stored()
    expect(t.messages.flatMap((m: Raw) => m.replies ?? []).filter((r: Raw) => r.id === rp(4))).toHaveLength(1)
    expect(under(t)[rp(4)]).toBe(3)
  })

  it('two writes of it: the first alone goes back', async () => {
    await put(hose())
    const first = await step({}), second = await step({ reply: rp(3), message: tm(2) })
    expect(second.plan.placed!.refused).toEqual([])
    expect(under(await stored())).toMatchObject({ [rp(3)]: 2, [rp(4)]: 2 })
    await undo(first.wrote.at)
    expect(under(await stored())).toMatchObject({ [rp(3)]: 2, [rp(4)]: 3 })
    expect(second.plan.not_adding_up.count).toBe(0)
  })

  it('refuses with why, by id, and does the rest', async () => {
    const waiting = { kind: 'ask', from: 'ask', ask: 'Which clamp?', options: ['Steel', 'Brass'], askId: 'ask-clamp' }
    await put(hose({}, { three: [reply(3, 20, 'The gate is oiled.', { name: 'C1' }), reply(4, 21, SAID, { name: 'C2' }), reply(5, 22, 'Which clamp?', { name: 'C3', ...waiting }), reply(6, 23, 'The tap drips.', { name: 'C4' })],
      more: [his(30), his(7, [], { reqNode: 'bed-q' }), { ...his(8), req: undefined }, his(9, [], { re: tm(3), reReplies: ['C4'] })] }))
    const { plan } = await step({}, { reply: rp(99) }, { message: tm(99) }, { reply: rp(5) }, { reply: rp(3), message: tm(3) }, { reply: rp(3), message: tm(8) }, { reply: rp(3), message: tm(7) }, { reply: rp(3), message: tm(30) }, { reply: rp(6) }, { thread: 'th-00000000dead' })
    expect(plan.placed!.moved.map((x) => x.reply)).toEqual([rp(4)])
    expect(plan.placed!.refused.map((x) => x.why)).toEqual(['no_thread', 'reply_not_found', 'message_not_found', 'a_decision', 'already_there', 'no_number', 'another_node', 'before_message', 'named'])
    expect(under(await stored())).toMatchObject({ [rp(3)]: 3, [rp(4)]: 2, [rp(5)]: 3, [rp(6)]: 3 })
  })

  it('one that corrects an answer there, or was corrected there, stays: the wrong answer would read as his current one', async () => {
    await put(hose({ replaces: 'C1' }))
    const { plan } = await step({}, { reply: rp(3) })
    expect([plan.placed!.moved, plan.placed!.refused.map((x) => x.why)]).toEqual([[], ['corrects', 'named']])
    expect(under(await stored())).toMatchObject({ [rp(3)]: 3, [rp(4)]: 3 })
  })

  it('an answer the node took off his message never goes back under it; another, later one goes', async () => {
    const off = (replyAt: string, text: string): Raw => { const t = hose(); t.messages[1].answerOff = { at: at(40), by: BY, replyAt, sig: answerSig(text) }; return t }
    await put(off(at(21), SAID))
    const { plan } = await step({})
    expect([plan.placed!.moved, plan.placed!.refused.map((x) => x.why)]).toEqual([[], ['taken_off']])
    expect([under(await stored())[rp(4)], (await read()).waits]).toEqual([3, [tm(2)]])
    // Over the copy of its words alone the same check stands: placedUnder is the one that writes it.
    const bare = placedUnder(off(at(21), SAID) as never, requestKey(3), requestKey(2), rp(4), tm(2)) as unknown as Raw
    expect(bare.messages[1].answer).toBeUndefined()
    await fresh()
    await put(off(at(12), 'The hose is new.'))
    expect((await step({})).plan.placed!.refused).toEqual([])
    expect([under(await stored())[rp(4)], (await read()).waits]).toEqual([2, []])
  })

  it('is never made without its name', async () => {
    await put(hose())
    expect((await runOneShape({ dryRun: true })).steps).not.toContain('placed')
  })
})
