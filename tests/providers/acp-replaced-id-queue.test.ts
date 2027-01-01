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
import { endPersonStop, markPersonStop, personStopHolds, personStopNow } from '../../src/core/sessions/person-stop.js'
import { getSessionByClaudeId, stageAcpSessionIdMigration, updateSessionRecord } from '../../src/core/session-tracker.js'
import { keptWork } from '../../src/lib/kept-work.js'
import { harness, probeSetup, probeTeardown, SID, type Harness } from '../helpers/runner-probe-harness.js'

const NEW_ID = 'replaced-session-0001'
const THIRD_ID = 'replaced-session-0002'

type Internals = {
  acpSessions: Map<string, unknown>
  acpAbortInProgress: Set<string>
  drainAcpQueue(session: unknown, sid: string): Promise<void>
  drainAcpUnderNewId(session: unknown, previousId: string, late: boolean): void
  findAcpSession(id: string): unknown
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
  internals.acpSessions.set(acp.runtimeId, acp)
  internals.acpSessions.set(SID, acp)
  return { acp, sends }
}
/** What the session does as its provider answers with another id. */
async function replaced(acp: { sessionId: string }, next = NEW_ID) {
  const was = acp.sessionId
  await migrateSessionQueue(was, next)
  acp.sessionId = next
  internals.drainAcpUnderNewId(acp, was, false)
}
/** Every drain the runner armed or runs is over. */
const kept = () => vi.waitFor(() => { const w = keptWork('sessionRunner'); expect([w.armed.size, w.running.size]).toEqual([0, 0]) })
const queued = async () => [...await getQueue(SID), ...await getQueue(NEW_ID), ...await getQueue(THIRD_ID)].map((m) => `${m.message}:${m.status}`)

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
    internals.drainAcpUnderNewId(acp, SID, true)
    await vi.waitFor(() => expect(sends).toEqual(['to the old id']))
    await vi.waitFor(async () => expect(await queued()).toEqual([]))
  })

  it.each([['the first time', 0], ['a second time, when the map knew only the first id', 1]])('is sent once when its own delivery made the provider begin anew, %s', async (_when, before) => {
    const { acp, sends } = fakeAcp()
    if (before) await replaced(acp)
    const from = acp.sessionId
    let drained!: () => void
    const other = new Promise<void>((resolve) => { drained = resolve })
    acp.send.mockImplementation(async (message: string) => {
      sends.push(message)
      if (sends.length > 1) return
      await replaced(acp, THIRD_ID)
      await internals.drainAcpQueue(acp, THIRD_ID)
      drained()
    })
    await enqueueMessage(from, 'the first after the stop')
    await internals.drainAcpQueue(acp, from)
    await other
    await vi.waitFor(async () => expect(await queued()).toEqual([]))
    expect(sends).toEqual(['the first after the stop'])
    // A page that knows only an earlier id still finds the session.
    for (const id of [SID, from, THIRD_ID]) expect(internals.findAcpSession(id)).toBe(acp)
  })

  it('goes out when the word that ended the Stop was written to the id being replaced', async () => {
    const { acp, sends } = fakeAcp()
    await updateSessionRecord(SID, { engine: 'codex', acpRuntimeId: acp.runtimeId, process_status: 'idle', personStop: { id: 'stop-1', at: '2026-12-01T10:00:00.000Z', by: 'person', how: 'turn' } })
    await stageAcpSessionIdMigration(SID, NEW_ID)
    await endPersonStop(SID, 'a message (ui)')
    await enqueueMessage(SID, 'go on with the shelf', { source: 'ui' } as never)
    await replaced(acp)
    await vi.waitFor(() => expect(sends).toEqual(['go on with the shelf']))
  })

  it('goes out after a Stop and a message that both still name the old id, the id replaced twice meanwhile', async () => {
    const { acp, sends } = fakeAcp()
    await updateSessionRecord(SID, { engine: 'codex', acpRuntimeId: acp.runtimeId, process_status: 'idle' })
    await stageAcpSessionIdMigration(SID, NEW_ID)
    await replaced(acp)
    await stageAcpSessionIdMigration(NEW_ID, THIRD_ID)
    await replaced(acp, THIRD_ID)
    await markPersonStop(SID, 'person', 'turn')
    expect(await personStopNow(THIRD_ID)).toMatchObject({ by: 'person' })
    const redirect = await getSessionByClaudeId(SID)
    expect(redirect?.archived).toBe(true)
    expect(await personStopHolds(SID, 'agent', redirect)).not.toBeNull()
    expect(await personStopHolds(SID, 'ui', redirect)).toBeNull()
    expect(await personStopNow(THIRD_ID)).toBeNull()
    await enqueueMessage(SID, 'now the door')
    internals.drainAcpUnderNewId(acp, SID, true)
    await vi.waitFor(() => expect(sends).toEqual(['now the door']))
  })

  it('moves to the new id while a Stop is under way, and starts nothing beside it', async () => {
    const { acp, sends } = fakeAcp()
    await replaced(acp)
    await enqueueMessage(SID, 'held by the stop')
    internals.acpAbortInProgress.add(SID)
    const drain = vi.spyOn(internals, 'drainAcpQueue')
    internals.drainAcpUnderNewId(acp, SID, true)
    await vi.waitFor(async () => expect((await getQueue(NEW_ID)).map((m) => m.status)).toEqual(['pending']))
    await kept()
    expect(drain).not.toHaveBeenCalled()
    internals.acpAbortInProgress.delete(SID)
    await internals.drainAcpQueue(acp, NEW_ID)
    expect(sends).toEqual(['held by the stop'])
  })

  it('leaves the waiting rows alone when the old id is retired and nothing came to it', async () => {
    const { acp, sends } = fakeAcp()
    await replaced(acp)
    await kept()
    await enqueueMessage(NEW_ID, 'left waiting')
    internals.drainAcpUnderNewId(acp, SID, true)
    await kept()
    expect(sends).toEqual([])
    expect(await queued()).toEqual(['left waiting:pending'])
  })
})
