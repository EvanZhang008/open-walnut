/**
 * Compact on the card of a task below, on a real server (experiment threads_compact with
 * threads_pop_up and threads_one_id; src/web/routes/org-threads-compact-v1.ts, core/org/thread-popup.ts).
 * The card sits on a lead's list and names the lead to the server, as his reply on it does; the
 * server combines the thread on the one record where it lives.
 *
 *   - a thread the lead handed to a plain task (one that keeps no Threads of its own): named by its
 *     holder, the routes refuse it (the holder is no Threads keeper); named by the lead whose list
 *     shows it, it is combined and undone on the holder's record, nothing marked read;
 *   - a thread of a task below that keeps Threads: the same through the lead;
 *   - one rule on both sides: the card of a task below judges its replies with no shared answers
 *     (PoppedThreadCard.tsx NO_SHARED: it holds none of its task's other threads), and for every such
 *     row on the lead's list that is what the server's rule says on the task's own record with the
 *     task's shared answers: the same refusal and the same replies; one thread's second reply is one
 *     reply shared with another of its task's threads (the boxes draw a shared reply as a box, so
 *     shared answers take nothing out), and the server combines exactly the replies the card offered.
 * Invented orchard data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-compact-below'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import * as store from '../../src/core/org/threads-store.js'
import { sharedAnswers } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { COMPACT_ASKED_MIN, compactParts, compactRefusal, storedOfRow, type CompactThread } from '../../src/core/org/thread-compact.js'
import { compactOn, resetCompactRunForTests } from '../../src/core/org/thread-compact-run.js'
import { setCompactAutoWaitsForTests, resetCompactAutoForTests } from '../../src/core/org/thread-compact-auto.js'

delete process.env.WALNUT_THREADS_SQLITE

let base = ''
let leadId = ''
let holderId = ''
let keeperId = ''
const T0 = Date.now() - 6 * 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const tid = (n: string) => `th-0000000d${n}`
const HANDED = tid('0b01'), KEPT = tid('0b02'), SHARES = tid('0b03'), TWIN = tid('0b04')
const mid = (t: string, n: number) => `tm-${t.slice(-4)}00000${n}`
/**
 * His follow-up `n` typed on the lead's list (asked at minute `min`), answered at minute `ans` by a
 * reply of its own (`part`), or by a whole reply (`whole`). Every question of a thread is asked before
 * any is answered: a follow-up typed under a reply reads that reply.
 */
const q = (t: string, n: number, min: number, ans: number, asked: string, said: string, whole = false) => ({
  id: mid(t, n), at: at(min), text: asked, via: 'follow-up', readsNothing: true,
  answer: { text: said, at: at(ans), ...(whole ? {} : { part: true }) },
})
/** His question on its way to the task: the lead's list holds the card (thread-popup.ts). */
const onItsWay = (t: string, n: number) => ({ id: mid(t, n), at: at(300), text: 'Is the gate latch fixed too?', via: 'chat', readsNothing: true, delivery: { state: 'pending' } })
const thread = (id: string, title: string, messages: unknown[], extra: Record<string, unknown> = {}): OrgThread => ({
  id, title, titled: true, state: 'answered', createdAt: at(0), updatedAt: at(200), messages, ...extra,
}) as unknown as OrgThread
/** One reply of the task that answers his messages on two of its threads: the same words at the same time. */
const SHARED_REPLY = 'Both rows of the orchard are netted now.'

async function config(flags: Record<string, boolean>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: flags }) })
  expect(put.status).toBe(200)
}
const post = (route: 'run' | 'undo', body: object) =>
  fetch(`${base}/api/v1/org/threads-compact/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
type Row = OrgThread & { owner?: { task_id: string } }
const listed = async (): Promise<Row[]> => ((await (await fetch(`${base}/api/v1/tasks/${leadId}/threads`)).json()) as { threads: Row[] }).threads
const storedOn = async (node: string, id: string): Promise<OrgThread> => (await store.readThreads(node)).threads.find((t) => t.id === id)!
const readIds = (t: OrgThread) => t.messages.filter((m) => m.readAt).map((m) => m.id)
const view = (t: unknown) => t as CompactThread

beforeAll(async () => {
  leadId = (await ensureProjectLead('Orchard')).id
  holderId = (await addTask({ title: 'Mend the orchard gate', project: 'Orchard', parent_task_id: leadId })).task.id
  keeperId = (await addTask({ title: 'Net the orchard rows', project: 'Orchard', parent_task_id: leadId })).task.id
  await updateTaskRaw(holderId, { phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  await updateTaskRaw(keeperId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  // The lead's pointer to the thread it handed on, and the holder's one record of it (threads_one_id).
  const moved = { task: leadId, title: 'Orchard lead', at: at(5), by: 'task:lead', kind: 'hand' }
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: [
    thread(HANDED, 'Orchard gate', [], { closed: { at: at(5), by: 'task:lead', why: 'moved' }, movedTo: { task: holderId, title: 'Mend the orchard gate', at: at(5), by: 'task:lead', kind: 'hand' } }),
  ] }))
  await fs.writeFile(path.join(dir, `${holderId}.json`), JSON.stringify({ version: 1, taskId: holderId, threads: [
    thread(HANDED, 'Orchard gate', [
      q(HANDED, 1, 10, 20, 'Is the gate hinge oiled?', 'The top hinge is oiled.'),
      q(HANDED, 2, 11, 25, 'And the bottom one?', 'The bottom hinge is oiled too, and the post is straight.'),
      onItsWay(HANDED, 3),
    ], { movedFrom: moved }),
  ] }))
  await fs.writeFile(path.join(dir, `${keeperId}.json`), JSON.stringify({ version: 1, taskId: keeperId, threads: [
    thread(KEPT, 'Orchard nets', [
      q(KEPT, 1, 10, 20, 'Are the nets up?', 'The east row is netted.'),
      q(KEPT, 2, 11, 25, 'And the west row?', 'The west row is netted too.'),
      onItsWay(KEPT, 3),
    ]),
    // Its second reply is one whole reply shared with TWIN: the task's own card counts one unread reply here.
    thread(SHARES, 'Orchard birds', [
      q(SHARES, 1, 10, 20, 'Are the birds at the cherries?', 'Two blackbirds this morning.'),
      q(SHARES, 2, 11, 30, 'Can we keep them off?', SHARED_REPLY, true),
      onItsWay(SHARES, 3),
    ]),
    thread(TWIN, 'Orchard net rows', [{ ...q(TWIN, 1, 12, 30, 'Are both rows netted?', SHARED_REPLY, true), answer: { text: SHARED_REPLY, at: at(30) } }]),
  ] }))
  setCompactAutoWaitsForTests({ soon: 3_600_000, floor: 3_600_000 })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await config({ threads_reply_is_card: true, threads_reply_tag: true, threads_one_matter: true, threads_card_boxes: true, threads_compact: true, threads_pop_up: true, threads_one_id: true })
  await vi.waitFor(async () => { expect(replyIsCardNow()).toBe(true); expect(await compactOn()).toBe(true) }, { timeout: 5000 })
  await vi.waitFor(async () => { expect((await listed()).map((t) => t.id)).toEqual(expect.arrayContaining([HANDED, KEPT, SHARES])) }, { timeout: 15_000 })
}, 60_000)

afterAll(async () => {
  setCompactAutoWaitsForTests(null)
  resetCompactAutoForTests()
  resetCompactRunForTests()
  await stopServer()
})

describe('a thread of a task below, combined through the lead whose list shows it', () => {
  it('a handed thread: its holder keeps no Threads and is refused; through the lead it is combined and undone on the holder, nothing read', async () => {
    const row = (await listed()).find((t) => t.id === HANDED)!
    expect(row.owner?.task_id).toBe(holderId)
    // Named by its holder (what the card sent before), the holder is no Threads keeper: refused.
    expect((await post('run', { node: holderId, thread: HANDED })).status).toBe(409)
    const ran = await post('run', { node: leadId, thread: HANDED })
    expect(ran.status).toBe(200)
    expect(await ran.json()).toMatchObject({ compacted: [expect.objectContaining({ thread: HANDED, parts: 2 })] })
    const combined = await storedOn(holderId, HANDED)
    expect(combined.compact?.parts.map((p) => p.id)).toEqual([mid(HANDED, 1), mid(HANDED, 2)])
    expect(readIds(combined)).toEqual([])
    // The lead's list draws it from the holder's record.
    await vi.waitFor(async () => { expect((await listed()).find((t) => t.id === HANDED)?.compact?.parts.length).toBe(2) }, { timeout: 10_000 })
    const undone = await post('undo', { node: leadId, thread: HANDED, at: combined.compact!.at })
    expect(undone.status).toBe(200)
    expect(await undone.json()).toEqual({ undone: true })
    const back = await storedOn(holderId, HANDED)
    expect(back.compact?.undone).toBe(true)
    expect(readIds(back)).toEqual([])
    // The lead's own pointer is untouched.
    expect((await storedOn(leadId, HANDED)).compact).toBeUndefined()
  })

  it('a thread of a task below that keeps Threads: combined on its task through the lead', async () => {
    const ran = await post('run', { node: leadId, thread: KEPT })
    expect(ran.status).toBe(200)
    expect((await storedOn(keeperId, KEPT)).compact?.parts.map((p) => p.id)).toEqual([mid(KEPT, 1), mid(KEPT, 2)])
    expect((await post('undo', { node: leadId, thread: KEPT })).status).toBe(200)
  })
})

describe('one rule on both sides: the card below and the server', () => {
  it('every row below on the lead\'s list: the card\'s rule on the row says what the server\'s rule says on the task\'s record', async () => {
    const now = Date.now()
    const rows = (await listed()).filter((t) => t.owner)
    expect(rows.map((t) => t.id).sort()).toEqual([HANDED, KEPT, SHARES].sort())
    for (const row of rows) {
      const file = await store.readThreads(row.owner!.task_id)
      const mine = file.threads.find((t) => t.id === row.id)
      const shared = sharedAnswers(file.threads)
      const server = { refusal: compactRefusal(view(mine), shared, now, COMPACT_ASKED_MIN), parts: compactParts(view(mine), shared, now).map((p) => p.id) }
      // As the card judges it (useThreadCompact.ts, thread-compact.ts storedOfRow): the row alone, as its task keeps it, no shared answers.
      const page = { refusal: compactRefusal(storedOfRow(view(row)), new Set(), now, COMPACT_ASKED_MIN), parts: compactParts(storedOfRow(view(row)), new Set(), now).map((p) => p.id) }
      expect(page, `${row.title}: the card offers what the server would do`).toEqual(server)
    }
    // The fixture holds a shared reply: its task's rule sees it, and it changes nothing.
    expect([...sharedAnswers((await store.readThreads(keeperId)).threads)].sort()).toEqual([mid(SHARES, 2), mid(TWIN, 1)].sort())
    // The thread with a shared reply: the card offers its two replies, and the server combines those two.
    const shares = rows.find((t) => t.id === SHARES)!
    expect(compactRefusal(storedOfRow(view(shares)), new Set(), now, COMPACT_ASKED_MIN)).toBeNull()
    const ran = (await (await post('run', { node: leadId, thread: SHARES })).json()) as { compacted: Array<{ thread: string; parts: number }> }
    expect(ran.compacted).toEqual([expect.objectContaining({ thread: SHARES, parts: 2 })])
    expect((await storedOn(keeperId, SHARES)).compact?.parts.map((p) => p.id)).toEqual([mid(SHARES, 1), mid(SHARES, 2)])
  })
})
