/**
 * Once the leader held a plugin for the machine that led before (backend-record.ts), every outward
 * send of that plugin goes through the leader's one ledger under the same op key, wherever it runs
 * (plugins/outward-send.ts): a send counted on that machine is never made by the leader, and one the
 * leader made is never made there, after the placement ended too. A plugin never placed sends as
 * before; a leader with no leader switch counts in its solo send ledger instead (solo-leader-own-sends.test.ts). The ledger is a fake permit that keeps what the real one
 * keeps, installed both as this server's own sender (doors.ts) and behind the replica's routes
 * (backend-leader-sends.ts), as one leader process holds them. Fake plugin names only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-placed-sends-ledger'))

const doors = await import('../../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../../src/core/plugins/backend-elsewhere.js')
const { noteBackendHeld, _forgetBackendRecordForTesting, backendRecordFile } = await import('../../../src/core/plugins/backend-record.js')
const { installReplicaLeaderSends } = await import('../../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile, _forgetSendJournalsForTesting } = await import('../../../src/replica/send-journal.js')
const outward = await import('../../../src/core/plugins/outward-send.js')
const { BACKEND_LEADER_PREFIX } = await import('../../../src/lib/plugin-backend-names.js')
const fs = await import('node:fs')

/** The leader's one ledger: an op begun is 'sending' until its report. */
const ledger = new Map<string, string>()
const begun: string[] = []
const runtime = {
  async beginSend(_kind: string, opId: string) {
    const known = ledger.get(opId)
    if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
    ledger.set(opId, 'sending')
    begun.push(opId)
  },
  reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown') { if (outcome !== 'unknown') ledger.set(opId, outcome) },
  sendStatus(opId: string) { return (ledger.get(opId) ?? 'free') as never },
}

const client = {
  async call(route: string, body: Record<string, unknown>) {
    const a = await answerBackendLeader({ hostKey: 'host-a', machineId: 'machine-a' }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null
let seq = 0

/** This server's own write permission counts sends (the runtime registers both, runtime.ts). */
function leaderPermit(on: boolean): void {
  if (!on) { doors.setOutwardDoorChecker(null); return }
  doors.setOutwardDoorChecker(() => {}, () => true)
  doors.setOutwardSender({ begin: runtime.beginSend, report: runtime.reportSend })
}
/** The machine that led before, sending for the leader (the same process stands in for it). */
function asReplica<T>(fn: () => Promise<T>): Promise<T> {
  _forgetSendJournalsForTesting()
  replica = installReplicaLeaderSends(client, { retryMs: [0], journal: openSendJournal(`${sendJournalFile()}.ledger-${process.pid}-${++seq}`) })
  return fn().finally(async () => {
    await replica?.settled()
    replica?.uninstall(); replica = null
    doors.holdAccountDoorsUntilLeader(null)
  })
}
const push = (sendId: string, sent: string[], who: string) =>
  outward.withOutwardSend(sendId, async () => { sent.push(`${who} ${sendId}`); return 'ok' }, { pluginId: 'acme', outcomeBy: 'result' })

beforeEach(() => {
  ledger.clear(); begun.length = 0
  fs.rmSync(backendRecordFile(), { force: true }); _forgetBackendRecordForTesting()
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'acme' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => ({ trial: false, runtime }) })
  leaderPermit(true)
})
afterEach(() => {
  removeRoutes(); setPluginBackendAnswers(null); leaderPermit(false)
  fs.rmSync(backendRecordFile(), { force: true }); _forgetBackendRecordForTesting()
})

describe('a plugin the leader once held for another machine', () => {
  it('a send counted on that machine is refused on the leader under the same key, and nothing is sent there', async () => {
    noteBackendHeld('acme', 'host-a')
    const sent: string[] = []
    await asReplica(() => push('acme-create:t1', sent, 'A'))
    expect(ledger.get('plugin-backend:acme:acme-create:t1')).toBe('sent')
    // The placement ended (it runs on the leader now): the same push is the same op.
    await expect(push('acme-create:t1', sent, 'B')).rejects.toThrow(/never sent again/)
    expect(sent).toEqual(['A acme-create:t1'])
  })

  it('a send the leader made is refused for that machine, and nothing is sent there', async () => {
    noteBackendHeld('acme', 'host-a')
    const sent: string[] = []
    await push('acme-create:t2', sent, 'B')
    expect(begun).toEqual(['plugin-backend:acme:acme-create:t2'])
    await expect(asReplica(() => push('acme-create:t2', sent, 'A'))).rejects.toThrow(/never sent again/)
    expect(sent).toEqual(['B acme-create:t2'])
  })

  it('a send that failed with a 4xx on the leader may go again under the next attempt; one that may have left never does', async () => {
    noteBackendHeld('acme', 'host-a')
    const rejected = Object.assign(new Error('rejected'), { statusCode: 400 })
    await expect(outward.withOutwardSend('k3', async () => { throw rejected }, { pluginId: 'acme' })).rejects.toThrow('rejected')
    expect(ledger.get('plugin-backend:acme:k3')).toBe('not-sent')
    await outward.withOutwardSend('k3', async () => 'ok', { pluginId: 'acme' })
    expect(ledger.get('plugin-backend:acme:k3#2')).toBe('sent')
    await expect(outward.withOutwardSend('k4', async () => { throw new Error('socket hang up') }, { pluginId: 'acme' })).rejects.toThrow()
    // Reported unknown: the ledger keeps it as begun, never sent again.
    expect(ledger.get('plugin-backend:acme:k4')).toBe('sending')
    await expect(outward.withOutwardSend('k4', async () => 'ok', { pluginId: 'acme' })).rejects.toThrow(/never sent again/)
  })
})

describe('as before', () => {
  it('a plugin the leader never held for another machine sends with no count', async () => {
    const sent: string[] = []
    await push('acme-create:t5', sent, 'B')
    await push('acme-create:t5', sent, 'B')
    expect(sent).toEqual(['B acme-create:t5', 'B acme-create:t5'])
    expect(begun).toEqual([])
  })

  it('a leader with no leader switch counts a plugin it held once in its solo send ledger, not the permit (solo-leader-own-sends.test.ts)', async () => {
    noteBackendHeld('acme', 'host-a')
    leaderPermit(false)
    const sent: string[] = []
    await push('acme-create:t6', sent, 'B')
    await expect(push('acme-create:t6', sent, 'B')).rejects.toThrow(/never sent again/)
    expect(sent).toEqual(['B acme-create:t6'])
    expect(begun).toEqual([])
  })
})
