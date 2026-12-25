/**
 * Replies he has nothing left to read in, named by id and marked handled (src/core/org/thread-settled-list.ts through the one
 * run of thread-one-shape-run.ts, step settled): the dry run keeps the list and writes no thread, the write marks those alone,
 * and the way back leaves the file as it was. A temp home; invented words.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-settled-list'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { storedReplies } from '../../../src/core/org/thread-one-shape.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const dir = path.join(WALNUT_HOME, 'org', 'threads'), file = path.join(dir, 'bed-a.json')
const A = 'th-00000000000a', B = 'th-00000000000b', C = 'th-00000000000c', id = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: `A${n}`, id: id(n), n, from: 'answer', at: at(n), filedAt: at(n), text, kind: 'answer', ...more })
const thread = (tid: string, replies: Raw[], more: Raw = {}): Raw => ({ id: tid, title: 'Pears', state: 'answered', by: 'agent', createdAt: at(0), updatedAt: at(60), reply: replies.at(-1)!.text, replyAt: replies.at(-1)!.at, messages: [{ id: tid.replace('th', 'tm'), at: at(1), text: 'Is it ready?', via: 'chat', n: 1, req: 2, round: 'A', replies }], opened: { by: 'node', at: at(0) }, ...more })
const put = async (threads: Raw[]) => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(file, JSON.stringify({ version: 1, taskId: 'bed-a', threads })) }
const text = () => fsp.readFile(file, 'utf8'), stored = async (): Promise<Raw[]> => JSON.parse(await text()).threads
const said = (t: Raw): Raw[] => t.messages.flatMap((m: Raw) => m.replies ?? [])
const dry = (settle: Raw[]) => runOneShape({ dryRun: true, step: 'settled', settle: settle as never })
const step = async (settle: Raw[]) => { const plan = await dry(settle); return { plan, wrote: await runOneShape({ dryRun: false, dryRunAt: plan.at, step: 'settled' }) } }

beforeEach(async () => { _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); await fsp.mkdir(WALNUT_HOME, { recursive: true }) })
afterAll(async () => { _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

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

it('said again by a decision that waits: the words before it are handled, the decision waits on as it was', async () => {
  await put([thread(A, [reply(2, 'Four are tied.'), reply(3, 'Four are tied. Tie the rest?', { kind: 'ask', ask: 'Tie the rest?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] })], { state: 'needs', needsAt: at(3), ask: 'Tie the rest?', options: [{ id: 'a', label: 'Yes' }, { id: 'b', label: 'No' }] })])
  const { plan, wrote } = await step([{ thread: A, reply: id(2), in: id(3) }])
  expect([plan.not_adding_up.count, plan.settled!.marked.length, wrote.after.decisions, wrote.after.unread]).toEqual([0, 1, 1, wrote.before.unread - 1])
  expect(said((await stored())[0]!).map((r) => [r.acted?.how, r.acted?.in])).toEqual([['done', at(3)], [undefined, undefined]])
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
    for (const r of after) if (JSON.stringify(r) !== JSON.stringify(before.get(String(r.id)))) expect([x.settled!.marked.includes(String(r.id)), { ...r, acted: 0 }], String(i)).toEqual([true, { ...before.get(String(r.id)), acted: 0 }])
    expect(after.length + (x.settled?.joined.length ?? 0), String(i)).toBe(before.size)
    marked += x.settled?.marked.length ?? 0; folded += x.settled?.joined.length ?? 0
  }
  expect([marked > 100, folded > 10]).toEqual([true, true])
})
