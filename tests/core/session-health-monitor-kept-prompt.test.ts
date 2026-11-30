/**
 * The health monitor settles the prompts a stop kept for the rescue (cannotAnswerPrompts):
 *   - the rescue probe finds the process gone: the stop is final, the prompt goes;
 *   - the probe finds it alive: the session is rescued and still asks;
 *   - the record aged out of the rescue's window (a host that never reconnects is probed by
 *     nobody): the monitor drops the prompt itself, with no probe at all.
 * Real session store and feed; only the daemon's answer is faked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-kept-prompt'))

let probeResult: { alive: boolean; pid: number | null } = { alive: false, pid: null }
let probes = 0
vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => true,
  getDaemonDisconnectedSince: () => null,
  probeDaemonSession: async () => { probes++; return probeResult },
  getPooledSnapshotConnection: () => null,
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { addNotification, listNotifications } from '../../src/core/notifications/store.js'
import { _resetForTesting as _resetTasksForTesting } from '../../src/core/task-manager.js'
import {
  createSessionRecord, updateSessionRecord, getSessionByClaudeId, listSessions, _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'

const ASK = { toolName: 'Bash', subtype: 'can_use_tool', receivedAt: '2026-11-30T00:00:00.000Z' }
const HOUR = 3_600_000

beforeEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  _resetTasksForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  probeResult = { alive: false, pid: null }
  probes = 0
})

afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** A stopped session on a host, its prompt kept by a stop the rescue may undo. */
async function keptPrompt(sid: string, requestId: string, ageMs: number): Promise<void> {
  await createSessionRecord(sid, `task-${sid}`, 'walnut')
  await updateSessionRecord(sid, { host: 'devhost', process_status: 'running', pendingPermission: { ...ASK, requestId } } as never)
  await addNotification({ kind: 'permission', severity: 'warning', title: 'Bash', dedupKey: `perm:${requestId}`, requestId, sessionId: sid })
  await updateSessionRecord(sid, {
    process_status: 'stopped', last_status_change: new Date().toISOString(),
    status_reason: 'liveness_check_failed', status_changed_by: 'health-monitor',
  } as never)
  await updateSessionRecord(sid, { last_status_change: new Date(Date.now() - ageMs).toISOString() } as never)
  expect((await getSessionByClaudeId(sid))?.pendingPermission?.requestId).toBe(requestId)
}

async function cardOf(requestId: string): Promise<string | undefined> {
  const { feed } = await listNotifications()
  return feed.find((n) => n.dedupKey === `perm:${requestId}`)?.resolved
}

async function recover(): Promise<void> {
  const monitor = new SessionHealthMonitor() as unknown as {
    recoverInfraFailedSessions(s: unknown[], u: typeof updateSessionRecord): Promise<void>
  }
  await monitor.recoverInfraFailedSessions(await listSessions(), updateSessionRecord)
}

describe('a prompt a stop kept for the rescue', () => {
  it('goes when the rescue probe finds the process gone', async () => {
    await keptPrompt('kp-dead', 'req-dead', 5 * 60_000)
    await recover()
    expect(probes).toBe(1)
    expect((await getSessionByClaudeId('kp-dead'))?.pendingPermission).toBeUndefined()
    await vi.waitFor(async () => { expect(await cardOf('req-dead')).toBe('expired') }, { timeout: 10_000, interval: 25 })
  })

  it('stays when the probe finds the process alive: the session is rescued and still asks', async () => {
    probeResult = { alive: true, pid: 4321 }
    await keptPrompt('kp-alive', 'req-alive', 5 * 60_000)
    await recover()
    const rescued = await getSessionByClaudeId('kp-alive')
    expect(rescued?.process_status).toBe('idle')
    expect(rescued?.pendingPermission?.requestId).toBe('req-alive')
    for (let i = 0; i < 5; i++) await new Promise<void>((resolve) => setImmediate(resolve))
    expect(await cardOf('req-alive')).toBeUndefined()
  })

  it('goes once the record ages out of the rescue window, though no probe ever runs', async () => {
    await keptPrompt('kp-aged', 'req-aged', 25 * HOUR)
    await recover()
    expect(probes).toBe(0)
    expect((await getSessionByClaudeId('kp-aged'))?.pendingPermission).toBeUndefined()
    await vi.waitFor(async () => { expect(await cardOf('req-aged')).toBe('expired') }, { timeout: 10_000, interval: 25 })
  })
})
