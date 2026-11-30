/**
 * Two kinds of finished thread, on a real server (experiment threads_close_settled;
 * src/core/org/thread-done-kind.ts): a status line's `done` on his request makes it the finished
 * kind, out of the route's count and its `counted` flag, in a group of its own; `answered` stays
 * counted. The overdue reminder's pass closes the done one a day after its newest answer
 * ("settled": "day") and never the answered one. Switch off: a done line writes answered as today.
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the status
 * question and its lines, the recheck pass. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-done-kind'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { settleNow } from '../../src/core/org/thread-settle.js'
import { groupThreads } from '../../src/core/org/thread-groups.js'
import { runThreadRecheck } from '../../src/core/org/thread-recheck.js'
import { cliTakes, filedUnder, flow, listed, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '5e55104a-0000-4000-8000-0000000d0e01'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Tending the garden.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
}, 40_000)

afterAll(stopFlow)

async function switches(settle: boolean): Promise<void> {
  await setTag(false, { threads_kept_by_walnut: true, threads_close_settled: settle })
  await vi.waitFor(() => { expect(settleNow()).toBe(settle) }, { timeout: 5000 })
}

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

/** He asks; the turn ends with `reply`; the status answer gives his thread `line` (done or answered). */
async function asked(question: string, reply: string, line: 'done' | 'answered', summary: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0])
  flow.statusAnswer = (prompt) => {
    const i = listed(prompt).findIndex((t) => question.startsWith(t.slice(0, 20)))
    return `${WORKING}\nFOR_USER_THREAD: t${i + 1} | ${line} | ${summary}`
  }
  await questionAfter(await turnEnds(rows, reply))
  await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
  return id
}

async function routeRead(): Promise<{ threads: Array<OrgThread & { counted?: boolean }>; shown_count: number }> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  expect(res.status).toBe(200)
  return res.json() as never
}

describe('a done thread is its own kind', () => {
  it('switch off: a done line writes answered as today, counted', async () => {
    await switches(false)
    const id = await asked('Did the hose get fixed?', 'Yes, the leak is sealed.', 'done', 'The hose leak is sealed.')
    const t = await thread(id)
    expect(t.doneAt).toBeUndefined()
    expect((await routeRead()).threads.find((x) => x.id === id)?.counted).toBe(true)
  }, 60_000)

  it('switch on: done is out of the count and in its own group; answered stays counted; the day clock closes only the done one', async () => {
    await switches(true)
    const review = await asked('What did the soil test say?', 'pH 6.4.\n\nShould I order lime for March?', 'answered', 'The soil reads pH 6.4.')
    const trays = await asked('Order the seed trays, please.', 'Ordered twelve trays, they arrive Friday.', 'done', 'Twelve seed trays ordered, arriving Friday.')
    const t = await thread(trays)
    expect(t.doneAt).toBeTruthy()
    const read = await routeRead()
    expect(read.threads.find((x) => x.id === trays)?.counted).toBe(false)
    expect(read.threads.find((x) => x.id === review)?.counted).toBe(true)
    const groups = groupThreads((await readThreads(flow.taskId)).threads)
    expect(groups.finished.map((x) => x.id)).toEqual([trays])
    expect(groups.read.map((x) => x.id)).toContain(review)
    expect(groups.read.map((x) => x.id)).not.toContain(trays)

    // 23 hours on, the reminder's pass leaves it; 25 hours on, it closes, its answers known.
    await runThreadRecheck(Date.now() + 23 * 3600_000)
    expect((await thread(trays)).closed).toBeUndefined()
    await runThreadRecheck(Date.now() + 25 * 3600_000)
    await vi.waitFor(async () => { expect((await thread(trays)).closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'day' }) }, { timeout: 10_000 })
    const closed = await thread(trays)
    expect(closed.messages.every((m) => !m.answer || (m.readAt && m.readAt >= m.answer.at))).toBe(true)
    // An answered thread never closes by the clock.
    expect((await thread(review)).closed).toBeUndefined()
  }, 90_000)
})
