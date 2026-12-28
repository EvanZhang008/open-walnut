/**
 * A message of his that only thanks or agrees holds that it asks for nothing (src/core/org/thread-asks-nothing.ts, the step
 * `asks_nothing` of thread-one-shape-run.ts), where only its words said so: after it a reader of the marks alone takes every message
 * as a reader of the words does today, nothing he sees changes, a task left out is not touched, and the way back leaves the store as
 * it was. On both stores. Invented garden data.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-asks-nothing'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { asksByMarks } from '../../../src/core/org/thread-asks-nothing.js'
import { asksAnswer } from '../../../src/core/org/thread-answer-facts.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { inShape } from '../../../src/core/org/thread-one-shape-steps.js'
import { seesOf } from '../../../src/core/org/thread-step-check.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { normalizeThreads, type OrgThread } from '../../../src/core/org/threads-model.js'
import { readThreads, storedThreads } from '../../../src/core/org/threads-store.js'
import { MADE_UP_NOW, madeUpThread, seeded } from '../../helpers/made-up-threads.js'

type Raw = Record<string, any>
const N = 'bed-a', AWAY = 'bed-b', step = 'asks_nothing' as const
const T0 = Date.parse('2026-12-20T08:00:00.000Z'), at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const th = (n: number) => `th-${String(n).padStart(12, '0')}`, tm = (n: number) => `tm-${String(n).padStart(12, '0')}`
const his = (n: number, text: string, more: Raw = {}): Raw => ({ id: tm(n), at: at(n), text, via: 'chat', n, req: n, round: 'A', ...more })
const said = (n: number): Raw => ({ replies: [{ name: 'A1', id: `rp-${String(n).padStart(12, '0')}`, n: 90 + n, from: 'answer', at: at(n + 1), filedAt: at(n + 1), text: 'The bed is dug.', kind: 'answer' }] })
const card = (n: number, messages: Raw[], more: Raw = {}): Raw => ({ id: th(n), title: 'Beds', state: 'working', by: 'agent', tno: n, nextN: 99, createdAt: at(0), updatedAt: at(60), messages, ...more })
/** The shapes of such a message in older data, and beside them those that stay as they are. */
const cards = (): Raw[] => [
  card(1, [his(1, 'ok, thanks')]),
  card(2, [his(2, 'Is bed 1 dug?'), his(3, 'yes'), his(4, 'And bed 2?')]),
  card(3, [his(5, 'Is bed 3 dug?', said(5)), his(7, 'looks good, thanks', { images: ['bed.png'] })]),
  card(4, [his(8, 'Is bed 4 dug?', said(8)), his(10, '\u597d\u7684', { req: undefined, round: undefined, reactsTo: { req: 8 } })]),
  card(5, [his(11, 'ok')], { state: 'answered', closed: { how: 'acked', at: at(50), by: 'human' } }),
  card(6, [his(12, 'Is bed 6 dug?', said(12)), his(14, 'got it', { req: undefined, round: undefined, reactsTo: { req: 12 }, act: true }), his(15, 'thanks', { via: 'letter' }), his(16, 'ok, then dig bed 7')]),
]
const MARKED = [1, 3, 7, 10, 11]
const stored = async (n = N): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(n)).stored)).threads
const seen = async () => Object.fromEntries((await readThreads(N)).threads.map((t) => [t.id, seesOf(t, Date.now())]))

afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the JSON files', false], ['the Threads database', true]] as const)('on %s', (_name, onDb) => {
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    for (const n of [N, AWAY]) await fsp.writeFile(path.join(dir, `${n}.json`), JSON.stringify({ version: 1, taskId: n, threads: n === N ? cards() : [{ ...card(9, [his(20, 'ok, thanks')]) }] }))
    expect(await useThreadsDb()).toBe(onDb)
  })

  it('marks each message only its words told of, writes nothing else, leaves out what it is told to, and goes back', async () => {
    const was = await stored(), away = await stored(AWAY), before = await seen()
    const dry = await runOneShape({ dryRun: true, step, skip: [AWAY] })
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    expect([dry.steps, dry.not_adding_up.count, dry.before, dry.left_out]).toEqual([[step], 0, dry.after, { named: 1, tasks: 1, threads: 0 }])
    expect(dry.asks_nothing).toMatchObject({ marked: { count: 5 }, open: 4, closed: 1, threads: 5, left: { count: 0 }, otherwise: { count: 0 } })
    expect(dry.asks_nothing!.marked.first.map((x) => x.message)).toEqual(MARKED.map(tm))
    expect(JSON.stringify(dry)).not.toMatch(/thanks|looks good|\u597d/)

    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect([wrote.asks_nothing, wrote.left_out]).toEqual([dry.asks_nothing, dry.left_out])
    const want = structuredClone(was)
    for (const t of want) for (const m of t.messages) if (MARKED.map(tm).includes(m.id)) m.asksNothing = true
    expect(await stored()).toEqual(want)
    expect([await stored(AWAY), await seen()]).toEqual([away, before])

    expect((await runOneShape({ dryRun: true, step, skip: [AWAY] })).asks_nothing).toMatchObject({ marked: { count: 0 }, otherwise: { count: 0 } })
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('is never made without its name', async () => {
    expect((await runOneShape({ dryRun: true })).steps).not.toContain(step)
  })
})

it('two messages of one id, one of them a question: neither is marked, and the other is named', () => {
  const read = (t: unknown) => normalizeThreads({ version: 1, taskId: N, threads: [structuredClone(t)] } as never, N).threads[0]!
  const kept = JSON.parse(JSON.stringify(card(1, [his(1, 'ok'), his(2, 'yes'), his(3, 'And bed 9?', { id: tm(1) })])))
  const x = inShape(kept, read, Date.parse(at(90)), [step], { named: new Set() })
  expect([x.faults, x.nothing!.marked, x.nothing!.otherwise]).toEqual([[], [tm(2)], [tm(1)]])
  expect((x.made.messages as Raw[]).map((m) => m.asksNothing)).toEqual([undefined, true, undefined])
})

it('made-up threads: the marks say of every message what its words say, and nothing he sees changes', () => {
  const random = seeded(28), read = (t: unknown) => normalizeThreads({ version: 1, taskId: 'orchard', threads: [structuredClone(t)] } as never, 'orchard').threads[0]!
  const WORDS = ['ok, thanks', 'yes', 'ok', '\u597d\u7684', '\u8c22\u8c22', 'done', 'looks good, thanks', 'Is it dug?', 'ok, dig it']
  const says = (t: OrgThread, f: typeof asksAnswer) => t.messages.map((m) => [m.id, f(m)])
  let marked = 0, stay = 0
  for (let i = 0; i < 1500; i++) {
    const kept: Raw = JSON.parse(JSON.stringify(madeUpThread(random, i, i % 2 === 0)))
    for (const m of kept.messages) if (random() < 0.6) Object.assign(m, { text: WORDS[Math.floor(random() * WORDS.length)] }, random() < 0.2 ? { act: true } : {}, random() < 0.2 ? { images: ['bed.png'] } : {}, random() < 0.1 ? { via: 'letter' } : {})
    const x = inShape(kept, read, MADE_UP_NOW, [step], { named: new Set() }), was = read(kept), is = read(x.made)
    expect(x.faults, String(i)).toEqual([])
    expect(seesOf(is, MADE_UP_NOW), String(i)).toEqual(seesOf(was, MADE_UP_NOW))
    if (x.nothing!.left) { stay++; continue }
    expect(says(is, asksByMarks as typeof asksAnswer), String(i)).toEqual(says(was, asksAnswer))
    marked += x.nothing!.marked.length
  }
  expect([marked > 500, stay], `${marked} ${stay}`).toEqual([true, 0])
})
