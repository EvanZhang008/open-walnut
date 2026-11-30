/**
 * The thread check's notes on their way (src/core/org/thread-audit-outstanding.ts reviewNotes).
 * 2026-11-30, real use: a note waited eleven hours in the queue of the host that runs the node's
 * session and reached it after the node had merged the pair it named. A note whose finding no longer
 * stands is taken back (its row discarded here or on the host; its riding line dropped) and what of
 * it still stands is handed back to be told again; one whose findings all stand stays as it is; a
 * host that cannot be asked keeps the note for the next review; a riding note no message carried
 * and the slot lost is handed back the same way. The row's way back is mocked at its one seam
 * (thread-reply-rows.ts takeBackRow); the riding slot is the real one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-audit-outstanding'))
const takeBack = vi.fn(async (_qm: string, _sid: string | undefined, _of?: string) => ({ row: null, asked: true, taken: true }))
vi.mock('../../../src/core/org/thread-reply-rows.js', () => ({ takeBackRow: (qm: string, sid: string | undefined, of?: string) => takeBack(qm, sid, of) }))

import { reviewNotes, withSent, SENT_MAX } from '../../../src/core/org/thread-audit-outstanding.js'
import { RIDE_KEY } from '../../../src/core/org/thread-audit-tell.js'
import { clearRiding, rideLine, ridingLine } from '../../../src/core/sessions/status-riding.js'
import { emptyNode, type NodeAudit } from '../../../src/core/org/thread-audit-store.js'
import type { AuditFinding } from '../../../src/core/org/thread-audit-rules.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const NODE = 'node-orchard'
const SID = 'sid-orchard'
const t = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({ id, title: id, state: 'answered', messages: [], createdAt: '2026-11-30T00:00:00Z', updatedAt: '2026-11-30T00:00:00Z', ...extra } as OrgThread)
const card = (id: string) => ({ id, title: id, state: 'answered', taskId: NODE })
const repeat = (a: string, b: string): AuditFinding => ({ kind: 'repeat', key: `repeat:${[a, b].sort().join('+')}`, thread: card(a), other: card(b), why: 'one timer' })
const unasked = (id: string): AuditFinding => ({ kind: 'unasked', key: `unasked:${id}`, thread: card(id), why: 'asks him' })
const files = (threads: OrgThread[]) => new Map([[NODE, { threads }]])
// The node merged th-02 into th-01 after the note was told; th-03 still asks him.
const merged = files([t('th-01', { was: ['th-02'] }), t('th-02', { closed: { how: 'dropped', at: '2026-11-30T01:44:00Z', by: 'agent' }, mergedInto: { id: 'th-01', title: 'th-01', at: '2026-11-30T01:44:00Z', by: 'agent' } } as Partial<OrgThread>), t('th-03')])
const open = files([t('th-01'), t('th-02'), t('th-03')])
const withNote = (findings: AuditFinding[]): NodeAudit => ({ ...emptyNode(), sent: [{ sid: SID, qm: 'qm-audit-1', at: '2026-11-30T01:35:41Z', findings }] })

afterEach(() => { takeBack.mockClear(); clearRiding() })

describe('a note on its way into the session', () => {
  it('names a pair merged since: taken back, and what of it still stands is handed back to be told again', async () => {
    const node = withNote([repeat('th-01', 'th-02'), unasked('th-03')])
    const r = await reviewNotes(NODE, node, merged)
    expect(takeBack).toHaveBeenCalledWith('qm-audit-1', SID, expect.any(String))
    expect(r.node.sent).toBeUndefined()
    expect(r.tookBack).toBe(1)
    expect(r.retell.map((f) => f.key)).toEqual(['unasked:th-03'])
  })

  it('whose findings all stand: stays as it is, nothing is taken back', async () => {
    const node = withNote([repeat('th-01', 'th-02')])
    const r = await reviewNotes(NODE, node, open)
    expect(r.node).toBe(node)
    expect(takeBack).not.toHaveBeenCalled()
  })

  it('already read (the row is gone): its review ends, nothing is told again', async () => {
    takeBack.mockResolvedValueOnce({ row: null, asked: true, taken: false })
    const r = await reviewNotes(NODE, withNote([repeat('th-01', 'th-02'), unasked('th-03')]), merged)
    expect(r.node.sent).toBeUndefined()
    expect(r.retell).toEqual([])
  })

  it('on a host that cannot be asked: kept for the next review', async () => {
    takeBack.mockResolvedValueOnce({ row: null, asked: false, taken: false })
    const node = withNote([repeat('th-01', 'th-02')])
    const r = await reviewNotes(NODE, node, merged)
    expect(r.node.sent).toEqual(node.sent)
    expect(r.retell).toEqual([])
  })

  it('keeps at most SENT_MAX notes, newest last', () => {
    let list = withSent(undefined, { sid: SID, qm: 'qm-0', at: 'x', findings: [] })
    for (let i = 1; i <= SENT_MAX + 2; i++) list = withSent(list, { sid: SID, qm: `qm-${i}`, at: 'x', findings: [] })
    expect(list.map((n) => n.qm)).toEqual(Array.from({ length: SENT_MAX }, (_, i) => `qm-${i + 3}`))
  })
})

describe('a riding note', () => {
  it('still in its slot and naming a pair merged since: the line is dropped, what stands is told again', async () => {
    rideLine(SID, RIDE_KEY, 'the check found these', Date.now(), undefined, 'tok-1')
    const node: NodeAudit = { ...emptyNode(), ride: { sid: SID, keys: ['repeat:th-01+th-02', 'unasked:th-03'], token: 'tok-1', findings: [repeat('th-01', 'th-02'), unasked('th-03')] } }
    const r = await reviewNotes(NODE, node, merged)
    expect(ridingLine(SID, RIDE_KEY)).toBeUndefined()
    expect(r.node.ride).toBeUndefined()
    expect(r.retell.map((f) => f.key)).toEqual(['unasked:th-03'])
  })

  it('lost (no message carried it, a restart emptied its slot): only what still stands is told again', async () => {
    const node: NodeAudit = { ...emptyNode(), ride: { sid: SID, keys: ['repeat:th-01+th-02', 'unasked:th-03'], token: 'tok-2', findings: [repeat('th-01', 'th-02'), unasked('th-03')] } }
    const r = await reviewNotes(NODE, node, merged)
    expect(r.node.ride).toBeUndefined()
    expect(r.retell.map((f) => f.key)).toEqual(['unasked:th-03'])
    expect(r.tookBack).toBe(0)
  })

  it('whose findings all stand: left in its slot', async () => {
    rideLine(SID, RIDE_KEY, 'the check found these', Date.now(), undefined, 'tok-3')
    const node: NodeAudit = { ...emptyNode(), ride: { sid: SID, keys: ['repeat:th-01+th-02'], token: 'tok-3', findings: [repeat('th-01', 'th-02')] } }
    const r = await reviewNotes(NODE, node, open)
    expect(r.node).toBe(node)
    expect(ridingLine(SID, RIDE_KEY)).toBe('the check found these')
  })
})
