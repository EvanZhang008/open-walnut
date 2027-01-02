/**
 * Guard, on a real server: every thread route that takes a thread id from a lead writes the card the
 * id names. A lead's list draws a card X that lives on a task below; the lead also holds the record a
 * merge left of X (closed, merged into the lead's thread Y, whose `was` holds X and whose messages
 * are copies of X's). The route used to rewrite X to Y (threads-model.ts threadIdNow over the lead's
 * file) before it looked below, so his Acknowledge of X read Y's copies and could close Y, a card he
 * never pressed, and X was untouched (2026-12-19).
 *
 *   Orchard VP (Y open, was [X]; X's merge record) ─ "Order the seed trays" (X live)
 *
 * Every route with `:thread`, and every route taking a thread id in its body (Compact, the items door), is listed
 * here, and every other router file that takes a thread id is named with why it is not one (the guard
 * fails on a new one with no case): a write is made on the task below or refused naming it, the answer
 * names the thread written, and Y is never changed or closed. An id a merge put under Y with no live
 * thread below still reaches Y. A merge, split or move refused is refused before anything is written.
 *
 * The second member: the same id OPEN on the VP too (a copy a cut-off move left).
 * A request naming `owner` (the web's card of a task below) writes that record only; one naming none
 * (an older client, an agent's op) reads the id as before: the VP's own record, never refused.
 *
 * What's real: server, task store, threads store. Mocked: constants. Made-up data only.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-id-below-guard'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { mergeThread, openNodeThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { threadsPopUpNow } from '../../src/core/org/thread-popup.js'
import { followUpOwnerFor } from '../../src/core/org/thread-follow-up-intent.js'
import { prepareThreadCapture } from '../../src/core/org/thread-capture.js'
import { getTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { orgThreadsV1Router } from '../../src/web/routes/org-threads-v1.js'
import { orgThreadsCompactV1Router } from '../../src/web/routes/org-threads-compact-v1.js'
import { threadItemsV1Router } from '../../src/web/routes/thread-items-v1.js'
import { threadQuestionLinesV1Router } from '../../src/web/routes/thread-question-lines-v1.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import type { OrgThread, ThreadMessage } from '../../src/core/org/threads-model.js'

let server: Server
let port: number
const ids = { vp: '', trays: '', other: '' }
/** A session of each node, for a call that counts only as the node's own. */
const SIDS = { vp: '5e55104a-0000-4000-8000-0000000be101', trays: '5e55104a-0000-4000-8000-0000000be102' }
let n = 0

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/v1${p}`, {
    method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const tm = () => `tm-${randomBytes(6).toString('hex')}`
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString()

/** His two questions on a card, each answered by the node. */
function answered(): ThreadMessage[] {
  return [
    { id: tm(), at: iso(60_000), text: 'How many trays for the east rows?', via: 'chat', answer: { text: 'Forty trays cover the east rows.', at: iso(50_000) } },
    { id: tm(), at: iso(40_000), text: 'And for the west rows?', via: 'chat', answer: { text: 'Thirty trays cover the west rows.', at: iso(30_000) } },
  ] as ThreadMessage[]
}

interface Fixture { x: string; y: string; messages: ThreadMessage[] }

/**
 * X answered on the VP, copied live to the task below (a hand-off copy), then merged on the VP into
 * Y: the VP keeps X's merge record and Y with `was` [X] and copies of X's messages. `below: false`
 * leaves no live X anywhere (the merge's own case).
 */
async function fixture(below = true): Promise<Fixture> {
  n++
  const open = async (title: string, reply: string) => (await openNodeThread(ids.vp, { title, text: reply, reply, from: 'node', state: 'answered', separate_reason: `Its own orchard subject number ${n}` }, `task:${ids.vp}`)).id
  const x = await open(`Seed tray count for the orchard rows ${n}`, 'The tray count is worked out row by row.')
  const y = await open(`Drip hose repair along the fence ${n}`, 'The hose along the fence leaks at two joints.')
  const messages = answered()
  await writeThreadsFor(ids.vp, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === x ? { ...t, messages } : t)) }, out: undefined }))
  const live = (await readThreads(ids.vp)).threads.find((t) => t.id === x)!
  if (below) await writeThreadsFor(ids.trays, (cur) => ({ file: { ...cur, threads: [...cur.threads, live] }, out: undefined }))
  await mergeThread(ids.vp, x, y, 'human')
  const vp = (await readThreads(ids.vp)).threads
  expect(vp.find((t) => t.id === x)).toMatchObject({ closed: expect.anything(), mergedInto: expect.objectContaining({ id: y }) })
  expect(vp.find((t) => t.id === y)?.was).toContain(x)
  return { x, y, messages }
}

/** X open on the VP and on the task below at once, his two answered questions on each. */
async function twoOpen(): Promise<{ x: string; messages: ThreadMessage[] }> {
  n++
  const x = (await openNodeThread(ids.vp, { title: `Seed tray count for the orchard rows ${n}`, text: 'The tray count is worked out row by row.', reply: 'The tray count is worked out row by row.', from: 'node', state: 'answered', separate_reason: `Its own orchard subject number ${n}` }, `task:${ids.vp}`)).id
  const messages = answered()
  await writeThreadsFor(ids.vp, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === x ? { ...t, messages } : t)) }, out: undefined }))
  const live = (await readThreads(ids.vp)).threads.find((t) => t.id === x)!
  await writeThreadsFor(ids.trays, (cur) => ({ file: { ...cur, threads: [...cur.threads, live] }, out: undefined }))
  return { x, messages }
}

/** Neither copy of X changed by the call. */
async function bothUntouched(x: string, call: () => Promise<void>): Promise<void> {
  const before = [await threadOn(ids.vp, x), await threadOn(ids.trays, x)]
  await call()
  expect([await threadOn(ids.vp, x), await threadOn(ids.trays, x)]).toEqual(before)
}

/** A refusal as the route answers it. */
type Refused = { error: { code: string; message: string } }

/** The task's copy of X not changed by the call: a request naming no owner reads the id as before, the VP's own. */
async function belowUntouched(x: string, call: () => Promise<void>): Promise<void> {
  const before = await threadOn(ids.trays, x)
  await call()
  expect(await threadOn(ids.trays, x)).toEqual(before)
}

/** The VP's copy of X not changed by the call: a request naming the task writes the task's record only. */
async function vpUntouched(x: string, call: () => Promise<void>): Promise<void> {
  const before = await threadOn(ids.vp, x)
  await call()
  expect(await threadOn(ids.vp, x)).toEqual(before)
}

const threadOn = async (node: string, id: string): Promise<OrgThread | undefined> => (await readThreads(node)).threads.find((t) => t.id === id)

/** Y as stored, before and after the call: never changed, never closed. */
async function yUntouched(f: Fixture, call: () => Promise<void>): Promise<void> {
  const before = await threadOn(ids.vp, f.y)
  await call()
  const after = await threadOn(ids.vp, f.y)
  expect(after?.closed).toBeUndefined()
  expect(after).toEqual(before)
}

type Row = { id: string; owner?: { task_id: string } }

/** Each route with `:thread`, by method and path: the guard below fails on a route with no case here. */
const CASES: Record<string, () => Promise<void>> = {
  'GET /tasks/:id/threads/:thread': async () => {
    const f = await fixture()
    await yUntouched(f, async () => {
      const r = await api<{ thread: Row; merged_from?: unknown }>('GET', `/tasks/${ids.vp}/threads/${f.x}`)
      expect(r.status).toBe(200)
      expect(r.json.thread).toMatchObject({ id: f.x, owner: { task_id: ids.trays } })
      expect(r.json.merged_from).toBeUndefined()
    })
    // Open here and below: no owner reads the VP's own (as before, never refused); the task named, the task's.
    const two = await twoOpen()
    const plain = await api<{ thread: Row }>('GET', `/tasks/${ids.vp}/threads/${two.x}`)
    expect(plain.status).toBe(200)
    expect(plain.json.thread.id).toBe(two.x)
    expect(plain.json.thread.owner).toBeUndefined()
    expect((await api<{ thread: Row }>('GET', `/tasks/${ids.vp}/threads/${two.x}?owner=${ids.trays}`)).json.thread).toMatchObject({ id: two.x, owner: { task_id: ids.trays } })
    const own = (await api<{ thread: Row }>('GET', `/tasks/${ids.vp}/threads/${two.x}?owner=${ids.vp}`)).json.thread
    expect(own.id).toBe(two.x)
    expect(own.owner).toBeUndefined()
  },
  'PATCH /tasks/:id/threads/:thread': async () => {
    // His Acknowledge of one box: read on the task below, the answer names that thread.
    const one = await fixture()
    await yUntouched(one, async () => {
      const box = one.messages[1]!
      const r = await api<{ thread: Row; skipped?: unknown }>('PATCH', `/tasks/${ids.vp}/threads/${one.x}`, { ack_answers: [{ id: box.id, at: box.answer!.at }], ack_skip_stale: true })
      expect(r.status).toBe(200)
      expect(r.json.thread).toMatchObject({ id: one.x, owner: { task_id: ids.trays } })
      expect(r.json.skipped).toBeUndefined()
      expect((await threadOn(ids.trays, one.x))?.messages.find((m) => m.id === box.id)?.readAt).toBeTruthy()
    })
    // His Acknowledge of the whole card: X below closes, Y stays open.
    const card = await fixture()
    await yUntouched(card, async () => {
      const r = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${card.x}`, { close: 'acked' })
      expect(r.status).toBe(200)
      expect(r.json.thread.id).toBe(card.x)
      const x = await threadOn(ids.trays, card.x)
      expect(x?.closed ?? x?.known).toMatchObject({ by: 'human' })
    })
    // Any other field: written on X below.
    const watch = await fixture()
    await yUntouched(watch, async () => {
      const r = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${watch.x}`, { watch: true })
      expect(r.status).toBe(200)
      expect(r.json.thread).toMatchObject({ id: watch.x, owner: { task_id: ids.trays } })
      expect((await threadOn(ids.trays, watch.x))?.watched).toBeTruthy()
    })
    // A merge from the VP's list of a thread that lives below into a thread of the VP: it would move X
    // back to the VP, which still holds X's merge record, so the store refuses it before anything is
    // written (thread-tree-merge.ts mergeAcrossNodes), never done to X's merge record nor to Y.
    const merge = await fixture()
    const other = (await openNodeThread(ids.vp, { title: `Pruning shears for the hedge ${n}`, text: 'The shears are dull.', reply: 'The shears are dull.', from: 'node', state: 'answered', separate_reason: `Shears subject ${n}` }, `task:${ids.vp}`)).id
    const otherBefore = await threadOn(ids.vp, other)
    await belowUntouched(merge.x, () => yUntouched(merge, async () => {
      const r = await api<{ error: { code: string; message: string } }>('PATCH', `/tasks/${ids.vp}/threads/${merge.x}`, { merge_into: other })
      expect(r.status, JSON.stringify(r.json)).toBe(409)
      expect(r.json.error.message).toContain(merge.x)
    }))
    expect(await threadOn(ids.vp, other)).toEqual(otherBefore)
    // Open here and below. With the owner named, only the task's record is written.
    const two = await twoOpen()
    const box = two.messages[1]!
    await vpUntouched(two.x, async () => {
      const r = await api<{ thread: Row; skipped?: unknown }>('PATCH', `/tasks/${ids.vp}/threads/${two.x}`, { ack_answers: [{ id: box.id, at: box.answer!.at }], ack_skip_stale: true, owner: ids.trays })
      expect(r.status).toBe(200)
      expect(r.json.thread).toMatchObject({ id: two.x, owner: { task_id: ids.trays } })
      expect(r.json.skipped).toBeUndefined()
      expect((await threadOn(ids.trays, two.x))?.messages.find((m) => m.id === box.id)?.readAt).toBeTruthy()
    })
    // With none named (an older client, an agent's thread_update): the VP's own copy, as before, never refused.
    const plain = await twoOpen()
    const last = plain.messages[1]!
    await belowUntouched(plain.x, async () => {
      for (const body of [{ ack_answers: [{ id: last.id, at: last.answer!.at }] }, { watch: true }, { snooze: new Date(Date.now() + 3_600_000).toISOString() }]) {
        const r = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${plain.x}`, body)
        expect(r.status, `${JSON.stringify(body)} -> ${JSON.stringify(r.json)}`).toBe(200)
        expect(r.json.thread.id).toBe(plain.x)
        expect(r.json.thread.owner).toBeUndefined()
      }
    })
    expect((await threadOn(ids.vp, plain.x))?.watched).toBeTruthy()
    // Its own copy, named as this node's: written here, the task's untouched.
    await belowUntouched(two.x, async () => {
      expect((await api('PATCH', `/tasks/${ids.vp}/threads/${two.x}`, { watch: true, owner: ids.vp })).status).toBe(200)
      expect((await threadOn(ids.vp, two.x))?.watched).toBeTruthy()
    })
    // An owner whose threads this node does not list, or that holds no such thread: refused, nothing written.
    await bothUntouched(two.x, async () => {
      expect((await api<Refused>('PATCH', `/tasks/${ids.vp}/threads/${two.x}`, { snooze: new Date(Date.now() + 3_600_000).toISOString(), owner: ids.other })).json.error.code).toBe('no_thread')
    })
  },
  'POST /tasks/:id/threads/:thread/split': async () => {
    // 2026-12-21: a split of a thread below is done where it lives, never on the record here that shares its id.
    const f = await fixture()
    await yUntouched(f, async () => {
      const r = await api('POST', `/tasks/${ids.vp}/threads/${f.x}/split`, { message: f.messages[0]!.id })
      expect(r.status).toBeLessThan(300)
      expect((await threadOn(ids.trays, f.x))?.messages.map((m) => m.id)).not.toContain(f.messages[0]!.id)
    })
    const two = await twoOpen()
    await vpUntouched(two.x, async () => {
      expect((await api('POST', `/tasks/${ids.vp}/threads/${two.x}/split`, { message: two.messages[0]!.id, owner: ids.trays })).status).toBeLessThan(300)
      expect((await threadOn(ids.trays, two.x))?.messages.map((m) => m.id)).not.toContain(two.messages[0]!.id)
    })
    // None named: the VP's own copy is split, as before; the task's untouched.
    await belowUntouched(two.x, async () => {
      expect((await api('POST', `/tasks/${ids.vp}/threads/${two.x}/split`, { message: two.messages[0]!.id })).status).toBeLessThan(300)
    })
  },
  'POST /tasks/:id/threads/:thread/undo': async () => {
    // A split of a thread below, taken back from the VP's list: undone where the thread lives.
    const f = await fixture()
    await yUntouched(f, async () => {
      const made = (await api<{ thread: { id: string } }>('POST', `/tasks/${ids.vp}/threads/${f.x}/split`, { message: f.messages[0]!.id })).json.thread.id
      const at = (await threadOn(ids.trays, made))!.splitFrom!.at
      const r = await api('POST', `/tasks/${ids.vp}/threads/${made}/undo`, { kind: 'split', at, owner: ids.trays })
      expect(r.status, JSON.stringify(r.json)).toBe(200)
      expect(await threadOn(ids.trays, made)).toBeUndefined()
      expect((await threadOn(ids.trays, f.x))?.messages.map((m) => m.id)).toContain(f.messages[0]!.id)
    })
    // The VP's own record of a merge, whose id a thread below has too: named as the VP's, it alone comes back.
    const g = await fixture()
    const change = (await api<{ threads: Array<Row & { undoable?: Array<{ kind: string; at: string }> }> }>('GET', `/tasks/${ids.vp}/threads`)).json.threads.find((t) => t.id === g.y)!.undoable!.find((c) => c.kind === 'merge')!
    await belowUntouched(g.x, async () => {
      expect((await api('POST', `/tasks/${ids.vp}/threads/${g.y}/undo`, { kind: 'merge', at: change.at })).status).toBe(200)
      expect((await threadOn(ids.vp, g.x))?.closed).toBeUndefined()
    })
  },
  'POST /tasks/:id/threads/:thread/move': async () => {
    // 2026-12-21: a thread below is moved from where it lives.
    const f = await fixture()
    await yUntouched(f, async () => {
      const r = await api('POST', `/tasks/${ids.vp}/threads/${f.x}/move`, { to: ids.other })
      expect(r.status).toBeLessThan(300)
    })
    expect((await threadOn(ids.trays, f.x))?.movedTo).toBeTruthy()
    const two = await twoOpen()
    await vpUntouched(two.x, async () => {
      expect((await api('POST', `/tasks/${ids.vp}/threads/${two.x}/move`, { to: ids.other, owner: ids.trays })).status).toBeLessThan(300)
    })
    expect((await threadOn(ids.trays, two.x))?.movedTo).toBeTruthy()
  },
  'PUT /tasks/:id/threads/:thread/follow-ups/:messageId': async () => {
    const f = await fixture()
    await yUntouched(f, async () => {
      const r = await api<{ thread_id: string }>('PUT', `/tasks/${ids.vp}/threads/${f.x}/follow-ups/qm-${randomBytes(6).toString('hex')}`)
      expect(r.status).toBe(200)
      expect(r.json.thread_id).toBe(f.x)
    })
    const two = await twoOpen()
    const qm = () => `qm-${randomBytes(6).toString('hex')}`
    // None named: announced for the id, as before.
    const plainId = qm()
    expect((await api('PUT', `/tasks/${ids.vp}/threads/${two.x}/follow-ups/${plainId}`)).status).toBe(200)
    expect(followUpOwnerFor(ids.vp, plainId, two.x)).toBeUndefined()
    // The task named: the announce keeps it, and the capture of his relayed words files them on the task's record only.
    const named = qm()
    const r = await api<{ thread_id: string }>('PUT', `/tasks/${ids.vp}/threads/${two.x}/follow-ups/${named}?owner=${ids.trays}`)
    expect(r.status).toBe(200)
    expect(r.json.thread_id).toBe(two.x)
    expect(followUpOwnerFor(ids.vp, named, two.x)).toBe(ids.trays)
    await vpUntouched(two.x, async () => {
      const capture = await prepareThreadCapture({ task: await getTask(ids.vp), message: 'Use the blue trays for the west rows.', inChat: true, threadId: two.x, key: named })
      expect(capture?.hint.movedTo?.task).toBe(ids.trays)
      await capture!.commit({ told: false })
      await vi.waitFor(async () => expect((await threadOn(ids.trays, two.x))?.messages.some((m) => m.text === 'Use the blue trays for the west rows.')).toBe(true), { timeout: 5000 })
    })
  },
  'POST /org/threads-compact/run': async () => {
    await compactOn(async () => {
      const f = await fixture()
      await yUntouched(f, async () => {
        const r = await api<{ apart?: boolean }>('POST', '/org/threads-compact/run', { node: ids.vp, thread: f.x, keep: 'apart' })
        expect(r.status).toBe(200)
        expect(r.json.apart).toBe(true)
        expect((await threadOn(ids.trays, f.x))?.compact).toBeTruthy()
      })
      // Open here and below: the owner named, the task's record; none named, the VP's own, as before.
      const two = await twoOpen()
      await vpUntouched(two.x, async () => {
        expect((await api<{ apart?: boolean }>('POST', '/org/threads-compact/run', { node: ids.vp, thread: two.x, keep: 'apart', owner: ids.trays })).json.apart).toBe(true)
      })
      expect((await threadOn(ids.trays, two.x))?.compact).toBeTruthy()
      const plain = await twoOpen()
      await belowUntouched(plain.x, async () => {
        expect((await api<{ apart?: boolean }>('POST', '/org/threads-compact/run', { node: ids.vp, thread: plain.x, keep: 'apart' })).json.apart).toBe(true)
      })
    })
  },
  'POST /org/threads-compact/undo': async () => {
    await compactOn(async () => {
      // His combined words for X, written on the task's record: the undo by X takes that one back, Y untouched.
      const f = await fixture()
      const ran = await api<{ compacted: unknown[] }>('POST', '/org/threads-compact/run', { node: ids.vp, thread: f.x, keep: 'combined', text: 'Forty trays for the east rows, thirty for the west.' })
      expect(ran.status, JSON.stringify(ran.json)).toBe(200)
      expect((await threadOn(ids.trays, f.x))?.compact).toBeTruthy()
      await yUntouched(f, async () => {
        const r = await api<{ undone: boolean }>('POST', '/org/threads-compact/undo', { node: ids.vp, thread: f.x })
        expect(r.status).toBe(200)
        expect(r.json.undone).toBe(true)
      })
    })
  },
  'POST /org/thread-items': async () => {
    // Artifacts name no message, so no id check stops them: X lives below, so named on either node they are set on X there, Y untouched.
    const artifacts = [{ kind: 'link', ref: 'https://example.org/trays', title: 'Tray count sheet' }]
    const f = await fixture()
    for (const node of [ids.trays, ids.vp]) {
      await belowUntouched(f.x, () => yUntouched(f, async () => {
        expect((await api('POST', '/org/thread-items', { node, thread: f.x, artifacts, check: true })).status).toBe(200)
      }))
      await yUntouched(f, async () => {
        const r = await api<{ thread: Row }>('POST', '/org/thread-items', { node, thread: f.x, artifacts })
        expect(r.status, JSON.stringify(r.json)).toBe(200)
        expect(r.json.thread.id).toBe(f.x)
      })
      expect((await threadOn(ids.trays, f.x))?.artifacts).toEqual(artifacts)
      expect((await api('POST', '/org/thread-items', { node: ids.trays, thread: f.x, artifacts: null })).status).toBe(200)
    }
    // Open here and below: `node` says whose record it is, the VP's own here.
    const two = await twoOpen()
    await belowUntouched(two.x, async () => {
      expect((await api('POST', '/org/thread-items', { node: ids.vp, thread: two.x, artifacts })).status).toBe(200)
    })
    expect((await threadOn(ids.vp, two.x))?.artifacts).toEqual(artifacts)
    // No live thread below by the merged id: it names the thread it went into, as before.
    const gone = await fixture(false)
    const r = await api<{ thread: Row }>('POST', '/org/thread-items', { node: ids.vp, thread: gone.x, artifacts })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.thread.id).toBe(gone.y)
  },
  'POST /tasks/:id/threads/:thread/request-count': async () => {
    // Counts the thread where it lives, and writes on neither record.
    const f = await fixture()
    await requestResponseOn(() => yUntouched(f, async () => {
      const r = await api<{ before: { requests: number }; after: { requests: number } }>('POST', `/tasks/${ids.vp}/threads/${f.x}/request-count`, { request: { title: 'Fill the trays', messages: [f.messages[0]!.id] } }, SIDS.vp)
      expect(r.status, JSON.stringify(r.json)).toBe(200)
      expect(r.json.after.requests).toBe(r.json.before.requests + 1)
    }))
  },
  'POST /tasks/:id/threads/:thread/shown': async () => {
    // Every message of his is still on its way, on each record that holds it: only a node's own record takes the mark.
    const onItsWay = async () => { for (const node of [ids.vp, ids.trays]) await writeThreadsFor(node, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, delivery: { state: 'pending' as const, at: iso(20_000) } })) })) }, out: undefined })) }
    const seenOn = async (node: string, x: string) => (await threadOn(node, x))?.messages.map((m) => !!m.delivery?.seen)
    const shown = async (node: string, x: string, id: string, sid?: string) => (await api<{ seen: number }>('POST', `/tasks/${node}/threads/${x}/shown`, { messages: [id] }, sid)).json.seen
    const f = await fixture()
    await onItsWay()
    // The lead was shown X, which lives below: it is not its own to mark, and its merge record's Y is not marked in its place.
    await yUntouched(f, async () => expect(await shown(ids.vp, f.x, f.messages[0]!.id, SIDS.vp)).toBe(0))
    expect(await seenOn(ids.trays, f.x)).toEqual([false, false])
    await yUntouched(f, async () => expect(await shown(ids.trays, f.x, f.messages[0]!.id, SIDS.trays)).toBe(1))
    expect(await seenOn(ids.trays, f.x)).toEqual([true, false])
    // Open here and below: the lead's own record alone.
    const two = await twoOpen()
    await onItsWay()
    await belowUntouched(two.x, async () => expect(await shown(ids.vp, two.x, two.messages[0]!.id, SIDS.vp)).toBe(1))
    expect(await seenOn(ids.vp, two.x)).toEqual([true, false])
    // The merge's own case, no live X below: the id reaches Y.
    const gone = await fixture(false)
    await onItsWay()
    expect(await shown(ids.vp, gone.x, gone.messages[1]!.id, SIDS.vp)).toBe(1)
    expect((await threadOn(ids.vp, gone.y))?.messages.filter((m) => m.delivery?.seen).map((m) => m.id)).toEqual([gone.messages[1]!.id])
  },
  'POST /tasks/:id/threads/:thread/question-lines': async () => {
    await requestResponseOn(async () => {
      const f = await fixture()
      // Its messages are numbered by the write of a store that keeps numbers; named on either node, the line goes on X below.
      const lines = [{ message: f.messages[1]!.id, asks: 'How many trays for the west rows?' }]
      const asksOf = async (node: string, x: string) => (await threadOn(node, x))?.messages.map((m) => (m as { asks?: string }).asks ?? null)
      await yUntouched(f, async () => {
        const r = await api<{ task_id: string; written: string[] }>('POST', `/tasks/${ids.vp}/threads/${f.x}/question-lines`, { lines })
        expect(r.status, JSON.stringify(r.json)).toBe(200)
        expect(r.json).toMatchObject({ task_id: ids.trays, written: [f.messages[1]!.id] })
      })
      expect(await asksOf(ids.trays, f.x)).toEqual([null, lines[0]!.asks])
      // Open here and below: the VP's own record, as an id with no owner reads.
      const two = await twoOpen()
      await belowUntouched(two.x, async () => {
        const r = await api('POST', `/tasks/${ids.vp}/threads/${two.x}/question-lines`, { lines: [{ message: two.messages[0]!.id, asks: 'How many trays for the east rows?' }] })
        expect(r.status, JSON.stringify(r.json)).toBe(200)
      })
    })
  },
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  const flags = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_pop_up: true, threads_one_card: true, brief_off: true } }) })
  expect(flags.status).toBe(200)
  await vi.waitFor(() => expect(threadsPopUpNow()).toBe(true), { timeout: 5000 })
  await ensureMainTask()
  ids.vp = (await ensureProjectLead('Orchard')).id
  ids.trays = (await addTask({ title: 'Order the seed trays', project: 'Orchard', parent_task_id: ids.vp })).task.id
  await updateTaskRaw(ids.trays, { threads_on: true, phase: 'IN_PROGRESS' } as never, { emitEvent: true })
  for (const node of ['vp', 'trays'] as const) await createSessionRecord(SIDS[node], ids[node], 'Orchard', WALNUT_HOME, { engine: 'claude' } as never)
  // A node of another project: its threads are not the VP's to write.
  ids.other = (await ensureProjectLead('Garden')).id
}, 120_000)

afterAll(async () => {
  await stopServer()
  delete process.env.WALNUT_THREAD_FOLLOW
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

/** The Compact switch and the ones it needs, on for the call only (the other cases run with them off). */
async function compactOn(call: () => Promise<void>): Promise<void> {
  const set = (on: boolean) => fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_compact: on, threads_card_boxes: on, threads_reply_is_card: on, threads_reply_tag: on, threads_one_matter: on } }) })
  expect((await set(true)).status).toBe(200)
  try { await call() } finally { await set(false) }
}

/** Requests with their Responses (threads_request_response) and the switches it needs, on for the call only. */
async function requestResponseOn(call: () => Promise<void>): Promise<void> {
  const set = async (on: boolean) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_requests: on, threads_reply_tag: on, threads_one_matter: on, threads_box_input: on, threads_card_boxes: on, threads_reply_is_card: on, threads_reply_said: on, threads_request_response: on } }) })
    expect(r.status).toBe(200)
    await vi.waitFor(() => expect(requestResponseNow()).toBe(on), { timeout: 5000 })
  }
  await set(true)
  try { await call() } finally { await set(false) }
}

type Layer = { route?: { path: string; methods: Record<string, boolean> } }
const routesOf = (stack: unknown, keep: (p: string) => boolean): string[] => (stack as Layer[]).flatMap((l) => (l.route && keep(l.route.path)
  ? Object.keys(l.route.methods).filter((m) => l.route!.methods[m]).map((m) => `${m.toUpperCase()} ${l.route!.path}`) : []))

/** Every route of the threads router, the Compact router, the items door and the question lines, as `METHOD path`: a new one, with a thread id in its path or its body, is no case yet. */
function threadRoutes(): string[] {
  return [...routesOf(orgThreadsV1Router.stack, () => true), ...routesOf(orgThreadsCompactV1Router.stack, () => true), ...routesOf(threadItemsV1Router.stack, () => true), ...routesOf(threadQuestionLinesV1Router.stack, () => true)].sort()
}

/** The route whose body names the thread (a reply on a card): its own case below. */
const BODY_CASE = 'POST /tasks/:id/threads'

/** Routes of those routers that write no thread a caller names, each with why. */
const NO_CARD_WRITE: Record<string, string> = {
  'GET /thread-states': 'the state of each node asked for, over its own file: no thread named',
  'GET /threads-kept': 'which nodes keep Threads: no thread named',
  'GET /tasks/:id/threads': 'the whole list: no thread named',
  'GET /tasks/:id/threads-watched': 'the threads of the tasks below that he watches: no thread named, nothing written',
  'POST /tasks/:id/threads/open': 'opens a new thread; its branch_of is read by threadIdNowOrBelow and nothing is written on that thread',
}

/**
 * Router files that take a Threads id (a `:thread` path, THREAD_ID_RE, a send's followUpThreadOf) and
 * are no case above, each with why. A new file that takes one fails until it has a case or a reason.
 */
const NOT_A_CARD_WRITE: Record<string, string> = {
  'artifacts-v1.ts': 'finds where the id lives (thread-id-place.ts livesOn) and reads or writes its artifacts there, a task below included; no reply, state or question of a card',
  'board-v1.ts': 'its `:thread` is a Board item\'s discussion (core/boards/board-store.ts), not a Threads thread',
  'org-organize-v1.ts': 'the Organize pass names threads of the node\'s own file (its own suggestions), never a card drawn from a task below',
  'thread-holder-v1.ts': 'finds where an id lives on any node (read only), for no node\'s list',
  'thread-refs-v1.ts': 'says where the ids a chat\'s reply names live (read only): it writes no thread',
  'thread-parents-v1.ts': 'names a parent over the node\'s own threads, written on its own file only',
  'threads-named-by-request.ts': 'only notes which ids a request names, so that a card past its week is read for it: it picks no card and writes none',
  'session-send-v1.ts': 'a Follow up\'s thread: filed by thread-capture.ts, with the owner its announce named (follow-ups PUT)',
  'session-chat.ts': 'a Follow up\'s thread: filed by thread-capture.ts, with the owner its announce named (follow-ups PUT)',
  'sessions.ts': 'its `:threadId` is a session\'s side thread (a chat of its own), not a Threads thread',
}

describe('an id the VP\'s list draws from a task below is written there, or refused', () => {
  it('every route taking a thread id has a case here, and every other router file that takes one says why it is none', async () => {
    expect(threadRoutes(), 'a new route of the threads, Compact or items router: give it a case here, or say in NO_CARD_WRITE why it writes no thread a caller names').toEqual([...Object.keys(CASES), BODY_CASE, ...Object.keys(NO_CARD_WRITE)].sort())
    const dir = path.resolve(import.meta.dirname, '../../src/web/routes')
    const takers: string[] = []
    for (const name of await fs.readdir(dir)) {
      if (!name.endsWith('.ts') || name === 'org-threads-v1.ts' || name === 'org-threads-compact-v1.ts' || name === 'thread-items-v1.ts' || name === 'thread-question-lines-v1.ts') continue
      const src = await fs.readFile(path.join(dir, name), 'utf8')
      // A `:thread…` path param (`:threadId` too), the shared id rule or a hand-made `^th-` test, a Follow up's thread.
      if (/['"`][^'"`\n]*\/:thread\w*/.test(src) || /\bTHREAD_ID_RE\b|\bfollowUpThreadOf\b|\^th-/.test(src)) takers.push(name)
    }
    expect(takers.sort()).toEqual(Object.keys(NOT_A_CARD_WRITE).sort())
  })

  for (const key of Object.keys(CASES).sort()) {
    it(key, async () => { await CASES[key]!() }, 60_000)
  }

  it('his reply naming the card in the body goes to the task below, not to Y', async () => {
    const f = await fixture()
    await yUntouched(f, async () => {
      const r = await api<{ thread: Row; owner?: { task_id: string } }>('POST', `/tasks/${ids.vp}/threads`, { text: 'Use the green trays.', thread: f.x })
      expect(r.status).toBeLessThan(300)
      expect(r.json.thread.id).toBe(f.x)
      expect(r.json.owner?.task_id).toBe(ids.trays)
    })
    // Open here and below: with the owner, filed on the task's record only; with none, on the VP's own, as before.
    const two = await twoOpen()
    await belowUntouched(two.x, async () => {
      const plain = await api<{ thread: Row; owner?: unknown }>('POST', `/tasks/${ids.vp}/threads`, { text: 'Use the red trays.', thread: two.x })
      expect(plain.status).toBeLessThan(300)
      expect(plain.json.owner).toBeUndefined()
    })
    const vpCopy = await threadOn(ids.vp, two.x)
    const r = await api<{ thread: Row; owner?: { task_id: string } }>('POST', `/tasks/${ids.vp}/threads`, { text: 'Use the green trays.', thread: two.x, owner: ids.trays })
    expect(r.status).toBeLessThan(300)
    expect(r.json.owner?.task_id).toBe(ids.trays)
    expect((await threadOn(ids.trays, two.x))?.messages.some((m) => m.text === 'Use the green trays.')).toBe(true)
    expect(await threadOn(ids.vp, two.x)).toEqual(vpCopy)
  })

  it('his Undo of an Acknowledge on the card below, sent with no owner (the phone, a greyed card), reaches that card, never Y', async () => {
    const f = await fixture()
    const boxes = f.messages.map((m) => ({ id: m.id, at: m.answer!.at }))
    const reads = async () => (await threadOn(ids.trays, f.x))?.messages.map((m) => !!m.readAt)
    const unread = await reads()
    // His presses are kept for an Undo only with greyed cards on (threads_ack_stays).
    const stays = (on: boolean) => fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_ack_stays: on } }) })
    expect((await stays(true)).status).toBe(200)
    try { await yUntouched(f, async () => {
      const acked = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${f.x}`, { ack_answers: boxes, owner: ids.trays })
      expect(acked.status, JSON.stringify(acked.json)).toBe(200)
      const pressed = await threadOn(ids.trays, f.x)
      expect(await reads(), 'his press read the card below').not.toEqual(unread)
      const at = pressed!.ackUndo!.at(-1)!.at
      const back = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${f.x}`, { unack: { at, boxes: boxes.map((b) => b.id) } })
      expect(back.status, JSON.stringify(back.json)).toBe(200)
      expect(back.json.thread.id).toBe(f.x)
      expect((await threadOn(ids.trays, f.x))?.closed).toBeUndefined()
      expect(await reads(), 'his Undo took the reads back on the card below').toEqual(unread)
    }) } finally { await stays(false) }
  })

  it('a closed card below by a merged id keeps its id: a read of it with no owner is that card, never Y', async () => {
    const f = await fixture()
    await writeThreadsFor(ids.trays, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === f.x ? { ...t, closed: { how: 'acked', at: iso(1_000), by: 'human' } } : t)) }, out: undefined }))
    const read = await api<{ thread: Row; merged_from?: unknown }>('GET', `/tasks/${ids.vp}/threads/${f.x}`)
    expect(read.status).toBe(200)
    expect(read.json.thread.id).toBe(f.x)
    expect(read.json.merged_from).toBeUndefined()
  })

  it('with no live thread below by that id, a write by a merged id still reaches the thread it went into', async () => {
    const f = await fixture(false)
    const read = await api<{ thread: Row; merged_from?: { id: string; into: { id: string } } }>('GET', `/tasks/${ids.vp}/threads/${f.x}`)
    expect(read.json.thread.id).toBe(f.y)
    expect(read.json.merged_from).toMatchObject({ id: f.x })
    const r = await api<{ thread: Row }>('PATCH', `/tasks/${ids.vp}/threads/${f.x}`, { watch: true })
    expect(r.status).toBe(200)
    expect(r.json.thread.id).toBe(f.y)
    expect((await threadOn(ids.vp, f.y))?.watched).toBeTruthy()
  })
})
