/**
 * A session just adopted (core/offline-merge/adopted-state.ts) is live by its host's record before the connection looks
 * at it, and its row has no pid yet: that look writes the one the host names (providers/daemon-connection.ts
 * recoverDisconnectedSessions). Without it the list of live sessions leaves the session out (sessions/live-sessions.ts)
 * and the sweep of ended ones cannot name its process (sessions/owner-stop.ts).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-adopted-pid'))

import { DaemonConnection } from '../../src/providers/daemon-connection.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { addTask } from '../../src/core/task-manager.js'
import { closeDb } from '../../src/core/task-db.js'
import { setSnapshotModeForTests } from '../../src/core/session-snapshot-gate.js'

const S = 'abababab-7777-4777-8777-000000000001'
const PID = 4_303_003
const idle = { v: 900, cliState: 'idle', turnActive: false, pendingPermission: null, gatingBgCount: 0, teamActive: false, cronActive: false, lastResult: { isError: false, endOffset: 900 }, pid: PID, exitCode: null, streamEpoch: '1:2:3' }

beforeEach(() => setSnapshotModeForTests('enforce'))
afterAll(() => { setSnapshotModeForTests(null); closeDb() })

describe('the look at a live session whose row names no process', () => {
  it('writes the pid its host names, and leaves one the row has', async () => {
    const { task } = await addTask({ title: 'Count the beds', project: 'Garden' })
    await createSessionRecord(S, task.id, 'Garden', '/srv/garden', { host: 'devbox', initialProcessStatus: 'idle' })
    const conn = new DaemonConnection('devbox', null)
    vi.spyOn(conn, 'hasCapability').mockImplementation((name) => name === 'snapshot-v1')
    vi.spyOn(conn, 'send').mockImplementation(async (cmd) => (cmd === 'getState' ? { ok: true, exists: true, alive: true, snapshot: idle } : { ok: true, alive: true, pid: PID }) as never)
    const look = () => (conn as unknown as { recoverDisconnectedSessions(only: ReadonlySet<string>): Promise<void> }).recoverDisconnectedSessions(new Set([S]))
    await look()
    expect(await getSessionByClaudeId(S)).toMatchObject({ process_status: 'idle', pid: PID })
    await updateSessionRecord(S, { pid: PID + 1 })
    await look()
    expect((await getSessionByClaudeId(S))?.pid).toBe(PID + 1)
  })
})
