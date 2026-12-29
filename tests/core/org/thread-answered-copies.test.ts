/**
 * The step `answered_copies` (src/core/org/thread-answered-copies.ts) marks read the second copy of a decision he had answered, which a write
 * after his answer had filed as new, and changes nothing else: one filed before his answer, one of other words, one of another time and any
 * other message stay his to read. Its dry run writes nothing, and it is taken back whole. On both stores. Invented garden data.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-answered-copies'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { runOneShape, takeOneShapeBack } from '../../../src/core/org/thread-one-shape-run.js'
import { status5Of } from '../../../src/core/org/thread-status5.js'
import { _resetThreadsBackendForTesting, useThreadsDb } from '../../../src/core/org/threads-backend.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { readThreads, storedThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'

type Raw = any
const step = 'answered_copies' as const, N = 'bed-a'
const T0 = Date.now() - 6 * 3600_000, at = (min: number, ms = 0) => new Date(T0 + min * 60_000 + ms).toISOString()
const WORDS = 'Both paints are in the shed, and the green one is the newer of the two.', ASK = 'Green or grey?', MORE = `${WORDS}\n\n${ASK}`, OTHER = 'The hedge can wait until spring.'
const rp = (n: number) => `rp-00000000000${n}`
const asked = (more: Raw = {}): Raw => ({ id: rp(1), name: 'A1', at: at(10), filedAt: at(10), kind: 'ask', from: 'answer', placed: true, text: WORDS, ask: ASK, options: ['Green', 'Grey'], askId: 'ask-000000000001', acted: { at: at(20), how: 'choice', pick: { label: 'Green' } }, ...more })
const copy = (more: Raw = {}): Raw => ({ id: rp(2), name: 'A2', at: at(10, 92), filedAt: at(25), kind: 'update', from: 'summary', placed: true, text: MORE, ...more })
const result = { id: rp(3), name: 'A3', at: at(26), filedAt: at(26), kind: 'answer', from: 'answer', placed: true, text: OTHER }
const card = (replies: Raw[], more: Raw = {}): Raw => ({
  title: 'Fence', titled: true, by: `task:${N}`, createdAt: at(0), updatedAt: at(30), state: 'answered', reply: OTHER, replyAt: at(26), reply_by: `task:${N}`, nextN: 9,
  messages: [{ id: 'tm-000000000001', at: at(1), text: 'What about the fence?', via: 'chat', readsNothing: true, req: 1, round: 'A', n: 1, replies: replies.map((r, i) => ({ ...r, n: i + 2 })) }], ...more,
})

const CARDS: Record<string, { t: () => Raw; put?: 'same' | 'copy' | 'decision'; left?: true }> = {
  'pressed, and the copy says more': { t: () => card([asked(), copy(), result]), put: 'copy' },
  'typed, and the copy says more': { t: () => card([asked({ acted: { at: at(20), how: 'reply' } }), copy(), result]), put: 'copy' },
  'the very same words': { t: () => card([asked(), copy({ text: WORDS }), result]), put: 'same' },
  'the copy says less': { t: () => card([asked({ text: MORE }), copy({ text: WORDS }), result]), put: 'decision' },
  'the decision was cut short': { t: () => card([asked({ text: `${WORDS.slice(0, 40)}\u2026` }), copy(), result]), put: 'copy' },
  'the same time and other words': { t: () => card([asked(), copy({ text: 'The gate needs a new hinge.' }), result]), left: true },
  'filed before he answered': { t: () => card([asked(), copy({ filedAt: at(12) }), result]) },
  'of another time': { t: () => card([asked(), copy({ at: at(11) }), result]) },
  'one he has read': { t: () => card([asked(), copy({ acted: { at: at(27), how: 'ack' } }), result]) },
  'a decision that ended without his answer': { t: () => card([asked({ acted: { at: at(20), how: 'done' } }), copy(), result]) },
  'an answer of the agent, not the card\'s words': { t: () => card([asked(), copy({ from: 'answer', kind: 'answer' }), result]) },
  'a closed card': { t: () => card([asked(), copy(), result], { closed: { how: 'dropped', at: at(40), by: 'human' } }) },
}
const names = Object.keys(CARDS), th = (i: number) => `th-0000000000${String(i + 10)}`
/** A message's id on card `i`: no two cards of a task have one of the same. */
const on = (i: number, text: string): string => text.replace(/\b(rp|tm|ask)-00/g, `$1-${i + 10}`)

describe.each([['files', false], ['the database', true]] as const)('on %s', (_name, onDb) => {
  const stored = async (): Promise<Raw[]> => JSON.parse(JSON.stringify((await storedThreads(N)).stored)).threads
  const status = async () => (await readThreads(N)).threads.map((t) => status5Of(t as never, Date.now()).messages as Record<string, string>)
  beforeEach(async () => {
    closeThreadsDb()
    await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fsp.mkdir(dir, { recursive: true })
    _resetThreadsBackendForTesting(onDb)
    await fsp.writeFile(path.join(dir, `${N}.json`), JSON.stringify({ version: 1, taskId: N, threads: names.map((k, i) => JSON.parse(on(i, JSON.stringify({ id: th(i), tno: i + 1, ...CARDS[k]!.t() })))) }))
    expect(await useThreadsDb()).toBe(onDb)
  })
  afterAll(async () => { closeThreadsDb(); _resetThreadsBackendForTesting(undefined); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

  it('each copy is read and nothing else changes, now and at the next write; the way back leaves the store as it was', async () => {
    const was = await stored(), before = await status(), dry = await runOneShape({ dryRun: true, step }), got = dry.answered_copies!
    const listed = (f: (c: (typeof CARDS)[string]) => boolean) => names.flatMap((k, i) => (f(CARDS[k]!) ? [{ node: N, thread: th(i), reply: on(i, rp(2)), decision: on(i, rp(1)), apart: 92, ...(CARDS[k]!.put ? { holds: CARDS[k]!.put } : {}) }] : []))
    const bare = (xs: typeof got.put) => xs.map(({ lengths: _l, ...x }) => x)
    expect([bare(got.put), bare(got.left), dry.not_adding_up.count]).toEqual([listed((c) => !!c.put), listed((c) => !!c.left), 0])
    expect(got.put[0]!.lengths).toEqual([MORE.length, WORDS.length])
    expect(JSON.stringify(got)).not.toContain('paint')
    expect(await stored(), 'a dry run writes nothing').toEqual(was)
    const wrote = await runOneShape({ dryRunAt: dry.at, step })
    expect(wrote.answered_copies).toEqual(got)
    const is = await stored(), read = (i: number) => ({ ...before[i], ...(CARDS[names[i]!]!.put ? { [on(i, rp(2))]: 'acknowledged' } : {}) })
    for (const [i, k] of names.entries()) {
      const [a, b] = [was[i], is[i]].map((t) => t.messages[0].replies.find((r: Raw) => r.id === on(i, rp(2))))
      expect(b, k).toEqual(CARDS[k]!.put ? { ...a, acted: { at: expect.any(String), how: 'legacy' }, stoodUnder: on(i, 'ask-000000000001') } : a)
      if (CARDS[k]!.put) expect(before[i]![on(i, rp(2))], k).toBe('read')
    }
    expect(await status()).toEqual(names.map((_k, i) => read(i)))
    expect((await runOneShape({ dryRun: true, step })).answered_copies!.put).toEqual([])
    const back = await takeOneShapeBack('all', { step, written: wrote.at, dryRun: true })
    await takeOneShapeBack('all', { step, written: wrote.at, dryRunAt: back.at })
    expect(await stored()).toEqual(was)
  })

  it('stays read through the next write of the card', async () => {
    const dry = await runOneShape({ dryRun: true, step })
    await runOneShape({ dryRunAt: dry.at, step })
    const was = await status()
    await writeThreadsFor(N, (cur) => ({ out: undefined, file: { ...cur, threads: cur.threads.map((t) => ({ ...t, title: `${t.title} by the wall` })) } }))
    expect(await status()).toEqual(was)
  })
})
