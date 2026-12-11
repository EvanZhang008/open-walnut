/**
 * His follow-up on an open thread's matter joins that card (experiment threads_followup_joins,
 * src/core/org/thread-followup-joins.ts), on a real server and the real card-line path
 * (tests/helpers/reply-card-flow.ts): he types, the CLI takes the line, the Stop hook asks, the turn
 * ends, and the node's own thread_update reaches the PATCH route.
 *
 *   1. the reply's bare under= on the thread his message opened is that thread's merge: one card,
 *      his words on it, the session told once with the split that undoes it;
 *   2. under= with apart="<why>" (a separate piece of work) keeps its branch;
 *   3. thread_update branch_of goes the way merge_into goes: joined at once, and the Stop check does
 *      not ask again to place the placed thread;
 *      With its answer in the same call, the answer goes onto the card with the join (carry);
 *   4. branch_of with separate_reason keeps the branch, and branch_of "" takes it out with nothing
 *      joined later;
 *   5. switch off: under= hangs it under, as before.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, the model's reads. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-followup-joins-e2e', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing here: the session's doors are what is watched.
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async () => {},
}))

import { readThreads } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { followUpJoinsNow, threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { FOLLOW_UP_JOINED_LOG } from '../../src/core/org/thread-followup-joins.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { log } from '../../src/logging/index.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f011'
const joinedRows = (id: string) => vi.mocked(log.task.info).mock.calls.filter(([m, d]) => m === FOLLOW_UP_JOINED_LOG && (d as { threadId?: string }).threadId === id).map(([, d]) => d as Record<string, unknown>)

async function switches(joins: boolean): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: true, threads_followup_joins: joins })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(true); expect(followUpJoinsNow()).toBe(joins) }, { timeout: 5000 })
}
const thread = async (id: string) => (await readThreads(flow.taskId)).threads.find((t) => t.id === id)!
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`
/** A thread_update as the node's own session sends it (its session id names it). */
async function nodeUpdate(id: string, body: Record<string, unknown>): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}

let bed = ''

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  vi.spyOn(log.task, 'info')
  // The judge never reads a thread as one to join or hang: only the session's doors place here.
  setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} UNSURE: not read`).join('\n'))
  await startFlow({ sid: SID, title: 'Vegetable bed helper', project: 'Allotment' })
  await switches(true)
  const { rows, id } = await asks('How deep should I dig the new carrot bed?')
  bed = id
  const reply = `Two spades deep, and take the stones out.\n\n${line(bed, ' title="Carrot bed digging"')}`
  expect((await stopHook(reply)).decision).toBeUndefined()
  await turnEnds(rows, reply)
  await settled(bed)
}, 60_000)
afterAll(async () => {
  setAuditReadOverride('join', null)
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('his follow-up on the carrot bed joins its card', () => {
  it('1. a bare under= is the merge: one card, his words on it, told once with the split', async () => {
    const { rows, id } = await asks('And should I add sand to that bed?')
    const words = (await thread(id)).messages[0]!.id
    const reply = `Yes, a bucket per metre keeps the roots straight.\n\n${line(id, ` title="Sand for carrots" under="${bed}"`)}`
    expect((await stopHook(reply)).decision).toBeUndefined()
    await turnEnds(rows, reply)
    await vi.waitFor(async () => expect((await thread(id)).mergedInto?.id).toBe(bed), { timeout: 20_000, interval: 200 })
    const card = await thread(bed)
    expect(card.messages.map((m) => m.id)).toContain(words)
    expect(card.branchOf).toBeUndefined()
    expect((await readThreads(flow.taskId)).threads.filter((t) => t.branchOf?.id === bed)).toEqual([])
    expect(joinedRows(id)).toEqual([expect.objectContaining({ into: bed, door: 'session', writer: `task:${flow.taskId}` })])
    expect(ridingLine(SID, `thread-followup-joins:${id}`)).toContain(`thread_split`)
  }, 90_000)

  it('2. under= with apart="<why>" is a separate piece of work: it hangs under the card', async () => {
    const { rows, id } = await asks('Can you also order the seed for the bed?')
    const reply = `Ordered two packets of an early variety.\n\n${line(id, ` title="Carrot seed order" under="${bed}" apart="placing an order with the seed shop"`)}`
    expect((await stopHook(reply)).decision).toBeUndefined()
    await turnEnds(rows, reply)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(bed), { timeout: 20_000, interval: 200 })
    expect((await thread(id)).mergedInto).toBeUndefined()
    expect(joinedRows(id)).toEqual([])
    await settled(id)
  }, 90_000)

  it('3. thread_update branch_of goes the way merge_into goes, and the Stop check does not ask to place it again', async () => {
    const { rows, id } = await asks('How far apart do the rows go?')
    const r = await nodeUpdate(id, { branch_of: bed })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.merged).toBe(id)
    expect(r.json.thread.id).toBe(bed)
    expect((await thread(id)).mergedInto?.id).toBe(bed)
    const reply = `A hand's width between rows.\n\n${line(bed)}`
    const stop = await stopHook(reply)
    expect(stop.reason ?? '').not.toContain(`thread ${id}`)
    expect(stop.decision, stop.reason).toBeUndefined()
    await turnEnds(rows, reply)
    expect(joinedRows(id)).toEqual([expect.objectContaining({ into: bed, door: 'session' })])
  }, 90_000)

  it('3b. thread_update with its answer and branch_of: the answer goes onto the carrot bed card with the join', async () => {
    const { rows, id } = await asks('Do carrots need a lot of water in that bed?')
    const r = await nodeUpdate(id, { reply: 'Water deeply once a week; shallow watering splits the roots.', branch_of: bed })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    expect(r.json.merged).toBe(id)
    expect((await thread(id)).mergedInto?.id).toBe(bed)
    expect((await thread(bed)).reply ?? '').toContain('Water deeply once a week')
    await turnEnds(rows, `Once a week is enough.\n\n${line(bed)}`)
  }, 90_000)

  it('4. branch_of with separate_reason keeps the branch; branch_of "" takes it out, and nothing joins it later', async () => {
    const { rows, id } = await asks('Could you build a frame to keep carrot fly off?')
    const kept = await nodeUpdate(id, { branch_of: bed, separate_reason: 'building a mesh frame is its own job' })
    expect(kept.status, JSON.stringify(kept.json)).toBe(200)
    expect((await thread(id)).branchOf?.id).toBe(bed)
    const out = await nodeUpdate(id, { branch_of: '' })
    expect(out.status, JSON.stringify(out.json)).toBe(200)
    expect((await thread(id)).branchOf).toBeUndefined()
    await turnEnds(rows, `I will sketch the frame first.\n\n${line(id, ' title="Carrot fly frame" apart="a frame to build, not the digging"')}`)
    await settled(id)
    const t = await thread(id)
    expect(t.mergedInto).toBeUndefined()
    expect(t.branchOf).toBeUndefined()
    expect(joinedRows(id)).toEqual([])
  }, 90_000)

  it('5. switch off: a bare under= hangs it under the card, as before', async () => {
    await switches(false)
    try {
      const { rows, id } = await asks('When do I thin the seedlings?')
      const reply = `When they are a finger tall.\n\n${line(id, ` title="Thinning seedlings" under="${bed}"`)}`
      await turnEnds(rows, reply)
      await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(bed), { timeout: 20_000, interval: 200 })
      expect((await thread(id)).mergedInto).toBeUndefined()
      expect(joinedRows(id)).toEqual([])
    } finally { await switches(true) }
  }, 90_000)
})
