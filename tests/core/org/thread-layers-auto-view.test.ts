/**
 * Walnut's own placements under parents follow its switch at view time, and real use is watched by
 * three log rows (experiment threads_layers_auto, 2026-12-02 before it is turned on):
 *   - off, a placement of Walnut's (`via` walnut) is not drawn: its thread is its own card again; on,
 *     it is a row again; nothing is rewritten, his take-out stays final, a session's, his own and a
 *     split's placements are drawn whatever the switch (thread-layers-view.ts branchesDrawn);
 *   - each read logs the parent it placed threads under (thread ids in full) or one row of counts
 *     when it placed nothing; a take-out of a Walnut placement, by him or a session, logs one row.
 * Invented garden data; the model stubbed at the thread check's read seam.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-layers-auto-view'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { log } from '../../../src/logging/index.js'
import { addTask } from '../../../src/core/task-manager.js'
import { setExperimentConfigReader } from '../../../src/core/experimental-cache.js'
import { setAuditReadOverride } from '../../../src/core/org/thread-audit-call.js'
import { branchesDrawn, layerFlatLists, layerThreadGroups, threadParents } from '../../../src/core/org/thread-groups.js'
import { fileUnderOpen, groupNode, NOTHING_LOG, PLACED_LOG, resetLayersAutoForTests } from '../../../src/core/org/thread-layers-auto.js'
import { WALNUT_UNDONE_LOG } from '../../../src/core/org/thread-layers.js'
import { patchThread, readThreads, writeThreadsFor } from '../../../src/core/org/threads-store.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-02T10:00:00.000Z'
let n = 0
const hex = () => (++n).toString(16).padStart(12, '0')
const at = (min: number) => new Date(Date.parse(AT) + min * 60_000).toISOString()
const thread = (title: string, extra: Partial<OrgThread> = {}, min = n): OrgThread => {
  const id = `th-${hex()}`
  return { id, title, state: 'answered', createdAt: at(min), updatedAt: at(min), by: 'human', messages: [{ id: `tm-${hex()}`, at: at(min), text: `${title}?`, via: 'chat' }], reply: `${title}: done.`, ...extra }
}
const under = (id: string, via: 'walnut' | 'said' | 'moved' | 'split', by = via === 'walnut' ? 'agent' : via === 'moved' ? 'human' : 'task:garden-lead') => ({ id, by, at: AT, via })

describe('Walnut\'s placements are drawn only while its switch is on', () => {
  const beds = thread('Plan the raised beds', { state: 'working' })
  const soil = thread('Soil for the raised beds', { branchOf: under(beds.id, 'walnut') })
  const mulch = thread('Mulch for the raised beds', { branchOf: under(beds.id, 'walnut') })
  const edging = thread('Edging for the raised beds', { branchOf: under(beds.id, 'said') })
  const gate = thread('Fix the gate')
  const latch = thread('Gate latch', { branchOf: under(gate.id, 'moved') })
  // An older version's copy of a Walnut placement: no via, Walnut's writer.
  const old = thread('Old copy of a placement', { branchOf: { id: gate.id, by: 'agent', at: AT } })
  const refused = thread('Taken out by him', { branchRefused: { at: AT, apart: [beds.id] } })
  const all = [beds, soil, mulch, edging, gate, latch, old, refused]

  it('off: every thread Walnut placed is its own card; a session\'s and his placements stay; nothing is rewritten', () => {
    const before = JSON.stringify(all)
    const off = branchesDrawn(all, false)
    const parents = threadParents(off)
    expect([soil, mulch, old].map((t) => parents.get(t.id))).toEqual([undefined, undefined, undefined])
    expect(parents.get(edging.id)?.id).toBe(beds.id)
    expect(parents.get(latch.id)?.id).toBe(gate.id)
    expect(JSON.stringify(all)).toBe(before)
    expect(off.find((t) => t.id === refused.id)?.branchRefused).toEqual(refused.branchRefused)
    // The grouped view: the beds card holds only the session's row; soil and mulch are cards of their own.
    const groups = { needs: [], read: [soil, mulch, edging, old, latch], working: [beds, gate], waiting: [], known: [], finished: [], done: [], archived: [] }
    const entries = layerThreadGroups(groups as never, off as OrgThread[])
    const card = entries.working.concat(entries.read).find((e) => e.kind === 'parent' && e.key === `parent-${beds.id}`)
    expect(card && card.kind === 'parent' ? card.rows.map((r) => r.thread.id) : []).toEqual([edging.id])
    expect(entries.read.filter((e) => e.kind === 'card').map((e) => e.key)).toEqual(expect.arrayContaining([soil.id, mulch.id, old.id]))
  })

  it('on: the same threads are rows again, at once; the same array is drawn', () => {
    expect(branchesDrawn(all, true)).toBe(all)
    const parents = threadParents(branchesDrawn(all, true))
    expect([soil, mulch, edging].map((t) => parents.get(t.id)?.id)).toEqual([beds.id, beds.id, beds.id])
    const flat = layerFlatLists({ open: [soil, mulch, edging, beds], hidden: [], snoozed: [], closed: [] }, branchesDrawn(all, true) as OrgThread[])
    const card = flat.open.find((e) => e.kind === 'parent')
    expect(card && card.kind === 'parent' ? card.rows.map((r) => r.thread.id).sort() : []).toEqual([soil.id, mulch.id, edging.id].sort())
    // With no Walnut placement at all, off draws the same array too.
    const none = [beds, edging]
    expect(branchesDrawn(none, false)).toBe(none)
  })
})

describe('real use is watched by three log rows', () => {
  let rows: Array<{ msg: string; data: Record<string, unknown> }> = []
  const lead = async (title: string) => (await addTask({ title, project: 'Garden', source: 'local', org_role: 'lead' } as never)).task.id
  const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
  const of = (msg: string) => rows.filter((r) => r.msg === msg).map((r) => r.data)

  beforeEach(() => {
    setExperimentConfigReader(async () => ({ experimental: { threads_layers: true, threads_layers_auto: true } }))
    rows = []
    vi.spyOn(log.task, 'info').mockImplementation(((msg: string, data?: Record<string, unknown>) => { rows.push({ msg, data: data ?? {} }) }) as never)
  })
  afterEach(() => { vi.restoreAllMocks(); setAuditReadOverride('file', null); setAuditReadOverride('group', null); resetLayersAutoForTests() })
  afterAll(async () => { await fs.rm(WALNUT_HOME, { recursive: true, force: true }) })

  it('a placement: one row per parent, the read, the parent and the thread ids in full; a read that placed nothing: one row of counts', async () => {
    const node = await lead('Beds lead')
    const beds = thread('Plan the raised beds', {}, 1)
    const soil = thread('Soil for the raised beds', {}, 2)
    const gate = thread('Fix the gate', {}, 3)
    await writeThreadsFor(node, () => ({ file: { version: 1, taskId: node, threads: [beds, soil, gate] }, out: null }))
    setAuditReadOverride('file', async (input) => `{"under":${noOf(input, 'Plan the raised beds')},"why":"a question of the beds work"}`)
    expect(await fileUnderOpen(node, soil.id)).toBe('placed')
    expect(of(PLACED_LOG)).toEqual([expect.objectContaining({ taskId: node, read: 'file', parent: beds.id, threads: [soil.id], why: 'a question of the beds work' })])
    setAuditReadOverride('file', async () => '{"under":null,"why":"its own matter"}')
    expect(await fileUnderOpen(node, gate.id)).toBe('apart')
    expect(of(NOTHING_LOG)).toEqual([expect.objectContaining({ taskId: node, read: 'file', threads: 1, candidates: 2, verdict: 'apart' })])
    expect(of(NOTHING_LOG)[0]).not.toHaveProperty('threadId')

    const other = await lead('Shed lead')
    const a = thread('Paint the shed', {}, 1); const b = thread('Shed door hinge', {}, 2); const c = thread('Shed roof felt', {}, 3)
    await writeThreadsFor(other, () => ({ file: { version: 1, taskId: other, threads: [a, b, c] }, out: null }))
    setAuditReadOverride('group', async () => '{"groups":[]}')
    rows = []
    expect(await groupNode(other)).toBe('apart')
    expect(of(NOTHING_LOG)).toEqual([expect.objectContaining({ taskId: other, read: 'group', threads: 3, verdict: 'apart' })])
    expect(of(PLACED_LOG)).toEqual([])
  })

  it('a take-out of a thread Walnut placed, by him or by a session: one row with the node, thread, parent and who', async () => {
    const node = await lead('Pond lead')
    const pond = thread('Dig the pond', {}, 1)
    const liner = thread('Pond liner', { branchOf: under(pond.id, 'walnut') }, 2)
    const pump = thread('Pond pump', { branchOf: under(pond.id, 'walnut') }, 3)
    const edge = thread('Pond edge stones', { branchOf: under(pond.id, 'said') }, 4)
    await writeThreadsFor(node, () => ({ file: { version: 1, taskId: node, threads: [pond, liner, pump, edge] }, out: null }))
    await patchThread(node, liner.id, { branch_of: '' }, 'human')
    await patchThread(node, pump.id, { branch_of: '' }, `task:${node}`)
    // A take-out of a session's placement is no row of this.
    await patchThread(node, edge.id, { branch_of: '' }, 'human')
    expect(of(WALNUT_UNDONE_LOG)).toEqual([
      { taskId: node, threadId: liner.id, parent: pond.id, to: null, by: 'human' },
      { taskId: node, threadId: pump.id, parent: pond.id, to: null, by: `task:${node}` },
    ])
    expect((await readThreads(node)).threads.find((t) => t.id === liner.id)?.branchRefused?.apart).toContain(pond.id)
  })
})
