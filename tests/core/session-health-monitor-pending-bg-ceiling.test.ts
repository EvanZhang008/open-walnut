/**
 * The health monitor's background-task reconcile waits on each session's host no longer than
 * the per-session probe ceiling, as every other daemon round trip of a tick does.
 *
 * 2026-12-09 01:53Z, after a wake: a host's link was up but answered nothing, and the
 * pendingBgTasks phase alone held the tick 16.9 s (daemon commands time out at 30 s), while
 * the liveness and snapshot probes beside it gave up after 5 s each. A reconcile that outlives
 * its ceiling goes on by itself, and the next tick does not ask that session again until it ends.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-health-pending-bg-ceiling'))

const reconcile = vi.fn<(sid: string) => Promise<void>>()
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: { reconcilePendingBackgroundTasks: (sid: string) => reconcile(sid) },
}))

import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import type { SessionRecord } from '../../src/core/types.js'

type PendingBg = { reconcilePendingBackgroundTasks(sessions: SessionRecord[]): Promise<void> }
const phaseOf = (m: SessionHealthMonitor) => m as unknown as PendingBg
const row = (sid: string, host = 'devbox') => ({ claudeSessionId: sid, host }) as unknown as SessionRecord

const CEILING_MS = 50

beforeEach(() => {
  vi.stubEnv('WALNUT_HEALTH_PROBE_TIMEOUT_MS', String(CEILING_MS))
  reconcile.mockReset()
})
afterEach(() => { vi.unstubAllEnvs() })

describe('health monitor: pendingBgTasks under the per-session ceiling', () => {
  it('a host that never answers costs the phase one ceiling, not its command timeout', async () => {
    reconcile.mockImplementation(() => new Promise<void>(() => {}))
    const t0 = Date.now()
    await phaseOf(new SessionHealthMonitor()).reconcilePendingBackgroundTasks([row('quiet-a'), row('quiet-b'), row('quiet-c')])
    const took = Date.now() - t0
    expect(reconcile).toHaveBeenCalledTimes(3)
    expect(took).toBeGreaterThanOrEqual(CEILING_MS - 5)
    // The reconciles never settle, so without the ceiling this await would outlast the test: the
    // phase returning at all proves it gave up at the ceiling instead of waiting on the host.
  })

  it('a session whose reconcile still runs is not asked again until it ends; the others are', async () => {
    let finish: () => void = () => {}
    reconcile.mockImplementation((sid) => (sid === 'slow' ? new Promise<void>((resolve) => { finish = resolve }) : Promise.resolve()))
    const monitor = new SessionHealthMonitor()
    await phaseOf(monitor).reconcilePendingBackgroundTasks([row('slow'), row('quick')])
    await phaseOf(monitor).reconcilePendingBackgroundTasks([row('slow'), row('quick')])
    expect(reconcile.mock.calls.map((c) => c[0])).toEqual(['slow', 'quick', 'quick'])

    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    await phaseOf(monitor).reconcilePendingBackgroundTasks([row('slow')])
    expect(reconcile.mock.calls.map((c) => c[0])).toEqual(['slow', 'quick', 'quick', 'slow'])
  })

  it('a reconcile that fails neither escapes the phase nor keeps its session out of the next tick', async () => {
    reconcile.mockRejectedValueOnce(new Error('daemon command timeout: tasks.list (30000ms)'))
    const monitor = new SessionHealthMonitor()
    await expect(phaseOf(monitor).reconcilePendingBackgroundTasks([row('flaky')])).resolves.toBeUndefined()
    reconcile.mockResolvedValue(undefined)
    await phaseOf(monitor).reconcilePendingBackgroundTasks([row('flaky')])
    expect(reconcile).toHaveBeenCalledTimes(2)
  })
})
