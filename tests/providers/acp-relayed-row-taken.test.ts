/**
 * The Mac is back with a phone message for a session of another engine still in its queue, and the companion
 * gave it to that session's machine meanwhile (engine-direct.ts): the machine is asked first, and what it has
 * leaves the queue unsent, as the next prompt or into a running turn.
 *
 * Real: SessionRunner (drainAcpQueue, steerAcpQueued, settledOnHost) and the disk queue. Faked: the ACP
 * session and the link to the machine.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('acp-relayed-row-taken'))
const link = vi.hoisted(() => ({ has: [] as string[], asked: [] as string[][] }))
vi.mock('../../src/providers/daemon-connection.js', () => ({
  disconnectAllDaemons: vi.fn(),
  getConnectedDaemonConnection: () => ({
    hasCapability: () => true,
    send: async (_cmd: string, p: { ids: string[] }) => { link.asked.push(p.ids); return { ok: true, found: p.ids.filter((id) => link.has.includes(id)) } },
  }),
}))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { updateSessionRecord } from '../../src/core/session-tracker.js'
import { harness, probeSetup, probeTeardown, SID, type Harness } from '../helpers/runner-probe-harness.js'

let h: Harness
let internals: { acpSessions: Map<string, unknown>; drainAcpQueue(session: unknown, sid: string): Promise<void> }

beforeEach(async () => {
  await probeSetup()
  await updateSessionRecord(SID, { host: 'devbox' })
  h = harness({ running: false, sid: '30000000-0000-4000-8000-0000000000b3' })
  internals = h.runner as unknown as typeof internals
  link.has = []; link.asked = []
})
afterEach(async () => {
  internals.acpSessions.clear()
  vi.spyOn(h.session, 'detach').mockImplementation(() => {})
  h.runner.destroy()
  vi.restoreAllMocks()
  await probeTeardown()
})

it.each(['idle', 'processing'] as const)('a session that is %s: what its machine has is not sent, the next message is', async (activity) => {
  const went: string[] = []
  const acp = {
    sessionId: SID, runtimeId: `rt-${SID}`, taskId: 'gate-task', activity, canSteer: true, workerLive: true,
    hasTaken: () => false, establish: async () => SID, abortTurn: async () => {}, detach: () => {},
    send: async (message: string) => { went.push(message) },
    steer: async (message: string) => { went.push(message); return true },
  }
  internals.acpSessions.set(SID, acp)
  const relayed = { relayTaken: true, sentAt: Date.now() - 60_000 }
  await enqueueMessage(SID, 'count the chairs', { id: `qm-mobile-${activity}-1`, ...relayed })
  await enqueueMessage(SID, 'count the tables', { id: `qm-mobile-${activity}-2`, ...relayed })
  link.has = [`qm-mobile-${activity}-1`]
  await vi.waitFor(async () => { await internals.drainAcpQueue(acp, SID); expect(await getQueue(SID)).toEqual([]) }, { timeout: 10_000 })
  expect(went).toEqual(['count the tables'])
  expect(link.asked).toEqual([[`qm-mobile-${activity}-1`], [`qm-mobile-${activity}-2`]])
})

it('a prompt the companion had put into a running turn already: no turn of its own is waited for', async () => {
  const acp = {
    sessionId: SID, runtimeId: `rt-${SID}`, taskId: 'gate-task', activity: 'idle', canSteer: true, workerLive: true,
    hasTaken: () => false, establish: async () => SID, abortTurn: async () => {}, detach: () => {},
    send: async () => 'joined' as const, steer: async () => true,
  }
  internals.acpSessions.set(SID, acp)
  await enqueueMessage(SID, 'count the lamps', { id: 'qm-mobile-joined-1' })
  await vi.waitFor(async () => { await internals.drainAcpQueue(acp, SID); expect(await getQueue(SID)).toEqual([]) }, { timeout: 10_000 })
  const { activeProcessing, activeProcessingTimers } = h.runner as unknown as { activeProcessing: Set<string>; activeProcessingTimers: Map<string, unknown> }
  expect([activeProcessing.has(SID), activeProcessingTimers.has(SID)]).toEqual([false, false])
})
