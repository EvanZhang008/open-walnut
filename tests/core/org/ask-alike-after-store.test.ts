/**
 * The doors a session names a card's id by, and what a stored status answer joins (src/core/org/thread-report-ask.ts;
 * review round 2 of the one-decision change, 2026-12-15). Invented garden data.
 *  - N6: a session naming the id on a card holding it by the older bare mark upgrades it to certain.
 *  - R1 (review round 3): a status answer stored while a card holds its id by the bare mark upgrades
 *    that card only when it asks the answer's question word for word, never because the answer said its id.
 *  - With two decisions cards took already (ask-taken-report.ts, the taken chain, 2026-12-16): a card
 *    joined by the id it holds takes the third and keeps the first two; an alike ask joins nothing and
 *    keeps both, each waiting while the report asks.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-alike-after-store'))

const tasks = new Map<string, unknown>()
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getTask: vi.fn(async (id: string) => tasks.get(id) ?? null),
  updateTaskRaw: vi.fn(async () => ({ changed: false })),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { askNowOnThread, declareTaskDecision } from '../../../src/core/org/thread-report-ask.js'
import { updateTaskRaw } from '../../../src/core/task-manager.js'
import { mergeThreads, ThreadError } from '../../../src/core/org/threads-model.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'
import { takenAsksOf, takenOff, withTakenCarried, withoutOwnAsk } from '../../../src/core/org/ask-taken-report.js'
import { takenAskHeld } from '../../../src/core/org/ask-taken.js'

const T0 = '2026-12-15T09:00:00.000Z'
const DAYS = [{ id: 'o1', label: 'Monday' }, { id: 'o2', label: 'Tuesday' }]
const D = 'ask-a991e001'
const HEDGE = 'Which day should the hedge be trimmed?'
const report = (over: Partial<StatusReport> = {}): StatusReport => ({
  state: 'needs', at: T0, ask: 'Which day should the apple trees be pruned?', ask_id: D, ask_kind: 'single', ask_options: DAYS, ...over,
} as StatusReport)
const card = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-hedge001', title: 'Hedge', titled: true, state: 'needs', ask: HEDGE, options: DAYS,
  messages: [{ id: 'tm-hedge001', at: T0, text: 'The hedge is getting tall.', via: 'chat' }], createdAt: T0, updatedAt: T0, ...over,
} as OrgThread)
const put = (node: string, threads: OrgThread[]) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({ file: { ...cur, threads }, out: undefined }))
const set = (node: string, patch: Partial<OrgThread>) => store.writeThreadsFor(node, (cur: ThreadsFile) => ({
  file: { ...cur, threads: cur.threads.map((t) => ({ ...t, ...patch })) }, out: undefined,
}))
const asking = (node: string, r: StatusReport) => tasks.set(node, { id: node, phase: 'IN_PROGRESS', status: 'todo', threads_on: true, status_report: r })
let n = 0
const node = () => `garden-${++n}`

beforeEach(() => { closeThreadsDb(); _resetThreadsBackendForTesting(false); tasks.clear() })
afterEach(() => { _resetThreadsBackendForTesting(undefined); closeThreadsDb() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('N6: a session naming the id upgrades the older bare mark', () => {
  const line = { thread: 'th-hedge001', ask: HEDGE, options: ['Monday', 'Tuesday'], decision: 'same', decisionId: D }
  const read = async (t: string) => (await store.readThreads(t)).threads[0]!

  it('a card holding the id by the bare mark holds it for certain once the line names it', async () => {
    const t = node()
    await put(t, [card({ askId: D, askIdByWords: D })])
    asking(t, report())
    expect(await declareTaskDecision(t, line)).toBe(true)
    const after = await read(t)
    expect(after.askId).toBe(D)
    expect(after.askIdByWords).toBeUndefined()
  })

  it('the newer apart mark is upgraded the same; a card holding it for certain writes nothing', async () => {
    const t = node()
    await put(t, [card({ askId: D, askIdByWords: `apart:${D}` })])
    asking(t, report())
    expect(await declareTaskDecision(t, line)).toBe(true)
    expect((await read(t)).askIdByWords).toBeUndefined()
    expect(await declareTaskDecision(t, line)).toBe(false)
  })
})

describe('R1: a stored answer upgrades a card\'s bare mark only by the same words exactly', () => {
  const APPLE = 'Which day should the apple trees be pruned?'
  const read = async (t: string) => (await store.readThreads(t)).threads[0]!
  // The task's report as the store applies it: the updater's patch on the task in memory.
  beforeEach(() => {
    vi.mocked(updateTaskRaw).mockImplementation((async (id: string, fn: (cur: unknown) => Record<string, unknown> | null) => {
      const cur = tasks.get(id) as Record<string, unknown>
      const patch = fn(cur)
      if (!patch) return { changed: false }
      tasks.set(id, { ...cur, ...patch })
      return { changed: true }
    }) as never)
  })
  afterEach(() => { vi.mocked(updateTaskRaw).mockImplementation((async () => ({ changed: false })) as never) })

  it('the hedge card holding the apple trees\' id by likeness stays by words after an answer that said its id, and a merge keeps both decisions (P1)', async () => {
    const t = node()
    await put(t, [card({ askId: D, askIdByWords: D })])
    asking(t, report({ ask_said: true } as Partial<StatusReport>))
    expect(await askNowOnThread(t)).toBe(true)
    const after = await read(t)
    expect(after.askId).toBe(D)
    expect(after.askIdByWords).toBe(D)
    // A card asking the apple trees' question under that id for certain: no merge with the hedge goes
    // without a statement, either way, so neither decision is lost.
    const apple = { ...card({ id: 'th-apple001', title: 'Apple trees', ask: APPLE, askId: D }), askIdByWords: undefined } as OrgThread
    const file = { version: 1, taskId: t, threads: [apple, after] } as ThreadsFile
    for (const [from, into] of [[after.id, apple.id], [apple.id, after.id]] as const) {
      let refused = false
      try { mergeThreads(file, from, into, `task:${t}`, T0, {}) } catch (err) { if (!(err instanceof ThreadError)) throw err; refused = true }
      expect(refused, `${from} into ${into} went with no statement`).toBe(true)
    }
  })

  it('a card holding the id by the bare mark and asking the answer\'s question word for word holds it for certain, said or not', async () => {
    for (const said of [false, true]) {
      const t = node()
      await put(t, [card({ ask: APPLE, askId: D, askIdByWords: D })])
      asking(t, report(said ? { ask_said: true } as Partial<StatusReport> : {}))
      expect(await askNowOnThread(t)).toBe(true)
      const after = await read(t)
      expect(after.askId).toBe(D)
      expect(after.askIdByWords).toBeUndefined()
    }
  })
})

describe('the one-decision rule on a report holding two decisions cards took', () => {
  const APPLE = 'Which day should the apple trees be pruned?'
  const LEEKS = 'Which bed do the leeks go in: the south bed or the east bed?'
  const COMPOST = 'Shall I order two bags of compost now, or none until spring?'
  const at = (m: number) => new Date(Date.UTC(2026, 11, 15, 8, m)).toISOString()
  const read = async (t: string) => (await store.readThreads(t)).threads.find((x) => x.id === 'th-hedge001')!
  /** Leeks taken by its card at 08:05, then compost asked and taken at 08:25, then `asks` reported (both carried). */
  const twoTaken = (asks: StatusReport): StatusReport => {
    const a = { state: 'needs', at: at(0), ask: LEEKS, ask_id: 'ask-1eek5' } as StatusReport
    const one = takenOff(withoutOwnAsk(a), a, 'th-1eek5001', at(5))
    const b = withTakenCarried({ state: 'needs', at: at(20), ask: COMPOST, ask_id: 'ask-c0mp0st' } as StatusReport, one)
    return withTakenCarried(asks, takenOff(withoutOwnAsk(b), b, 'th-c0mp0001', at(25)))
  }
  // The two cards that took them, out of needs now (their wait on him is judged by ask-taken.ts, not here).
  // What he wrote on each came before it asked: a word of his after the ask settles it.
  const wrote = (id: string, text: string, m = -5) => [{ id, at: at(m), text, via: 'chat' }] as OrgThread['messages']
  const takers = (leeks = wrote('tm-1eek5001', 'The leeks are up.')): OrgThread[] => [
    card({ id: 'th-1eek5001', title: 'Leeks', ask: LEEKS, options: undefined, askId: 'ask-1eek5', state: 'pending', messages: leeks }),
    card({ id: 'th-c0mp0001', title: 'Compost', ask: COMPOST, options: undefined, askId: 'ask-c0mp0st', state: 'pending', messages: wrote('tm-c0mp0001', 'The heap is low.') }),
  ]
  beforeEach(() => {
    vi.mocked(updateTaskRaw).mockImplementation((async (id: string, fn: (cur: unknown) => Record<string, unknown> | null) => {
      const cur = tasks.get(id) as Record<string, unknown>
      const patch = fn(cur)
      if (!patch) return { changed: false }
      tasks.set(id, { ...cur, ...patch })
      return { changed: true }
    }) as never)
  })
  afterEach(() => { vi.mocked(updateTaskRaw).mockImplementation((async () => ({ changed: false })) as never) })

  it('a card joined by the id it holds takes it as the third and keeps the first two; its bare mark stays (R1)', async () => {
    const t = node()
    await put(t, [card({ askId: D, askIdByWords: D }), ...takers()])
    const r = twoTaken(report({ ask_said: true } as Partial<StatusReport>))
    expect(takenAsksOf(r).map((e) => e.thread)).toEqual(['th-1eek5001', 'th-c0mp0001'])
    asking(t, r)
    expect(await askNowOnThread(t)).toBe(true)
    const after = (tasks.get(t) as { status_report: StatusReport }).status_report
    expect(after.ask).toBeUndefined()
    expect(takenAsksOf(after).map((e) => [e.thread, e.ask.ask])).toEqual([['th-1eek5001', LEEKS], ['th-c0mp0001', COMPOST], ['th-hedge001', APPLE]])
    expect((await read(t)).askIdByWords).toBe(D)
  })

  it('an alike ask joins nothing: both taken kept, each waiting while the report asks it', async () => {
    const t = node()
    await put(t, [card(), ...takers()])
    const r = twoTaken(report({ ask_id: undefined }))
    asking(t, r)
    expect(await askNowOnThread(t)).toBe(false)
    const stored = (tasks.get(t) as { status_report: StatusReport }).status_report
    expect(stored).toBe(r)
    const threads = (await store.readThreads(t)).threads
    const task = tasks.get(t) as never
    for (const e of takenAsksOf(stored)) expect(takenAskHeld(task, threads, e), e.thread).toBe('asks')
    expect(takenAsksOf(stored)).toHaveLength(2)
  })

  it('one he wrote on since it was asked is settled even while the report asks another; the one beside it still waits', async () => {
    const t = node()
    await put(t, [card(), ...takers([...wrote('tm-1eek5001', 'The leeks are up.'), ...wrote('tm-1eek5002', 'The south bed.', 10)])])
    asking(t, twoTaken(report({ ask_id: undefined })))
    const threads = (await store.readThreads(t)).threads
    const task = tasks.get(t) as { status_report: StatusReport }
    expect(takenAsksOf(task.status_report).map((e) => [e.thread, takenAskHeld(task as never, threads, e)])).toEqual([['th-1eek5001', 'his_word'], ['th-c0mp0001', 'asks']])
  })
})
