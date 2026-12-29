/**
 * The step `read_unseen` also names what an answer typed in a decision's own field did not mark read, and decisions stored as plain
 * messages (src/core/org/thread-missed.ts); the step `settled` gives each back. Invented garden data, in a temp home.
 */
import { afterAll, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-missed'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import { readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'

type Raw = Record<string, any>
const step = 'read_unseen' as const, A = 'th-00000000000a', B = 'th-00000000000b', ANSWERED = '2026-12-29T11:00:00.000Z'
const at = (min: number) => new Date(Date.parse(ANSWERED) + min * 60_000).toISOString(), rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, min: number, more: Raw = {}): Raw => ({ name: `A${n}`, id: rp(n), n, from: 'answer', kind: 'answer', placed: true, at: at(min), filedAt: at(min), text: `Bed ${n} is dug.`, ...more })
const TREES = { ask: 'Medlar or quince?', askId: 'ask-trees1' }
const asks = (n: number, min: number, more: Raw = {}): Raw => reply(n, min, { from: 'ask', kind: 'ask', ...TREES, options: ['Medlar', 'Quince'], text: 'The quince is late.', ...more })
const thread = (id: string, replies: Raw[], more: Raw = {}, his: Raw[] = []): Raw => ({ id, title: 'Beds', titled: true, state: 'working', by: 'agent', createdAt: at(-900), updatedAt: at(0), ...more,
  messages: [{ id: 'tm-000000000001', at: at(-800), text: 'And the trees?', via: 'chat', readsNothing: true, req: 1, round: 'A', n: 100, replies }, ...his] })
const typed = (more: Raw = {}): Raw => ({ id: 'tm-000000000002', at: ANSWERED, text: 'The smaller one', via: 'follow-up', chose: true, readsNothing: true, notLive: true, drewTo: at(-30), req: 2, round: 'B', n: 101, onQuestion: { askId: TREES.askId, named: true }, ...more })
const put = async (threads: Raw[]) => {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(path.join(dir, 'bed-a.json'), JSON.stringify({ version: 1, taskId: 'bed-a', threads }))
}
const says = async (id: string) => status5Of((await readThreads('bed-a')).threads.find((t) => t.id === id) as never, Date.now()).messages as Raw
beforeEach(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(false); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

const DONE = { acted: { at: ANSWERED, how: 'reply', by: 'human' } }

it('names what stood before his typed answer and was not marked read, never what his card had not drawn or he put aside', async () => {
  const aside = { snoozed: { until: at(9000), at: at(-60), by: 'human' } }
  await put([
    thread(A, [reply(1, -100), reply(2, -90, { acted: { at: at(-80), how: 'ack' } }), reply(3, -70, aside), asks(4, -30, DONE), reply(5, -1)], {}, [typed()]),
    thread(B, [reply(6, -100), asks(7, -30, DONE)], {}, [typed({ drewTo: undefined, onQuestion: { askId: TREES.askId, named: true, thanks: true } })]),
  ])
  const was = (await storedThreads('bed-a')).stored, dry = await runOneShape({ dryRun: true, step })
  expect(dry.typed_missed).toEqual([{ node: 'bed-a', thread: A, reply: rp(1), at: at(-100), answered: ANSWERED, drawn: true }])
  expect([dry.lost_decisions, dry.nodes.to_write, (await storedThreads('bed-a')).stored]).toEqual([[], 0, was])
  expect(JSON.stringify(dry)).not.toMatch(/dug|quince|smaller|Beds/i)
  // The list as it came is what `settled` takes.
  const list = await runOneShape({ dryRun: true, step: 'settled', settle: dry.typed_missed!.map(({ thread: t, reply: r }) => ({ thread: t, reply: r })) })
  await runOneShape({ dryRunAt: list.at, step: 'settled' })
  expect(await says(A)).toMatchObject({ [rp(1)]: 'acknowledged', [rp(5)]: 'read', [rp(3)]: 'wait' })
})

it('names a decision stored as plain words and whether it still waits, and gives back the one that does', async () => {
  const older = { from: 'ask', kind: 'ask', ask: 'Who mends the gate?', askId: 'ask-gate1', filedAt: ANSWERED, ...DONE }, plain = (n: number, more: Raw = {}) => asks(n, -30, { kind: 'answer', ...more })
  const waiting = { state: 'needs', ...TREES, options: [{ id: 'o1', label: 'Medlar' }, { id: 'o2', label: 'Quince' }], needsAt: at(-30) }
  await put([
    thread(A, [reply(1, -100, { acted: { at: at(-80), how: 'ack' } }), plain(2), reply(3, -200, older)], waiting),
    thread(B, [plain(4), reply(5, -200, older)], {}, [typed()]),
    thread('th-00000000000c', [plain(6, { replacedBy: 'th-00000000000d' }), plain(7)], {}),
  ])
  expect((await says(A))[rp(2)]).toBe('read')
  const dry = await runOneShape({ dryRun: true, step })
  expect(dry.lost_decisions).toEqual([{ node: 'bed-a', thread: A, reply: rp(2), at: at(-30), waits: true }, { node: 'bed-a', thread: B, reply: rp(4), at: at(-30), waits: false }])
  const list = await runOneShape({ dryRun: true, step: 'settled', settle: dry.lost_decisions!.map(({ thread: t, reply: r }) => ({ thread: t, reply: r, asks: true as const })) })
  expect(list.settled).toMatchObject({ asks: [{ thread: A, reply: rp(2) }], refused: [{ thread: B, reply: rp(4), why: 'asks_no_more' }] })
  const before = (await storedThreads('bed-a')).stored
  await runOneShape({ dryRunAt: list.at, step: 'settled' })
  expect(await says(A)).toMatchObject({ [rp(1)]: 'acknowledged', [rp(2)]: 'decide', [rp(3)]: 'acknowledged' })
  expect((await runOneShape({ dryRun: true, step })).lost_decisions!.map((x) => x.reply)).toEqual([rp(4)])
  // And it can be taken back.
  const back = await takeOneShapeBack('all', { step: 'settled', dryRun: true })
  await takeOneShapeBack('all', { step: 'settled', dryRunAt: back.at })
  expect((await storedThreads('bed-a')).stored).toEqual(before)
})
