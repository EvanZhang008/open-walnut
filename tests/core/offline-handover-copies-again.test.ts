/**
 * After a drain took records of a host's journal, every copy kind's manifest goes again
 * (offline-handover.ts sendCopiesAgain): a host replica marks an acked write `awaiting` until a
 * manifest from after the ack stored its row (src/replica/overlay.ts).
 *
 * 2026-12-24, main CI: the lid closed between the host taking an ack and its answer. The drain
 * threw, the redrain found no record, and the copies were sent again by nobody: the mark stood
 * until the sweep. Checked here through the real drain, with the ack's answer lost.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-copies-again'))

import { runOfflineHandover, _resetOfflineHandoverForTesting, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { kindState, _resetReplicaStatusForTesting } from '../../src/core/replication/replica-status.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'

const TARGET = { id: 'host:marina', kind: 'host' as const, label: 'marina' }

beforeEach(() => {
  _resetOfflineHandoverForTesting()
  _setHandoverBackoffForTesting([])
  _resetReplicaStatusForTesting()
})
afterAll(() => {
  _setHandoverBackoffForTesting(null)
  closeDb()
})

async function drainOnce(ack: () => Promise<Record<string, unknown>>): Promise<string> {
  const id = (await addTask({ title: 'Seed trays', project: 'Acme' })).task.id
  for (const kind of ['boards', 'tasks']) kindState(TARGET, kind).manifest = 'taken-before-the-ack'
  let handed = false
  await runOfflineHandover({
    hostKey: 'marina', journalV2: true,
    send: async (cmd) => {
      if (cmd === 'offline.ack') return ack()
      if (cmd !== 'offline.drain' || handed) return { ok: true, records: [], now: Date.now() }
      handed = true
      return { ok: true, now: Date.now(), records: [{
        v: 2, seq: 1, at: Date.now(), kind: 'task-fields', opId: `op-copies-again-${id}`, rev: 1, actor: { kind: 'session', sid: 'abababab-7777-4777-8777-777777777777' },
        op: 'task_update', taskId: id, fields: { title: { base: 'Seed trays', value: 'Seed trays, away' } },
      }] }
    },
  }).catch(() => undefined)
  return id
}

describe('the copies go again after a drain took records', () => {
  it('not when nothing was acked: a drain that keeps failing before its ack sends no copy', async () => {
    for (const kind of ['boards', 'tasks']) kindState(TARGET, kind).manifest = 'held'
    await runOfflineHandover({ hostKey: 'marina', journalV2: true, send: async () => { throw new Error('the link closed') } }).catch(() => undefined)
    await new Promise((r) => setImmediate(r))
    expect(['boards', 'tasks'].map((k) => kindState(TARGET, k).manifest)).toEqual(['held', 'held'])
  })

  for (const [name, ack] of [
    ['the ack is answered', async () => ({ ok: true })],
    ['the ack is taken and its answer lost', async () => { throw new Error('the link closed') }],
  ] as const) {
    it(name, async () => {
      const id = await drainOnce(ack)
      expect((await getTask(id)).title).toBe('Seed trays, away')
      await vi.waitFor(() => {
        expect(['boards', 'tasks'].map((k) => kindState(TARGET, k).manifest)).toEqual([null, null])
      }, { timeout: 5_000 })
    })
  }
})
