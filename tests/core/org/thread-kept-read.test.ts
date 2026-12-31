/**
 * The exit's rule for the threads a task keeps private (src/core/org/thread-kept-read.ts keptOut), by structure alone:
 * an object about a kept thread is its id and the one sentence, a record about a task whose threads are kept loses what
 * Walnut filled from them, a search hit on a kept thread is left out, a pointer of the reader's own keeps its fields.
 * And what it costs on a big answer: it walks each value once and copies only what it cuts.
 * Made-up garden data. Pure: no store.
 */
import { describe, it, expect } from 'vitest'
import { keptHitsWords, keptListWords, keptOut, keptWalked, type KeptIndex } from '../../../src/core/org/thread-kept-read.js'

const P = 'mrose0bd-0001', L = 'mfence00-0002', TH_P = 'th-aaaaaaaaaaa1', TH_L = 'th-bbbbbbbbbbb2'
const ix: KeptIndex = { reader: L, nodes: new Set([P]), threads: new Set([TH_P, 'th-fffffffffff6']), own: new Set(['th-ccccccccccc3', 'th-ddddddddddd4']) }
const SAID = `Thread ${TH_P} is kept private by its task.`
/** What a record about P says where its threads' words were left out. */
const OUT = keptListWords(P)

describe('keptOut', () => {
  it('a kept thread, wherever it stands, is its id and the one sentence', () => {
    const body = { threads: [{ id: TH_P, title: 'Lid over the pond', reply: 'Slate lasts', messages: [{ text: 'quiet in the rain' }] }, { id: TH_L, title: 'Fence posts' }] }
    expect(keptOut(body, ix)).toEqual({ threads: [{ id: TH_P, kept_private: SAID }, { id: TH_L, title: 'Fence posts' }] })
    expect(keptOut({ states: { [TH_P]: { title: 'Lid over the pond' } } }, ix)).toEqual({ states: { [TH_P]: { id: TH_P, kept_private: SAID } } })
    expect(keptOut({ thread: { threadId: TH_P, title: 'Lid' } }, ix)).toEqual({ thread: { threadId: TH_P }, kept_private: SAID })
  })

  it('a record about a task whose threads are kept keeps its own fields, never their words', () => {
    const task = { id: P, title: 'Rose bed', phase: 'IN_PROGRESS', description: 'Dig the bed.', user_status: { state: 'needs', ask: 'Slate or wood?', threads: { id: TH_P, title: 'Lid' }, lines: [{ what: 'Slate or wood?' }], category: 'decide' } }
    expect(keptOut({ task }, ix)).toEqual({ task: { id: P, title: 'Rose bed', phase: 'IN_PROGRESS', description: 'Dig the bed.', user_status: { state: 'needs', category: 'decide' }, kept_private: OUT } })
    // A list of its threads left out says how many, and how to learn more.
    expect(keptOut({ task_id: P, title: 'Rose bed', threads: [{ id: TH_P }, { id: 'th-fffffffffff6' }] }, ix)).toEqual({ task_id: P, title: 'Rose bed', kept_private: keptListWords(P, 2) })
    // The rows of the reader's own status that are about it: its asks, its fold, a child row.
    const mine = { id: L, title: 'Mend the fence', user_status: { state: 'needs', ask: 'Green or brown?', asks: [{ id: P, title: 'Rose bed', ask: 'Slate or wood?' }], sameAsk: { id: P, ask: 'Slate or wood?', key: 'slate wood' } }, children: [{ id: P, title: 'Rose bed', user_status: { state: 'needs', ask: 'Slate or wood?' } }] }
    expect(keptOut(mine, ix)).toEqual({ id: L, title: 'Mend the fence', user_status: { state: 'needs', ask: 'Green or brown?', asks: [{ id: P, title: 'Rose bed', kept_private: OUT }], sameAsk: { id: P, key: 'slate wood', kept_private: OUT } }, children: [{ id: P, title: 'Rose bed', user_status: { state: 'needs' }, kept_private: OUT }] })
  })

  it('a thread of that task handed to the reader stays whole, its task named or not', () => {
    const handed = { id: 'th-eeeeeeeeeee5', title: 'Frost cloth lent', reply: 'Cloth is short', latest: 'Short by a yard', task: P, owner: { task_id: P, title: 'Rose bed' } }
    expect(keptOut({ threads: [handed] }, ix)).toEqual({ threads: [{ ...handed, owner: { task_id: P, title: 'Rose bed' } }] })
  })

  it('a search hit on a kept thread is left out whole, and the list says how many', () => {
    const results = [{ type: 'thread', title: 'Lid', taskId: P, thread: { node: P, threadId: TH_P }, snippet: 'quiet in the rain' }, { type: 'thread', title: 'Fence posts', taskId: L, thread: { node: L, threadId: TH_L } }]
    expect(keptOut({ results }, ix)).toEqual({ results: [results[1]], kept_private: keptHitsWords(1) })
  })

  it('a pointer of the reader\'s own keeps its fields; where it went into a kept thread is the id and the sentence, with no words of it', () => {
    const row = { id: 'th-ccccccccccc3', title: 'Fence latch', closed: { how: 'merged' }, mergedInto: { id: TH_P, title: 'Frost cloth', task: P, taskTitle: 'Rose bed' }, went: { latest: 'Cloth is short', reply: 'herbs froze' } }
    expect(keptOut({ threads: [row] }, ix)).toEqual({ threads: [{ id: 'th-ccccccccccc3', title: 'Fence latch', closed: { how: 'merged' }, mergedInto: { id: TH_P, task: P, kept_private: SAID } }] })
    const moved = { id: 'th-ddddddddddd4', title: 'Gate hinge', movedTo: { task: P, title: 'Rose bed', why: 'Frost cloth words' }, went: { latest: 'Cloth is short' } }
    expect(keptOut(moved, ix)).toEqual({ id: 'th-ddddddddddd4', title: 'Gate hinge', movedTo: { task: P, title: 'Rose bed', kept_private: OUT } })
  })

  it('a record a move or merge left on the private task is its id too; words beside a kept thread, or keyed by it, too', () => {
    expect(keptOut({ merged_from: { id: 'th-fffffffffff6', into: { id: TH_P, title: 'Lid' }, words: 'was merged into "Lid"' } }, ix)).toEqual({ merged_from: { id: 'th-fffffffffff6', into: { id: TH_P }, kept_private: 'Thread th-fffffffffff6 is kept private by its task.' } })
    expect(keptOut({ rows: [{ thread: { id: TH_P }, text: 'quiet in the rain' }] }, ix)).toEqual({ rows: [{ thread: { id: TH_P }, kept_private: SAID }] })
    expect(keptOut({ said: { [TH_P]: 'quiet in the rain' } }, ix)).toEqual({ said: { [TH_P]: SAID } })
    expect(keptOut({ byNode: { [P]: [{ id: 'x1', ask: 'Slate or wood?' }, 'Slate or wood?'] } }, ix)).toEqual({ byNode: { [P]: [{ id: 'x1', kept_private: OUT }] } })
    expect(keptOut({ node: P, text: 'Fence', reply: 'Slate lasts' }, ix)).toEqual({ node: P, text: 'Fence', kept_private: OUT })
  })

  it('nothing kept: the very same object; a reader with nothing kept is never walked', () => {
    const body = { threads: [{ id: TH_L, title: 'Fence posts' }] }
    expect(keptOut(body, ix)).toBe(body)
    expect(keptOut(body, null)).toBe(body)
  })

  it('costs little on a big answer: a list of a few MB is walked once, value by value, copying only what it cuts', () => {
    const msgs = Array.from({ length: 40 }, (_, i) => ({ id: `tm-${i}`, text: 'The fence crew set another post by the gate. '.repeat(4), at: '2026-01-01T00:00:00.000Z' }))
    const threads = Array.from({ length: 1500 }, (_, i) => ({ id: `th-${String(i).padStart(12, '0')}`, title: `Fence post ${i}`, reply: 'Set.', messages: msgs, tasks: [L] }))
    threads[700] = { ...threads[700]!, id: TH_P }
    const body = { threads }
    const size = JSON.stringify(body).length
    expect(size).toBeGreaterThan(5_000_000)
    // Every value in the answer, each object and list and leaf: what one walk may visit at most.
    const values = (v: unknown): number => 1 + (v && typeof v === 'object' ? Object.values(v).reduce<number>((n, x) => n + values(x), 0) : 0)
    const before = keptWalked(), t0 = performance.now()
    const out = keptOut(body, ix) as typeof body
    const ms = performance.now() - t0
    console.log(`keptOut: ${(size / 1e6).toFixed(1)} MB walked in ${ms.toFixed(1)} ms`) // wall-clock-ok: printed for the record, never asserted
    expect(out.threads[700]).toEqual({ id: TH_P, kept_private: SAID })
    expect(out.threads[699]).toBe(threads[699])
    expect(keptWalked() - before).toBeLessThanOrEqual(values(body))
  })
})
