/**
 * Two cards on ONE task's Threads that ask him one decision in other words, with no shared decision id
 * (src/core/sessions/standing-asks.ts sameTaskPairs; 2026-12-24): the pass finds the pair by meaning and
 * writes one row to the log, ids alone. Nothing else happens: no note, no mark, no change to a card.
 *
 *   Orchard lead: card "Send the pump order to the supplier?"                          (opened first)
 *                 card "Pump replacement: who reviews the order, and may it go out?"   (opened later)
 *
 * What's real: server, task store, threads store, the switches, the pass. Mocked: constants, the Claude
 * CLI (no session runs), the send into a session (kept) and the fast model (setMeaningJudgeOverride).
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-standing-same-task-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: string[] = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string) => { sent.push(sid); return { queued: true } }),
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asksOnceOn } from '../../src/core/ask-repeat.js'
import { clearMeaningCache, meaningCheckOn, setMeaningJudgeOverride } from '../../src/core/same-ask-meaning.js'
import { __resetStandingAsks, runStandingAsks, standingTellOn, JUDGED_PER_PASS } from '../../src/core/sessions/standing-asks.js'

const ORDER = 'Send the pump order to the supplier?'
const REVIEW = 'Pump replacement: who reviews the order, and may it go out?'
/** Another question put on REVIEW's card. */
const CHANGED = 'Paint the pump before the order comes?'
const PAINT = 'Paint the pump house green or white before the open day?'
const FIRST = 'th-a0de0001'
const LATER = 'th-a0de0002'

let base = ''
let n = 0
let lead: { id: string; sid: string }
const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()

/** A task at work with an idle session of its own. */
async function taskWithSession(title: string, project: string, over: Record<string, unknown> = {}): Promise<{ id: string; sid: string }> {
  n += 1
  const id = (await addTask({ title, project } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, project, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true, ...over } as never, { source: 'test' })
  return { id, sid }
}

function card(taskId: string, id: string, ask: string, hours: number, over: Partial<OrgThread> = {}): OrgThread {
  const at = hoursAgo(hours)
  return {
    id, title: ask, titled: true, state: 'needs', needsAt: at, createdAt: at, updatedAt: at, by: `task:${taskId}`, ask,
    opener: { text: 'The old pump leaks.', at, from: 'node', by: `task:${taskId}` }, messages: [], ...over,
  } as OrgThread
}
const cardsPut = new Set<string>()
/** The task's Threads hold these cards and no other. */
const putCards = (taskId: string, ...cards: OrgThread[]) => { cardsPut.add(taskId); return writeThreadsFor(taskId, (cur) => ({ file: { ...cur, threads: cards }, out: null })) }

/** The model's stand-in: SAME for a listed request holding one of `matter`'s words when the new request holds one too. */
const judged: string[] = []
const ownOf = (input: string) => input.split('new request\n')[1]!.split('\n')[0]!
function oneMatter(...matter: string[]): void {
  setMeaningJudgeOverride(async (input) => {
    judged.push(input)
    if (!matter.some((w) => ownOf(input).includes(w))) return 'NONE'
    const row = input.split('\n').map((l) => /^(\d+)\. From .*$/.exec(l)).find((x) => x && matter.some((w) => x[0].includes(w)))
    return row ? `SAME: ${row[1]}` : 'NONE'
  })
}
async function put(experimental: Record<string, boolean>): Promise<void> {
  const res = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(res.status).toBe(200)
}
async function setTelling(on: boolean): Promise<void> {
  await put({ asks_standing_tell: on })
  await vi.waitFor(async () => expect(await standingTellOn()).toBe(on), { timeout: 5000 })
}
async function pass(): Promise<string[]> {
  judged.length = 0
  clearMeaningCache()
  return runStandingAsks()
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // Telling is on unless a case says otherwise: a pair of one task is only logged all the same.
  await put({ ask_threads: true, asks_once_across_org: true, asks_same_by_meaning: true, asks_standing_tell: true })
  await vi.waitFor(async () => expect(await asksOnceOn() && await meaningCheckOn() && await standingTellOn()).toBe(true), { timeout: 5000 })
  lead = await taskWithSession('Orchard lead', 'Orchard')
}, 120_000)

afterAll(async () => {
  setMeaningJudgeOverride(null)
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const info = vi.spyOn(log.task, 'info')
const rows = (message: string) => info.mock.calls.filter(([m]) => m === message).map(([, fields]) => fields)
const FOUND = 'standing asks: two cards of one task ask him one decision, found and not told (log only)'

beforeEach(() => { __resetStandingAsks(); sent.length = 0; info.mockClear() })
// Each case's cards meet only each other.
afterEach(async () => { for (const taskId of cardsPut) await putCards(taskId) })

describe('one decision on two cards of one task, in other words', () => {
  it.each([true, false])('is written to the log once, ids alone, and nothing else happens (telling on: %s)', async (tell) => {
    await setTelling(tell)
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3))
    const cards = JSON.stringify((await readThreads(lead.id)).threads)
    const task = JSON.stringify(await getTask(lead.id))
    oneMatter(ORDER, REVIEW)
    expect(await pass()).toEqual([])
    // Read once, and the SAME read once more before it counts, as for two tasks.
    expect(judged).toHaveLength(2)
    expect(rows(FOUND)).toEqual([{ taskId: lead.id, threadId: LATER, keeperThread: FIRST, level: 'meaning' }])
    expect(await pass()).toEqual([])
    expect(judged, 'a pair found is not read again').toHaveLength(0)
    expect(rows(FOUND)).toHaveLength(1)
    expect(sent).toHaveLength(0)
    expect(JSON.stringify((await readThreads(lead.id)).threads)).toBe(cards)
    expect(JSON.stringify(await getTask(lead.id))).toBe(task)
    expect((await getTask(lead.id)).standing_asks ?? []).toHaveLength(0)
    await setTelling(true)
  })

  it('is one pair still when the first card asks anew and so comes second', async () => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3))
    oneMatter(ORDER, REVIEW)
    await pass()
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 1), card(lead.id, LATER, REVIEW, 3))
    await pass()
    expect(judged).toHaveLength(0)
    expect(rows(FOUND)).toHaveLength(1)
  })

  it('on three cards: every pair has its row, found over the next passes', async () => {
    const third = 'th-a0de0003'
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3), card(lead.id, third, 'Is the pump order fine to leave today?', 2))
    oneMatter(ORDER, REVIEW, 'fine to leave')
    for (let i = 0; i < 5; i++) { await pass(); expect(judged.length).toBeLessThanOrEqual(JUDGED_PER_PASS) }
    const pairs = rows(FOUND).map((r) => [r!.threadId, r!.keeperThread].sort().join(' ')).sort()
    expect(pairs).toEqual([`${FIRST} ${LATER}`, `${FIRST} ${third}`, `${LATER} ${third}`])
  })
})

describe('what is no such pair', () => {
  it('two different matters: read by the model once, never logged', async () => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, PAINT, 3))
    oneMatter(ORDER, REVIEW)
    await pass()
    expect(judged).toHaveLength(1)
    expect(judged[0]).toContain(PAINT)
    await pass()
    expect(judged, 'a pair the model refused is not read again').toHaveLength(0)
    expect(rows(FOUND)).toEqual([])
  })

  it.each<[string, Partial<OrgThread>]>([
    ['that only points at another task\'s ask', { askOwner: { task: 'other-1', at: hoursAgo(1), by: 'human' } } as Partial<OrgThread>],
    ['he closed', { closed: { at: hoursAgo(1), by: 'human', how: 'acked' } } as Partial<OrgThread>],
    ['he snoozed', { snoozed: { until: hoursAgo(-24), at: hoursAgo(1), by: 'human' } } as Partial<OrgThread>],
    ['he answered', { state: 'answered' }],
  ])('a card %s', async (_name, over) => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3, over))
    oneMatter(ORDER, REVIEW)
    await pass()
    expect(judged).toHaveLength(0)
    expect(rows(FOUND)).toEqual([])
  })

  it.each<[string, Record<string, unknown>]>([
    ['complete', { phase: 'COMPLETE', status: 'done' }],
    ['private and of no project: its words never reach the model', { project: '', sync_hold: { reason: 'private', at: hoursAgo(1) } }],
  ])('two cards of a task that is %s', async (_name, over) => {
    const t = await taskWithSession('Pump house', 'Orchard', over)
    await putCards(t.id, card(t.id, FIRST, ORDER, 30), card(t.id, LATER, REVIEW, 3))
    oneMatter(ORDER, REVIEW)
    await pass()
    expect(judged).toHaveLength(0)
    expect(rows(FOUND)).toEqual([])
  })

  it('but two cards of a private task of a project are one: the mark only keeps it from the service that project syncs to', async () => {
    const t = await taskWithSession('Pump house', 'Orchard', { sync_hold: { reason: 'private', at: hoursAgo(1) } })
    await putCards(t.id, card(t.id, FIRST, ORDER, 30), card(t.id, LATER, REVIEW, 3))
    oneMatter(ORDER, REVIEW)
    await pass()
    await pass()
    expect(rows(FOUND)).toMatchObject([{ taskId: t.id, threadId: LATER, keeperThread: FIRST }])
  })
})

describe('the calls of a pass', () => {
  /** Each chore's card shares a word with those before it and with no card of the lead: one call each but the first's. */
  const CHORES = ['Prune pears before frost?', 'Cover beans before frost?', 'Lift beets before frost?', 'Mulch roses before frost?', 'Drain hoses before frost?', 'Pick quinces before frost?', 'Rake leaves before frost?', 'Wrap figs before frost?']
  async function putChores(): Promise<void> {
    for (let i = 0; i < CHORES.length; i++) {
      const t = await taskWithSession(`Chore ${i}`, 'Allotment')
      await putCards(t.id, card(t.id, `th-c40e000${i}`, CHORES[i]!, 20 - i))
    }
  }
  const ofOneTask = () => judged.filter((input) => /^\d+\. From "Orchard lead"/m.test(input) && [ORDER, REVIEW, PAINT, CHANGED].some((w) => ownOf(input).includes(w)))

  it('one of them is for an unread pair of one task, however many pairs of two tasks are unread', async () => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, PAINT, 3))
    await putChores()
    oneMatter(ORDER, REVIEW)
    await pass()
    expect(judged).toHaveLength(JUDGED_PER_PASS)
    expect(ofOneTask()).toHaveLength(1)
    await pass()
    expect(judged, 'that pair is read: every call is for the pairs of two tasks again').toHaveLength(JUDGED_PER_PASS)
    expect(ofOneTask()).toHaveLength(0)
  })

  it('none is kept while no pair of one task is unread', async () => {
    // Two cards of one task that share no word are never listed: they keep no call back.
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, 'Which roses go by the gate?', 3))
    await putChores()
    oneMatter(ORDER, REVIEW)
    await pass()
    expect(judged).toHaveLength(JUDGED_PER_PASS)
    expect(ofOneTask()).toHaveLength(0)
  })

  it('a pair called one decision is read the second time by the next pass, with its one call', async () => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3))
    await putChores()
    oneMatter(ORDER, REVIEW)
    for (const found of [0, 1]) {
      await pass()
      expect(judged).toHaveLength(JUDGED_PER_PASS)
      expect(ofOneTask()).toHaveLength(1)
      expect(rows(FOUND)).toHaveLength(found)
    }
  })

  it('a card that changed its question after the first of the two reads is read twice in its new words', async () => {
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, REVIEW, 3))
    await putChores()
    oneMatter(ORDER, REVIEW, CHANGED)
    await pass()
    expect(ofOneTask()).toHaveLength(1)
    // Another question on the same card, which the model calls one with the first card's too.
    await putCards(lead.id, card(lead.id, FIRST, ORDER, 30), card(lead.id, LATER, CHANGED, 3))
    for (const found of [0, 1]) {
      await pass()
      expect(ofOneTask()).toHaveLength(1)
      expect(rows(FOUND)).toHaveLength(found)
    }
  })
})
