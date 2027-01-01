/**
 * Replies he has nothing left to read in, named by id and marked handled (src/core/org/thread-settled-list.ts through the one
 * run of thread-one-shape-run.ts, step settled): the dry run keeps the list and writes no thread, the write marks those alone,
 * and the way back leaves the file as it was. A temp home; invented words.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-settled-list'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { fileThreadMessage, patchThread, readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { storedReplies } from '../../../src/core/org/thread-one-shape.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'
import { storeNumbered } from '../../helpers/numbered-threads.js'
import { withoutWhichMessage } from '../../helpers/without-which-message.js'

type Raw = Record<string, any>
/** Two hours ago, never a set date: a closed card is out of sight once it is a week old (threads-week.ts), and the cases read the real clock. */
const T0 = Date.now() - 2 * 3_600_000, at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), file = path.join(dir, 'bed-a.json')
const A = 'th-00000000000a', B = 'th-00000000000b', C = 'th-00000000000c', id = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: id(n), n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', ...more })
const thread = (tid: string, replies: Raw[], more: Raw = {}): Raw => ({ id: tid, title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), reply: replies.at(-1)!.text, replyAt: replies.at(-1)!.at, messages: [{ id: tid.replace('th', 'tm'), at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies }], opened: { by: 'node', at: at(0) }, ...more })
const put = async (threads: Raw[]) => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: 'bed-a', threads })) }
const text = () => fsp.readFile(file, 'utf8'), stored = async (): Promise<Raw[]> => withoutWhichMessage(JSON.parse(await text())).threads
const said = (t: Raw): Raw[] => t.messages.flatMap((m: Raw) => m.replies ?? [])
const dry = (settle: Raw[]) => runOneShape({ dryRun: true, step: 'settled', settle: settle as never })
const step = async (settle: Raw[]) => { const plan = await dry(settle); return { plan, wrote: await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'settled' }) } }

beforeEach(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

it('marks the named replies alone, no act of his, with the newer one that says it again; words, decisions and the rest stay, and it goes back', async () => {
  await put([thread(A, [reply(2, 'Four of the six are tied.'), reply(3, 'The wire is here.'), reply(4, 'All six are tied.')]), thread(B, [reply(5, 'The hedge is cut.')])])
  const was = await text(), list = [{ thread: A, reply: id(2), in: id(4) }, { thread: A, reply: id(3) }], plan = await dry(list)
  expect(await text()).toBe(was)
  expect(plan.not_adding_up.count).toBe(0)
  expect(plan.settled).toMatchObject({ marked: [{ node: 'bed-a', thread: A, reply: id(2) }, { thread: A, reply: id(3) }], folded: [], refused: [] })
  expect(JSON.stringify(plan)).not.toMatch(/tied|wire|hedge|ready/i)
  const wrote = await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'settled' })
  expect([wrote.nodes.written, wrote.after.unread, wrote.after.messages, wrote.after.characters]).toEqual([1, wrote.before.unread - 2, wrote.before.messages, wrote.before.characters])
  const [a, b] = await stored()
  expect(said(a!).map((r) => [r.text, r.acted?.how, r.acted?.in, r.acted?.by])).toEqual([['Four of the six are tied.', 'done', at(4), undefined], ['The wire is here.', 'done', undefined, undefined], ['All six are tied.', undefined, undefined, undefined]])
  expect(b).toEqual(JSON.parse(was).threads[1])
  const back = await takeOneShapeBack('all', { dryRun: true })
  await takeOneShapeBack('all', { dryRun: false, dryRunAt: back.at })
  expect((await stored()).map(said)).toEqual((JSON.parse(was).threads as Raw[]).map(said))
})

it('refuses, by name, what is not his to have settled, and marks the rest', async () => {
  await put([thread(A, [reply(2, 'One.'), reply(3, 'Two.', { acted: { at: at(9), how: 'ack' } }), reply(4, 'Three.', { kind: 'update', told: true, acted: { at: at(4), how: 'told' } }), reply(5, 'Four.', { snoozed: { at: at(6), until: '2999-01-01T00:00:00.000Z' } }), reply(6, 'Five.'), reply(7, 'Six.'), reply(8, 'Seven.'), reply(9, 'Which wire?', { kind: 'ask', options: ['Thick', 'Thin'] }), reply(10, 'Eight.', { acted: { at: at(11), how: 'ack' } })]), thread(C, [reply(12, 'Shut.')], { closed: { how: 'done', at: at(50), by: 'agent' } })])
  const { plan, wrote } = await step([[A, 2, 99], [A, 3], [A, 4], [A, 5], [A, 6, 2], [A, 7, 10], [A, 8], [A, 9], [A, 98], [C, 12], ['th-00000000000d', 1]].map(([t, r, by]) => ({ thread: t, reply: id(r as number), ...(by ? { in: id(by as number) } : {}) })))
  expect(Object.fromEntries(plan.settled!.refused.map((x) => [x.reply, x.why]))).toEqual({ [id(1)]: 'no_thread', [id(2)]: 'in_not_found', [id(3)]: 'not_unread', [id(4)]: 'not_unread', [id(5)]: 'put_aside', [id(6)]: 'in_not_newer', [id(7)]: 'in_not_before_him', [id(9)]: 'a_decision', [id(98)]: 'not_found', [id(12)]: 'closed' })
  expect([wrote.settled!.marked.map((x) => x.reply), wrote.after.unread]).toEqual([[id(8)], wrote.before.unread - 1])
  const [a] = await stored()
  expect(said(a!).filter((r) => r.acted?.how === 'done').map((r) => r.id)).toEqual([id(8)])
  expect(said(a!).at(-2)!.acted).toBeUndefined()
})

it('a reply that grew since the dry run, or whose newer one did, is refused: nobody read those words', async () => {
  await put([thread(A, [reply(2, 'One.'), reply(3, 'Two.'), reply(4, 'One again.'), reply(5, 'Two again.'), reply(6, 'Three.')])])
  const plan = await dry([{ thread: A, reply: id(2) }, { thread: A, reply: id(3), in: id(5) }, { thread: A, reply: id(4) }])
  expect([plan.settled!.marked.length, plan.settled!.refused]).toEqual([3, []])
  const now = await stored(), grown = said(now[0]!).filter((r) => r.id === id(2) || r.id === id(5))
  for (const r of grown) r.text += ' The wall has cracked.'
  await put(now)
  const wrote = await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'settled' })
  expect([wrote.settled!.marked.map((x) => x.reply), wrote.settled!.refused.map((x) => [x.reply, x.why])]).toEqual([[id(4)], [[id(2), 'words_changed'], [id(3), 'words_changed']]])
  expect(said((await stored())[0]!).filter((r) => r.acted).map((r) => r.id)).toEqual([id(4)])
})

it('a reply that this same list settles cannot be the one that says it again', async () => {
  await put([thread(A, [reply(2, 'One.'), reply(3, 'One and two.'), reply(4, 'Three.')])])
  const plan = await dry([{ thread: A, reply: id(2), in: id(3) }, { thread: A, reply: id(3), in: id(4) }])
  expect([plan.settled!.marked.map((x) => x.reply), plan.settled!.refused.map((x) => [x.reply, x.why])]).toEqual([[id(3)], [[id(2), 'in_not_before_him']]])
})

it('two of the same words become one, handled; two of other words stay two, handled; both go back', async () => {
  await put([thread(A, [reply(2, 'All six are tied.'), reply(3, 'All six are tied.', { at: at(2) }), reply(4, 'All six are tied, again.')]), thread(B, [reply(5, 'The hedge is cut.'), reply(6, 'The gate is shut.')])])
  const was = await text(), { wrote } = await step([{ thread: A, reply: id(2) }, { thread: A, reply: id(3), same: id(2) }, { thread: B, reply: id(5) }, { thread: B, reply: id(6), same: id(5) }])
  expect(wrote.settled!.folded).toHaveLength(1)
  expect(wrote.settled!.refused).toMatchObject([{ thread: B, reply: id(6), why: 'stays_two' }])
  expect([wrote.after.messages, wrote.after.unread]).toEqual([wrote.before.messages - 1, wrote.before.unread - 4])
  expect((await stored()).map((t) => said(t).map((r) => [r.text, r.acted?.how]))).toEqual([[['All six are tied.', 'done'], ['All six are tied, again.', undefined]], [['The hedge is cut.', 'done'], ['The gate is shut.', 'done']]])
  const back = await takeOneShapeBack('all', { dryRun: true })
  await takeOneShapeBack('all', { dryRun: false, dryRunAt: back.at })
  expect((await stored()).map(said)).toEqual((JSON.parse(was).threads as Raw[]).map(said))
})

it('is never made without its name or its own dry run, and again for a second list', async () => {
  await put([thread(A, [reply(2, 'One.'), reply(3, 'Two.')])])
  const plain = await runOneShape({ dryRun: true })
  expect(plain.steps).not.toContain('settled')
  await expect(runOneShape({ dryRun: false, dryRunAt: plain.at, step: 'settled' })).rejects.toThrow()
  await step([{ thread: A, reply: id(2) }]); await step([{ thread: A, reply: id(3) }])
  expect(said((await stored())[0]!).map((r) => r.acted?.how)).toEqual(['done', 'done'])
})

describe('one write taken back alone', () => {
  const write = async (...ns: number[]) => { const { wrote } = await step(ns.map((n) => ({ thread: A, reply: id(n) }))); expect(wrote.nodes.written).toBe(1); return wrote.at }
  const plan = (written: string, on: 'all' | string[] = 'all') => takeOneShapeBack(on, { step: 'settled', written, dryRun: true })
  const undo = async (written: string) => takeOneShapeBack('all', { step: 'settled', written, dryRunAt: (await plan(written)).at })
  const acts = async () => said((await stored())[0]!).map((r) => r.acted?.how)
  const lay = () => put([thread(A, [reply(2, 'One.'), reply(3, 'Two.'), reply(4, 'Three.'), reply(5, 'Four.'), reply(6, 'Five.')])])

  it('the middle one of three goes back; the others stay, and each goes back later, to the letter of the first', async () => {
    await lay()
    const was = said((await stored())[0]!), one = await write(2), two = await write(3, 4), three = await write(5), full = await text(), dryBack = await plan(two)
    expect(await text()).toBe(full)
    expect([dryBack.written, dryBack.messages, dryBack.after.unread - dryBack.before.unread]).toEqual([two, { back: 2, kept_as_now: 0 }, 2])
    // Its numbers allow that write alone.
    for (const [o, code] of [[{ written: one }, 'dry_run_first'], [{}, 'name_the_write']] as const) await expect(takeOneShapeBack('all', { step: 'settled', ...o, dryRunAt: dryBack.at })).rejects.toMatchObject({ code })
    expect((await takeOneShapeBack('all', { step: 'settled', written: two, dryRunAt: dryBack.at })).messages).toEqual({ back: 2, kept_as_now: 0 })
    expect(await acts()).toEqual(['done', undefined, undefined, 'done', undefined])
    // Again: refused by name, with those that stand, and nothing changed.
    const now = await text()
    await expect(plan(two)).rejects.toMatchObject({ status: 404, code: 'unknown_write', message: expect.stringContaining(`${one}, ${three}`) })
    expect(await text()).toBe(now)
    expect((await undo(one)).messages.back).toBe(1)
    expect(await acts()).toEqual([undefined, undefined, undefined, 'done', undefined])
    // One write of the step is left: it needs no name but the step's.
    const rest = await takeOneShapeBack('all', { step: 'settled', dryRun: true })
    expect(rest.messages.back).toBe(1)
    await takeOneShapeBack('all', { step: 'settled', dryRunAt: rest.at })
    expect(said((await stored())[0]!)).toEqual(was)
  })

  it('a reply he acknowledged since stays, and is counted', async () => {
    await lay()
    const two = await write(3, 4), threads = await stored(), ack = { at: at(70), how: 'ack' }
    said(threads[0]!).find((r) => r.id === id(3))!.acted = ack
    await put(threads)
    expect((await undo(two)).messages).toEqual({ back: 1, kept_as_now: 1 })
    expect(said((await stored())[0]!).map((r) => r.acted)).toEqual([undefined, ack, undefined, undefined, undefined])
  })

  it('two writes with a reply of each acknowledged since: each goes back once by its name, and then none stands', async () => {
    await lay()
    const one = await write(2, 3), two = await write(4, 5), threads = await stored(), ack = { at: at(70), how: 'ack' }
    for (const n of [3, 5]) said(threads[0]!).find((r) => r.id === id(n))!.acted = ack
    await put(threads)
    for (const w of [two, one]) {
      expect((await undo(w)).messages).toEqual({ back: 1, kept_as_now: 1 })
      await expect(plan(w)).rejects.toMatchObject({ code: 'unknown_write' })
    }
    expect(said((await stored())[0]!).map((r) => r.acted)).toEqual([undefined, ack, undefined, ack, undefined])
    await expect(plan(one)).rejects.toMatchObject({ message: expect.stringContaining('none') })
  })

  it('a time that is no write of this step, or not of the named node, is refused by name', async () => {
    await lay()
    const { plan: numbers, wrote } = await step([{ thread: A, reply: id(2) }])
    await expect(plan(numbers.at)).rejects.toMatchObject({ code: 'unknown_write', message: expect.stringContaining(numbers.at) })
    await expect(takeOneShapeBack('all', { step: 'reword', written: wrote.at, dryRun: true })).rejects.toMatchObject({ code: 'unknown_write' })
    await expect(plan(wrote.at, ['bed-z'])).rejects.toMatchObject({ code: 'nothing_to_take_back', message: expect.stringContaining('bed-z') })
  })

  const reword = async (from: string, to: string) => (await runOneShape({ step: 'reword', dryRunAt: (await runOneShape({ dryRun: true, step: 'reword', reword: [{ thread: A, reply: id(2), from, to }] })).at })).at
  const unword = async (written: string) => { const o = { step: 'reword', written } as const; return (await takeOneShapeBack('all', { ...o, dryRunAt: (await takeOneShapeBack('all', { ...o, dryRun: true })).at })).messages }
  const first = async () => said((await stored())[0]!)[0]!.text

  it('of two writes on one message the older, asked first, waits for the newer: then it goes back too', async () => {
    await lay()
    const one = await reword('One', 'First'), two = await reword('First', 'Last')
    expect([await unword(one), await first()]).toEqual([{ back: 0, kept_as_now: 1 }, 'Last.'])
    expect([(await unword(two)).back, await first()]).toEqual([1, 'First.'])
    expect([(await unword(one)).back, await first()]).toEqual([1, 'One.'])
  })

  it.each(['alone', 'with its step'])('a mark that was gone from the text again stays gone when a later step on that same text goes back %s', async (how) => {
    await lay()
    const was = await text()
    await write(3)
    await fsp.writeFile(file, was)
    const words = await reword('One', 'First')
    if (how === 'alone') await unword(words)
    else await takeOneShapeBack('all', { step: 'reword', dryRunAt: (await takeOneShapeBack('all', { step: 'reword', dryRun: true })).at })
    expect(said((await stored())[0]!).slice(0, 2)).toEqual([reply(2, 'One.'), reply(3, 'Two.')])
  })

  it('another step made on the very text an undone write left goes back to that text, not to what the undone one made', async () => {
    await lay()
    await undo(await write(2))
    await unword(await reword('One', 'First'))
    expect(said((await stored())[0]!)[0]).toEqual(reply(2, 'One.'))
  })
})

it('said again by a decision that waits: the words before it are handled, the decision waits on as it was', async () => {
  await put([thread(A, [reply(2, 'Four are tied.'), reply(3, 'Four are tied. Tie the rest?', { kind: 'ask', ask: 'Tie the rest?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] })], { state: 'needs', needsAt: at(3), ask: 'Tie the rest?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] })])
  const { plan, wrote } = await step([{ thread: A, reply: id(2), in: id(3) }])
  expect([plan.not_adding_up.count, plan.settled!.marked.length, wrote.after.decisions, wrote.after.unread]).toEqual([0, 1, 1, wrote.before.unread - 1])
  expect(said((await stored())[0]!).map((r) => [r.acted?.how, r.acted?.in])).toEqual([['done', at(3)], [undefined, undefined]])
})

/** A reply an old rule marked read: with the words he wrote on another matter later, or with none of his at all. */
const OLD = (n: number, how: string): Raw => ({ acted: { at: at(n + 10), how } })
describe.each([['the JSON files', false], ['the Threads database', true]] as const)('unread again, on %s', (_name, onDb) => {
  const lay = async (threads: Raw[]) => { await put(threads); _resetThreadsBackendForTesting(onDb); expect(await useThreadsDb()).toBe(onDb) }
  const now = async (): Promise<Raw[]> => JSON.parse(JSON.stringify(withoutWhichMessage((await storedThreads('bed-a')).stored))).threads
  const says = async (tid = A) => { const s = status5Of((await readThreads('bed-a')).threads.find((t) => t.id === tid)! as never, Date.now()); return { thread: s.thread, ...s.messages } as Raw }
  const undo = async () => takeOneShapeBack('all', { step: 'settled', dryRunAt: (await takeOneShapeBack('all', { step: 'settled', dryRun: true })).at })

  it('one an old rule marked read is his to read again, with every record that says he read it; and it goes back', async () => {
    const [a, b] = [thread(A, [reply(2, 'Four are tied.', OLD(2, 'reply')), reply(3, 'All six are tied.', OLD(3, 'legacy')), reply(4, 'The hedge is cut.', OLD(4, 'ack'))], { entriesRead: { description: at(3) } }), thread(B, [reply(5, 'The gate is shut.', OLD(5, 'reply'))], { state: 'pending', ackedAt: at(15) })]
    Object.assign(a.messages[0], { readAt: at(13), answer: { text: 'All six are tied.', at: at(3) } })
    await lay([a, b])
    await storeNumbered('bed-a')
    const was = await now()
    expect([await says(), (await says(B))[id(5)]]).toMatchObject([{ thread: 'done', [id(2)]: 'acknowledged', [id(3)]: 'acknowledged' }, 'acknowledged'])
    const { plan, wrote } = await step([{ thread: A, reply: id(3), unread: true }, { thread: B, reply: id(5), unread: true }])
    expect(plan.settled).toMatchObject({ marked: [], folded: [], refused: [], unread: [{ node: 'bed-a', thread: A, reply: id(3) }, { thread: B, reply: id(5) }] })
    expect([wrote.settled, wrote.not_adding_up.count, wrote.after]).toEqual([plan.settled, 0, { ...plan.before, unread: plan.before.unread + 2, requests_wip: wrote.after.requests_wip }])
    expect([await says(), await says(B)]).toMatchObject([{ thread: 'read', [id(2)]: 'acknowledged', [id(3)]: 'read', [id(4)]: 'acknowledged' }, { thread: 'read', [id(5)]: 'read' }])
    const t = (await now())[0]!, r = said(t)[1]!
    expect([r.acted, r.unread.by, t.messages[0].readAt, t.entriesRead, t.updatedAt]).toEqual([undefined, 'agent', undefined, undefined, was[0]!.updatedAt])
    expect(said(t).map(({ acted: _a, unread: _u, ...x }) => x)).toEqual(said(was[0]!).map(({ acted: _a, ...x }) => x))
    // The next thing anybody writes there does not mark it read again.
    await fileThreadMessage('bed-a', { text: 'Are the plums next?', via: 'chat', at: new Date().toISOString(), threadId: B })
    expect((await says())[id(3)]).toBe('read')
    await undo()
    expect((await now())[0]).toEqual(was[0])
  })

  it('one he had put aside is put aside again until its time, counted as no news; once its time is over it is unread', async () => {
    const until = new Date(Date.now() + 86_400_000).toISOString(), aside = (to: string) => ({ snoozed: { until: to, at: at(4), by: 'human' } })
    await lay([thread(A, [reply(2, 'Four are tied.', { ...OLD(2, 'reply'), ...aside(until) }), reply(3, 'All six are tied.', OLD(3, 'ack'))]),
      thread(B, [reply(5, 'The gate is shut.', { ...OLD(5, 'reply'), ...aside(at(16)) })])])
    const was = await now()
    const { plan, wrote } = await step([{ thread: A, reply: id(2), unread: true }, { thread: B, reply: id(5), unread: true }])
    expect([wrote.settled!.refused, wrote.settled!.unread.map((x) => x.reply), wrote.not_adding_up.count]).toEqual([[], [id(2), id(5)], 0])
    expect(wrote.after.unread).toBe(plan.before.unread + 1)
    expect([(await says())[id(2)], (await says(B))[id(5)]]).toEqual(['wait', 'read'])
    const r = said((await now())[0]!)[0]!
    expect([r.acted, r.snoozed]).toEqual([undefined, aside(until).snoozed])
    await undo()
    expect(await now()).toEqual(was)
  })

  it('taken back after the node wrote a new result: the thread stands where that write put it, never back under his old Acknowledge', async () => {
    await lay([thread(B, [reply(5, 'The gate is shut.', OLD(5, 'reply'))], { state: 'pending', ackedAt: at(15) })])
    await step([{ thread: B, reply: id(5), unread: true }])
    expect((await now())[0]).toMatchObject({ state: 'answered' })
    await patchThread('bed-a', B, { state: 'answered', reply: 'The gate is painted too.' } as never, 'task:bed-a')
    const wrote = (await now())[0]!
    await undo()
    const t = (await now())[0]!
    expect([t.state, t.ackedAt, t.reply, t.updatedAt]).toEqual(['answered', undefined, wrote.reply, wrote.updatedAt])
    expect(said(t)[0]!.acted, 'the one reply goes back').toEqual(OLD(5, 'reply').acted)
  })

  it('refuses, by name, a press of his, a mark of the node, a decision, a closed thread and one unread already', async () => {
    await lay([thread(A, [reply(2, 'One.', OLD(2, 'ack')), reply(3, 'Two.', OLD(3, 'choice')), reply(4, 'Three.', OLD(4, 'reaction')), reply(5, 'Four.', OLD(5, 'done')), reply(6, 'Five?', { kind: 'ask', ask: 'Five?', ...OLD(6, 'reply') }), reply(7, 'Six.'), reply(8, 'Seven.', OLD(8, 'reply'))]),
      thread(C, [reply(9, 'Eight.', OLD(9, 'reply'))], { closed: { at: new Date().toISOString(), by: 'human', how: 'acked' }, updatedAt: new Date().toISOString() })])
    const { wrote } = await step([...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ thread: A, reply: id(n), unread: true })), { thread: C, reply: id(9), unread: true }])
    expect(wrote.settled!.refused.map((x) => [x.reply, x.why])).toEqual([[id(2), 'his_press'], [id(3), 'his_press'], [id(4), 'his_press'], [id(5), 'other_mark'], [id(6), 'a_decision'], [id(7), 'unread_already'], [id(9), 'closed']])
    expect(wrote.settled!.unread.map((x) => x.reply)).toEqual([id(8)])
    expect(wrote.after.unread).toBe(wrote.before.unread + 1)
  })

  it('one of three this step marked handled is put back alone: his to read again, words the same, and it stays so; and it goes back', async () => {
    await lay([thread(A, [reply(2, 'Four are tied.'), reply(3, 'The wire may snap in frost.'), reply(4, 'The hedge is cut.'), reply(5, 'All six are tied and the hedge is cut.')])])
    const first = await now()
    await step([2, 3, 4].map((n) => ({ thread: A, reply: id(n), in: id(5) })))
    const was = await now(), before = await says()
    expect(before).toMatchObject({ [id(2)]: 'acknowledged', [id(3)]: 'acknowledged', [id(4)]: 'acknowledged', [id(5)]: 'read' })
    const { plan, wrote } = await step([{ thread: A, reply: id(3), unread: true }])
    expect([plan.settled!.refused, wrote.settled!.unread.map((x) => x.reply), wrote.after.unread, wrote.not_adding_up.count]).toEqual([[], [id(3)], wrote.before.unread + 1, 0])
    expect(await says()).toEqual({ ...before, [id(3)]: 'read' })
    const t = (await now())[0]!, bare = (r: Raw): Raw => { const { acted: _a, unread: _u, ...x } = r; return x }
    expect([said(t)[1]!.acted, said(t)[1]!.unread.by, said(t).map(bare)]).toEqual([undefined, 'agent', said(first[0]!).map(bare)])
    expect([0, 2, 3].map((i) => said(t)[i])).toEqual([0, 2, 3].map((i) => said(was[0]!)[i]))
    const twice = await dry([{ thread: A, reply: id(3), unread: true }])
    expect([twice.settled!.refused.map((x) => x.why), twice.settled!.unread]).toEqual([['unread_already'], []])
    const plans = await takeOneShapeBack('all', { step: 'settled', written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step: 'settled', written: wrote.at, dryRunAt: plans.at })
    expect(await now(), 'that one write taken back alone').toEqual(was)
  })

  const TOLD = (n: number): Raw => ({ kind: 'update', told: true, acted: { at: at(n), how: 'told' } })
  it('words stored as only telling how the work goes are put back alone, unread and no longer told; a later write leaves them so; and it goes back', async () => {
    await lay([thread(A, [reply(2, 'Two beds are dug.', TOLD(2)), reply(3, 'The frost took nine of the ten plums.', TOLD(3)), reply(4, 'The hedge is next.', TOLD(4))])])
    const was = await now(), before = await says()
    const { plan, wrote } = await step([{ thread: A, reply: id(3), unread: true }])
    expect([plan.settled!.refused, wrote.settled!.unread.map((x) => x.reply), wrote.after.unread, wrote.not_adding_up.count]).toEqual([[], [id(3)], wrote.before.unread + 1, 0])
    // The question it stands under had no words but these: it is answered now, and served as handled.
    expect([wrote.before.unanswered, wrote.after.unanswered]).toEqual([1, 0])
    const question = was[0]!.messages.find((m) => (m.replies ?? []).some((r) => r.id === id(3)))!.id
    expect([before[question], await says()]).toEqual([undefined, { ...before, thread: 'read', [id(3)]: 'read', [question]: 'acknowledged' }])
    const t = (await now())[0]!
    expect([said(t)[1]!.told, said(t)[1]!.acted, said(t)[1]!.unread.by, said(t)[1]!.text]).toEqual([undefined, undefined, 'agent', 'The frost took nine of the ten plums.'])
    expect([0, 2].map((i) => said(t)[i])).toEqual([0, 2].map((i) => said(was[0]!)[i]))
    const plans = await takeOneShapeBack('all', { step: 'settled', written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step: 'settled', written: wrote.at, dryRunAt: plans.at })
    expect(await now(), 'to the letter').toEqual(was)
    await step([{ thread: A, reply: id(3), unread: true }])
    await fileThreadMessage('bed-a', { text: 'Are the plums next?', via: 'chat', at: new Date().toISOString(), threadId: A })
    await patchThread('bed-a', A, { state: 'answered', reply: 'The plums are next.' } as never, 'task:bed-a')
    expect(await says()).toMatchObject({ [id(2)]: before[id(2)], [id(3)]: 'read', [id(4)]: before[id(4)] })
  })

  it('told words on a closed card: refused unless the item says closed, then the card opens to ask him; beside his Acknowledge nothing else comes back', async () => {
    const end = { closed: { at: new Date().toISOString(), by: 'human', how: 'acked' }, updatedAt: new Date().toISOString() }
    await lay([thread(A, [reply(3, 'The frost took nine plums.', TOLD(3)), reply(5, 'All six are tied.', OLD(5, 'ack'))], end),
      thread(B, [reply(6, 'The frost took a fig.', TOLD(6)), reply(7, 'The net is up.', OLD(7, 'ack'))], { state: 'pending', ackedAt: at(15) })])
    expect((await dry([{ thread: A, reply: id(3), unread: true }])).settled!.refused.map((x) => x.why)).toEqual(['closed'])
    const { plan } = await step([{ thread: A, reply: id(3), unread: true, closed: true }, { thread: B, reply: id(6), unread: true }])
    expect(plan.settled!.refused).toEqual([])
    expect([await says(A), await says(B)]).toMatchObject([{ [id(3)]: 'read', [id(5)]: 'acknowledged' }, { [id(6)]: 'read', [id(7)]: 'acknowledged' }])
    expect((await now()).map((t) => t.closed)).toEqual([undefined, undefined])
  })

  it('put back, no later write marks it handled again, and a card he acknowledged since asks him again', async () => {
    const held = (n: number, text: string): Raw => reply(n, text, { acted: { at: at(8), how: 'done', in: at(5) } })
    await lay([thread(A, [held(2, 'Four are tied.'), held(3, 'The wire may snap in frost.'), held(4, 'The hedge is cut.'), reply(5, 'All six are tied and the hedge is cut.', OLD(5, 'ack'))], { state: 'pending', ackedAt: at(15) })])
    const before = await says()
    expect(before).toMatchObject({ thread: 'done', [id(5)]: 'acknowledged' })
    const { plan } = await step([{ thread: A, reply: id(3), unread: true }])
    expect(plan.settled!.refused).toEqual([])
    expect(await says()).toEqual({ ...before, thread: 'read', [id(3)]: 'read' })
    await fileThreadMessage('bed-a', { text: 'Are the plums next?', via: 'chat', at: new Date().toISOString(), threadId: A })
    await patchThread('bed-a', A, { state: 'answered', reply: 'The plums are next.' } as never, 'task:bed-a')
    expect(await says()).toMatchObject({ [id(2)]: 'acknowledged', [id(3)]: 'read', [id(4)]: 'acknowledged', [id(5)]: 'acknowledged' })
  })

  it('on a closed card it is refused unless the item says closed, and then the card opens to ask him', async () => {
    const held = reply(3, 'The wire may snap in frost.', { acted: { at: at(8), how: 'done', in: at(5) } })
    await lay([thread(A, [held, reply(5, 'All six are tied.', OLD(5, 'ack'))], { closed: { at: new Date().toISOString(), by: 'human', how: 'acked' }, updatedAt: new Date().toISOString() })])
    expect((await dry([{ thread: A, reply: id(3), unread: true }])).settled!.refused.map((x) => x.why)).toEqual(['closed'])
    await step([{ thread: A, reply: id(3), unread: true, closed: true }])
    expect([(await now())[0]!.closed, await says()]).toMatchObject([undefined, { thread: 'read', [id(3)]: 'read', [id(5)]: 'acknowledged' }])
  })

  it('on a card he acknowledged whole, no other reply comes back with it, and one that would is refused with its name', async () => {
    const acked = (tid: string, first: number, more: Raw = {}): Raw => {
      const [a, b] = [reply(first, 'The gate is shut.', OLD(first, 'reply')), reply(first + 1, 'The net is up.', OLD(first + 1, 'ack'))]
      const his = (n: number, req: number, r: Raw): Raw => ({ id: `tm-${String(n).padStart(12, '0')}`, at: at(n), text: 'Is it ready?', via: 'chat', n: req, req, round: String.fromCharCode(64 + req), replies: [r], answer: { text: r.text, at: r.at } })
      return thread(tid, [a], { state: 'pending', ackedAt: at(first + 20), messages: [his(first - 1, 1, a), his(first, 2, b)], ...more })
    }
    const old = acked(B, 7)
    for (const k of ['req', 'round', 'replies']) delete old.messages[1][k]
    await lay([acked(A, 5), old])
    const before = await says()
    const { plan, wrote } = await step([{ thread: A, reply: id(5), unread: true }])
    expect([plan.settled!.refused, wrote.settled!.unread.map((x) => x.reply)]).toEqual([[], [id(5)]])
    const after = await says()
    expect(Object.keys(before).filter((k) => k !== 'thread' && before[k] !== after[k])).toEqual([id(5)])
    // Its second question was never numbered, so that answer is read by the Acknowledge alone: it would come back too.
    const was = await now(), no = await step([{ thread: B, reply: id(7), unread: true }])
    expect(no.plan.settled!.refused).toEqual([{ node: 'bed-a', thread: B, reply: id(7), why: 'also_unread', also_unread: ['tm-000000000007'] }])
    expect([no.wrote.settled!.unread, await now()]).toEqual([[], was])
  })
})

it('made-up threads: any list adds up, and only what it names is changed', () => {
  const random = seeded(11), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  let marked = 0, folded = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0))), under = [kept.opener, ...kept.messages].filter((h: Raw | undefined) => h?.replies?.length)
    // One said twice, as a merge put back twice left it.
    const twin = under.flatMap((h: Raw) => h.replies).findLast((r: Raw) => r.id && r.kind !== 'ask' && r.from !== 'opener' && !r.acted)
    if (twin && random() < 0.5) under.find((h: Raw) => h.replies.includes(twin))!.replies.push({ ...twin, id: `rp-twin${i}`, n: 90, name: 'A90' })
    const was = JSON.stringify(kept), before = new Map(storedReplies(kept).map((r) => [String(r.id), r])), ids = [...before.keys()].filter((x) => x.startsWith('rp-')), some = ids.filter(() => random() < 0.6)
    const list = some.map((reply) => ({ thread: kept.id, reply, ...(random() < 0.3 ? { in: ids.at(-1)! } : {}), ...(reply.startsWith('rp-twin') ? { same: twin!.id } : {}) }))
    const x = inShape(kept, read, MADE_UP_NOW, ['settled'], { named: new Set(), settle: { [kept.id]: list } }), after = storedReplies(x.made)
    expect([x.faults, JSON.stringify(kept)], String(i)).toEqual([[], was])
    // The one that stays keeps the id of the twin folded into it (tookIds), so whoever names that one still finds the words; a fold alone marks nothing.
    const gone = ids.filter((id) => !after.some((r) => r.id === id))
    for (const r of after) {
      const old = before.get(String(r.id))!, took = r.id === twin?.id && gone.length ? { tookIds: gone } : {}
      if (JSON.stringify(r) !== JSON.stringify({ ...old, ...took })) expect([x.settled!.marked.includes(String(r.id)), { ...r, acted: 0 }], String(i)).toEqual([true, { ...old, ...took, acted: 0 }])
    }
    expect(after.length + (x.settled?.joined.length ?? 0), String(i)).toBe(before.size)
    marked += x.settled?.marked.length ?? 0; folded += x.settled?.joined.length ?? 0
  }
  expect([marked > 100, folded > 10]).toEqual([true, true])
})

it('made-up threads: any that an old rule marked read come back unread, and nothing else is asked of him', () => {
  const random = seeded(12), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]
  let back = 0, own = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
    // Some of them this step marked, for a newer one.
    for (const r of storedReplies(kept) as Raw[]) if (r.kind !== 'ask' && ['reply', 'legacy'].includes(r.acted?.how) && random() < 0.4) r.acted = { at: r.acted.at, how: 'done', in: at(9000) }
    const was = JSON.stringify(kept)
    const list = storedReplies(kept).filter((r) => String(r.id).startsWith('rp-') && random() < 0.6).map((r) => ({ thread: kept.id, reply: String(r.id), unread: true as const }))
    const x = inShape(kept, read, MADE_UP_NOW, ['settled'], { named: new Set(), settle: { [kept.id]: list } }), unread = x.settled?.unread ?? []
    expect([x.faults, JSON.stringify(kept), x.after.unread], String(i)).toEqual([[], was, x.before.unread + unread.length - (x.settled?.aside ?? 0)])
    const before = new Map(storedReplies(kept).map((r) => [String(r.id), r as Raw]))
    for (const r of storedReplies(x.made)) expect(JSON.stringify(r) !== JSON.stringify(before.get(String(r.id))), String(i)).toBe(unread.includes(String(r.id)))
    for (const id of unread) expect(['reply', 'legacy', 'done'], String(i)).toContain(before.get(id)!.acted.how)
    back += unread.length; own += unread.filter((id) => before.get(id)!.acted.in).length
  }
  expect([back > 50, own > 20], `${back} ${own}`).toEqual([true, true])
})

describe('the first post, and a closed thread', () => {
  const post = id(90), closed = { closed: { how: 'dropped', at: at(50), by: 'task:bed-a' } }
  /** A thread the node opened: its first post unread, one more reply under it. */
  const opened = (tid: string, more: Raw = {}): Raw => ({ ...thread(tid, [reply(4, 'The pear is in the ground.')], more), messages: [], opener: { id: post, n: 1, req: 1, round: 'A', from: 'node', by: 'task:bed-a', at: at(1), text: 'The pear goes in on Friday.',
    replies: [{ name: 'A1', from: 'opener', at: at(1), filedAt: at(1), text: 'The pear goes in on Friday.', kind: 'update' }, reply(4, 'The pear is in the ground.', { name: 'A2' })] } })
  const all = (t: Raw): Raw[] => t.opener.replies
  const says = async (tid: string) => status5Of((await readThreads('bed-a')).threads.find((t) => t.id === tid) as never, Date.now())

  it.each([['opener', {}], ['its own id', {}], ['opener', closed], ['its own id', closed]] as const)('%s, %o: marked handled, nothing else touched, and it goes back', async (name, more) => {
    await put([opened(A, more), thread(B, [reply(5, 'The hedge is cut.')], more)])
    const was = await text(), said5 = await says(A), isClosed = 'closed' in more, said = isClosed ? { closed: true } : {}
    expect(said5.messages[post]).toBe('read')
    const { plan, wrote } = await step([{ thread: A, reply: name === 'opener' ? 'opener' : post, in: id(4), ...said }, { thread: B, reply: id(5), ...said }])
    expect([plan.settled!.refused, plan.not_adding_up.count, wrote.settled!.marked.length]).toEqual([[], 0, 2])
    // A closed thread counts for nothing he has to read, before and after.
    expect(wrote.after.unread).toBe(isClosed ? wrote.before.unread : wrote.before.unread - 2)
    const [a, b] = await stored(), [a0] = JSON.parse(was).threads as Raw[]
    expect(all(a!)[0]!.acted).toMatchObject({ how: 'done', in: at(4) })
    expect([{ ...a, opener: null }, { ...all(a!)[0], acted: null }, all(a!)[1]]).toEqual([{ ...a0, opener: null }, { ...all(a0!)[0], acted: null }, all(a0!)[1]])
    expect(b!.messages[0].replies[0].acted.how).toBe('done')
    expect((await says(A)).messages[post]).toBe('acknowledged')
    const back = await takeOneShapeBack('all', { dryRun: true })
    await takeOneShapeBack('all', { dryRun: false, dryRunAt: back.at })
    expect((await stored())).toEqual(JSON.parse(was).threads)
  })

  it('a closed thread is touched only when the item says it is closed, and an open one never by an item that does', async () => {
    await put([opened(A, closed), opened(B)])
    const plan = await dry([{ thread: A, reply: 'opener' }, { thread: B, reply: 'opener', closed: true }, { thread: A, reply: id(4), closed: true }])
    expect([plan.settled!.marked.map((x) => x.reply), plan.settled!.refused.map((x) => [x.thread, x.why])]).toEqual([[id(4)], [[A, 'closed'], [B, 'not_closed']]])
  })

  it('on the database too', async () => {
    await put([opened(A, closed)])
    _resetThreadsBackendForTesting(true)
    await readThreads('bed-a')
    const { wrote } = await step([{ thread: A, reply: 'opener', closed: true }])
    expect([wrote.settled!.marked.length, wrote.settled!.refused, (await says(A)).messages[post]]).toEqual([1, [], 'acknowledged'])
  })
})
