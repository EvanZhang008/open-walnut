/**
 * A merge said to be "the same" decision, through the store (threads-store.ts mergeThread), holds the kept card's needs as the
 * task's own question only while the task's status asks that question now (MergeOptions.ownAsk). Snoozed, the question shows on
 * no card: the kept card's own question stays, its words, choices and id, or nothing would ask him. With no status derived yet
 * the report's question is the task's own, as before. Both stores. Made-up garden cards.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-merge-same-own-ask-not-now'))

const tasks = new Map<string, unknown>()
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getTask: vi.fn(async (id: string) => tasks.get(id) ?? null),
  updateTaskRaw: vi.fn(async () => ({ changed: false })),
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { askThreadsNow, setAskThreads } from '../../../src/core/org/keeps-threads.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model.js'

const T0 = '2026-12-30T09:00:00.000Z', T1 = '2026-12-30T09:10:00.000Z'
const ASK = 'ask-0a0001', OWN = 'ak-0b00000001'
const OPTIONS = [{ label: 'The north corner' }, { label: 'By the shed' }]
const report = { state: 'needs', at: T0, ask: 'Which net goes over the chard?', ask_id: ASK, ask_kind: 'single', ask_options: [{ label: 'The fine net' }, { label: 'No net' }] }
/** The card Walnut opened for the task's question, older, and his card that asks its own. */
const cards = (): OrgThread[] => [
  { id: 'th-0a0000000001', title: 'Which net goes over the chard?', titled: true, state: 'pending', createdAt: T0, updatedAt: T0, by: 'task:garden', opener: { text: 'The fine net keeps the birds off.', at: T0, from: 'task', by: 'task:garden' }, messages: [], askThread: { id: ASK, at: T0 }, reportAsk: { id: ASK, at: T0, ask: report.ask, options: report.ask_options } },
  { id: 'th-0b0000000001', title: 'The fruit cage', titled: true, state: 'needs', createdAt: T1, updatedAt: T1, by: 'human', reply: 'Where does the fruit cage go?', replyAt: T1, needsAt: T1, askId: OWN, userKind: 'user_own', options: OPTIONS, messages: [{ id: 'tm-0b0000000001', at: T1, text: 'Where should the fruit cage go?', via: 'chat' }] },
] as unknown as OrgThread[]
let n = 0
async function mergedOn(status: object | undefined): Promise<OrgThread> {
  const node = `garden-${++n}`
  tasks.set(node, { id: node, phase: 'IN_PROGRESS', status: 'todo', threads_on: true, status_report: report, ...(status ? { user_status: status } : {}) })
  await store.writeThreadsFor(node, (cur: ThreadsFile) => ({ file: { ...cur, threads: cards() }, out: undefined }))
  await store.mergeThread(node, 'th-0b0000000001', 'th-0a0000000001', 'task:garden' as never, { sameDecision: true })
  return (await store.readThreads(node)).threads.find((t) => t.id === 'th-0a0000000001')!
}

// Walnut's card for the task's question is in sight only with ask_threads on (ask-threads.ts askThreadsView).
const wasOn = askThreadsNow()
beforeAll(() => setAskThreads(true))

describe.each([['files', false], ['the database', true]] as const)('on %s', (_store, onDb) => {
  beforeEach(() => { closeThreadsDb(); _resetThreadsBackendForTesting(onDb); tasks.clear() })
  afterEach(() => { _resetThreadsBackendForTesting(undefined); closeThreadsDb() })

  it('the task\'s question snoozed: the kept card asks its own question, with its choices and id', async () => {
    const kept = await mergedOn({ state: 'needs', snoozed: { until: '2027-01-02T09:00:00.000Z' }, actions: [{ kind: 'ask', id: ASK, summary: report.ask }] })
    expect({ state: kept.state, askId: kept.askId, options: kept.options?.map((o) => o.label) }).toEqual({ state: 'needs', askId: OWN, options: OPTIONS.map((o) => o.label) })
  })

  it('no status derived yet: the report\'s question is the task\'s own, held once in its place, as before', async () => {
    const kept = await mergedOn(undefined)
    // Held once: the card asks nothing of its own (the store reads its reply as answered), the task's status asks it in its place.
    expect({ state: kept.state, askId: kept.askId, options: kept.options, place: kept.reportAsk?.id }).toEqual({ state: 'answered', askId: undefined, options: undefined, place: ASK })
  })
})
afterAll(async () => { setAskThreads(wasOn); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })
