/**
 * Threads under a parent on a real server (experiment threads_layers; core/org/thread-layers.ts,
 * routes src/web/routes/org-threads-v1.ts and thread-parents-v1.ts, ops thread_update, thread_create
 * and thread_parent):
 *
 *   1. off, no parent is written (a move, a named parent, a new thread under one: 409, nothing
 *      written), and a parent stored while on is kept and nothing reads it: the list carries no `parent`;
 *   2. on, the user moves a thread under another (PATCH branch_of): recorded `by: human`, `via: moved`,
 *      and the list carries `parent` { id, title, named }, the top of its chain, on each branch; a
 *      branch of a branch hangs under it (any depth: thread-layers-depth.test.ts); a cycle is refused 409; take out ("") and an exact Undo;
 *   3. the lead's session names the thread a new one branched from (thread_create's branch_of) and
 *      names a parent over two siblings (thread_parent), renames it: `by: task:<lead>`, `via: said`;
 *   4. a split puts the new thread under its source; a merge hands the merged thread's branches to
 *      the thread it went into; a split that takes back out a message a merge brought in undoes that
 *      merge, so its thread stands alone (and with the layers off nothing hangs under anything);
 *   5. the counts (`shown_count`) are what they are without layers.
 * Only the Claude CLI is mocked (no CLI runs). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-layers'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { executeOp } from '../../src/ops/index.js'

const LEAD_SID = '77777777-6666-4777-8888-999999999999'
let base = ''
let leadId = ''

type Listed = OrgThread & { parent?: { id: string; title: string; named: boolean } }

async function api(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => null) }
}
const threadsPath = () => `/api/v1/tasks/${leadId}/threads`
async function list(): Promise<{ threads: Listed[]; shown_count: number }> {
  const r = await api('GET', threadsPath())
  expect(r.status).toBe(200)
  return r.json
}
const byId = async (id: string) => (await list()).threads.find((t) => t.id === id)!
/** His words, filed as a new thread of their own. */
async function ask(text: string): Promise<OrgThread> {
  const r = await api('POST', threadsPath(), { text })
  expect(r.status).toBe(201)
  return r.json.thread
}
const patch = (id: string, body: unknown, sid?: string) => api('PATCH', `${threadsPath()}/${id}`, body, sid)
const setLayers = async (on: boolean) => expect((await api('PUT', '/api/config', { experimental: { threads_layers: on } })).status).toBe(200)

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await ensureProjectLead('Garden')).id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'stopped' })
})

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('Threads under a parent', () => {
  let beds: OrgThread
  let soil: OrgThread
  let edging: OrgThread

  it('off: no parent is written, and a stored parent is kept and not read', async () => {
    await setLayers(false)
    beds = await ask('Plan the raised beds for spring')
    soil = await ask('Which soil for the raised beds')
    // Off, every write of a parent is refused with nothing written (2026-12-02 review).
    const refused = await patch(soil.id, { branch_of: beds.id })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.json)).toMatch(/threads_layers/)
    expect((await byId(soil.id)).branchOf).toBeUndefined()
    expect((await api('POST', `/api/v1/tasks/${leadId}/thread-parents`, { name: 'Beds', threads: [soil.id] }, LEAD_SID)).status).toBe(409)
    // A new thread opens all the same, with no parent, and its answer says so (2026-12-28).
    const trellis = await api('POST', `${threadsPath()}/open`, { title: 'Bed trellis', text: 'The trellis for the beds is up.', reply: 'The trellis for the beds is up.', from: 'node', state: 'answered', branch_of: beds.id }, LEAD_SID)
    expect([trellis.status, trellis.json.thread.branchOf, trellis.json.card_note]).toEqual([201, undefined, expect.stringMatching(/^Not under th-.*threads_layers/)])
    // Written while on, then off: kept, never read.
    await setLayers(true)
    const r = await patch(soil.id, { branch_of: beds.id })
    expect(r.status).toBe(200)
    expect(r.json.thread.branchOf).toMatchObject({ id: beds.id, by: 'human', via: 'moved' })
    await setLayers(false)
    const shown = await byId(soil.id)
    expect(shown.parent).toBeUndefined()
    expect(shown.branchOf?.id).toBe(beds.id)
  })

  it('on: the list carries each branch\'s root as its parent; a branch of a branch; no cycle; take out and an exact Undo', async () => {
    await setLayers(true)
    expect((await byId(soil.id)).parent).toEqual({ id: beds.id, title: beds.title, named: false })
    edging = await ask('Edging for the beds: wood or steel')
    // Under the branch: stored under it, and served with the top of its chain as `parent` (older clients draw one level).
    expect((await patch(edging.id, { branch_of: soil.id })).json.thread.branchOf.id).toBe(soil.id)
    expect((await byId(edging.id)).parent?.id).toBe(beds.id)
    // The parent under its own branch: refused, nothing written.
    const cycle = await patch(beds.id, { branch_of: soil.id })
    expect(cycle.status).toBe(409)
    expect(JSON.stringify(cycle.json)).toMatch(/never hangs under its own branch/)
    expect((await byId(beds.id)).branchOf).toBeUndefined()
    // Take out, then the Undo the card's toast sends (the same parent again).
    const before = (await byId(edging.id)).branchOf
    expect((await patch(edging.id, { branch_of: '' })).json.thread.branchOf).toBeUndefined()
    expect((await byId(edging.id)).parent).toBeUndefined()
    expect((await patch(edging.id, { branch_of: before!.id })).status).toBe(200)
    expect((await byId(edging.id)).parent?.id).toBe(beds.id)
    // A bad id is refused with the fix named.
    expect((await patch(edging.id, { branch_of: 'nope' })).status).toBe(400)
  })

  it('the lead\'s session names a branch when it opens one, names a parent over siblings, renames it', async () => {
    const opened = await api('POST', `${threadsPath()}/open`, { title: 'Bed watering timer', text: 'The timer for the raised beds is in: it waters at six.', reply: 'The timer for the raised beds is in: it waters at six.', from: 'node', state: 'answered', branch_of: beds.id }, LEAD_SID)
    expect(opened.status).toBe(201)
    expect(opened.json.thread.branchOf).toMatchObject({ id: beds.id, by: `task:${leadId}`, via: 'said' })
    // His Undo of a move puts back who hung it there (branch_was), never a move of his.
    const said = opened.json.thread.branchOf
    expect((await patch(opened.json.thread.id, { branch_of: '' })).status).toBe(200)
    const undone = await patch(opened.json.thread.id, { branch_of: beds.id, branch_was: { by: said.by, at: said.at, via: said.via } })
    expect(undone.json.thread.branchOf).toMatchObject({ id: beds.id, by: `task:${leadId}`, at: said.at, via: 'said' })
    // Under a closed thread: refused in the open's own write, no card left behind. Under an open one below it: taken.
    const shed = await ask('Paint the shed')
    const shedDoor = await ask('Shed door colour')
    expect((await patch(shedDoor.id, { branch_of: shed.id })).status).toBe(200)
    expect((await patch(shed.id, { close: 'dropped' })).status).toBe(200)
    // Moved out from under the closed one, then his Undo: it is back there, closed parent or not; a move there is still refused.
    const door = (await list()).threads.find((t: { id: string }) => t.id === shedDoor.id).branchOf
    expect((await patch(shedDoor.id, { branch_of: '' })).status).toBe(200)
    expect((await patch(shedDoor.id, { branch_of: shed.id })).status).toBe(409)
    expect((await patch(shedDoor.id, { branch_of: shed.id, branch_was: { by: door.by, at: door.at, via: door.via } })).json.thread.branchOf).toEqual(door)
    const hinges = (target: string) => api('POST', `${threadsPath()}/open`, { title: 'Shed hinges', text: 'The shed hinges are in.', reply: 'The shed hinges are in.', from: 'node', state: 'answered', branch_of: target }, LEAD_SID)
    const r = await hinges(shed.id)
    expect([r.status, r.json.thread.branchOf, r.json.card_note]).toEqual([201, undefined, expect.stringContaining('is closed')])
    expect((await hinges(shedDoor.id)).json.thread.branchOf.id).toBe(shedDoor.id)
    // A parent named over two siblings of one matter.
    const seeds = await ask('Order the tomato seeds')
    const bulbs = await ask('Order the tulip bulbs')
    const named = await api('POST', `/api/v1/tasks/${leadId}/thread-parents`, { name: 'Spring orders', threads: [seeds.id, bulbs.id] }, LEAD_SID)
    expect(named.status).toBe(201)
    const pid = named.json.parent.id as string
    expect(pid).toMatch(/^th-/)
    expect((await byId(seeds.id)).parent).toEqual({ id: pid, title: 'Spring orders', named: false })
    const renamed = await api('PATCH', `/api/v1/tasks/${leadId}/thread-parents/${pid}`, { name: 'Orders for spring' })
    expect(renamed.status).toBe(200)
    expect((await byId(bulbs.id)).parent?.title).toBe('Orders for spring')
    expect((await byId(bulbs.id)).branchOf?.by).toBe('human')
    // A thread moved under the named parent by id, by the user.
    const pots = await ask('Order clay pots')
    expect((await patch(pots.id, { branch_of: pid })).json.thread.branchOf).toMatchObject({ id: pid, name: 'Orders for spring' })
    // An unknown named parent: refused.
    expect((await api('PATCH', `/api/v1/tasks/${leadId}/thread-parents/tp-000000000000`, { name: 'x' })).status).toBe(404)
  })

  it('a split hangs under its source; a merge hands the branches to the thread it went into', async () => {
    // His second message filed under the beds thread, then split out.
    const filed = await api('POST', threadsPath(), { text: 'also the shed roof leaks', thread: beds.id })
    expect(filed.status).toBe(200)
    const split = await api('POST', `${threadsPath()}/${beds.id}/split`, { message: filed.json.message.id, keep_open: true })
    expect(split.status).toBe(201)
    expect(split.json.thread.branchOf).toMatchObject({ id: beds.id, via: 'split' })
    // A second beds thread with a branch of its own merges into the first.
    const bedsAgain = await ask('Raised beds again: the north side')
    const north = await ask('North bed shade cloth')
    expect((await patch(north.id, { branch_of: bedsAgain.id })).status).toBe(200)
    expect((await patch(bedsAgain.id, { merge_into: beds.id, left_open: 'none' })).status).toBe(200)
    expect((await byId(north.id)).parent?.id).toBe(beds.id)
  })

  it('a split that takes back out what a merge put in undoes it: the new thread stands alone; a split of its own message still hangs under it', async () => {
    const asLead = { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: LEAD_SID } as const
    const peas = await ask('Sow the peas along the fence')
    const hose = await ask('The garden hose has a split in it')
    const hoseMsg = hose.messages[0]!.id
    expect((await patch(hose.id, { merge_into: peas.id, left_open: 'none' })).status).toBe(200)
    expect((await byId(peas.id)).messages.find((m) => m.id === hoseMsg)?.mergedFrom).toBe(hose.id)
    const undo = await executeOp('thread_split', { id: peas.id, message: hoseMsg, keep_open: true }, asLead)
    expect(undo.ok, JSON.stringify(undo)).toBe(true)
    expect(JSON.stringify(undo)).not.toContain('hangs under')
    const back = (await list()).threads.find((t) => t.id !== peas.id && t.messages.some((m) => m.id === hoseMsg))!
    expect(back.branchOf).toBeUndefined()
    expect(back.parent).toBeUndefined()
    // Out on its own, the message is that thread's own: a split of it later is no undo.
    expect(back.messages[0]!.mergedFrom).toBeUndefined()
    // His second message filed straight into the thread (no merge): its split hangs under it, and the answer says so.
    const filed = await api('POST', threadsPath(), { text: 'and the fence posts lean', thread: peas.id })
    const plain = await executeOp('thread_split', { id: peas.id, message: filed.json.message.id, keep_open: true }, asLead)
    expect(plain.ok, JSON.stringify(plain)).toBe(true)
    expect(JSON.stringify(plain)).toContain(`It hangs under ${peas.id} as another question of its matter.`)
    const under = (await list()).threads.find((t) => t.messages.some((m) => m.id === filed.json.message.id))!
    expect(under.branchOf).toMatchObject({ id: peas.id, via: 'split' })
  })

  it('after two merges in a row, a split of either moved message undoes its merge: it stands alone', async () => {
    const shed = await ask('Paint the tool shed green')
    const brush = await ask('Buy a wide paint brush')
    const ladder = await ask('Borrow the long ladder')
    const ladderMsg = ladder.messages[0]!.id
    const brushMsg = brush.messages[0]!.id
    // The ladder thread into the brush thread, then that one into the shed thread.
    expect((await patch(ladder.id, { merge_into: brush.id, left_open: 'none' })).status).toBe(200)
    expect((await patch(brush.id, { merge_into: shed.id, left_open: 'none' })).status).toBe(200)
    for (const message of [ladderMsg, brushMsg]) {
      const split = await api('POST', `${threadsPath()}/${shed.id}/split`, { message, keep_open: true })
      expect(split.status).toBe(201)
      expect(split.json.thread.branchOf, message).toBeUndefined()
    }
  })

  it('with the layers off a split hangs under nothing, an undo or not, as before', async () => {
    await setLayers(false)
    try {
      const rake = await ask('Buy a new leaf rake')
      const gate = await ask('The side gate squeaks')
      expect((await patch(gate.id, { merge_into: rake.id, left_open: 'none' })).status).toBe(200)
      const own = await api('POST', threadsPath(), { text: 'a wide one, for the lawn', thread: rake.id })
      for (const message of [gate.messages[0]!.id, own.json.message.id]) {
        const split = await api('POST', `${threadsPath()}/${rake.id}/split`, { message, keep_open: true })
        expect(split.status).toBe(201)
        expect(split.json.thread.branchOf).toBeUndefined()
      }
    } finally {
      await setLayers(true)
    }
  })

  it('counts are threads: shown_count is the same with the layers off', async () => {
    const on = (await list()).shown_count
    await setLayers(false)
    expect((await list()).shown_count).toBe(on)
    await setLayers(true)
  })
})
