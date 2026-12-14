/**
 * The one-session-per-task split (sessions/split-multi-session-tasks.ts) on a store that still holds
 * tasks with several sessions (an upgrade from a build before 2026-10-21): it detaches them with a
 * turn of the loop every SPLIT_TURN_WRITES writes, each row judged again when its turn comes. Each
 * write's awaits resolve at once, so before, the whole split was one turn: 6,258 rows to detach held a
 * leader's start 30 to 36 s of CPU (tests/core/session-store-boot-budget.test.ts, 2026-12-14).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('split-multi-session-turns'))
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => true, isProcessAliveAsync: async () => true }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ isDaemonConnected: () => true, getDaemonDisconnectedSince: () => null }))

/** The turn of the loop each session write of the split began in, and a step run before its 26th. */
const w = vi.hoisted(() => ({ turns: [] as number[], turn: 0, between: null as null | (() => Promise<void>) }))
vi.mock('../../../src/core/session-tracker.js', async (orig) => {
  const real = await orig<typeof import('../../../src/core/session-tracker.js')>()
  const noted = async () => {
    if (w.turns.length === 25 && w.between) { const step = w.between; w.between = null; await step() }
    w.turns.push(w.turn)
  }
  return {
    ...real,
    updateSessionRecord: async (...a: Parameters<typeof real.updateSessionRecord>) => { await noted(); return real.updateSessionRecord(...a) },
    updateSessionRecordConditionally: async (...a: Parameters<typeof real.updateSessionRecordConditionally>) => { await noted(); return real.updateSessionRecordConditionally(...a) },
  }
})

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeDb, getDb } from '../../../src/core/session-db.js'
import { _resetSessionTrackerForTesting, getSessionByClaudeId } from '../../../src/core/session-tracker.js'
import * as tracker from '../../../src/core/session-tracker.js'
import { splitMultiSessionTasks } from '../../../src/core/sessions/split-multi-session-tasks.js'

/** Writes between two turns (split-multi-session-tasks.ts SPLIT_TURN_WRITES). */
const TURN_WRITES = 25
const TASKS = 20
const PER_TASK = 4

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  w.turns = []
  w.between = null
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the split of tasks that hold several sessions', () => {
  it('takes a turn of the loop every 25 writes, and a write made between two keeps', async () => {
    // Tasks the task store does not hold (no task update): only the session writes count.
    await getSessionByClaudeId('none')
    const insert = getDb()!.prepare(`INSERT INTO sessions (claude_session_id, task_id, project, process_status, mode, started_at, last_active_at, message_count, archived, status_revision)
      VALUES (?, ?, '', 'stopped', 'default', ?, ?, 3, 0, 1)`)
    for (let t = 0; t < TASKS; t++) {
      for (let k = 0; k < PER_TASK; k++) {
        const at = `2026-10-0${k + 1}T00:00:00.000Z`
        insert.run(`s-${t}-${k}`, `task-${t}`, at, at)
      }
    }
    _resetSessionTrackerForTesting()
    // The oldest session of the last task (one the split detaches) moves to another task between two turns.
    const moved = `s-${TASKS - 1}-0`
    w.between = async () => { await tracker.updateSessionRecord(moved, { taskId: 'task-moved' }) }
    let on = true
    const tick = () => { w.turn++; if (on) setImmediate(tick) }
    setImmediate(tick)
    let result
    try {
      result = await splitMultiSessionTasks()
    } finally {
      on = false
    }
    const toDetach = TASKS * (PER_TASK - 1)
    // The step's own write is one of them; the moved row is left as it now stands.
    const writes = w.turns.length
    expect(writes).toBeGreaterThanOrEqual(toDetach)
    expect(result.detached).toBe(toDetach - 1)
    const perTurn = new Map<number, number>()
    for (const t of w.turns) perTurn.set(t, (perTurn.get(t) ?? 0) + 1)
    expect(perTurn.size, 'turns the writes began in').toBeGreaterThanOrEqual(Math.ceil(toDetach / TURN_WRITES))
    expect(Math.max(...perTurn.values()), 'writes in one turn').toBeLessThanOrEqual(TURN_WRITES + 1)
    expect((await getSessionByClaudeId(moved))?.taskId).toBe('task-moved')
    expect((await getSessionByClaudeId(`s-${TASKS - 1}-1`))?.taskId ?? '').toBe('')
  })
})
