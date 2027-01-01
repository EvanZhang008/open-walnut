/**
 * A provider that cannot load its session begins a new one, and the session gets another id while it runs
 * (acp-session.ts adoptSessionResponse). Its queue moves to the new id. A message sent in that very moment is
 * asked for under the old id, whose queue is empty by then: it must still go out, once, with no other send.
 *
 * Real: SessionRunner (its drains) and the disk queue. Faked: the ACP session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('acp-replaced-id-queue'))
vi.mock('../../src/providers/daemon-connection.js', () => ({ disconnectAllDaemons: vi.fn() }))
vi.mock('../../src/providers/cloud-session-link.js', () => ({ CloudSessionLink: vi.fn() }))

import { enqueueMessage, getQueue } from '../../src/core/session-message-queue.js'
import { migrateSessionQueue } from '../../src/core/session-queue-park.js'
import { harness, probeSetup, probeTeardown, SID, type Harness } from '../helpers/runner-probe-harness.js'

const NEW_ID = 'replaced-session-0001'

type Internals = {
  acpSessions: Map<string, unknown>
  acpAbortInProgress: Set<string>
  drainAcpQueue(session: unknown, sid: string): Promise<void>
  drainAcpUnderNewId(session: unknown, previousId: string): void
}

let h: Harness
let internals: Internals

function fakeAcp() {
  const sends: string[] = []
  const acp = {
    sessionId: SID, runtimeId: `rt-${SID}`, taskId: 'gate-task', activity: 'idle', canSteer: true, workerLive: true,
    hasTaken: () => false,
    establish: async () => acp.sessionId,
    abortTurn: async () => {},
    detach: () => {},
    send: vi.fn(async (message: string) => { sends.push(message) }),
    steer: vi.fn(async () => false),
  }
  internals.acpSessions.set(SID, acp)
  return { acp, sends }
}
/** What the session does as its provider answers with another id. */
async function replaced(acp: { sessionId: string }) {
  await migrateSessionQueue(SID, NEW_ID)
  acp.sessionId = NEW_ID
  internals.drainAcpUnderNewId(acp, SID)
}
const queued = async () => [...await getQueue(SID), ...await getQueue(NEW_ID)].map((m) => `${m.message}:${m.status}`)

beforeEach(async () => {
  await probeSetup()
  h = harness({ running: false, sid: '30000000-0000-4000-8000-0000000000b3' })
  internals = h.runner as unknown as Internals
})
afterEach(async () => {
  internals.acpSessions.clear()
  vi.spyOn(h.session, 'detach').mockImplementation(() => {})
  h.runner.destroy()
  vi.restoreAllMocks()
  await probeTeardown()
})

describe('a message sent while the session gets another id', () => {
  it('goes out though its own drain found the old queue empty', async () => {
    const { acp, sends } = fakeAcp()
    await enqueueMessage(SID, 'sent in between')
    await migrateSessionQueue(SID, NEW_ID)
    await internals.drainAcpQueue(acp, SID)
    expect(sends).toEqual([])
    await replaced(acp)
    await vi.waitFor(() => expect(sends).toEqual(['sent in between']))
    await vi.waitFor(async () => expect(await queued()).toEqual([]))
  })

  it('goes out when it was queued under the old id after the queue had moved', async () => {
    const { acp, sends } = fakeAcp()
    await replaced(acp)
    await enqueueMessage(SID, 'to the old id')
    internals.drainAcpUnderNewId(acp, SID)
    await vi.waitFor(() => expect(sends).toEqual(['to the old id']))
    await vi.waitFor(async () => expect(await queued()).toEqual([]))
  })

  it('is sent once when it is the very message whose delivery made the provider begin anew', async () => {
    const { acp, sends } = fakeAcp()
    let drained!: () => void
    const other = new Promise<void>((resolve) => { drained = resolve })
    acp.send.mockImplementation(async (message: string) => {
      sends.push(message)
      if (sends.length > 1) return
      await replaced(acp)
      await internals.drainAcpQueue(acp, NEW_ID)
      drained()
    })
    await enqueueMessage(SID, 'the first after the stop')
    await internals.drainAcpQueue(acp, SID)
    await other
    await vi.waitFor(async () => expect(await queued()).toEqual([]))
    expect(sends).toEqual(['the first after the stop'])
  })

  it('waits while a Stop is under way, under the new id', async () => {
    const { acp, sends } = fakeAcp()
    internals.acpAbortInProgress.add(SID)
    await enqueueMessage(SID, 'held by the stop')
    await replaced(acp)
    await vi.waitFor(async () => expect((await getQueue(NEW_ID)).map((m) => m.status)).toEqual(['pending']))
    internals.acpAbortInProgress.delete(SID)
    await internals.drainAcpQueue(acp, NEW_ID)
    expect(sends).toEqual(['held by the stop'])
  })
})
