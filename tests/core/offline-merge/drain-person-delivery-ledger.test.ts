/**
 * A person's message a host delivered while the leader was away reads as theirs in the delivery
 * ledger whatever the leader then finds of its session or task: each of these records is acked, so a
 * row missed here is never written later (offline-handover.ts applyDelivery).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-drain-person-ledger'))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { addTask, updateTaskRaw } from '../../../src/core/task-manager.js'
import { deliveryLedgerWritten } from '../../../src/core/sessions/delivery-ledger.js'
import { deliveryTrailOf } from '../../../src/core/sessions/delivery-ledger-one.js'
import { retiredLead } from '../../../src/core/org/retired-lead.js'
import { closeDb } from '../../../src/core/task-db.js'

const SID = 'bbbbbbbb-2222-4222-8222-222222222222'
let n = 0
/** Drain one `delivery` record; its trail, and whether the host may forget it. */
async function drained(over: Record<string, unknown>) {
  const messageId = `qm-away-${++n}`
  const at = Date.now() - 60_000
  let kept: Array<Record<string, unknown>> = [{ v: 2, seq: n, opId: `op-away-${n}`, rev: 1, at, kind: 'delivery', fromSessionId: '', toSessionId: SID, messageId, person: true, words: 'water the ferns', ...over }]
  await runOfflineHandover({
    hostKey: `marina-${n}`, journalV2: true, alive: () => true,
    send: async (cmd: string, p?: { seqs?: number[] }) => {
      if (cmd === 'offline.drain') return { ok: true, records: kept, now: Date.now() }
      if (cmd === 'offline.ack') kept = kept.filter((r) => !(p?.seqs ?? []).includes(r.seq as number))
      return { ok: true }
    },
  } as never)
  await deliveryLedgerWritten()
  return { acked: kept.length === 0, trail: await deliveryTrailOf(messageId) }
}

beforeEach(() => { _resetOfflineHandoverForTesting(); _setHandoverBackoffForTesting([1, 1]) })
afterAll(() => { _setHandoverBackoffForTesting(null); closeDb() })

describe('a person\'s message a host delivered while the leader was away', () => {
  it('reads as the person\'s, its task known, gone or never known, or its lead retired', async () => {
    const task = async (title: string, project: string) => (await addTask({ title, project })).task.id
    const plain = await task('Water plan', 'Garden')
    const old = await task('Old lead', 'Greenhouse')
    const now = await task('New lead', 'Orchard')
    await updateTaskRaw(old, { org_role: 'lead' } as never)
    await updateTaskRaw(now, { org_role: 'lead', org_leads: ['Greenhouse'] } as never)
    expect(await retiredLead(old)).toBeTruthy()
    for (const [name, over] of Object.entries({ known: { toTaskId: plain }, unknown: {}, gone: { toTaskId: 'mgone000-0001' }, retired: { toTaskId: old } })) {
      const { acked, trail } = await drained(over)
      expect(acked, name).toBe(true)
      expect(trail, name).toMatchObject({ from: 'person', state: 'written', sessionId: SID })
      expect(trail!.steps.map((s) => s.step), name).toEqual(['sent', 'queued', 'written'])
    }
  })

  it('one whose write broke off part way is sent, not written; another session\'s message is not the person\'s', async () => {
    expect((await drained({ unsure: true })).trail).toMatchObject({ from: 'person', state: 'sent' })
    expect((await drained({ fromSessionId: 'aaaaaaaa-1111-4111-8111-111111111111', person: undefined, words: undefined })).trail).toBeNull()
  })
})
