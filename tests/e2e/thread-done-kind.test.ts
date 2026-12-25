/**
 * Two kinds of finished thread, on a real server (experiment threads_close_settled;
 * src/core/org/thread-done-kind.ts): a status line's `done` on his request makes it the finished
 * kind (judged on what his card shows: a status answer moves the state alone, its words written
 * nowhere), out of the route's count and its `counted` flag, in a group of its own; `answered` stays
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

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { settleNow } from '../../src/core/org/thread-settle.js'
import { groupThreads } from '../../src/core/org/thread-groups.js'
import { runThreadRecheck } from '../../src/core/org/thread-recheck.js'
import { cardOf, cliTakes, filedUnder, flow, listed, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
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

/** The status answer's line for the listed thread whose title `question` starts with. */
const lineFor = (prompt: string, question: string, line: string, summary: string): string => {
  const i = listed(prompt).findIndex((t) => question.startsWith(t.slice(0, 20)))
  // A bare done asks him to read, as answered does; the finished kind says that nothing in it is for him.
  return i < 0 ? '' : `\nFOR_USER_THREAD: t${i + 1} | ${line === 'done' ? 'done, nothing for him' : line} | ${summary}`
}

/** He asks; the turn ends with `reply`; the status answer gives his thread `line` (done or answered), and `also` for other threads. */
async function asked(question: string, reply: string, line: 'done' | 'answered', summary: string, also: Array<[string, string, string]> = []): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  flow.statusAnswer = (prompt) => `${WORKING}${lineFor(prompt, question, line, summary)}${also.map(([q, l, w]) => lineFor(prompt, q, l, w)).join('')}`
  await questionAfter(await turnEnds(rows, reply))
  await vi.waitFor(async () => { expect((await thread(id)).state).toBe('answered') }, { timeout: 10_000 })
  return id
}

async function patchAsNode(id: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': flow.sid }, body: JSON.stringify(body) })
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

  it('the server takes a done by its node at its word, a link in it or not; an answered write ends an earlier done', async () => {
    await switches(true)
    // A link in it asks nothing of him (2026-12-23: he had to acknowledge what he picked himself).
    const proof = await asked('Replace the pond pump, please.', 'Replaced this morning; the receipt is at /tmp/garden/pump-receipt.pdf', 'done', 'Replaced.')
    expect((await thread(proof)).doneAt).toBeTruthy()
    const fence = await asked('Paint the fence, please.', 'Painted the fence green.', 'done', 'The fence is painted green.')
    expect((await thread(fence)).doneAt).toBeTruthy()
    // The node writes the fence answered (thread_update): the mark ends. A status answer's line names the
    // state its card already has, so it moves nothing now.
    const res = await patchAsNode(fence, { state: 'answered' })
    expect(res.status, await res.clone().text()).toBe(200)
    await vi.waitFor(async () => { expect((await thread(fence)).doneAt).toBeUndefined() }, { timeout: 10_000 })
    await runThreadRecheck(Date.now() + 25 * 3600_000)
    expect((await thread(fence)).closed).toBeUndefined()
  }, 120_000)

  it('a thread Walnut closed by itself opens again for his Follow up, a join, or a node\'s news; one he closed himself stays closed', async () => {
    await switches(true)
    const hedge = await asked('Book the hedge trimming.', 'Booked for Tuesday.', 'done', 'The hedge is booked for Tuesday.')
    const rake = await asked('Buy a new leaf rake.', 'Bought one.', 'done', 'A new leaf rake is in the shed.')
    const mulch = await asked('Order the bark mulch.', 'Ordered two bags.', 'done', 'Two bags of bark mulch are ordered.')
    await runThreadRecheck(Date.now() + 25 * 3600_000)
    // Closed by Walnut: by the day, or already as answered in the chat (he wrote again since).
    for (const id of [hedge, rake, mulch]) await vi.waitFor(async () => { expect(['day', 'chat']).toContain((await thread(id)).closed?.settled) }, { timeout: 10_000 })

    // The check above ran a day ahead: what it marked read is put back to now, else it reads as a read of news written after it.
    const now = new Date().toISOString()
    const past = (at: string | undefined) => (at && at > now ? now : at)
    await writeThreadsFor(flow.taskId, (cur) => ({
      file: { ...cur, threads: cur.threads.map((t) => ({ ...t, ...(t.known ? { known: { ...t.known, at: past(t.known.at)! } } : {}), messages: t.messages.map((m) => (m.readAt ? { ...m, readAt: past(m.readAt) } : m)) })) },
      out: undefined,
    }))

    // His Follow up on it (the send route, naming the thread): the same thread, open, the node's turn.
    await say('Can it be Monday instead?', hedge)
    const rows = await cliTakes()
    expect(filedUnder(rows[0])).toBe(hedge)
    expect((await thread(hedge)).closed).toBeUndefined()
    await turnEnds(rows, 'Moved to Monday.')

    // A node's news on it (thread_update through the route): open again.
    const news = await patchAsNode(rake, { reply: 'The rake came with a spare head.' })
    expect(news.status, await news.clone().text()).toBe(200)
    expect((await thread(rake)).closed).toBeUndefined()

    // A join of its subject: open again, holding both.
    const extra = await asked('Is the mulch dry enough to spread?', 'Not yet.', 'answered', 'Still damp.')
    const join = await patchAsNode(extra, { merge_into: mulch })
    expect(join.status, await join.clone().text()).toBe(200)
    const joined = await thread(mulch)
    expect(joined.closed).toBeUndefined()
    expect(joined.messages.map((m) => m.text)).toContain('Is the mulch dry enough to spread?')

    // One he closed himself: a node's news does not open it.
    const own = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${rake}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(own.status, await own.clone().text()).toBe(200)
    await patchAsNode(rake, { reply: 'The spare head fits the old rake too.' })
    expect((await thread(rake)).closed).toMatchObject({ by: 'human' })
  }, 150_000)
})
