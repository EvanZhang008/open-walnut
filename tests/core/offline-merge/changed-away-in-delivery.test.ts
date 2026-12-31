/**
 * A message he removed or reworded while his Mac was away, whose delivery is still on its way to the
 * host (a big attachment's upload) when the change comes: the real runner, the real drain and the real
 * queue. The record outlasts the delivery, so the host's hold stops the old words however long that takes.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants('changed-away-in-delivery'))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn(), getConnectedDaemonConnection: () => undefined }))
vi.mock('../../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))
import { getQueue, enqueueMessage } from '../../../src/core/session-message-queue.js'
import '../../../src/core/sessions/delivery-retry.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../../src/core/offline-handover.js'
import { BudgetCheckingError } from '../../../src/providers/delivery-failure.js'
import { log } from '../../../src/logging/index.js'
import { harness, probeSetup, probeTeardown, SID } from '../../helpers/runner-probe-harness.js'

beforeEach(async () => { await probeSetup() })
afterEach(async () => { _setHandoverBackoffForTesting(null); vi.restoreAllMocks(); await probeTeardown() })

it.each([['queue-remove', {}], ['queue-edit', { text: 'New words' }]] as const)('%s while the line is still on its way to the host', async (name, more) => {
  _setHandoverBackoffForTesting([20, 20, 20])
  const gaveNoUp = vi.spyOn(log.session, 'error')
  const journal = [{ v: 2, seq: 1, at: Date.now(), opId: `${name}-1`, kind: 'session-act', act: name, sid: SID, actId: 'eeeeeeee-1111-4222-8333-777777777777', requestedAt: new Date().toISOString(), rowId: 'qm-mobile-1', ...more }]
  let uploaded!: () => void
  const upload = new Promise<void>((r) => { uploaded = r })
  const wire: string[] = []
  const h = harness({ running: false, lifecycle: false, script: async (message) => {
    await upload // prepareOutbound: before the host is asked anything
    if (journal.length) throw new BudgetCheckingError() // the host's hold (session-act-core.ts holds)
    wire.push(message)
    return true
  } })
  await enqueueMessage(SID, 'Old words', { id: 'qm-mobile-1', source: 'phone', sentBy: 'person', relayTaken: true })
  const going = h.internals.processNext(SID)
  await vi.waitFor(() => expect(h.writes).toHaveLength(1))
  await runOfflineHandover({ hostKey: 'devbox', journalV2: true, send: async (cmd: string, p?: Record<string, unknown>) => {
    if (cmd !== 'offline.ack') return { ok: true, now: Date.now(), records: [...journal] }
    for (const s of p?.seqs as number[]) journal.splice(journal.findIndex((r) => r.seq === s), 1)
    return { ok: true }
  } } as never)
  // Past every try the delivery still has the old words: the record stays.
  await vi.waitFor(() => expect(gaveNoUp).toHaveBeenCalledWith(expect.stringContaining('tried until it is'), expect.anything()), { timeout: 40_000, interval: 50 })
  expect(journal).toHaveLength(1)
  uploaded()
  await going
  await vi.waitFor(() => expect(journal).toEqual([]), { timeout: 30_000, interval: 50 })
  if (name === 'queue-edit') await vi.waitFor(() => expect(wire).toHaveLength(1), { timeout: 30_000, interval: 50 })
  await vi.waitFor(async () => expect(await getQueue(SID)).toEqual([]), { timeout: 30_000, interval: 50 })
  expect(wire.join()).not.toContain('Old words')
  expect(wire).toHaveLength(name === 'queue-edit' ? 1 : 0)
}, 120_000)
