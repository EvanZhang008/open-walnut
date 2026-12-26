/**
 * Every Undo the Threads list offers goes, and gives back what the change took, through the routes his
 * page calls (GET /tasks/:id/threads `undoable`, POST /tasks/:id/threads/:thread/undo;
 * src/core/org/thread-change-undo.ts, thread-merge-back.ts, thread-unmerge.ts):
 *
 *   - a thread merged into a thread of another task comes back to its own task whole (title, summary,
 *     tasks, first post, messages), one that held only a first post too, and over the full copy that
 *     task kept; when that task takes no thread now, nothing at all is written;
 *   - the list offers no merge that the Undo refuses: his chat message placed on a card is a filing;
 *   - what the merge left open, written on the kept thread by the session, goes with the merge;
 *   - a decision or a question he saw answered on the kept thread is not asked of him, or worked on, again;
 *   - Undos pressed in another order than the changes were made end in the same place, on one task and
 *     across two: each message in the thread it began in, with its number and its reply-to (the class is
 *     guarded by thread-undo-any-order.test.ts);
 *   - what he acknowledged on the kept thread is not asked of him again;
 *   - a merge's record keeps what that merge changed, never the kept thread's whole summary again;
 *   - each node that has to know hears each Undo, a second one beside the first.
 *
 * What's real: server, task store, threads store, routes. Mocked: constants. No session runs. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-undo'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, setThreadAnswers } from '../../src/core/org/threads-store.js'
import { ridingKeys, ridingLine } from '../../src/core/sessions/status-riding.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { UndoableChange } from '../../src/core/org/thread-undoable.js'

const PROJECT = 'Orchard'
let base = ''
let n = 0
const T0 = Date.now()
const iso = (minAgo: number) => new Date(T0 - minAgo * 60_000).toISOString()

interface Node { id: string; sid: string }

const said = (id: string, text: string, over: Record<string, unknown> = {}) => ({ id: `tm-${id.slice(3)}01`, at: iso(90), text, via: 'chat', readsNothing: true, answer: { text: `About ${text}`, at: iso(80) }, ...over })
const thread = (id: string, title: string, over: Record<string, unknown> = {}): OrgThread =>
  ({ id, title, titled: true, state: 'working', messages: [said(id, title)], createdAt: iso(90), updatedAt: iso(60), ...over }) as unknown as OrgThread

async function writeThreads(node: Node, threads: OrgThread[]): Promise<void> {
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${node.id}.json`), JSON.stringify({ version: 1, taskId: node.id, threads }))
}

/** A task with Threads on and an idle session of its own. */
async function node(title: string): Promise<Node> {
  n += 1
  const lead = (await ensureProjectLead(PROJECT)).id
  const id = (await addTask({ title, project: PROJECT, parent_task_id: lead } as never)).task.id
  const sid = `${String(n).padStart(8, '0')}-dddd-4fff-8aaa-bbbbbbbbbbbb`
  await createSessionRecord(sid, id, PROJECT, WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p.startsWith('/api') ? p : `/api/v1${p}`}`, {
    method, headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

const stored = async (at: Node, id: string) => (await readThreads(at.id)).threads.find((t) => t.id === id)
type Row = OrgThread & { undoable?: UndoableChange[] }
const row = async (at: Node, id: string): Promise<Row> => (await api<{ threads: Row[] }>('GET', `/tasks/${at.id}/threads`)).json.threads.find((t) => t.id === id)!
const merge = async (at: Node, from: string, into: string, more: Record<string, unknown> = {}, sid = at.sid) => {
  const r = await api('PATCH', `/tasks/${at.id}/threads/${from}`, { merge_into: into, left_open: 'none', ...more }, sid)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
}
const undo = (at: Node, id: string, c: UndoableChange) => api<{ task_id?: string; error?: { code?: string; message?: string } }>('POST', `/tasks/${at.id}/threads/${id}/undo`, { kind: c.kind, at: c.at, ...(c.thread ? { thread: c.thread } : {}) })
/** Press the merge's Undo as the list offers it on `into`. */
const undoMerge = async (at: Node, into: string, from: string) => {
  const c = (await row(at, into)).undoable?.find((x) => x.kind === 'merge' && x.thread === from)
  expect(c, `the list offers the merge of ${from}`).toBeDefined()
  return undo(at, into, c!)
}

beforeAll(async () => {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  expect((await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_layers: true } })).status).toBe(200)
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

/** A write on each thread, so every message of it has its number; `named`: a new title is all of it. */
const numbered = async (at: Node, ids: string[], named = false) => { for (const id of ids) expect((await api('PATCH', `/tasks/${at.id}/threads/${id}`, named ? { title: `Thread ${id}` } : { reply: `Where ${id} stands.`, state: 'answered' }, at.sid)).status).toBe(200) }
const popUp = (on: boolean) => api('PUT', '/api/config', { experimental: { threads_pop_up: on } })
const numberOf = (m: unknown) => (m as { n?: number }).n
const repliesOf = (m: unknown) => ((m as { replies?: Array<{ id: string; n: number; text: string; replyTo?: unknown }> }).replies ?? []).map((r) => [r.id, r.n, r.text, r.replyTo])
/** What a thread holds, its numbers and reply-tos included, without what every write moves. */
const held = (t: OrgThread | undefined) => t && { title: t.title, state: t.state, reply: t.reply, replyAt: t.replyAt, latest: t.latest, tasks: t.tasks, opener: t.opener?.text, messages: t.messages.map((m) => [m.id, numberOf(m), m.text, m.answer?.text, m.mergedFrom, repliesOf(m)]), tno: (t as { tno?: number }).tno }

describe('a merge into a thread of another task', () => {
  for (const pop of [false, true]) {
    it(`comes back to its own task as it was, a first post alone too (threads_pop_up ${pop ? 'on' : 'off'})`, async () => {
      await popUp(pop)
      const [beds, shed] = [await node(`Beds ${pop}`), await node(`Shed ${pop}`)]
      const [whole, post, kept] = ['th-a10001', 'th-a10002', 'th-a10003'].map((id) => id.replace('a1', pop ? 'a2' : 'a1'))
      await writeThreads(beds, [
        thread(whole!, 'Compost for the beds', { state: 'answered', reply: 'Two loads are enough for the north beds.', replyAt: iso(70), reply_by: `task:${beds.id}`, latest: 'Two loads ordered', latest_at: iso(70), tasks: [beds.id], description: 'How much compost the beds need.' }),
        thread(post!, 'The seed list', { messages: [], state: 'answered', opener: { text: 'The seed list for spring is ready to read.', at: iso(75), from: 'node', by: `task:${beds.id}` } }),
      ])
      await writeThreads(shed, [thread(kept!, 'What the garden orders', { opener: { text: 'The order list of the garden.', at: iso(95), from: 'node', by: `task:${shed.id}` } })])
      await numbered(beds, [whole!, post!], true); await numbered(shed, [kept!], true)
      const [was, wasPost] = [held(await stored(beds, whole!)), held(await stored(beds, post!))]
      await merge(beds, whole!, kept!)
      await merge(beds, post!, kept!)
      expect((await stored(beds, whole!))?.closed).toBeTruthy()

      expect((await undoMerge(shed, kept!, whole!)).json).toMatchObject({ task_id: beds.id })
      expect((await undoMerge(shed, kept!, post!)).json).toMatchObject({ task_id: beds.id })
      for (const [id, before] of [[whole!, was], [post!, wasPost]] as const) {
        const back = await stored(beds, id)
        expect(back?.closed).toBeUndefined()
        expect(back?.movedFrom).toBeUndefined()
        expect(held(back)).toEqual(before)
        expect((await stored(shed, id))?.movedTo).toMatchObject({ task: beds.id })
      }
      expect((await row(shed, kept!)).undoable).toBeUndefined()
    }, 60_000)
  }

  it('is refused whole when its own task takes no thread now: neither task changed', async () => {
    const [beds, shed] = [await node('Beds done'), await node('Shed open')]
    await writeThreads(beds, [thread('th-a30001', 'Compost for the beds')])
    await writeThreads(shed, [thread('th-a30002', 'What the garden orders')])
    await merge(beds, 'th-a30001', 'th-a30002')
    await updateTaskRaw(beds.id, { phase: 'COMPLETE' } as never, { source: 'test' })
    const files = async () => JSON.stringify([(await readThreads(beds.id)).threads, (await readThreads(shed.id)).threads])
    const before = await files()
    const r = await undoMerge(shed, 'th-a30002', 'th-a30001')
    expect(r.status).toBe(409)
    expect(r.json.error?.message).toBe('"Beds done" keeps no open Threads now, so the thread stays here.')
    expect(await files()).toBe(before)
  }, 60_000)
})

describe('what the list offers', () => {
  it('is what the Undo takes: his chat message placed on a card is no merge to undo there, and each one offered goes', async () => {
    const beds = await node('Beds list')
    await writeThreads(beds, [
      thread('th-b10001', 'Where do the bulbs go?', { forNow: iso(5) }),
      thread('th-b10002', 'Tulips by the gate'),
      thread('th-b10003', 'What the gate needs'),
    ])
    await merge(beds, 'th-b10001', 'th-b10003')
    await merge(beds, 'th-b10002', 'th-b10003')
    expect((await row(beds, 'th-b10003')).undoable?.map((c) => c.thread)).toEqual(['th-b10002'])
    const rows = (await api<{ threads: Row[] }>('GET', `/tasks/${beds.id}/threads`)).json.threads.filter((t) => t.undoable)
    expect(rows.map((t) => t.id).sort()).toEqual(['th-b10001', 'th-b10002', 'th-b10003'])
    for (const id of ['th-b10001', 'th-b10002']) expect((await undo(beds, id, rows.find((t) => t.id === id)!.undoable![0]!)).status, id).toBe(200)
    expect((await row(beds, 'th-b10003')).undoable).toBeUndefined()
  }, 60_000)
})

describe('what the merge left open', () => {
  it('goes with it: the kept thread reads as before, and the words are on no thread', async () => {
    const beds = await node('Beds left')
    await writeThreads(beds, [
      thread('th-c10001', 'Which hose fits?', { reply: 'The green one, not checked yet.', replyAt: iso(70), reply_by: `task:${beds.id}` }),
      thread('th-c10002', 'Water for the beds', { state: 'answered', reply: 'The beds get water at six.', replyAt: iso(65), reply_by: `task:${beds.id}` }),
    ])
    await numbered(beds, ['th-c10002'], true)
    const was = held(await stored(beds, 'th-c10002'))
    await merge(beds, 'th-c10001', 'th-c10002', { left_open: 'The green hose is not checked at the tap.' })
    expect(JSON.stringify(await stored(beds, 'th-c10002'))).toContain('not checked at the tap')
    expect((await undoMerge(beds, 'th-c10002', 'th-c10001')).status).toBe(200)
    expect(held(await stored(beds, 'th-c10002'))).toEqual(was)
    expect(JSON.stringify((await readThreads(beds.id)).threads)).not.toContain('not checked at the tap')
    expect(await stored(beds, 'th-c10001')).toMatchObject({ state: 'working', reply: 'The green one, not checked yet.' })
  }, 60_000)
})

describe('what he did on the kept thread since', () => {
  const asks = (id: string, title: string, askId: string, over: Record<string, unknown> = {}) => thread(id, title, { state: 'needs', ask: `${title} Which gravel for the path?`, options: [{ label: 'Grey' }, { label: 'Red' }], askId, needsAt: iso(70), reply: 'Grey drains better.', replyAt: iso(70), reply_by: 'agent', ...over })

  it('a decision answered there is not asked again', async () => {
    await popUp(true)
    const beds = await node('Beds decide')
    await writeThreads(beds, [
      asks('th-d10001', 'Which gravel?', 'ak-0000d10001'),
      asks('th-d10002', 'The path to the shed', 'ak-0000d10002', { createdAt: iso(200) }),
      asks('th-d10003', 'Gravel once more', 'ak-0000d10003'),
    ])
    for (const id of ['th-d10001', 'th-d10003']) await merge(beds, id, 'th-d10002', { decision: 'same' })
    // Not answered yet: the one that comes back asks still, by the id it had.
    expect((await undoMerge(beds, 'th-d10002', 'th-d10003')).status).toBe(200)
    expect(await stored(beds, 'th-d10003')).toMatchObject({ state: 'needs', askId: 'ak-0000d10003' })
    const answered = await api('POST', `/tasks/${beds.id}/threads`, { text: 'Grey', thread: 'th-d10002', answers: { ask_id: 'ak-0000d10002' } })
    expect(answered.status, JSON.stringify(answered.json)).toBeLessThan(300)
    expect((await undoMerge(beds, 'th-d10002', 'th-d10001')).status).toBe(200)
    const back = await stored(beds, 'th-d10001')
    expect(back).toMatchObject({ state: 'working', title: 'Which gravel?' })
    expect(back?.options).toBeUndefined()
    expect((await stored(beds, 'th-d10002'))?.messages.map((m) => m.text)).toEqual(['The path to the shed', 'Grey'])
  }, 60_000)

  it('a question answered there is not new or worked on again', async () => {
    const beds = await node('Beds ask')
    await writeThreads(beds, [
      thread('th-d20001', 'When do we prune?', { state: 'new', messages: [said('th-d20001', 'When do we prune?', { answer: undefined })] }),
      thread('th-d20002', 'The apple trees'),
    ])
    await merge(beds, 'th-d20001', 'th-d20002')
    await setThreadAnswers(beds.id, new Map([['tm-d2000101', { text: 'In February, before the buds.', at: new Date().toISOString() }]]))
    expect((await undoMerge(beds, 'th-d20002', 'th-d20001')).status).toBe(200)
    expect(await stored(beds, 'th-d20001')).toMatchObject({ state: 'answered', messages: [{ answer: { text: 'In February, before the buds.' } }] })
  }, 60_000)
})

/** A thread with two messages of his, each answered, and a summary; every message with its number. */
const two = (id: string, title: string) => thread(id, title, { state: 'answered', messages: [said(id, title), said(id, `${title} again`, { id: `tm-${id.slice(3)}02`, at: iso(60), answer: { text: `Again: ${title}`, at: iso(55) } })] })
const split = async (at: Node, id: string, message: string, into?: string) => {
  const r = await api<{ thread?: { id: string } }>('POST', `/tasks/${at.id}/threads/${id}/split`, { message, ...(into ? { merge_into: into } : {}) }, at.sid)
  expect(r.status, JSON.stringify(r.json)).toBe(201 - (into ? 1 : 0))
  return r.json.thread!.id
}
/** Press the Undo the list offers on `id` of this kind. */
const press = async (at: Node, id: string, kind: string, of?: string) => {
  const c = (await row(at, id)).undoable?.find((x) => x.kind === kind && (!of || x.thread === of))
  expect(c, `the list offers the ${kind} on ${id}`).toBeDefined()
  const r = await undo(at, id, c!)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
}

describe('Undos in another order than the changes', () => {
  for (const cross of [false, true]) {
    const p = cross ? 'f2' : 'f1'
    it(`a message split out of a merged thread goes to its own thread once the merge is undone first${cross ? ', across two tasks' : ''}`, async () => {
      await popUp(true)
      const beds = await node(`Beds order ${cross}`), shed = cross ? await node(`Shed order ${cross}`) : beds
      const [A, K] = [`th-${p}0001`, `th-${p}0002`]
      await writeThreads(beds, cross ? [two(A, 'Compost')] : [two(A, 'Compost'), two(K, 'Tools')])
      if (cross) await writeThreads(shed, [two(K, 'Tools')])
      await numbered(beds, [A]); await numbered(shed, [K])
      // His reply to that thread's own words: its reply-to names them there again after the Undo.
      expect((await api('POST', `/tasks/${beds.id}/threads`, { text: 'Two loads or three?', thread: A, re: `tm-${p}000102` })).status).toBeLessThan(300)
      const was = [held(await stored(beds, A)), held(await stored(shed, K))]
      await merge(beds, A, K)
      const S = await split(shed, K, `tm-${p}000102`)
      await press(shed, K, 'merge', A)
      expect((await stored(beds, A))?.messages.map((m) => m.id)).not.toContain(`tm-${p}000102`)
      await press(shed, S, 'split')
      expect(held(await stored(beds, A))).toEqual(was[0])
      expect(held(await stored(shed, K))).toEqual(was[1])
      expect((await row(shed, K)).undoable).toBeUndefined()
    }, 60_000)
  }

  it('a message moved out of a thread merged since goes with that merge, and home with its Undo', async () => {
    const beds = await node('Beds order move')
    const [X, K, Y] = ['th-f30001', 'th-f30002', 'th-f30003']
    await writeThreads(beds, [two(X, 'Hoses'), two(K, 'Taps'), two(Y, 'Water')])
    await numbered(beds, [X, K, Y])
    const was = await Promise.all([X, K, Y].map(async (id) => held(await stored(beds, id))))
    await split(beds, X, 'tm-f3000102', K)
    await merge(beds, X, Y)
    await press(beds, K, 'take', X)
    expect((await stored(beds, Y))?.messages.find((m) => m.id === 'tm-f3000102')).toMatchObject({ mergedFrom: X })
    await press(beds, Y, 'merge', X)
    expect(await Promise.all([X, K, Y].map(async (id) => held(await stored(beds, id))))).toEqual(was)
  }, 60_000)

  // The clock stands still but where a case moves it, so each case is the same on every run.
  describe('at fixed times', () => {
    const START = Date.now() + 3_600_000
    let k = 0
    beforeAll(async () => { await popUp(true); vi.useFakeTimers({ toFake: ['Date'], now: START }) })
    afterAll(() => { vi.useRealTimers() })
    const garden = async () => {
      k += 1
      vi.setSystemTime(START + k * 60_000)
      const beds = await node(`Beds times ${k}`), at = Date.now()
      const [X, K, Y] = [1, 2, 3].map((i) => `th-d0${String(k).padStart(2, '0')}0${i}`) as [string, string, string]
      await writeThreads(beds, [two(X, 'Hoses'), two(K, 'Taps'), two(Y, 'Water')])
      await numbered(beds, [K, Y, X])
      // A live server reads the clock again before it files a reply: 1 ms after the time of the words it says.
      const later = (r: { from?: string; filedAt?: string }) => (r.from === 'summary' ? { ...r, filedAt: new Date(at + 1).toISOString() } : r)
      await writeThreads(beds, (await readThreads(beds.id)).threads.map((t) => ({ ...t, messages: t.messages.map((m) => ({ ...m, replies: (m as { replies?: object[] }).replies?.map(later) })) }) as unknown as OrgThread))
      const all = () => Promise.all([X, K, Y].map(async (id) => held(await stored(beds, id))))
      return { beds, X, K, Y, all, was: await all(), go: (ms: number) => { vi.setSystemTime(at + ms) } }
    }
    for (const gap of [-1, 0, 1]) it(`a message moved out, its thread merged ${gap} ms after: both Undos give back every message, and no copy`, async () => {
      const g = await garden()
      g.go(5_000); await split(g.beds, g.X, `tm-${g.X.slice(3)}02`, g.K)
      g.go(5_000 + gap); await merge(g.beds, g.X, g.Y)
      g.go(9_000); await press(g.beds, g.K, 'take', g.X)
      await press(g.beds, g.Y, 'merge', g.X)
      expect(await g.all()).toEqual(g.was)
    }, 60_000)
    for (const gap of [0, 1]) it(`a thread merged ${gap} ms after its own last reply was filed takes that reply home`, async () => {
      const g = await garden()
      g.go(1 + gap); await merge(g.beds, g.X, g.Y)
      g.go(9_000); await press(g.beds, g.Y, 'merge', g.X)
      expect(await g.all()).toEqual(g.was)
    }, 60_000)
  })

  it('two merges with words left open, the older undone first: the kept thread reads as before both', async () => {
    const beds = await node('Beds order notes')
    const [A, B, K] = ['th-f40001', 'th-f40002', 'th-f40003']
    await writeThreads(beds, [two(A, 'Compost'), two(B, 'Paint'), two(K, 'Tools')])
    await numbered(beds, [A, B, K])
    const was = await Promise.all([A, B, K].map(async (id) => held(await stored(beds, id))))
    await merge(beds, A, K, { left_open: 'The compost is not paid.' })
    await merge(beds, B, K, { left_open: 'The paint is not dry.' })
    await press(beds, K, 'merge', A)
    await press(beds, K, 'merge', B)
    expect(await Promise.all([A, B, K].map(async (id) => held(await stored(beds, id))))).toEqual(was)
    expect(JSON.stringify((await readThreads(beds.id)).threads)).not.toMatch(/not paid|not dry/)
  }, 60_000)

  it('a thread moved here by hand and merged into another task comes back with that move to undo; a thread under a merged parent keeps the parent it had', async () => {
    const [beds, shed] = [await node('Beds hops'), await node('Shed hops')]
    const [A, K, P, Q, C] = ['th-f50001', 'th-f50002', 'th-f50003', 'th-f50004', 'th-f50005']
    await writeThreads(beds, [two(A, 'Compost')])
    await writeThreads(shed, [two(P, 'Fences'), two(Q, 'Gates'), two(C, 'Hinges')])
    const roof = await node('Roof hops')
    await writeThreads(roof, [two(K, 'Tools')])
    expect((await api('POST', `/tasks/${beds.id}/threads/${A}/move`, { to: shed.id }, beds.sid)).status).toBe(200)
    await merge(shed, A, K)
    await press(roof, K, 'merge', A)
    expect((await stored(shed, A))?.movedFrom).toMatchObject({ task: beds.id })
    await press(shed, A, 'move')
    expect(await stored(beds, A)).toMatchObject({ messages: [{ id: 'tm-f5000101' }, { id: 'tm-f5000102' }] })
    for (const parent of [Q, P]) expect((await api('PATCH', `/tasks/${shed.id}/threads/${C}`, { branch_of: parent }, shed.sid)).status).toBe(200)
    await merge(shed, P, K)
    await press(roof, K, 'merge', P)
    expect((await stored(shed, C))?.branchBefore).toMatchObject({ to: P, was: { id: Q } })
  }, 60_000)
})

describe('what he acknowledged on the kept thread', () => {
  it('counts on the thread that comes back: it is done, as if he had acknowledged it there', async () => {
    const beds = await node('Beds acks')
    await writeThreads(beds, [two('th-f60001', 'Compost'), two('th-f60002', 'Tools')])
    await numbered(beds, ['th-f60001', 'th-f60002'])
    await merge(beds, 'th-f60001', 'th-f60002')
    type Named = { req?: number; mergedFrom?: string; replies?: Array<{ name: string; acted?: unknown }> }
    const names = ((await stored(beds, 'th-f60002'))!.messages as unknown as Named[]).filter((m) => m.mergedFrom).flatMap((m) => (m.replies ?? []).filter((r) => !r.acted).map((r) => ({ req: m.req!, name: r.name })))
    expect(names.length).toBeGreaterThan(0)
    expect((await api('PATCH', `/tasks/${beds.id}/threads/th-f60002`, { ack_replies: names })).status).toBe(200)
    expect((await stored(beds, 'th-f60002'))?.closed).toBeUndefined()
    await press(beds, 'th-f60002', 'merge', 'th-f60001')
    expect((await stored(beds, 'th-f60001'))?.closed).toMatchObject({ how: 'acked', by: 'human' })
  }, 60_000)
})

describe('what a merge keeps', () => {
  it('grows with the words it moved, not with the summary it was added to', async () => {
    const beds = await node('Beds size')
    const words = (k: number) => `Load ${k}. ${'The compost is spread on the north beds. '.repeat(49)}`.slice(0, 2000)
    const ids = Array.from({ length: 24 }, (_, k) => `th-f7${String(k).padStart(4, '0')}`)
    await writeThreads(beds, ids.map((id, k) => thread(id, `Load ${k}`, { state: 'answered', reply: words(k), replyAt: iso(70), reply_by: `task:${beds.id}` })))
    const kept = ids[0]!, was = held(await stored(beds, kept))
    const sizes: number[] = []
    for (const id of ids.slice(1)) { await merge(beds, id, kept); sizes.push(JSON.stringify((await stored(beds, id))!.mergeKept).length) }
    expect(Math.max(...sizes), `bytes of each record: ${sizes.join(' ')}`).toBeLessThan(2 * Math.min(...sizes))
    // Read back through all of them, the oldest first.
    for (const id of ids.slice(1)) await press(beds, kept, 'merge', id)
    expect(held(await stored(beds, kept))).toMatchObject({ ...was, tno: expect.any(Number), messages: [[`tm-${kept.slice(3)}01`, 1, 'Load 0', 'About Load 0', undefined, expect.anything()]] })
  }, 60_000)
})

describe('who hears of it', () => {
  it('each Undo is a line of its own, and with a thread that goes back both tasks are told', async () => {
    const [beds, shed] = [await node('Beds told'), await node('Shed told')]
    await writeThreads(beds, [thread('th-e10001', 'Twine'), thread('th-e10002', 'Stakes'), thread('th-e10003', 'What the garden orders'), thread('th-e10004', 'Gloves')])
    await writeThreads(shed, [thread('th-e10005', 'What the shed needs')])
    await merge(beds, 'th-e10001', 'th-e10003')
    await merge(beds, 'th-e10002', 'th-e10003')
    await merge(beds, 'th-e10004', 'th-e10005')
    for (const id of ['th-e10001', 'th-e10002']) expect((await undoMerge(beds, 'th-e10003', id)).status).toBe(200)
    expect((await undoMerge(shed, 'th-e10005', 'th-e10004')).status).toBe(200)
    const lines = (at: Node) => ridingKeys(at.sid).filter((k) => k.includes('undo:')).map((k) => ridingLine(at.sid, k) ?? '')
    for (const id of ['th-e10001', 'th-e10002', 'th-e10004']) expect(lines(beds).some((l) => l.includes(`your merge of ${id} into`)), id).toBe(true)
    expect(lines(beds).find((l) => l.includes('th-e10004'))).toContain('is back on your Threads')
    expect(lines(shed)).toEqual([expect.stringContaining('Thread th-e10004 "Gloves" left your Threads')])
  }, 60_000)
})
