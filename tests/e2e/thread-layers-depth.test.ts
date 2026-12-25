/**
 * Threads nest without limit, through a real server (experiments threads_layers and
 * threads_conversation_status; src/core/org/thread-layers.ts, thread-layers-served.ts):
 *   1. four levels stored as written, each answer with `branchOf` (the thread right above) and, for a
 *      client that draws one level, `parent` and `rootOf` (the top); a move under itself or anything
 *      below it is refused, naming why, with nothing written;
 *   2. an answer at the bottom reads Need you to read on every thread above it, on the list, on one
 *      thread, on a write's own answer and with only the open threads listed; the node's Done over it
 *      stays read, then WIP; his Snooze of the top is Wait for all of it until it is taken off;
 *   3. a parent named over threads is a thread: Done once all are, still there when the last leaves,
 *      a parent of parents, renamed;
 *   4. a named parent stored by an older release (`tp-...` on its branches) reads as before, becomes a
 *      thread at the next write, and its old id still names it;
 *   5. the switch off: nothing of it is served, and what is stored stays.
 * Only the Claude CLI is absent (no session runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-layers-depth'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { conversationStatusNow } from '../../src/core/org/conversation-status-switch.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { LayerFields } from '../../src/core/org/thread-layers-served.js'
import { writeThreadsFor } from '../../src/core/org/threads-store.js'
import { executeOp } from '../../src/ops/index.js'

const SID = '88888888-7777-4888-9999-000000000014'
const asLead = { 'x-walnut-caller-sid': SID }
let base = ''
let lead = ''
type Served = OrgThread & LayerFields

async function api<T = any>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: T }> {
  const r = await fetch(`${base}${url}`, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: r.status, json: (await r.json().catch(() => ({}))) as T }
}
const threads = () => `/api/v1/tasks/${lead}/threads`
async function list(query = ''): Promise<Map<string, Served>> {
  const r = await api<{ threads: Served[] }>('GET', `${threads()}${query}`)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return new Map(r.json.threads.map((t) => [t.id, t]))
}
const one = async (id: string): Promise<Served> => (await api<{ thread: Served }>('GET', `${threads()}/${id}`)).json.thread
const patch = (id: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => api<{ thread: Served; code?: string }>('PATCH', `${threads()}/${id}`, body, headers)
const ask = async (text: string): Promise<Served> => {
  const r = await api<{ thread: Served }>('POST', threads(), { text })
  expect(r.status, JSON.stringify(r.json)).toBe(201)
  return r.json.thread
}
async function under(id: string, parent: string): Promise<Served> {
  const r = await patch(id, { branch_of: parent })
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  return r.json.thread
}
/** What a thread says in the Tree: the most urgent of itself and everything below it. */
const says = (t: Served | undefined) => t?.treeStatus ?? t?.status5?.thread
const words = (m: Map<string, Served>, ids: string[]) => ids.map((id) => says(m.get(id)))
/** What it says by itself: the one every list, group, count and older client reads. */
const own = (m: Map<string, Served>, ids: string[]) => ids.map((id) => m.get(id)?.status5?.thread)
async function switches(on: Record<string, boolean>): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: on })).status).toBe(200)
  const now: Record<string, () => boolean> = { threads_conversation_status: conversationStatusNow, threads_layers: threadsLayersNow, threads_requests: threadsRequestsNow }
  await vi.waitFor(() => { for (const [k, v] of Object.entries(on)) expect(now[k]!(), k).toBe(v) }, { timeout: 5000 })
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // threads_requests: each answer is kept under the message it answers, which is what a status is read from.
  await switches({ threads_requests: true, threads_conversation_status: true, threads_layers: true })
  lead = (await ensureProjectLead('Garden')).id
  await createSessionRecord(SID, lead, 'Garden', WALNUT_HOME)
}, 90_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('threads at any depth', () => {
  let garden: Served; let beds: Served; let soil: Served; let mix: Served
  const ids = () => [garden.id, beds.id, soil.id, mix.id]

  it('stores four levels as written; each thread says the one above it and the top; a move under anything below is refused', async () => {
    garden = await ask('Plan the garden for spring')
    beds = await ask('Where do the raised beds go')
    soil = await ask('Which soil for the raised beds')
    mix = await ask('How much compost in the soil')
    await under(beds.id, garden.id)
    // Bottom up: the compost goes under the soil first, then the soil under the beds with it.
    await under(mix.id, soil.id)
    const moved = await under(soil.id, beds.id)
    expect(moved.branchOf?.id).toBe(beds.id)
    expect(moved.rootOf).toEqual({ id: garden.id, name: garden.title })
    const all = await list()
    expect(ids().map((id) => all.get(id)!.branchOf?.id)).toEqual([undefined, garden.id, beds.id, soil.id])
    expect(ids().map((id) => all.get(id)!.rootOf?.id)).toEqual([undefined, garden.id, garden.id, garden.id])
    expect(all.get(mix.id)!.parent).toEqual({ id: garden.id, title: garden.title, named: false })
    for (const [id, to] of [[garden.id, mix.id], [beds.id, mix.id], [garden.id, beds.id]] as const) {
      const r = await patch(id, { branch_of: to })
      expect(r.status).toBe(409)
      expect(JSON.stringify(r.json)).toContain(`${to} hangs under ${id} already`)
    }
    expect((await patch(garden.id, { branch_of: garden.id })).status).toBe(400)
    const after = await list()
    expect(ids().map((id) => after.get(id)!.branchOf?.id), 'nothing written').toEqual([undefined, garden.id, beds.id, soil.id])
  })

  it('an answer at the bottom reads on every thread above it, in every answer; the Done over it reads what is below', async () => {
    expect(words(await list(), ids())).toEqual(['wip', 'wip', 'wip', 'wip'])
    const r = await patch(mix.id, { reply: 'A third of the mix, by volume.', state: 'answered' }, asLead)
    expect(r.json.thread.status5?.thread).toBe('read')
    expect(words(await list(), ids())).toEqual(['read', 'read', 'read', 'read'])
    // By itself each is still at work: the List groups, counts and names it by that one.
    expect(own(await list(), ids())).toEqual(['wip', 'wip', 'wip', 'read'])
    expect((await list()).get(mix.id), 'nothing more urgent below it: no second status').not.toHaveProperty('treeStatus')
    expect((await one(garden.id))).toMatchObject({ status5: { thread: 'wip' }, treeStatus: 'read' })
    // A write on the parent answers with the whole tree counted, as the reads do.
    expect((await patch(garden.id, { title: 'The spring garden' })).json.thread).toMatchObject({ status5: { thread: 'wip' }, treeStatus: 'read' })
    // The middle ones Done: still read above them, with only the open threads listed too.
    for (const id of [soil.id, beds.id]) expect((await patch(id, { close: 'dropped' })).status).toBe(200)
    expect(words(await list(), ids())).toEqual(['read', 'read', 'read', 'read'])
    expect(own(await list(), ids()), 'closed ones are Done by themselves').toEqual(['wip', 'done', 'done', 'read'])
    expect(says((await list('?open=1')).get(garden.id))).toBe('read')
    // He reads it, and asks on: the thread at the bottom is WIP again, and so is every Done above it.
    const head = (await one(mix.id)).messages[0]!
    expect((await patch(mix.id, { ack_replies: [{ req: head.req, name: head.replies!.at(-1)!.name }] })).status).toBe(200)
    expect((await api('POST', threads(), { text: 'And how much sand?', thread: mix.id })).status).toBe(200)
    expect(words(await list(), ids())).toEqual(['wip', 'wip', 'wip', 'wip'])
  })

  it('his Snooze of the top is on that thread alone, until it comes off', async () => {
    expect((await patch(garden.id, { snooze: '1h' })).status).toBe(200)
    expect(words(await list(), ids())).toEqual(['wait', 'wip', 'wip', 'wip'])
    expect(await one(mix.id)).not.toHaveProperty('treeStatus')
    expect((await patch(garden.id, { snooze: '' })).status).toBe(200)
    expect(words(await list(), ids())).toEqual(['wip', 'wip', 'wip', 'wip'])
  })

  it('a parent named over threads is a thread that only groups: Done when all are, kept when the last leaves, under a parent itself', async () => {
    const seeds = await ask('Order the tomato seeds'); const bulbs = await ask('Order the tulip bulbs')
    const named = await api('POST', `/api/v1/tasks/${lead}/thread-parents`, { name: 'Spring orders', threads: [seeds.id, bulbs.id] }, asLead)
    expect(named.status).toBe(201)
    const id = named.json.parent.id as string
    expect(named.json.threads.map((t: Served) => t.rootOf?.id)).toEqual([id, id])
    expect(words(await list(), [id])).toEqual(['wip'])
    await under(id, garden.id)
    expect((await list()).get(seeds.id)).toMatchObject({ branchOf: { id }, rootOf: { id: garden.id } })
    for (const t of [seeds, bulbs]) expect((await patch(t.id, { close: 'dropped' })).status).toBe(200)
    expect(words(await list(), [id])).toEqual(['done'])
    // Renamed by the op, by its own id.
    const renamed = await executeOp('thread_parent', { parent: id, name: 'Orders for spring' }, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SID } as never)
    expect(renamed.ok, JSON.stringify(renamed)).toBe(true)
    for (const t of [seeds, bulbs]) await under(t.id, '')
    const left = (await list()).get(id)!
    expect(left).toMatchObject({ title: 'Orders for spring', messages: [], status5: { thread: 'done', messages: {} } })
  })

  it('a named parent stored by an older release reads as before, then is a thread its old id still names', async () => {
    const tp = 'tp-abcdefabcdef'
    const hose = await ask('Where does the hose hang'); const taps = await ask('Which outdoor tap')
    // As an older release left it: stored with the switch off, so nothing here changes it on the way in.
    await switches({ threads_layers: false })
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === hose.id ? { ...t, branchOf: { id: tp, name: 'Water', by: 'agent' as const, at: t.createdAt, via: 'said' as const } } : t)) }, out: null }))
    expect((await one(hose.id)).parent, 'off: not served').toBeUndefined()
    await switches({ threads_layers: true })
    expect((await one(hose.id)).parent).toEqual({ id: tp, title: 'Water', named: true })
    const put = await under(taps.id, tp)
    const id = put.branchOf!.id
    expect(id).toMatch(/^th-/)
    const all = await list()
    expect(all.get(hose.id)!.branchOf).toMatchObject({ id, name: 'Water' })
    expect(all.get(id)).toMatchObject({ title: 'Water', status5: { thread: 'done' }, treeStatus: 'wip' })
    // One whose only thread is taken out by the first write there: it is a thread by then, Done.
    const gate = await ask('Which latch for the gate')
    await switches({ threads_layers: false })
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === gate.id ? { ...t, branchOf: { id: 'tp-abcdef000000', name: 'Gates', by: 'agent' as const, at: t.createdAt, via: 'said' as const } } : t)) }, out: null }))
    await switches({ threads_layers: true })
    await under(gate.id, '')
    const left = await list()
    expect(left.get(gate.id)!.branchOf).toBeUndefined()
    expect([...left.values()].find((t) => t.title === 'Gates')).toMatchObject({ group: true, status5: { thread: 'done' } })
  })

  it('off: no parent, root or status from below is served, and the depth stays stored', async () => {
    await switches({ threads_layers: false })
    const all = await list()
    expect(all.get(mix.id)!.branchOf?.id).toBe(soil.id)
    for (const t of all.values()) expect([t.parent, t.rootOf]).toEqual([undefined, undefined])
    expect(words(all, [beds.id]), 'its own Done, nothing below counted').toEqual(['done'])
    await switches({ threads_layers: true })
    expect((await list()).get(mix.id)!.rootOf?.id).toBe(garden.id)
  })
})
