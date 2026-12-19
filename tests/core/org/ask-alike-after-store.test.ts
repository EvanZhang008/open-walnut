/**
 * The status answer's alike tell and the doors a session names a card's id by (src/core/org/ask-alike.ts,
 * thread-report-ask.ts; review round 2 of the one-decision change, 2026-12-15). Invented garden data.
 *  - N2: an answer that said FOR_USER_ASK_ID: new, or named an id, is never told its ask looks like a card's.
 *  - N3: the tell happens only after the answer is stored (never before the store, so never for one kept
 *    out), and its once-only key is spent only on a tell that went out.
 *  - N4: once per task and card, however the ask is reworded; dropped when the card leaves needs.
 *  - N6: a session naming the id on a card holding it by the older bare mark upgrades it to certain.
 *  - R1 (review round 3): a status answer stored while a card holds its id by the bare mark upgrades
 *    that card only when it asks the answer's question word for word, never because the answer said its id.
 *  - With two decisions cards took already (ask-taken-report.ts, the taken chain, 2026-12-16): a card
 *    joined by the id it holds takes the third and keeps the first two; an alike ask joins nothing, is
 *    told once, and keeps both, each waiting while the report asks.
 *  - One reminder whichever path tells first (2026-12-19, the late-line e2e failing now and then): the
 *    stored answer's tell (tellAlikeAfterAnswer) and the recompute's (tellAlikeCard, from keepAskOnThread)
 *    are the same situation, so they ride one key with one text, in either order and at once; and a pair
 *    the Stop check already sent its alike question back for is told by that send-back, so neither rides.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import fss from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-ask-alike-after-store'))

// The switch as set here, not read from the config (the mock home has none).
vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/org/reply-card-switch.js')>()
  return { ...real, replyTagOn: async () => real.replyTagNow() }
})
const tasks = new Map<string, unknown>()
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getTask: vi.fn(async (id: string) => tasks.get(id) ?? null),
  updateTaskRaw: vi.fn(async () => ({ changed: false })),
}))
const rides: Array<{ sid: string; key: string }> = []
const ridden: string[] = []
let rideOk = true
vi.mock('../../../src/core/sessions/status-riding.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  rideLine: vi.fn((sid: string, key: string, line: string) => { if (rideOk) { rides.push({ sid, key }); ridden.push(line) } return rideOk }),
}))
vi.mock('../../../src/core/sessions/status-thread-asked.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  noteRefusedRow: vi.fn(),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { __resetAlikeTold, alikeStopKey, noteAlikeSentBack, tellAlikeAfterAnswer, tellAlikeCard } from '../../../src/core/org/ask-alike.js'
import { askNowOnThread, askOnNeedsThread, declareTaskDecision } from '../../../src/core/org/thread-report-ask.js'
import { updateTaskRaw } from '../../../src/core/task-manager.js'
import { mergeThreads, ThreadError } from '../../../src/core/org/threads-model.js'
import { alikeNeedsThread, reportWords } from '../../../src/core/org/card-decision.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { StatusReport } from '../../../src/core/user-status.js'
import { takenAsksOf, takenOff, withTakenCarried, withoutOwnAsk } from '../../../src/core/org/ask-taken-report.js'
import { takenAskHeld } from '../../../src/core/org/ask-taken.js'

const T0 = '2026-12-15T09:00:00.000Z'
const DAYS = [{ id: 'o1', label: 'Monday' }, { id: 'o2', label: 'Tuesday' }]
const D = 'ask-a991e001'
const SID = 'sess-garden01'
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

beforeEach(() => { closeThreadsDb(); _resetThreadsBackendForTesting(false); setReplyTag(true); __resetAlikeTold(); rides.length = 0; ridden.length = 0; rideOk = true; tasks.clear() })
afterEach(() => { setReplyTag(false); _resetThreadsBackendForTesting(undefined); closeThreadsDb() })
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe('the alike tell after a status answer is stored', () => {
  it('told once when the answer said no id (the rule the others narrow)', async () => {
    const t = node()
    await put(t, [card()])
    asking(t, report())
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
    expect(rides).toEqual([{ sid: SID, key: 'alike-answer:th-hedge001' }])
  })

  it('N2: never when the raw answer said `new` or named an id', async () => {
    const t = node()
    await put(t, [card()])
    asking(t, report())
    expect(await tellAlikeAfterAnswer(t, SID, 'new')).toBe(false)
    expect(await tellAlikeAfterAnswer(t, SID, 'ask-0ther001')).toBe(false)
    expect(rides).toEqual([])
    // Nothing was spent: the same answer with no id is still told.
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
  })

  it('N3: the answer on its way to the store is never told; a tell that did not go out spends no key', async () => {
    const t = node()
    await put(t, [card()])
    const r = report({ ask_id: undefined })
    expect(await askOnNeedsThread(t, r)).toBe(r)
    expect(rides).toEqual([])
    asking(t, report())
    rideOk = false
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(false)
    rideOk = true
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
    expect(rides).toHaveLength(1)
  })

  it('N3: status-question.ts tells only after the answer is stored, and askOnNeedsThread tells nothing', () => {
    const ROOT = path.resolve(__dirname, '../../..')
    const q = fss.readFileSync(path.join(ROOT, 'src/core/sessions/status-question.ts'), 'utf8')
    const body = q.slice(q.indexOf('async function saveStatusAnswer('))
    const stored = body.indexOf('if (newerMeanwhile) return false;')
    const tell = body.indexOf('tellAlikeAfterAnswer(')
    expect(stored).toBeGreaterThan(0)
    expect(tell).toBeGreaterThan(stored)
    const a = fss.readFileSync(path.join(ROOT, 'src/core/org/thread-report-ask.ts'), 'utf8')
    const fn = a.slice(a.indexOf('export async function askOnNeedsThread('), a.indexOf('export async function askNowOnThread('))
    expect(fn).not.toMatch(/\b(tellAlike\w*|rideLine)\(/)
  })

  it('N4: once per task and card however the ask is reworded; told again after the card left needs and came back', async () => {
    const t = node()
    await put(t, [card()])
    asking(t, report())
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
    // Reworded, still alike the hedge card: the card's key holds.
    const reworded = report({ ask: 'On which day should the apple trees get pruned?' })
    expect(alikeNeedsThread([card()], reportWords(reworded, D))?.id).toBe('th-hedge001')
    asking(t, reworded)
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(false)
    expect(rides).toHaveLength(1)
    // He answered the hedge: the card left needs, and a stored answer drops its key.
    await set(t, { state: 'answered' })
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(false)
    // Back in needs on the hedge (a new line puts it up with its words): told once more.
    await set(t, { state: 'needs', ask: HEDGE, options: DAYS })
    expect((await store.readThreads(t)).threads[0]).toMatchObject({ state: 'needs', ask: HEDGE })
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
    expect(rides).toHaveLength(2)
  })
})

describe('one reminder whichever path tells first', () => {
  const orders = {
    'the stored answer first': async (t: string, c: OrgThread) => [await tellAlikeAfterAnswer(t, SID), await tellAlikeCard(t, SID, c, D)],
    'the recompute first': async (t: string, c: OrgThread) => [await tellAlikeCard(t, SID, c, D), await tellAlikeAfterAnswer(t, SID)],
    'both at once': async (t: string, c: OrgThread) => Promise.all([tellAlikeAfterAnswer(t, SID), tellAlikeCard(t, SID, c, D)]),
  }

  it('told exactly once, under one key and in the same words, in every order', async () => {
    const texts: string[] = []
    for (const [name, run] of Object.entries(orders)) {
      rides.length = 0
      ridden.length = 0
      const t = node()
      // A card the task's own session put up, as the recompute's path finds it (putUpByTask).
      await put(t, [card({ by: `task:${t}` })])
      asking(t, report())
      const c = (await store.readThreads(t)).threads[0]!
      const told = await run(t, c)
      expect(told.filter(Boolean), name).toHaveLength(1)
      expect(rides, name).toEqual([{ sid: SID, key: 'alike-answer:th-hedge001' }])
      texts.push(ridden[0]!)
    }
    expect(new Set(texts).size).toBe(1)
    // The words a session needs in either case: the card it is alike, and both ways to make them one.
    expect(texts[0]).toBe(`- Your report's ask looks like the decision th-hedge001's card asks ("${HEDGE}"): `
      + `if it is that one, its card line with decision="${D}" makes them one, or leave it out of FOR_USER_ASK, the card asks him; if another, nothing.`)
  })

  it('two recomputes at once (both reach the told check before any await): told once', async () => {
    const t = node()
    await put(t, [card({ by: `task:${t}` })])
    asking(t, report())
    const c = (await store.readThreads(t)).threads[0]!
    expect((await Promise.all([tellAlikeCard(t, SID, c, D), tellAlikeCard(t, SID, c, D)])).filter(Boolean)).toHaveLength(1)
    expect(rides).toEqual([{ sid: SID, key: 'alike-answer:th-hedge001' }])
  })

  it('a card the Stop check sent its alike question back for is told by it: neither path rides, in either order', async () => {
    for (const name of Object.keys(orders) as Array<keyof typeof orders>) {
      const t = node()
      await put(t, [card({ by: `task:${t}` })])
      asking(t, report())
      const c = (await store.readThreads(t)).threads[0]!
      noteAlikeSentBack(t, alikeStopKey('th-hedge001', D))
      expect(await orders[name](t, c), name).toEqual([false, false])
      expect(rides, name).toEqual([])
    }
    // A send-back about another decision is no tell of this one.
    const t = node()
    await put(t, [card({ by: `task:${t}` })])
    asking(t, report())
    noteAlikeSentBack(t, alikeStopKey('th-hedge001', 'ask-0ther001'))
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
  })

  it('a lead\'s alike card is told with no join (it leaves the report asking); the task\'s own card names the id', async () => {
    const lead = node()
    await put(lead, [card({ by: 'task:lead-garden01' })])
    asking(lead, report())
    expect(await tellAlikeAfterAnswer(lead, SID)).toBe(true)
    expect(ridden[0]).toContain('if it is that one, leave it out of FOR_USER_ASK, the card asks him; if another, nothing.')
    expect(ridden[0]).not.toContain('decision=')
    const own = node()
    await put(own, [card({ by: `task:${own}` })])
    asking(own, report())
    expect(await tellAlikeAfterAnswer(own, SID)).toBe(true)
    expect(ridden[1]).toContain(`if it is that one, its card line with decision="${D}" makes them one, or leave it out of FOR_USER_ASK`)
  })
})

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
  const takers = (): OrgThread[] => [
    card({ id: 'th-1eek5001', title: 'Leeks', ask: LEEKS, options: undefined, askId: 'ask-1eek5', state: 'pending' }),
    card({ id: 'th-c0mp0001', title: 'Compost', ask: COMPOST, options: undefined, askId: 'ask-c0mp0st', state: 'pending' }),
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

  it('an alike ask joins nothing: told once, both taken kept, each waiting while the report asks it', async () => {
    const t = node()
    await put(t, [card(), ...takers()])
    const r = twoTaken(report({ ask_id: undefined }))
    asking(t, r)
    expect(await askNowOnThread(t)).toBe(false)
    const stored = (tasks.get(t) as { status_report: StatusReport }).status_report
    expect(stored).toBe(r)
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(true)
    expect(await tellAlikeAfterAnswer(t, SID)).toBe(false)
    expect(rides).toEqual([{ sid: SID, key: 'alike-answer:th-hedge001' }])
    const threads = (await store.readThreads(t)).threads
    const task = tasks.get(t) as never
    for (const e of takenAsksOf(stored)) expect(takenAskHeld(task, threads, e), e.thread).toBe('asks')
    expect(takenAsksOf(stored)).toHaveLength(2)
  })
})
