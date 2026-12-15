/**
 * Guard, the class "the sweep's server reads a card the list does not show, or misses one it shows"
 * (experiment threads_sweep; the first review of its server half). The page counts the older cards
 * over what `GET /api/v1/tasks/:id/threads` answers as shown; `ack-older` reads the cards the server
 * finds itself (src/web/routes/org-threads-sweep-v1.ts nodeOlder). The two must be one set, or the
 * "older cards" line never clears, or words are read on a card he was never shown.
 *
 * On a real server, with threads_pop_up and threads_one_id both on, a made-up node:
 *
 *   Allotment lead ─ "Mend the greenhouse door" (a task below, Threads on)
 *     own cards: one with older unread words, one with words from the moment on;
 *     a thread it handed to the task: a closed pointer here, the task's one record listed in its place;
 *     the task's own thread waiting on his decision, listed above, an older answer beside the decision.
 *
 *   1. every card nodeOlder names is one the list answers as shown, and they are exactly the shown
 *      cards the page's own rule counts as older (thread-sweep.ts olderAcks over the list's answer):
 *      the handed card in the task's file, never the pointer;
 *   2. ack-older reads each of them where it lives, the count clears, and undo brings them back.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-sweep-list-guard'))

import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { oneIdNow } from '../../src/core/org/thread-one-id.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { nodeShared } from '../../src/core/org/thread-view.js'
import { SWEEP_ID, olderAcks, type SweepThread } from '../../src/core/org/thread-sweep.js'
import { forgetSweepBatches } from '../../src/core/org/thread-sweep-batch.js'
import { nodeOlder } from '../../src/web/routes/org-threads-sweep-v1.js'

let base = ''
let lead = ''
let below = ''
const T0 = Date.now() - 120 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** The moment the switch came on, between the old words (minutes 2 to 10) and the new ones (minute 40 on). */
const SINCE = at(30)
const NONE: ReadonlySet<string> = new Set()

const OWN_OLD = 'th-0000000d9e01'
const OWN_RECENT = 'th-0000000d9e02'
const HANDED = 'th-0000000d9e03'
const BELOW_ASK = 'th-0000000d9e11'

type Msg = OrgThread['messages'][number]
const ask = (id: string, min: number, text: string, answer?: { text: string; min: number }): Msg =>
  ({ id, at: at(min), text, via: 'chat', readsNothing: true, ...(answer ? { answer: { text: answer.text, at: at(answer.min), part: true } } : {}) }) as Msg
const thread = (id: string, title: string, state: string, messages: Msg[], more: Partial<OrgThread> = {}): OrgThread =>
  ({ id, title, titled: true, state, createdAt: at(0), updatedAt: at(12), by: 'task:lead', messages, ...more }) as OrgThread

const call = (method: string, url: string, data?: unknown) => fetch(`${base}${url}`, {
  method, headers: { 'content-type': 'application/json' }, ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
})
const json = async <T,>(res: Response): Promise<T> => (await res.json()) as T
type Listed = OrgThread & { owner?: { task_id: string }; carries?: string; shown?: boolean }
async function listOf(node: string): Promise<Listed[]> {
  const res = await call('GET', `/api/v1/tasks/${node}/threads`)
  expect(res.status).toBe(200)
  return (await json<{ threads: Listed[] }>(res)).threads
}
const older = async (node: string) => json<{ since: string | null; node: number; all: number }>(await call('GET', `/api/v1/org/threads-sweep/older?node=${node}`))
const one = async (node: string, id: string): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const readAts = (t: OrgThread): Array<string | undefined> => t.messages.map((m) => m.readAt)
const seed = (node: string, threads: OrgThread[]) => store.writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))

beforeAll(async () => {
  // No thread moves with its work by itself while the guard reads.
  process.env.WALNUT_THREAD_FOLLOW = '0'
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const leadTask = await ensureProjectLead('Allotment')
  lead = leadTask.id
  below = (await addTask({ title: 'Mend the greenhouse door', project: 'Allotment', parent_task_id: lead })).task.id
  await updateTaskRaw(below, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const put = await call('PUT', '/api/config', {
    experimental: { threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_pop_up: true, threads_one_id: true, threads_sweep: true },
    experimental_on: { [SWEEP_ID]: SINCE },
  })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(oneIdNow()).toBe(true); expect(threadsPopUpNow()).toBe(true) }, { timeout: 30_000, interval: 100 })

  await seed(lead, [
    thread(OWN_OLD, 'The compost heap', 'answered', [ask('tm-0000d9e011', 2, 'Is the compost ready to spread?', { text: 'Not yet: two more weeks.', min: 4 })]),
    thread(OWN_RECENT, 'The cold frame', 'answered', [ask('tm-0000d9e021', 40, 'Is the cold frame glazed?', { text: 'Glazed and closed for the frost.', min: 42 })]),
    thread(HANDED, 'The greenhouse door', 'working', [ask('tm-0000d9e031', 2, 'Does the greenhouse door still stick?')]),
  ])
  // The lead hands the door thread to the task: one record there, a closed pointer here.
  await store.moveThread({ from: { task: lead, title: leadTask.title }, to: { task: below, title: 'Mend the greenhouse door' }, threadId: HANDED, by: 'agent', why: 'the door is its work', kind: 'hand' })
  // The task answered it long ago (before the moment), and asks him a decision on a thread of its own.
  await store.writeThreadsFor(below, (cur) => ({
    file: {
      ...cur,
      threads: [
        ...cur.threads.map((t) => (t.id === HANDED
          ? { ...t, state: 'answered' as const, messages: t.messages.map((m) => ({ ...m, answer: { text: 'It sticks when the frame swells; planed and rehung.', at: at(4), part: true } })) } as OrgThread
          : t)),
        thread(BELOW_ASK, 'The door paint', 'needs', [ask('tm-0000d9e111', 2, 'How much paint is left?', { text: 'Half a tin of green.', min: 4 })],
          { reply: 'Green or white paint for the greenhouse door?', replyAt: at(8), needsAt: at(8) }),
      ],
    },
    out: null,
  }))
}, 120_000)

afterAll(async () => {
  forgetSweepBatches()
  await stopServer()
  delete process.env.WALNUT_THREAD_FOLLOW
}, 60_000)

describe('the cards the sweep reads are the cards the list shows', () => {
  it('the made-up node is what the guard needs: a pointer aside, the handed card in its place, a card of the task below', async () => {
    const pointer = await one(lead, HANDED)
    expect(pointer.closed, JSON.stringify(pointer)).toBeTruthy()
    expect(pointer.movedTo).toMatchObject({ task: below, kind: 'hand' })
    expect((await one(below, HANDED)).movedFrom).toMatchObject({ task: lead, kind: 'hand' })
    const rows = await listOf(lead)
    const handed = rows.filter((t) => t.id === HANDED)
    expect(handed.map((t) => ({ owner: t.owner?.task_id, shown: t.shown, closed: !!t.closed })), JSON.stringify(handed)).toEqual([{ owner: below, shown: true, closed: false }])
    expect(rows.find((t) => t.id === BELOW_ASK)).toMatchObject({ owner: { task_id: below }, shown: true, state: 'needs' })
    expect(rows.find((t) => t.id === OWN_OLD)).toMatchObject({ shown: true })
  })

  it('every card nodeOlder names is shown by the list, and they are exactly the shown cards the page counts as older', async () => {
    const now = Date.now()
    const rows = await listOf(lead)
    const shown = rows.filter((t) => t.shown)
    const shownIds = shown.map((t) => t.id)
    const targets = await nodeOlder(lead, SINCE, now)
    const ids = targets.map((t) => t.thread)
    // The subset the review asked for: nothing is read that the list does not show.
    for (const id of ids) expect(shownIds, `${id} is read by the sweep and not shown by the list`).toContain(id)
    // And the other way: what the page counts as older over the list's own answer is what the server reads.
    const shared = nodeShared(rows.filter((t) => !t.owner))
    const counted = shown.filter((t) => olderAcks(t as unknown as SweepThread, SINCE, now, t.owner ? NONE : shared).length > 0).map((t) => t.id)
    expect([...ids].sort()).toEqual([...counted].sort())
    expect([...ids].sort()).toEqual([OWN_OLD, HANDED, BELOW_ASK].sort())
    // Each is read where it lives: the handed card in the task's file, never the pointer on the node.
    expect(targets.find((t) => t.thread === HANDED)).toEqual({ task: below, thread: HANDED, own: false })
    expect(targets.find((t) => t.thread === BELOW_ASK)).toEqual({ task: below, thread: BELOW_ASK, own: false })
    expect(targets.find((t) => t.thread === OWN_OLD)).toEqual({ task: lead, thread: OWN_OLD, own: true })
    expect(await older(lead)).toMatchObject({ since: SINCE, node: 3 })
  })

  it('ack-older reads each of them where it lives, the count clears, and undo brings them back', async () => {
    const res = await call('POST', '/api/v1/org/threads-sweep/ack-older', { scope: 'node', node: lead })
    expect(res.status).toBe(200)
    const out = await json<{ batch: string; cards: number; answers: number }>(res)
    expect(out).toMatchObject({ cards: 3, answers: 3 })
    expect(readAts(await one(lead, OWN_OLD)).every(Boolean)).toBe(true)
    expect(readAts(await one(below, HANDED)).every(Boolean)).toBe(true)
    expect(readAts(await one(below, BELOW_ASK)).every(Boolean)).toBe(true)
    // Nothing closed or moved: the handed card and the decision stay as they were, the pointer too.
    expect((await one(below, HANDED))).toMatchObject({ state: 'answered' })
    expect((await one(below, HANDED)).closed).toBeUndefined()
    expect((await one(below, BELOW_ASK))).toMatchObject({ state: 'needs' })
    expect((await one(lead, HANDED)).movedTo).toMatchObject({ task: below })
    expect(readAts(await one(lead, OWN_RECENT))).toEqual([undefined])
    // The line clears: no older card is left on this view.
    expect(await older(lead)).toMatchObject({ node: 0 })

    const back = await json<{ cards: number; answers: number; gone: number }>(await call('POST', '/api/v1/org/threads-sweep/undo', { batch: out.batch }))
    expect(back).toMatchObject({ cards: 3, answers: 3, gone: 0 })
    expect(readAts(await one(below, HANDED))).toEqual([undefined])
    expect(await older(lead)).toMatchObject({ node: 3 })
  })
})
