/**
 * The health monitor's drain of the orphan dead-pool (session-health-monitor.ts: local sessions with
 * no pid that still claim to run). A host's first tick after a restart finds every session of its last
 * run there (2026-12-14: 335 rows in one transaction, 307 ms of CPU on the loop). It writes them in
 * batches of ORPHAN_DRAIN_BATCH rows, a turn of the loop between two, and judges each row again as it
 * stands in its batch: a row that got a pid meanwhile (its session started again), or was archived
 * meanwhile, keeps running.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-orphan-drain'))
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }))
vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  probeDaemonSession: async () => null,
  getConnectedDaemonConnection: () => null,
}))
vi.mock('../../src/providers/session-manager.js', () => ({ getRegisteredSessionManager: () => null }))
vi.mock('../../src/core/config-manager.js', () => ({ getConfig: async () => ({ session: { local_idle_exit_minutes: 0, local_live_limit: 0 } }) }))
vi.mock('../../src/core/task-manager.js', () => ({
  clearSessionSlot: async (taskId: string, sessionId: string) => ({ task: { id: taskId, session_id: sessionId, title: 'mock task' } }),
  listTasks: async () => [],
  listTasksByIds: async () => [],
}))
vi.mock('../../src/core/event-bus.js', () => ({ bus: { emit: vi.fn() }, EventNames: { SESSION_STATUS_CHANGED: 'session:status-changed', TASK_UPDATED: 'task:updated' } }))

/** Each drain batch: its rows, and how many turns of the loop had run when it began. */
const batches = vi.hoisted(() => ({ calls: [] as Array<{ ids: string[]; turn: number }>, turn: 0, between: null as null | (() => Promise<void>) }))
vi.mock('../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../src/core/session-tracker.js')>()
  return {
    ...real,
    batchUpdateSessionRecords: async (...a: Parameters<typeof real.batchUpdateSessionRecords>) => {
      if ((a[1] as { status_reason?: string }).status_reason === 'orphan_no_pid') {
        if (batches.calls.length === 1 && batches.between) await batches.between()
        batches.calls.push({ ids: [...a[0]], turn: batches.turn })
      }
      return real.batchUpdateSessionRecords(...a)
    },
  }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { closeDb } from '../../src/core/session-db.js'
import { _resetSessionTrackerForTesting, createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'

/** Rows a batch writes (session-health-monitor.ts ORPHAN_DRAIN_BATCH). */
const BATCH = 10
const ROWS = 2 * BATCH + 3
const LONG_AGO = '2026-01-01T00:00:00.000Z'

async function wipe(): Promise<void> {
  closeDb()
  _resetSessionTrackerForTesting()
  batches.calls = []
  batches.between = null
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
}
beforeEach(wipe)
afterEach(wipe)

describe('the health monitor\'s drain of the orphan dead-pool', () => {
  it('writes in batches, a turn of the loop between two, each row judged again in its batch', async () => {
    const ids = Array.from({ length: ROWS }, (_, i) => `orphan-${String(i).padStart(3, '0')}`)
    for (const id of ids) {
      await createSessionRecord(id, `task-${id}`, 'proj')
      await updateSessionRecord(id, { process_status: 'running', last_status_change: LONG_AGO } as never)
    }
    // A row of the second batch whose session started again between two batches: it has a pid now.
    let later = ''
    batches.between = async () => {
      later = batches.calls[0] ? ids.find((id) => !batches.calls[0]!.ids.includes(id))! : ''
      await updateSessionRecord(later, { pid: process.pid } as never)
    }
    let on = true
    const turn = () => { batches.turn++; if (on) setImmediate(turn) }
    setImmediate(turn)
    try {
      await new SessionHealthMonitor().check()
    } finally {
      on = false
    }
    expect(batches.calls.map((c) => c.ids.length)).toEqual([BATCH, BATCH, 3])
    for (let i = 1; i < batches.calls.length; i++) expect(batches.calls[i]!.turn, `a turn of the loop before batch ${i + 1}`).toBeGreaterThan(batches.calls[i - 1]!.turn)
    expect(later).not.toBe('')
    const kept = await getSessionByClaudeId(later)
    expect(kept?.process_status).toBe('running')
    expect(kept?.pid).toBe(process.pid)
    for (const id of ids.filter((x) => x !== later)) expect((await getSessionByClaudeId(id))?.process_status, id).toBe('stopped')
  })

  it('a row archived between the scan and its batch is left alone', async () => {
    const ids = Array.from({ length: ROWS }, (_, i) => `orphan-${String(i).padStart(3, '0')}`)
    for (const id of ids) {
      await createSessionRecord(id, `task-${id}`, 'proj')
      await updateSessionRecord(id, { process_status: 'running', last_status_change: LONG_AGO } as never)
    }
    let archived = ''
    batches.between = async () => {
      archived = ids.find((id) => !batches.calls[0]!.ids.includes(id))!
      await updateSessionRecord(archived, { archived: true, archive_reason: 'a person archived it' } as never)
    }
    await new SessionHealthMonitor().check()
    expect(archived).not.toBe('')
    const kept = await getSessionByClaudeId(archived)
    expect(kept?.archived).toBe(true)
    expect(kept?.process_status).toBe('running')
    expect(kept?.status_reason).not.toBe('orphan_no_pid')
  })
})
