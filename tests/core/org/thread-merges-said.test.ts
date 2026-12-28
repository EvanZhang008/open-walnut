/**
 * A merge made before each wrote a message on the thread that stays gets it (src/core/org/thread-merges-said.ts, the step `merges_said`
 * of thread-one-shape-run.ts): at the time of the merge, handled, with the thread that came in as a field. Words that said what a merge left
 * open are that message already and only get the field. Nothing he sees of what was there changes, made again it finds nothing, and the
 * way back leaves the store as it was. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-merges-said'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { seesOf } from '../../../src/core/org/thread-step-check.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const N = 'bed-a', step = 'merges_said' as const
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`, rp = (n: number) => `rp-${String(n).padStart(12, '0')}`
const reply = (n: number, text: string, more: Raw = {}): Raw => ({ name: 'A1', id: rp(n), n: 50 + n, from: 'answer', at: at(n + 1), filedAt: at(n + 1), text, kind: 'answer', placed: true, ...more })
const his = (n: number, text: string, more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text, via: 'chat', n, req: n, round: 'A', ...more })
const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), title: `Bed ${n}`, state: 'working', by: 'agent', tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), messages, ...more })
const was = (min: number, title?: string): Raw => ({ by: 'task:bed-a', at: at(min), ...(title ? { title } : {}) })
const cards = (): Raw[] => [
  // Two merges: one nothing said, one whose open words name it.
  card(1, [his(1, 'Is bed 1 dug?', { replies: [reply(1, 'It is.')] }), his(20, 'And bed 2?', { replies: [reply(20, 'The spade is still to buy.\n\nMerged in: [Tools](thread:th-000000000902)', { kind: 'update', from: 'summary' })] })],
    { was: [th(901), th(902)], wasBy: { [th(901)]: was(10, 'Seeds [old]'), [th(902)]: was(21, 'Tools') } }),
  // A decision waits; a closed one; one of a chat message with no title of its own.
  card(3, [his(3, 'Which bed first?', { replies: [reply(3, 'North or south?', { kind: 'ask', from: 'ask', ask: 'Which bed?', askId: 'ask-00000001', options: ['North', 'South'] })] })],
    { state: 'needs', needsAt: at(4), ask: 'Which bed?', askId: 'ask-00000001', options: [{ id: 'o1', label: 'North' }, { id: 'o2', label: 'South' }], was: [th(903)], wasBy: { [th(903)]: was(30, 'Compost') } }),
  card(4, [his(5, 'Is bed 4 dug?', { replies: [reply(5, 'Yes.', { acted: { at: at(40), how: 'ack' } })] })],
    { state: 'answered', closed: { how: 'acked', at: at(50), by: 'human' }, was: [th(904)], wasBy: { [th(904)]: was(31, 'Hose') } }),
  card(5, [his(7, 'Is bed 5 dug?')], { was: [th(905)], wasBy: { [th(905)]: was(32) } }),
  // Nobody answered him there: it waits on as it did.
  card(6, [his(9, 'Is bed 6 dug?')], { state: 'new', was: [th(906)], wasBy: { [th(906)]: was(33, 'Rake') } }),
]
const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads
const seen = async (): Promise<Record<string, ReturnType<typeof seesOf>>> => Object.fromEntries((await readThreads(N)).threads.map((t) => [t.id, seesOf(t, Date.now())]))
const told = (all: Raw[]) => all.flatMap((t) => (t.messages as Raw[]).flatMap((m) => ((m.replies ?? []) as Raw[]).filter((r) => r.mergeOf).map((r) => [t.id, m.id, r.text, r.mergeOf, r.at, r.acted?.how])))

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: cards() }))
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('writes each merge once, at its own time and handled, changes nothing else he sees, and goes back', async () => {
    const before = await stored(), saw = await seen()
    const dry = await runOneShape({ dryRun: true, step })
    expect(await stored(), 'a dry run writes nothing').toEqual(before)
    expect([dry.steps, dry.not_adding_up.count]).toEqual([[step], 0])
    expect(dry.merges).toMatchObject({ found: 5, written: { count: 4 }, open: 3, closed: 1, threads: 4, marked: { count: 1 }, named: 0, left: { count: 0 } })
    expect(dry.after).toEqual({ ...dry.before, messages: dry.before.messages + 4, characters: dry.before.characters + dry.merges!.characters })
    expect(JSON.stringify(dry)).not.toMatch(/Seeds|Compost|spade/)

    const wrote = await runOneShape({ dryRunAt: dry.at, step }), is = await seen()
    expect(wrote.merges).toEqual(dry.merges)
    expect(told(await stored())).toEqual([
      [th(1), tm(1), `Merged in: [Seeds \\[old\\]](thread:${th(901)})`, th(901), at(10), 'done'],
      [th(1), tm(20), `The spade is still to buy.\n\nMerged in: [Tools](thread:${th(902)})`, th(902), at(21), undefined],
      [th(3), tm(3), `Merged in: [Compost](thread:${th(903)})`, th(903), at(30), 'done'],
      [th(4), tm(5), `Merged in: [Hose](thread:${th(904)})`, th(904), at(31), 'done'],
      [th(6), tm(9), `Merged in: [Rake](thread:${th(906)})`, th(906), at(33), 'done'],
    ])
    for (const [id, s] of Object.entries(saw)) expect({ ...is[id]!, words: Object.fromEntries(Object.entries(is[id]!.words).filter(([k]) => k in s.words)) }, id).toEqual(s)

    expect((await runOneShape({ dryRun: true, step })).merges).toMatchObject({ found: 5, written: { count: 0 }, marked: { count: 0 } })
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect((await stored()).map(({ nextN: _n, ...t }) => t)).toEqual(before.map(({ nextN: _n, ...t }) => t))
  })

  it('is never made without its name', async () => {
    expect((await runOneShape({ dryRun: true })).steps).not.toContain(step)
  })
})

it('made-up threads with merges at any time: every number adds up, and nothing he sees of what was there changes', () => {
  const random = seeded(29), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]!
  let written = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
    const times = [kept.createdAt, ...kept.messages.map((m: Raw) => m.at), kept.updatedAt].filter(Boolean) as string[], ids = Array.from({ length: 1 + Math.floor(random() * 3) }, (_, k) => th(7000 + i * 10 + k))
    Object.assign(kept, { was: ids, wasBy: Object.fromEntries(ids.map((id, k) => [id, { by: k ? 'human' : 'agent', at: times[Math.floor(random() * times.length)], ...(random() < 0.85 ? { title: `Row ${k}` } : {}) }])) })
    const x = inShape(kept, read, MADE_UP_NOW, [step], { named: new Set() }), saw = seesOf(read(kept) as OrgThread, MADE_UP_NOW), is = seesOf(read(x.made) as OrgThread, MADE_UP_NOW)
    expect(x.faults, String(i)).toEqual([])
    expect({ ...is, words: Object.fromEntries(Object.entries(is.words).filter(([k]) => k in saw.words)) }, String(i)).toEqual(saw)
    // Only a thread from before its messages had numbers stays: there is nothing to file under.
    const numbers = [kept.opener, ...kept.messages].some((h: Raw | undefined) => h?.req !== undefined)
    expect(x.merges?.left, String(i)).toBe(numbers || !x.merges?.found ? undefined : 'no_message')
    written += x.merges?.put.length ?? 0
  }
  expect(written).toBeGreaterThan(1000)
})
