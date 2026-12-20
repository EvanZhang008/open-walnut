/**
 * The sweep beside the layers it writes through, on a real server (experiment threads_sweep,
 * src/web/routes/org-threads-sweep-v1.ts; the first review of its server half):
 *
 *   1. the moment follows the switch, Threads as a whole since threads_sweep graduated on 2026-12-20
 *      (src/core/org/thread-sweep-moment.ts): the write that turns it on records it, before any page asks; the write that turns it off takes it off; on again, a new
 *      moment; a moment the operator sets in the write that turns it on is kept; a switch on with no
 *      moment (turned on by hand in the file) gets one from `start`;
 *   2. with threads_requests on, `ack-older` gives the replies it read his Acknowledge's mark, so a
 *      request reads done as its read marks say, and `undo` takes exactly that back: on a node no
 *      write had numbered yet, too (its first write numbers it, the batch reads in the next);
 *   3. with threads_close_settled on, the node's next settle pass closes a card whose every answer
 *      the batch read and that asks nothing; `undo` opens that card again and brings it back unread
 *      with the ones still open (`reopened`), and the next settle pass leaves it open;
 *   4. a card he closed himself after the batch, and one its node closed, stay closed and read:
 *      `undo` counts them in `gone` and opens neither.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-sweep-layers'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { getConfig } from '../../src/core/config-manager.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { requestsOf, type ThreadReply } from '../../src/core/org/thread-requests.js'
import { settleNow } from '../../src/core/org/thread-settle.js'
import { settleAllNodes, settleNode } from '../../src/core/org/thread-settle-run.js'
import { SWEEP_ID } from '../../src/core/org/thread-sweep.js'
import { forgetSweepBatches } from '../../src/core/org/thread-sweep-batch.js'

let base = ''
let allotment = ''
let orchard = ''
let vineyard = ''
const T0 = Date.now() - 120 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** The moment the switch came on, between the old words (minutes 2 to 10) and the new ones (minute 40 on). */
const SINCE = at(30)

const OLD_ONE = 'th-0000000c7e01'
const RECENT = 'th-0000000c7e02'
const SETTLES = 'th-0000000c7e11'
const KEEPS = 'th-0000000c7e12'
const HIS_CLOSE = 'th-0000000c7e21'
const NODE_CLOSE = 'th-0000000c7e22'

type Msg = OrgThread['messages'][number]
const ask = (id: string, min: number, text: string, answer: { text: string; min: number }): Msg =>
  ({ id, at: at(min), text, via: 'chat', readsNothing: true, answer: { text: answer.text, at: at(answer.min), part: true } }) as Msg
const thread = (id: string, title: string, messages: Msg[], more: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(12), by: 'task:lead', messages, ...more }) as OrgThread

const allotmentThreads = (): OrgThread[] => [
  thread(OLD_ONE, 'The compost heap', [ask('tm-0000c7e011', 2, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', min: 4 })]),
  thread(RECENT, 'The cold frame', [ask('tm-0000c7e021', 40, 'Is the cold frame glazed?', { text: 'Glazed and closed for the frost.', min: 42 })]),
]
const orchardThreads = (): OrgThread[] => [
  // His own question, answered, nothing asked of him and no summary: once its answer is read it has nothing left for him.
  thread(SETTLES, 'The apple store', [ask('tm-0000c7e111', 2, 'Are the apples wrapped?', { text: 'Wrapped and on the racks.', min: 4 })]),
  // The same with the node's update on it, which only his own reaction on the card reads for the settled rule.
  thread(KEEPS, 'The pear trees', [ask('tm-0000c7e121', 2, 'Are the pear trees pruned?', { text: 'Pruned last week.', min: 4 })],
    { reply: 'The pear trees are pruned and the cuttings are on the heap.', replyAt: at(10) }),
]

const vineyardThreads = (): OrgThread[] => [
  thread(HIS_CLOSE, 'The vine ties', [ask('tm-0000c7e211', 2, 'Are the vines tied in?', { text: 'Tied in along both wires.', min: 4 })]),
  thread(NODE_CLOSE, 'The bird netting', [ask('tm-0000c7e221', 2, 'Is the netting up?', { text: 'Up over the two end rows.', min: 4 })]),
]

const call = (method: string, url: string, data?: unknown) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json' }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
})
const json = async <T,>(res: Response): Promise<T> => (await res.json()) as T
const start = async () => json<{ since: string | null }>(await call('POST', '/api/v1/org/threads-sweep/start'))
const older = async (node: string) => json<{ since: string | null; node: number; all: number }>(await call('GET', `/api/v1/org/threads-sweep/older?node=${node}`))
const ackOlder = async (node: string) => {
  const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node })
  expect(res.status).toBe(200)
  return json<{ batch: string; cards: number; answers: number; by: string }>(res)
}
const undo = async (batch: string) => {
  const res = await call('POST', '/api/v1/org/threads-sweep/undo', { batch })
  expect(res.status).toBe(200)
  return json<{ cards: number; answers: number; gone: number; reopened: number; by: string }>(res)
}

async function put(body: Record<string, unknown>): Promise<void> {
  const res = await call('PUT', '/api/config', body)
  expect(res.status, JSON.stringify(body)).toBe(200)
}
const experiments = (flags: Record<string, boolean>) => put({ experimental: flags })
const momentNow = async (): Promise<string | undefined> => (await getConfig()).experimental_on?.[SWEEP_ID]

const one = async (node: string, id: string): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const readAts = (t: OrgThread): Array<string | undefined> => t.messages.map((m) => m.readAt)
const repliesOf = (t: OrgThread): ThreadReply[] => t.messages.flatMap((m) => (m as { replies?: ThreadReply[] }).replies ?? [])
const statusOf = (t: OrgThread): string[] => requestsOf(t).map((r) => r.status)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

beforeAll(async () => {
  allotment = (await ensureProjectLead('Allotment')).id
  orchard = (await ensureProjectLead('Orchard')).id
  vineyard = (await ensureProjectLead('Vineyard')).id
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${allotment}.json`), JSON.stringify({ version: 1, taskId: allotment, threads: allotmentThreads() }))
  await fs.writeFile(path.join(dir, `${orchard}.json`), JSON.stringify({ version: 1, taskId: orchard, threads: orchardThreads() }))
  await fs.writeFile(path.join(dir, `${vineyard}.json`), JSON.stringify({ version: 1, taskId: vineyard, threads: vineyardThreads() }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // As he runs it: the requests layer and the settled close on (the sweep is on with Threads).
  await experiments({ threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_requests: true, threads_close_settled: true, threads_settle_seen_own: true })
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(threadsRequestsNow()).toBe(true); expect(settleNow()).toBe(true) }, { timeout: 10_000 })
  // The sweep the settled switch starts when it comes on is over before any test reads a card.
  await settleAllNodes('switch')
}, 60_000)

afterAll(async () => {
  forgetSweepBatches()
  await experiments({ threads_reply_is_card: false, threads_reply_tag: false, threads_one_matter: false, threads_card_boxes: false, threads_requests: false, threads_close_settled: false, threads_settle_seen_own: false }).catch(() => {})
  await stopServer()
})

describe('the moment follows the switch', () => {
  it('is recorded by the write that turns the switch on, taken off by the one that turns it off, and new when it comes on again', async () => {
    // The run's Threads are on with no write of them: his own choice off first; removing it turns them
    // on again as the run has them (so every other part reads as before).
    await experiments({ threads: false })
    expect(await momentNow()).toBeUndefined()
    const before = Date.now()
    await put({ experimental: { threads: null } })
    // Recorded with the switch: no page has called start yet.
    const first = await momentNow()
    expect(first).toBeTruthy()
    expect(Date.parse(first!)).toBeGreaterThanOrEqual(before - 1000)
    expect((await start()).since).toBe(first)
    // A write of another switch leaves it.
    await experiments({ threads_reply_tag: true })
    expect(await momentNow()).toBe(first)

    await experiments({ threads: false })
    expect(await momentNow()).toBeUndefined()
    expect(await start()).toEqual({ since: null })
    // A node's Threads view is no view with Threads off.
    expect((await call('GET', `/api/v1/org/threads-sweep/older?node=${allotment}`)).status).toBe(409)

    await sleep(25)
    await put({ experimental: { threads: null } })
    const second = await momentNow()
    expect(second).toBeTruthy()
    expect(Date.parse(second!)).toBeGreaterThan(Date.parse(first!))
    expect((await start()).since).toBe(second)
  })

  it('keeps a moment the write that turns it on set itself, and start records one for a switch on with none', async () => {
    await experiments({ threads: false })
    expect(await momentNow()).toBeUndefined()
    await put({ experimental: { threads: null }, experimental_on: { [SWEEP_ID]: SINCE } })
    expect(await momentNow()).toBe(SINCE)
    expect((await start()).since).toBe(SINCE)
    // The switch on with no moment, as a hand edit of the file leaves it: start is the fallback.
    await put({ experimental_on: { [SWEEP_ID]: null } })
    expect(await momentNow()).toBeUndefined()
    const before = Date.now()
    const made = (await start()).since
    expect(made).toBeTruthy()
    expect(Date.parse(made!)).toBeGreaterThanOrEqual(before - 1000)
    expect(await momentNow()).toBe(made)
    // Back to the moment between the old words and the new ones, for the cases below.
    await put({ experimental_on: { [SWEEP_ID]: SINCE } })
    expect((await start()).since).toBe(SINCE)
  })
})

describe('with threads_requests on', () => {
  it('ack-older marks the replies it read, so the request reads done; undo takes exactly that back', async () => {
    expect(threadsRequestsNow()).toBe(true)
    expect(await older(allotment)).toMatchObject({ since: SINCE, node: 1 })
    expect(statusOf(await one(allotment, OLD_ONE))).not.toContain('done')

    const out = await ackOlder(allotment)
    expect(out).toMatchObject({ cards: 1, answers: 1, by: 'human' })
    const read = await one(allotment, OLD_ONE)
    expect(readAts(read).every(Boolean)).toBe(true)
    // The requests layer says what the read marks say: the reply is acknowledged, the request done.
    expect(repliesOf(read).map((r) => r.acted?.how), JSON.stringify(repliesOf(read))).toEqual(['ack'])
    expect(statusOf(read)).toEqual(['done'])
    expect({ state: read.state, closed: read.closed }).toEqual({ state: 'answered', closed: undefined })
    // The card with words from the moment on: numbered by the write, nothing on it read or acted on.
    const recent = await one(allotment, RECENT)
    expect(readAts(recent)).toEqual([undefined])
    expect(repliesOf(recent).every((r) => !r.acted)).toBe(true)
    expect(await older(allotment)).toMatchObject({ node: 0 })

    expect(await undo(out.batch)).toMatchObject({ cards: 1, answers: 1, gone: 0, reopened: 0 })
    const back = await one(allotment, OLD_ONE)
    expect(readAts(back)).toEqual([undefined])
    expect(repliesOf(back).map((r) => r.acted), JSON.stringify(repliesOf(back))).toEqual([undefined])
    expect(statusOf(back)).toEqual(['fyi'])
    expect(await older(allotment)).toMatchObject({ node: 1 })
  })
})

describe('with threads_close_settled on', () => {
  it('the next settle pass closes a card the batch read whole; undo opens it again and brings both cards back unread', async () => {
    expect(settleNow()).toBe(true)
    // Unread, nothing settles: he has not seen the answers.
    expect(await settleNode(orchard, 'turn')).toEqual([])
    expect(await older(orchard)).toMatchObject({ since: SINCE, node: 2 })

    const out = await ackOlder(orchard)
    expect(out).toMatchObject({ cards: 2, answers: 3 })
    // The batch itself closes nothing.
    expect((await one(orchard, SETTLES)).closed).toBeUndefined()
    expect((await one(orchard, KEEPS)).closed).toBeUndefined()

    // The node's next turn end: every answer on the apple store card is read now and it asks nothing.
    // The pear trees card keeps its update, which only his own reaction on the card reads for that rule.
    const was = await one(orchard, SETTLES)
    const closed = await settleNode(orchard, 'turn')
    expect(closed).toEqual([SETTLES])
    expect((await one(orchard, SETTLES)).closed).toMatchObject({ by: 'agent', settled: 'chat' })
    expect(await older(orchard)).toMatchObject({ node: 0 })

    const back = await undo(out.batch)
    expect(back).toMatchObject({ cards: 2, answers: 3, gone: 0, reopened: 1 })
    // The card Walnut closed is open again and unread, as it stood before the batch: no close, no
    // seen mark of that close, its request no longer done, its time and last writer as they were.
    const settled = await one(orchard, SETTLES)
    expect(settled.closed).toBeUndefined()
    expect(settled.state).toBe('answered')
    expect(readAts(settled)).toEqual([undefined])
    expect(settled.known).toBeUndefined()
    expect(repliesOf(settled).map((r) => r.acted), JSON.stringify(repliesOf(settled))).toEqual([undefined])
    expect({ updatedAt: settled.updatedAt, by: settled.by }).toEqual({ updatedAt: was.updatedAt, by: was.by })
    const kept = await one(orchard, KEEPS)
    expect(kept.closed).toBeUndefined()
    expect(readAts(kept)).toEqual([undefined])
    expect(kept.entriesRead).toBeUndefined()
    // Both are older unread cards again, and nothing settles: he has not seen the answers.
    expect(await older(orchard)).toMatchObject({ node: 2 })
    expect(await settleNode(orchard, 'turn')).toEqual([])
    expect((await one(orchard, SETTLES)).closed).toBeUndefined()
    // The batch is taken back once.
    expect((await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch })).status).toBe(410)
  })

  it('a card he closed himself after the batch, and one its node closed, stay closed: undo counts them gone and opens neither', async () => {
    expect(await older(vineyard)).toMatchObject({ since: SINCE, node: 2 })
    const out = await ackOlder(vineyard)
    expect(out).toMatchObject({ cards: 2, answers: 2 })
    // His own close of one, by his press on its card; the node's close of the other.
    const his = await call('PATCH', `/api/v1/tasks/${vineyard}/threads/${HIS_CLOSE}`, { close: 'acked' })
    expect(his.status, await his.clone().text()).toBe(200)
    await store.patchThread(vineyard, NODE_CLOSE, { close: 'dropped' }, `task:${vineyard}`)
    expect((await one(vineyard, HIS_CLOSE)).closed).toMatchObject({ by: 'human' })
    expect((await one(vineyard, NODE_CLOSE)).closed).toMatchObject({ how: 'dropped', by: `task:${vineyard}` })

    expect(await undo(out.batch)).toMatchObject({ cards: 0, answers: 0, gone: 2, reopened: 0 })
    for (const id of [HIS_CLOSE, NODE_CLOSE]) {
      const t = await one(vineyard, id)
      expect(t.closed, id).toBeTruthy()
      expect(readAts(t).every(Boolean), id).toBe(true)
    }
  })
})
