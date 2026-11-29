/**
 * Snapshot pull: a host whose getState calls time out gets one pull a tick, not one
 * per session (2026-11-29: a flapping link to a dev host cost every tick two waves
 * of 5 s timeouts, a warning per session each, until the log-spike alarm rose).
 * Its skipped sessions keep their place and are pulled once the host answers; a
 * healthy host beside it is pulled as usual.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-health-host-stall'))

const stuckHosts = new Set<string>()
const sentTo: { host: string; sid: string }[] = []
vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  probeDaemonSession: async () => null,
  getPooledSnapshotConnection: (host: string) => ({
    hasCapability: () => true,
    send: (_cmd: string, args: { sid: string }) => {
      sentTo.push({ host, sid: args.sid })
      return stuckHosts.has(host) ? new Promise(() => {}) : Promise.resolve({ ok: true, exists: true })
    },
  }),
}))
vi.mock('../../src/core/session-snapshot-apply.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/core/session-snapshot-apply.js')>(),
  applySnapshot: async () => ({ outcome: 'shadow' as const, diverged: false }),
}))
vi.mock('../../src/providers/session-manager.js', () => ({ getRegisteredSessionManager: () => null }))
vi.mock('../../src/core/task-manager.js', () => ({
  queryTasksSlim: async () => [],
  listTasksByIds: async () => [],
  getTask: async () => undefined,
}))

import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { setSnapshotModeForTests, _resetSnapshotGateForTests } from '../../src/core/session-snapshot-gate.js'
import { resetHostProbeStalls } from '../../src/core/sessions/host-probe-stalls.js'
import { log } from '../../src/logging/index.js'
import type { SessionRecord } from '../../src/core/types.js'

const MSG = 'health monitor: per-session probe timed out — assuming safe default'
const OLD = new Date(Date.now() - 30 * 60_000).toISOString()
const onHost = (host: string, n: number): SessionRecord[] => Array.from({ length: n }, (_, i) => ({
  claudeSessionId: `${host}-${i}`, taskId: '', project: 'proj', process_status: 'idle', mode: 'default',
  startedAt: OLD, lastActiveAt: OLD, last_status_change: OLD, messageCount: 0, host,
}) as SessionRecord)

type Steps = { checkSnapshotPull(s: SessionRecord[]): Promise<void> }
const pull = (m: SessionHealthMonitor, s: SessionRecord[]) => (m as unknown as Steps).checkSnapshotPull(s)

let warn: ReturnType<typeof vi.spyOn>
beforeEach(() => {
  process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS = '20'
  stuckHosts.clear(); sentTo.length = 0
  resetHostProbeStalls()
  _resetSnapshotGateForTests()
  setSnapshotModeForTests('shadow')
  warn = vi.spyOn(log.session, 'warn').mockImplementation(() => {})
  vi.spyOn(log.session, 'debug').mockImplementation(() => {})
  vi.spyOn(log.session, 'info').mockImplementation(() => {})
})
afterEach(() => {
  delete process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS
  vi.restoreAllMocks()
})

const timeoutWarnings = () => warn.mock.calls.filter(c => c[0] === MSG).length

describe('snapshot pull on a host that stopped answering', () => {
  it('its first wave times out, the rest of the tick skips it, and it warns once', async () => {
    stuckHosts.add('devbox')
    await pull(new SessionHealthMonitor(), onHost('devbox', 10))
    // The first wave goes out together (DAEMON_RPC_CONCURRENCY); after it, none.
    expect(sentTo.length).toBeLessThanOrEqual(4)
    expect(sentTo.length).toBeGreaterThan(0)
    expect(timeoutWarnings()).toBe(1)
  })

  it('a later tick sends it one pull; once it answers, its skipped sessions are pulled', async () => {
    stuckHosts.add('devbox')
    const monitor = new SessionHealthMonitor()
    const sessions = onHost('devbox', 10)
    await pull(monitor, sessions)
    const firstWave = new Set(sentTo.map(s => s.sid))
    sentTo.length = 0

    await pull(monitor, sessions)
    expect(sentTo).toHaveLength(1)
    expect(firstWave.has(sentTo[0].sid)).toBe(false) // a skipped session went first
    expect(timeoutWarnings()).toBe(1)

    stuckHosts.delete('devbox')
    sentTo.length = 0
    await pull(monitor, sessions)
    // This tick's one pull answers: the stall is over.
    expect(sentTo).toHaveLength(1)
    sentTo.length = 0
    await pull(monitor, sessions)
    // The next tick pulls every session not yet pulled, the usual few at a time.
    expect(sentTo).toHaveLength(10 - firstWave.size - 2)
    expect(timeoutWarnings()).toBe(1)
  })

  it('its skipped sessions take no slot of the cap from another host', async () => {
    stuckHosts.add('devbox')
    const monitor = new SessionHealthMonitor()
    await pull(monitor, onHost('devbox', 1))
    sentTo.length = 0
    // More sessions of the stalled host than the cap (10), the healthy one listed last.
    await pull(monitor, [...onHost('devbox', 15), ...onHost('goodbox', 1)])
    expect(sentTo.filter(s => s.host === 'devbox')).toHaveLength(1)
    expect(sentTo.filter(s => s.host === 'goodbox')).toHaveLength(1)
  })

  it('a healthy host beside it is pulled as usual', async () => {
    stuckHosts.add('devbox')
    const monitor = new SessionHealthMonitor()
    await pull(monitor, [...onHost('devbox', 3), ...onHost('goodbox', 3)])
    sentTo.length = 0
    await pull(monitor, [...onHost('devbox', 6), ...onHost('goodbox', 6)])
    expect(sentTo.filter(s => s.host === 'goodbox')).toHaveLength(3)
    expect(sentTo.filter(s => s.host === 'devbox')).toHaveLength(1)
  })
})
