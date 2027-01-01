/**
 * C2 session-snapshot-apply — projection + v-gate + shadow/enforce semantics
 * (docs/plan/session-snapshot-source-of-truth.md §5, acceptance layer 4).
 *
 * Uses the REAL session-tracker over an isolated SQLite (mock-constants tmp
 * home) — the conditional write, consumedOffset arbitration, status_history
 * and the enforce-mode legacy-writer gate all execute production code. Only
 * the session runner (live in-memory sync) is mocked.
 *
 * MACHINE SAFETY: isolated tmp WALNUT_HOME via createMockConstants; no
 * daemons, no ports, no ~/.open-walnut.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-snap-apply'))

// Live runner registry: applySnapshot (enforce) syncs the in-memory status of
// a live ClaudeCodeSession via setProcessStatusFromReconciler.
const liveRunnerSync = vi.fn()
const liveWatermarkReset = vi.fn()
const liveForegroundSync = vi.fn()
let liveSessionId: string | null = null
const liveSession = { turnGen: 1, processStatus: 'idle', consumedOffset: -1, hasPendingPermission: false, setProcessStatusFromReconciler: liveRunnerSync, setForegroundFromSnapshot: liveForegroundSync, resetConsumedOffsetFromSnapshot: liveWatermarkReset }
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    findSessionByClaudeId: (sid: string) =>
      sid === liveSessionId
        ? liveSession
        : undefined,
  },
}))

import type { SessionSnapshot } from '../../src/providers/daemon-fold.js'
import { foldLines, assembleSnapshot } from '../../src/providers/daemon-fold.js'
import { parkedSubagentStream } from '../helpers/parked-subagent-stream.js'
import {
  projectProcessStatus,
  applySnapshot,
  captureSnapshotReadGuard,
  setSnapshotModeForTests,
  isSnapshotCovered,
  markSnapshotCovered,
  getAppliedV,
  getDivergenceCounters,
  _resetSnapshotGateForTests,
  _resetSnapshotApplyForTests,
  DRAIN_FOLLOWUP_GRACE_MS,
  RUNNING_UNBACKED_MS,
  runningUnbacked,
} from '../../src/core/session-snapshot-apply.js'
import {
  createSessionRecord,
  updateSessionRecord,
  getSessionByClaudeId,
  _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js'
import { addTask, updateTaskRaw, getTask } from '../../src/core/task-manager.js'
import { enqueueMessage, getQueue, resetCache as resetQueueCache } from '../../src/core/session-message-queue.js'
import * as taskManager from '../../src/core/task-manager.js'
import * as sessionTracker from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { bus, EventNames, type BusEvent } from '../../src/core/event-bus.js'
import { log } from '../../src/logging/index.js'
import { WALNUT_HOME, SESSION_QUEUE_FILE } from '../../src/constants.js'

it('retains the daemon pid for a failed turn while the CLI is alive', async () => {
  setSnapshotModeForTests('enforce');
  await seedSession('live-command-error');
  await applySnapshot('live-command-error', snap({ cliState: 'idle', turnActive: false, pid: process.pid,
    lastResult: { isError: true, endOffset: 100 } }), 'test');
  expect((await getSessionByClaudeId('live-command-error'))?.pid).toBe(process.pid);
  expect((await getSessionByClaudeId('live-command-error'))?.process_status).toBe('error');
});

it('clears a live error pid when death arrives at the same stream version', async () => {
  setSnapshotModeForTests('enforce');
  await seedSession('same-v-death');
  const failed = snap({ cliState: 'idle', turnActive: false, pid: process.pid, lastResult: { isError: true, endOffset: 100 } });
  await applySnapshot('same-v-death', failed, 'test');
  await applySnapshot('same-v-death', { ...failed, cliState: 'dead', pid: null, exitCode: 0 }, 'test');
  expect((await getSessionByClaudeId('same-v-death'))?.pid).toBeUndefined();
});

it('recovers a live error pid from same-version daemon evidence', async () => {
  setSnapshotModeForTests('enforce');
  await seedSession('missing-error-pid');
  await updateSessionRecord('missing-error-pid', { process_status: 'error', consumedOffset: 100 });
  await applySnapshot('missing-error-pid', snap({ cliState: 'idle', turnActive: false, pid: process.pid,
    lastResult: { isError: true, endOffset: 100 } }), 'test');
  expect((await getSessionByClaudeId('missing-error-pid'))?.pid).toBe(process.pid);
});

it('does not revive a dead error pid with a stale same-version live snapshot', async () => {
  setSnapshotModeForTests('enforce');
  await seedSession('stale-live-after-death');
  const failed = snap({ cliState: 'idle', turnActive: false, pid: process.pid, lastResult: { isError: true, endOffset: 100 } });
  await applySnapshot('stale-live-after-death', failed, 'test');
  const guard = await captureSnapshotReadGuard('stale-live-after-death');
  await applySnapshot('stale-live-after-death', { ...failed, cliState: 'dead', pid: null }, 'test');
  expect(guard((await getSessionByClaudeId('stale-live-after-death'))!)).toBe(false);
  await applySnapshot('stale-live-after-death', failed, 'test');
  expect((await getSessionByClaudeId('stale-live-after-death'))?.pid).toBeUndefined();
});

// ── snapshot factory ──
function snap(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    v: 100,
    cliState: 'running',
    turnActive: true,
    pendingPermission: null,
    gatingBgCount: 0,
    teamActive: false,
    lastResult: null,
    pid: 4242,
    exitCode: null,
    ...overrides,
  }
}

async function seedSession(sid: string, extra: Record<string, unknown> = {}): Promise<void> {
  await createSessionRecord(sid, '', 'proj', '/tmp/snap-apply', { pid: process.pid })
  if (Object.keys(extra).length > 0) await updateSessionRecord(sid, extra as never)
}

beforeEach(async () => {
  resetQueueCache()
  closeDb()
  _resetSessionTrackerForTesting()
  _resetSnapshotGateForTests()
  _resetSnapshotApplyForTests()
  bus.clear()
  liveSessionId = null
  liveSession.turnGen = 1
  liveSession.processStatus = 'idle'
  liveSession.consumedOffset = -1
  liveSession.hasPendingPermission = false
  liveRunnerSync.mockClear()
  liveWatermarkReset.mockClear()
  liveForegroundSync.mockClear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  closeDb()
  _resetSessionTrackerForTesting()
  _resetSnapshotGateForTests()
  _resetSnapshotApplyForTests()
  bus.clear()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
})

// ── projection table (contract §5, exact order) ──
describe('projectProcessStatus — projection table', () => {
  it('dead + error result → error', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: 0,
      lastResult: { isError: true, endOffset: 90 },
    }))).toBe('error')
  })

  it('dead + non-zero exit → error (even with clean lastResult)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: 137,
      lastResult: { isError: false, endOffset: 90 },
    }))).toBe('error')
  })

  it('dead + clean exit + clean result → stopped', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: 0,
      lastResult: { isError: false, endOffset: 90 },
    }))).toBe('stopped')
  })

  it('dead + null exitCode + no result → stopped (exitCode ?? 0)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: null, lastResult: null,
    }))).toBe('stopped')
  })

  it('waiting → running (display-layer waiting; frozen v1 enum)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'waiting', turnActive: true,
      pendingPermission: { requestId: 'req-1', toolName: 'Bash' },
    }))).toBe('running')
    // waiting outranks a trailing error result — the turn is paused, not over.
    expect(projectProcessStatus(snap({
      cliState: 'waiting', turnActive: false,
      lastResult: { isError: true, endOffset: 50 },
    }))).toBe('running')
  })

  it('turnActive → running', () => {
    expect(projectProcessStatus(snap({ cliState: 'running', turnActive: true }))).toBe('running')
    // turnActive outranks a (stale) error result — running invalidates it.
    expect(projectProcessStatus(snap({
      cliState: 'running', turnActive: true,
      lastResult: { isError: true, endOffset: 50 },
    }))).toBe('running')
  })

  it('idle + error result → error', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false,
      lastResult: { isError: true, endOffset: 90 },
    }))).toBe('error')
  })

  it('idle + clean result → idle', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false,
      lastResult: { isError: false, numTurns: 1, endOffset: 90 },
    }))).toBe('idle')
  })

  it('idle + no result → idle', () => {
    expect(projectProcessStatus(snap({ cliState: 'idle', turnActive: false }))).toBe('idle')
  })
})

// ── v-gate ──
describe('applySnapshot — v-gate', () => {
  it('drops a snapshot older than the in-memory watermark (stale)', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'vgate-stale'
    await seedSession(sid, { process_status: 'running' })
    const first = await applySnapshot(sid, snap({ v: 500 }), 'test')
    expect(first.outcome).toBe('shadow')
    const stale = await applySnapshot(sid, snap({ v: 400 }), 'test')
    expect(stale.outcome).toBe('stale')
  })

  it('equal v with identical projection is a noop (idempotence)', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'vgate-idem'
    await seedSession(sid, { process_status: 'running' })
    await applySnapshot(sid, snap({ v: 500, turnActive: true }), 'test')
    const dup = await applySnapshot(sid, snap({ v: 500, turnActive: true }), 'test')
    expect(dup.outcome).toBe('noop')
  })

  it('seeds the watermark from record.consumedOffset on first sight', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'vgate-seed'
    await seedSession(sid, { process_status: 'running', consumedOffset: 1000 })
    // v below the durable watermark → stale on the VERY FIRST apply.
    const below = await applySnapshot(sid, snap({ v: 900 }), 'test')
    expect(below.outcome).toBe('stale')
    // v AT the watermark with an identical projection → pure duplicate (noop).
    const at = await applySnapshot(sid, snap({ v: 1000, turnActive: true }), 'test')
    expect(at.outcome).toBe('noop')
    // v beyond the watermark passes the gate and is evaluated.
    const beyond = await applySnapshot(sid, snap({ v: 1100 }), 'test')
    expect(beyond.outcome).toBe('shadow')
  })
})

describe('applySnapshot connection recovery at a settled watermark', () => {
  const connectionError = {
    process_status: 'error', status_reason: 'remote_unreachable', status_changed_by: 'health-monitor',
    errorKind: 'infra', errorMessage: 'Connection lost', consumedOffset: 100, streamEpoch: 'connection-epoch',
  }
  const settled = () => snap({ v: 100, cliState: 'idle', turnActive: false,
    lastResult: { isError: false, endOffset: 90 }, streamEpoch: 'connection-epoch' })

  it.each([0, 1])('recovers %s detached tasks, clears connection activity, and preserves completed tasks', async (detachedBgCount) => {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'Completed recovery check' })
    await updateTaskRaw(task.id, { phase: 'COMPLETE' })
    const sid = `connection-bg-${detachedBgCount}`
    await seedSession(sid, { ...connectionError, taskId: task.id, activity: 'Reconnecting to remote host...' })
    const guard = await captureSnapshotReadGuard(sid)
    const value = { ...settled(), detachedBgCount }
    expect(await applySnapshot(sid, value, 'reconnect-pull', guard)).toMatchObject({ outcome: 'applied', projected: detachedBgCount ? 'running' : 'idle' })
    const after = (await getSessionByClaudeId(sid))!
    expect(after).toMatchObject({ consumedOffset: 100, streamEpoch: 'connection-epoch', status_reason: 'snapshot_projection' })
    expect(after.errorMessage).toBeUndefined()
    expect(after.activity).toBeUndefined()
    expect((await getTask(task.id)).phase).toBe('COMPLETE')
    expect(await applySnapshot(sid, value, 'reconnect-pull', await captureSnapshotReadGuard(sid))).toMatchObject({ outcome: 'noop' })
  })

  it('clears a disproven connection diagnosis even when the real turn ended with an error', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'connection-still-error'
    await seedSession(sid, connectionError)
    const value = { ...settled(), lastResult: { isError: true, endOffset: 90 } }
    expect(await applySnapshot(sid, value, 'pull-30s', await captureSnapshotReadGuard(sid))).toMatchObject({ outcome: 'applied', projected: 'error' })
    const after = (await getSessionByClaudeId(sid))!
    expect(after.status_reason).toBe('snapshot_projection')
    expect(after.errorMessage).toBeUndefined()
    expect(after.errorKind).toBe('infra')
  })

  it('does not grant equal-version recovery to an unsolicited snapshot', async () => {
    setSnapshotModeForTests('enforce')
    await seedSession('connection-no-guard', connectionError)
    expect(await applySnapshot('connection-no-guard', settled(), 'daemon-push')).toMatchObject({ outcome: 'skipped' })
    expect((await getSessionByClaudeId('connection-no-guard'))?.process_status).toBe('error')
  })

  it.each([
    { status_changed_by: 'user' },
    { status_changed_by: 'snapshot' },
    { errorKind: 'terminal' },
    { status_reason: 'daemon_reported_exit' },
    { status_reason: 'api_error' },
    { process_status: 'stopped', status_reason: 'user_stopped' },
    { archived: true },
  ])('preserves non-connection terminal evidence and archived records: %j', async (overrides) => {
    setSnapshotModeForTests('enforce')
    const sid = 'connection-protected'
    await seedSession(sid, { ...connectionError, ...overrides })
    const before = (await getSessionByClaudeId(sid))!
    const result = await applySnapshot(sid, { ...settled(), detachedBgCount: 1 }, 'pull-30s', await captureSnapshotReadGuard(sid))
    expect(result.outcome).toBe('skipped')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe(before.process_status)
  })

  it('does not restore a connection with a snapshot older than the durable watermark', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'connection-old-snapshot'
    await seedSession(sid, connectionError)
    expect(await applySnapshot(sid, { ...settled(), v: 99 }, 'pull-30s', await captureSnapshotReadGuard(sid))).toMatchObject({ outcome: 'stale' })
    expect((await getSessionByClaudeId(sid))?.status_reason).toBe('remote_unreachable')
  })

  it.each(['before-apply', 'inside-write'])('refuses a new turn that arrives %s', async (timing) => {
    setSnapshotModeForTests('enforce')
    const sid = `connection-turn-${timing}`
    liveSessionId = sid
    await seedSession(sid, connectionError)
    const guard = await captureSnapshotReadGuard(sid)
    if (timing === 'before-apply') liveSession.turnGen++
    else {
      const update = sessionTracker.updateSessionRecordConditionally
      vi.spyOn(sessionTracker, 'updateSessionRecordConditionally').mockImplementationOnce(async (...args) => {
        liveSession.turnGen++
        return update(...args)
      })
    }
    expect(await applySnapshot(sid, settled(), 'pull-30s', guard)).toMatchObject({ outcome: 'skipped' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('error')
    expect(liveRunnerSync).not.toHaveBeenCalled()
  })

  it.each(['revision', 'epoch', 'watermark', 'permission', 'archive'])('refuses a concurrent %s change under the write lock', async (change) => {
    setSnapshotModeForTests('enforce')
    const sid = `connection-race-${change}`
    await seedSession(sid, connectionError)
    const guard = await captureSnapshotReadGuard(sid)
    const update = sessionTracker.updateSessionRecordConditionally
    vi.spyOn(sessionTracker, 'updateSessionRecordConditionally').mockImplementationOnce(async (...args) => {
      if (change === 'revision') await updateSessionRecord(sid, { activity: 'Using Bash' })
      if (change === 'epoch') await updateSessionRecord(sid, { streamEpoch: 'next-epoch', consumedOffset: 0 })
      if (change === 'watermark') await updateSessionRecord(sid, { consumedOffset: 200 })
      if (change === 'permission') await updateSessionRecord(sid, { pendingPermission: { requestId: 'req-new', toolName: 'Bash', input: {}, receivedAt: new Date().toISOString() } })
      if (change === 'archive') await updateSessionRecord(sid, { archived: true })
      return update(...args)
    })
    expect(await applySnapshot(sid, settled(), 'pull-30s', guard)).toMatchObject({ outcome: 'skipped' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('error')
  })
})

// ── shadow mode ──
describe('applySnapshot foreground evidence', () => {
  it('repairs foreground display from a duplicate running snapshot but never an older one', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'foreground-snapshot'
    await seedSession(sid, { process_status: 'running' })
    liveSessionId = sid
    const value = snap({ cliState: 'idle', turnActive: false, detachedBgCount: 1, lastResult: { isError: false, endOffset: 90 } })
    await applySnapshot(sid, value, 'pull-30s')
    expect(liveForegroundSync).toHaveBeenCalledWith(value, false)
    liveForegroundSync.mockClear()
    await applySnapshot(sid, value, 'pull-30s')
    expect(liveForegroundSync).toHaveBeenCalledWith(value, false)
    liveForegroundSync.mockClear()
    await applySnapshot(sid, { ...value, v: 99 }, 'pull-30s')
    expect(liveForegroundSync).not.toHaveBeenCalled()
  })
})

describe('applySnapshot reconnect activity', () => {
  it.each([100, 101])('clears a disproven reconnect hint at snapshot v=%s without changing work state', async (v) => {
    setSnapshotModeForTests('enforce')
    const sid = `reconnect-${v}`
    await seedSession(sid, {
      host: 'remote-dev', process_status: 'running', consumedOffset: 100,
      activity: 'Reconnecting to remote host...',
    })
    const before = (await getSessionByClaudeId(sid))!
    const events: BusEvent[] = []
    bus.subscribe('reconnect-activity-test', e => {
      if (e.name === EventNames.SESSION_STATUS_CHANGED) events.push(e)
    })
    const value = snap({ v, cliState: 'idle', turnActive: false, detachedBgCount: 1 })
    await applySnapshot(sid, value, 'pull-30s')
    const after = (await getSessionByClaudeId(sid))!
    expect(after.activity).toBeUndefined()
    expect(after.process_status).toBe('running')
    expect(after.pid).toBe(before.pid)
    expect(after.statusRevision).toBeGreaterThan(before.statusRevision!)
    expect(events.some(e => (e.data as { activity?: string | null }).activity === null)).toBe(true)
    if (v === 100) {
      expect(after.lastActiveAt).toBe(before.lastActiveAt)
      expect(after.last_status_change).toBe(before.last_status_change)
      expect(after.consumedOffset).toBe(before.consumedOffset)
    }
    const count = events.length
    await applySnapshot(sid, value, 'pull-30s')
    expect(events).toHaveLength(count)
  })

  it.each(['off', 'shadow'] as const)('does not clear reconnect activity in %s mode', async (mode) => {
    setSnapshotModeForTests(mode)
    const sid = `reconnect-${mode}`
    await seedSession(sid, { process_status: 'running', activity: 'Reconnecting to remote host...', consumedOffset: 100 })
    await applySnapshot(sid, snap(), 'pull-30s')
    expect((await getSessionByClaudeId(sid))?.activity).toBe('Reconnecting to remote host...')
  })

  it('does not clear reconnect activity from a stale snapshot', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'reconnect-stale'
    await seedSession(sid, { process_status: 'running', activity: 'Reconnecting to remote host...', consumedOffset: 200 })
    expect(await applySnapshot(sid, snap(), 'pull-30s')).toMatchObject({ outcome: 'stale' })
    expect((await getSessionByClaudeId(sid))?.activity).toBe('Reconnecting to remote host...')
  })

  it('preserves real tool activity and pending permission', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'reconnect-real-activity'
    const permission = { requestId: 'req-reconnect', toolName: 'Bash', input: {}, receivedAt: new Date().toISOString() }
    await seedSession(sid, { process_status: 'running', activity: 'Using Bash', pendingPermission: permission, consumedOffset: 100 })
    await applySnapshot(sid, snap({ cliState: 'waiting', turnActive: false, pendingPermission: { requestId: permission.requestId, toolName: permission.toolName } }), 'pull-30s')
    const after = (await getSessionByClaudeId(sid))!
    expect(after.activity).toBe('Using Bash')
    expect(after.pendingPermission).toEqual(permission)
  })

  it.each(['Using Bash', 'Reconnecting to remote host...'])('preserves a newer activity write: %s', async (activity) => {
    setSnapshotModeForTests('enforce')
    const sid = `reconnect-race-${activity}`
    await seedSession(sid, { process_status: 'running', activity: 'Reconnecting to remote host...', consumedOffset: 100 })
    const update = sessionTracker.updateSessionRecordConditionally
    const spy = vi.spyOn(sessionTracker, 'updateSessionRecordConditionally').mockImplementationOnce(async (...args) => {
      await updateSessionRecord(sid, { activity: 'New connection attempt' })
      await updateSessionRecord(sid, { activity })
      return update(...args)
    })
    await applySnapshot(sid, snap(), 'pull-30s')
    expect(spy).toHaveBeenCalled()
    expect((await getSessionByClaudeId(sid))?.activity).toBe(activity)
  })
})

describe('applySnapshot — shadow mode', () => {
  it('logs divergence and does NOT write the record', async () => {
    setSnapshotModeForTests('shadow')
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'shadow-diverge'
    await seedSession(sid, { process_status: 'running' })

    // Snapshot says the turn settled → projected 'idle' ≠ actual 'running'.
    const res = await applySnapshot(sid, snap({
      v: 800, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, endOffset: 780 },
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'shadow', diverged: true, projected: 'idle' })

    const divergenceCall = warnSpy.mock.calls.find(([msg]) => msg === 'snapshot-shadow divergence')
    expect(divergenceCall, 'divergence must be logged').toBeTruthy()
    expect(divergenceCall![1]).toMatchObject({
      sessionId: sid, projected: 'idle', actual: 'running', v: 800, source: 'daemon-push',
    })

    // Record untouched.
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running')
    expect(after?.status_changed_by).not.toBe('snapshot')
  })

  it('no divergence → no warn, still marks the session covered', async () => {
    setSnapshotModeForTests('shadow')
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'shadow-agree'
    await seedSession(sid, { process_status: 'running' })
    const res = await applySnapshot(sid, snap({ v: 300, turnActive: true }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'shadow', diverged: false })
    expect(warnSpy.mock.calls.find(([msg]) => msg === 'snapshot-shadow divergence')).toBeUndefined()
    expect(isSnapshotCovered(sid)).toBe(true)
  })
})

// ── enforce mode ──
describe('applySnapshot — enforce mode', () => {
  it('a projection that ends a turn itself (running → idle) announces session:turn-settled for the turn-end hooks', async () => {
    // The live runner never saw this result (server detached when the CLI
    // finished); hooks derive from session:result, so the settle must be told.
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-turn-settled'
    await seedSession(sid, { process_status: 'running', taskId: 'task-settled' })
    const settled: BusEvent[] = []
    bus.subscribe('snap-apply-settled', (e) => {
      if (e.name === EventNames.SESSION_TURN_SETTLED) settled.push(e)
    })

    const res = await applySnapshot(sid, snap({
      v: 900, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, endOffset: 880 },
    }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })
    expect(settled).toHaveLength(1)
    expect(settled[0]!.data).toEqual({ sessionId: sid, taskId: 'task-settled', source: 'pull-30s', v: 900 })

    // Replaying the same settled snapshot changes nothing and announces nothing.
    await applySnapshot(sid, snap({
      v: 900, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, endOffset: 880 },
    }), 'pull-30s')
    expect(settled).toHaveLength(1)
  })

  it('a projection that STARTS a turn (idle → running) or stops a session announces no settle', async () => {
    setSnapshotModeForTests('enforce')
    const settled: BusEvent[] = []
    bus.subscribe('snap-apply-settled-neg', (e) => {
      if (e.name === EventNames.SESSION_TURN_SETTLED) settled.push(e)
    })

    const starting = 'enforce-turn-starting'
    await seedSession(starting, { process_status: 'idle' })
    liveSessionId = starting
    expect(await applySnapshot(starting, snap({ v: 500, cliState: 'processing', turnActive: true }), 'daemon-push'))
      .toMatchObject({ outcome: 'applied', projected: 'running' })

    const dying = 'enforce-turn-dying'
    await seedSession(dying, { process_status: 'running' })
    expect(await applySnapshot(dying, snap({
      v: 700, cliState: 'dead', turnActive: false, exitCode: 0, pid: null,
      lastResult: { isError: false, endOffset: 690 },
    }), 'daemon-push')).toMatchObject({ outcome: 'applied', projected: 'stopped' })

    expect(settled).toHaveLength(0)
  })

  it('writes the projection, adopts the watermark, and emits status-changed', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-write'
    await seedSession(sid, { process_status: 'running', errorMessage: 'stale error text' })

    const events: BusEvent[] = []
    bus.subscribe('snap-apply-test', (e) => {
      if (e.name === EventNames.SESSION_STATUS_CHANGED) events.push(e)
    })

    const res = await applySnapshot(sid, snap({
      v: 900, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, endOffset: 880 },
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })

    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('idle')
    expect(after?.consumedOffset).toBe(900)
    expect(after?.status_reason).toBe('snapshot_projection')
    expect(after?.status_changed_by).toBe('snapshot')
    expect(after?.errorMessage == null).toBe(true) // cleared on non-error

    const mine = events.filter((e) => (e.data as { sessionId?: string }).sessionId === sid)
    expect(mine.length).toBe(1)
    expect((mine[0].data as { process_status?: string }).process_status).toBe('idle')
  })

  it('projects dead+error → error and preserves the terminal PID clear', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-dead-error'
    await seedSession(sid, { process_status: 'running' })
    const res = await applySnapshot(sid, snap({
      v: 700, cliState: 'dead', turnActive: false, exitCode: 1,
      lastResult: { isError: true, endOffset: 680 },
    }), 'reconnect-pull')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'error' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('error')
    // applyUpdateToSession clears PID on terminal transition — reused, not reimplemented.
    expect(after?.pid == null).toBe(true)
  })

  it('is idempotent: re-applying the same snapshot is a noop (no second emit)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-idem'
    await seedSession(sid, { process_status: 'running' })
    const s = snap({ v: 600, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 580 } })
    expect((await applySnapshot(sid, s, 'test')).outcome).toBe('applied')

    const events: BusEvent[] = []
    bus.subscribe('snap-apply-idem', (e) => {
      if (e.name === EventNames.SESSION_STATUS_CHANGED) events.push(e)
    })
    const second = await applySnapshot(sid, s, 'test')
    expect(second.outcome).toBe('noop')
    expect(events.length).toBe(0)
  })

  it('syncs the live runner in-memory status when a live instance exists', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-runner-sync'
    liveSessionId = sid
    await seedSession(sid, { process_status: 'running' })
    await applySnapshot(sid, snap({
      v: 500, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, endOffset: 480 },
    }), 'daemon-push')
    expect(liveRunnerSync).toHaveBeenCalledWith('idle')
  })

  it('no live runner instance → apply still succeeds without the sync', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'enforce-no-runner'
    liveSessionId = null
    await seedSession(sid, { process_status: 'running' })
    const res = await applySnapshot(sid, snap({
      v: 500, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 480 },
    }), 'daemon-push')
    expect(res.outcome).toBe('applied')
    expect(liveRunnerSync).not.toHaveBeenCalled()
  })
})

// ── exclusions ──
describe('applySnapshot — exclusions (contract §5 step 4)', () => {
  it('mode off → disabled, nothing runs', async () => {
    setSnapshotModeForTests('off')
    const sid = 'excl-off'
    await seedSession(sid, { process_status: 'running' })
    expect((await applySnapshot(sid, snap({ v: 100 }), 'test')).outcome).toBe('disabled')
  })

  it('unknown session → no-record', async () => {
    setSnapshotModeForTests('enforce')
    expect((await applySnapshot('excl-missing', snap(), 'test')).outcome).toBe('no-record')
  })

  it.each(['codex', 'gemini', 'opencode', 'goose', 'custom'] as const)(
    '%s engine is excluded (journal-projected, no snapshot to pull)',
    async (engine) => {
      setSnapshotModeForTests('enforce')
      const sid = `excl-${engine}`
      await seedSession(sid, { process_status: 'running', engine })
      const res = await applySnapshot(sid, snap({ v: 100, cliState: 'idle', turnActive: false }), 'test')
      expect(res).toMatchObject({ outcome: 'excluded', reason: 'engine-no-snapshot-pull' })
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
      expect(isSnapshotCovered(sid)).toBe(false)
    },
  )

  it('embedded provider is excluded', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'excl-embedded'
    await seedSession(sid, { process_status: 'running', provider: 'embedded' })
    const res = await applySnapshot(sid, snap({ v: 100 }), 'test')
    expect(res).toMatchObject({ outcome: 'excluded', reason: 'provider-embedded' })
  })

  it('awaiting_spawn pre-spawn record is excluded', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'excl-awaiting'
    await seedSession(sid, {
      process_status: 'running', status_reason: 'awaiting_spawn', status_changed_by: 'system',
    })
    const res = await applySnapshot(sid, snap({ v: 100 }), 'test')
    expect(res).toMatchObject({ outcome: 'excluded', reason: 'awaiting-spawn' })
  })

  it('user-terminal intent is not revived by a snapshot without new evidence', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'excl-user-terminal'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'user_stopped', status_changed_by: 'user',
      consumedOffset: 1000,
    })
    // Snapshot with v <= consumedOffset: no new evidence past the user's stop.
    const res = await applySnapshot(sid, snap({ v: 1000, cliState: 'running', turnActive: true }), 'test')
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'user-terminal-intent' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')

    // NEW evidence (v beyond the watermark) may converge again.
    const fresh = await applySnapshot(sid, snap({ v: 2000, cliState: 'running', turnActive: true }), 'test')
    expect(fresh.outcome).toBe('applied')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })
})

// ── C4: user Stop must not be relabeled 'error' by the reap's death snapshot ──
describe('applySnapshot — user terminal intent outranks snapshot LABELING (C4)', () => {
  it('a death snapshot with v BEYOND the watermark cannot flip user_stopped → error', async () => {
    // The real incident shape: the user clicks Stop mid-turn → walnut records
    // ('user','user_stopped','stopped') and kills the CLI. The daemon reaps a
    // process that never wrote a clean result, so the death snapshot carries a
    // non-zero exitCode AND a v past the record's watermark (the kill appends
    // stream bytes). A v-only gate lets it through and the user sees a red
    // failure for the action they deliberately took.
    setSnapshotModeForTests('enforce')
    const sid = 'c4-stop-then-reap'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'user_stopped', status_changed_by: 'user',
      consumedOffset: 1000,
    })
    const res = await applySnapshot(sid, snap({
      v: 9999, // NEW evidence positionally — but it only carries a LABEL
      cliState: 'dead', turnActive: false, exitCode: 137, pid: null,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'user-terminal-intent' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('stopped')
    expect(after?.status_reason).toBe('user_stopped')
  })

  it('the same veto covers user_terminated and a user-written error record', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c4-terminated'
    await seedSession(sid, {
      process_status: 'error', status_reason: 'user_terminated', status_changed_by: 'user',
      consumedOffset: 10,
    })
    const res = await applySnapshot(sid, snap({
      v: 500, cliState: 'dead', turnActive: false, exitCode: 0, pid: null,
    }), 'daemon-push')
    // error → stopped is still only a relabel of a user-decided terminal state.
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'user-terminal-intent' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('error')
  })

  it('OTHER DIRECTION: a projected running/idle beyond the watermark DOES supersede (the stop did not take)', async () => {
    // The veto is scoped to LABELING (terminal → terminal). A projection that
    // CONTRADICTS the terminal verdict is a real fact — the CLI is demonstrably
    // alive, so the stop failed and the record is lying to the user.
    setSnapshotModeForTests('enforce')
    const sid = 'c4-stop-did-not-take'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'user_stopped', status_changed_by: 'user',
      consumedOffset: 1000,
    })
    const res = await applySnapshot(sid, snap({ v: 4000, cliState: 'running', turnActive: true }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('a NON-user terminal record is still converged by a death snapshot (veto is user-scoped)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c4-system-terminal'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'daemon_reported_exit', status_changed_by: 'daemon',
      consumedOffset: 100,
    })
    const res = await applySnapshot(sid, snap({
      v: 900, cliState: 'dead', turnActive: false, exitCode: 137, pid: null,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'error' })
  })

  it("walnut's OWN teardown (task completed) is not relabeled 'error' by the reap", async () => {
    // 2026-08-23 incident: a session completed its own task via the gateway;
    // completeTaskSessions stamped ('system','expected_teardown','stopped') and
    // SIGINTed the CLI mid-tool-call. The death snapshot had no clean result
    // tail → projected 'error' → the task sheet showed a red Error row for a
    // session that did exactly what it was asked to.
    setSnapshotModeForTests('enforce')
    const sid = 'c4-expected-teardown'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'expected_teardown', status_changed_by: 'system',
      consumedOffset: 1000,
    })
    const res = await applySnapshot(sid, snap({
      v: 9999, cliState: 'dead', turnActive: false, exitCode: 130, pid: null,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'user-terminal-intent' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('stopped')
    expect(after?.status_reason).toBe('expected_teardown')
  })

  it('expected_teardown still yields to live contradiction (the kill did not take)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c4-teardown-did-not-take'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'expected_teardown', status_changed_by: 'system',
      consumedOffset: 1000,
    })
    const res = await applySnapshot(sid, snap({ v: 4000, cliState: 'running', turnActive: true }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
  })

  it("a system record with a NON-teardown reason is still converged (veto needs the intent stamp)", async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c4-system-other-reason'
    await seedSession(sid, {
      process_status: 'stopped', status_reason: 'server_restart', status_changed_by: 'system',
      consumedOffset: 100,
    })
    const res = await applySnapshot(sid, snap({
      v: 900, cliState: 'dead', turnActive: false, exitCode: 137, pid: null,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'error' })
  })
})

// ── C5+C16: the v-gate is enforced AT THE WRITE, and equal-v never resurrects ──
describe('applySnapshot — write-time v monotonicity + equal-v tiebreaker', () => {
  it('C5: a lower-v snapshot cannot overwrite a newer projection (predicate refuses under the lock)', async () => {
    // The check-then-act spans awaits (record read → project → conditional
    // write), so the durable watermark can advance in between. The write
    // predicate must REQUIRE monotonicity; it used to accept any snapshot whose
    // projection merely differed from the record.
    setSnapshotModeForTests('enforce')
    const sid = 'c5-lower-v'
    await seedSession(sid, { process_status: 'running' })
    // Settle at v=2000 (adopts the watermark).
    expect((await applySnapshot(sid, snap({
      v: 2000, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 1980 },
    }), 'test')).outcome).toBe('applied')
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(2000)

    // A lower-v snapshot arrives (racing push / replay). Simulate the in-memory
    // gate being lost (walnut restart) so ONLY the write predicate can stop it.
    _resetSnapshotApplyForTests()
    const stale = await applySnapshot(sid, snap({ v: 1000, cliState: 'running', turnActive: true }), 'test')
    expect(stale.outcome).toBe('stale') // durable watermark floors the gate
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
  })

  it('C16: an equal-v running snapshot does NOT resurrect a dead record', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c16-no-resurrect'
    await seedSession(sid, { process_status: 'running' })
    // Death at v=700 → record 'stopped', watermark 700.
    expect((await applySnapshot(sid, snap({
      v: 700, cliState: 'dead', turnActive: false, exitCode: 0, pid: null,
    }), 'test')).outcome).toBe('applied')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')

    // A stream-derived 'running' at the SAME v: no new bytes, so no new
    // evidence — refusing is what stops a dead session from flickering back to
    // Running (and, with the in-memory gate lost, from doing so permanently).
    _resetSnapshotApplyForTests()
    const resurrect = await applySnapshot(sid, snap({ v: 700, cliState: 'running', turnActive: true }), 'test')
    expect(resurrect).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
  })

  it('C16: equal-v running → dead IS allowed (process death is out-of-band evidence)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c16-death-allowed'
    await seedSession(sid, { process_status: 'idle' })
    // Settle at v=700 (turn over, watermark adopted).
    expect((await applySnapshot(sid, snap({
      v: 700, cliState: 'running', turnActive: true,
    }), 'test')).outcome).toBe('applied')
    expect((await applySnapshot(sid, snap({
      v: 700, cliState: 'dead', turnActive: true, exitCode: 137, pid: null,
    }), 'test')).outcome).toBe('applied')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('error')
  })

  it('C16: a post-settle permission pause at equal v is allowed (waiting is out-of-band too)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c16-waiting-allowed'
    await seedSession(sid, { process_status: 'running' })
    expect((await applySnapshot(sid, snap({
      v: 800, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 780 },
    }), 'test')).outcome).toBe('applied')
    // The daemon intercepts a requires_action control request — no new stream
    // bytes, but genuinely new information.
    const paused = await applySnapshot(sid, snap({
      v: 800, cliState: 'waiting', turnActive: false,
      pendingPermission: { requestId: 'req-1', toolName: 'Read' },
      lastResult: { isError: false, endOffset: 780 },
    }), 'test')
    expect(paused).toMatchObject({ outcome: 'applied', projected: 'running' })
  })
})

// A turn that ends on its idle line (a background command's follow-up turn, a
// withheld result) makes the runner write the watermark at exactly the v the
// daemon's push carries, while the gate drops the runner's own idle.
describe('applySnapshot — a turn end the runner already watermarked', () => {
  async function runnerClosedTurnAt(sid: string, v: number): Promise<void> {
    setSnapshotModeForTests('enforce')
    await seedSession(sid, { process_status: 'idle' })
    // The turn's running came from a mid-turn snapshot (no watermark).
    expect((await applySnapshot(sid, snap({ v: v - 400, cliState: 'running', turnActive: true }), 'test')).outcome).toBe('applied')
    // The runner reads the idle line: its watermark-only write lands, its status write is the gate's.
    await updateSessionRecord(sid, { consumedOffset: v } as never)
    liveSessionId = sid
    liveSession.consumedOffset = v
    liveSession.processStatus = 'idle'
  }
  const settled = (v: number) => snap({
    v, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: v - 160 },
  })

  it('INCIDENT SHAPE: the settled push at that v ends the turn at once', async () => {
    const sid = 'runner-watermark-settle'
    await runnerClosedTurnAt(sid, 193690)
    const settles: unknown[] = []
    bus.subscribe('test-settle', (e) => { settles.push(e.data) }, { global: true, interest: [EventNames.SESSION_TURN_SETTLED] })
    expect(await applySnapshot(sid, settled(193690), 'daemon-push')).toMatchObject({ outcome: 'applied', projected: 'idle' })
    const rec = await getSessionByClaudeId(sid)
    expect(rec?.process_status).toBe('idle')
    expect(rec?.consumedOffset).toBe(193690)
    expect(settles).toHaveLength(1)
    // The same push again is a duplicate.
    expect((await applySnapshot(sid, settled(193690), 'daemon-push')).outcome).toBe('noop')
  })

  it('a runner that started a new turn since (sent a message) keeps the record running', async () => {
    const sid = 'runner-watermark-new-turn'
    await runnerClosedTurnAt(sid, 9000)
    liveSession.processStatus = 'running'
    expect(await applySnapshot(sid, settled(9000), 'daemon-push')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('without a live runner at that offset, the equal-v rule still refuses', async () => {
    const sid = 'runner-watermark-absent'
    await runnerClosedTurnAt(sid, 9000)
    liveSessionId = null
    expect(await applySnapshot(sid, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })

    const other = 'runner-watermark-elsewhere'
    await runnerClosedTurnAt(other, 9000)
    liveSession.consumedOffset = 8800
    expect(await applySnapshot(other, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
  })

  // 2026-12-15, a host-run session: two turns that ended while nothing read the CLI were replayed;
  // the replayed turn start wrote running, the replayed end's idle was the gate's, and the runner a
  // restart attached read running from the row. Every settled pull at that v was refused for hours.
  it('INCIDENT SHAPE: a running that stood RUNNING_UNBACKED_MS with no byte past the watermark is settled', async () => {
    const sid = 'runner-watermark-unbacked'
    await runnerClosedTurnAt(sid, 9000)
    // The replayed turn start's write: running, past the runner's own turn-end watermark.
    await updateSessionRecord(sid, {
      process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
      last_status_change: new Date(Date.now() - RUNNING_UNBACKED_MS - 1_000).toISOString(),
    } as never)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
    // The runner a restart attached adopted the row's running: it is no evidence of a turn.
    liveSession.processStatus = 'running'
    // The first settled pull at that v starts the clock: the running write is old, but the
    // watermark may have just been reached.
    expect(await applySnapshot(sid, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + RUNNING_UNBACKED_MS + 1_000)
    try {
      expect(await applySnapshot(sid, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'applied', projected: 'idle' })
    } finally { clock.mockRestore() }
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
  })

  it('a runner that holds work outliving its turn keeps the record running, however long the v stands', async () => {
    const sid = 'runner-watermark-outliving'
    await runnerClosedTurnAt(sid, 9000)
    await updateSessionRecord(sid, {
      process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
      last_status_change: new Date(Date.now() - RUNNING_UNBACKED_MS - 1_000).toISOString(),
    } as never)
    liveSession.processStatus = 'running'
    Object.assign(liveSession, { outlivingWork: ['background'] })
    try {
      await applySnapshot(sid, settled(9000), 'pull-30s')
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + RUNNING_UNBACKED_MS * 3)
      try {
        expect(await applySnapshot(sid, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
      } finally { clock.mockRestore() }
    } finally { delete (liveSession as { outlivingWork?: unknown }).outlivingWork }
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('a running younger than RUNNING_UNBACKED_MS at that v stays: its line may not have brought bytes yet', async () => {
    const sid = 'runner-watermark-fresh-send'
    await runnerClosedTurnAt(sid, 9000)
    await updateSessionRecord(sid, {
      process_status: 'running', status_reason: 'message_sent', status_changed_by: 'session-runner',
      last_status_change: new Date(Date.now() - RUNNING_UNBACKED_MS + 60_000).toISOString(),
    } as never)
    liveSession.processStatus = 'running'
    expect(await applySnapshot(sid, settled(9000), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('runningUnbacked reads only an old running', () => {
    const now = Date.parse('2026-12-15T04:16:00Z')
    const at = (ms: number) => new Date(now - ms).toISOString()
    expect(runningUnbacked({ process_status: 'running', last_status_change: at(RUNNING_UNBACKED_MS) }, now)).toBe(true)
    expect(runningUnbacked({ process_status: 'running', last_status_change: at(RUNNING_UNBACKED_MS - 1) }, now)).toBe(false)
    expect(runningUnbacked({ process_status: 'idle', last_status_change: at(RUNNING_UNBACKED_MS * 10) }, now)).toBe(false)
    expect(runningUnbacked({ process_status: 'running' }, now)).toBe(false)
    const old = { process_status: 'running' as const, last_status_change: at(RUNNING_UNBACKED_MS * 10) }
    // The v reached a moment ago, or work of the runner's outliving the turn: not yet.
    expect(runningUnbacked(old, now, { since: now - 1_000 })).toBe(false)
    expect(runningUnbacked(old, now, { since: now - RUNNING_UNBACKED_MS })).toBe(true)
    expect(runningUnbacked(old, now, { since: now - RUNNING_UNBACKED_MS, runnerWork: 1 })).toBe(false)
  })

  it('only settles running: an equal-v idle never revives a record a death snapshot stopped', async () => {
    const sid = 'runner-watermark-stopped'
    await runnerClosedTurnAt(sid, 9000)
    expect((await applySnapshot(sid, snap({
      v: 9000, cliState: 'dead', turnActive: false, exitCode: 0, pid: null,
      lastResult: { isError: false, endOffset: 8840 },
    }), 'test')).outcome).toBe('applied')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
    // A late push from before the death, at the same v, while the runner still reads idle there.
    expect(await applySnapshot(sid, settled(9000), 'daemon-push')).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
  })
})

// ── C15: consumedOffset is a TURN-END watermark, not a per-status cursor ──────
describe('applySnapshot — consumedOffset only moves at turn ends (C15)', () => {
  it('a mid-turn running snapshot writes the status WITHOUT touching consumedOffset', async () => {
    // consumedOffset is contractually a turn-END byte position:
    // foldSessionTail synthesizes its whale-turn anchor AT that offset and the
    // replay guards treat v <= consumedOffset as "already fully processed".
    // Adopting a mid-turn v plants that anchor inside an open turn.
    setSnapshotModeForTests('enforce')
    const sid = 'c15-running'
    await seedSession(sid, { process_status: 'idle', consumedOffset: 500 })
    const res = await applySnapshot(sid, snap({ v: 1500, cliState: 'running', turnActive: true }), 'test')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running')
    expect(after?.consumedOffset, 'the turn-END watermark must NOT move mid-turn').toBe(500)
  })

  it('a waiting (mid-turn paused) snapshot also leaves the watermark alone', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c15-waiting'
    await seedSession(sid, { process_status: 'idle', consumedOffset: 500 })
    await applySnapshot(sid, snap({
      v: 1500, cliState: 'waiting', turnActive: true,
      pendingPermission: { requestId: 'r', toolName: 'Bash' },
    }), 'test')
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(500)
  })

  it('a SETTLED snapshot adopts it, and so does a DEAD one', async () => {
    setSnapshotModeForTests('enforce')
    const settled = 'c15-settled'
    await seedSession(settled, { process_status: 'running', consumedOffset: 500 })
    await applySnapshot(settled, snap({
      v: 1500, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 1480 },
    }), 'test')
    expect((await getSessionByClaudeId(settled))?.consumedOffset).toBe(1500)

    const dead = 'c15-dead'
    await seedSession(dead, { process_status: 'running', consumedOffset: 500 })
    // turnActive TRUE + dead: killed mid-turn. The process is gone, so there is
    // nothing left to append — the watermark is safe to adopt.
    await applySnapshot(dead, snap({
      v: 1600, cliState: 'dead', turnActive: true, exitCode: 137, pid: null,
    }), 'test')
    expect((await getSessionByClaudeId(dead))?.consumedOffset).toBe(1600)
  })

  it('running snapshots still ORDER correctly via the in-memory appliedV gate', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'c15-order'
    await seedSession(sid, { process_status: 'idle' })
    await applySnapshot(sid, snap({ v: 3000, cliState: 'running', turnActive: true }), 'test')
    expect(getAppliedV(sid)).toBe(3000)
    // An older running snapshot is dropped by appliedV even though the durable
    // watermark never moved.
    expect((await applySnapshot(sid, snap({ v: 2000, cliState: 'running', turnActive: true }), 'test')).outcome)
      .toBe('stale')
  })
})

// ── C28: shadow divergence log storm ─────────────────────────────────────────
describe('shadow divergence logging is rate limited but fully counted (C28)', () => {
  it('warns once per sid, then suppresses while still counting', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'c28-storm'
    await seedSession(sid, { process_status: 'running' })
    const warnSpy = vi.spyOn(log.session, 'warn')

    // 5 pushes+pulls of the SAME divergence (idle projected, running actual).
    for (let i = 1; i <= 5; i++) {
      const res = await applySnapshot(sid, snap({
        v: 1000 + i * 10, cliState: 'idle', turnActive: false,
        lastResult: { isError: false, endOffset: 990 + i * 10 },
      }), 'pull-30s')
      expect(res.diverged).toBe(true)
    }

    const warns = warnSpy.mock.calls.filter(([msg]) => msg === 'snapshot-shadow divergence')
    expect(warns.length, 'only the first sighting is logged inside the 10-min window').toBe(1)
    expect(getDivergenceCounters()).toMatchObject({ seen: 5, warned: 1 })
  })

  it('a CHANGED (projected, actual) pair logs again immediately', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'c28-state-change'
    await seedSession(sid, { process_status: 'running' })
    const warnSpy = vi.spyOn(log.session, 'warn')

    await applySnapshot(sid, snap({
      v: 1100, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 1080 },
    }), 'test') // idle<-running
    await applySnapshot(sid, snap({
      v: 1200, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 1180 },
    }), 'test') // same pair → suppressed
    await applySnapshot(sid, snap({
      v: 1300, cliState: 'dead', turnActive: false, exitCode: 1, pid: null,
    }), 'test') // error<-running → NEW pair, logs

    const warns = warnSpy.mock.calls.filter(([msg]) => msg === 'snapshot-shadow divergence')
    expect(warns.length).toBe(2)
    expect(warns[1][1]).toMatchObject({ projected: 'error', actual: 'running' })
    expect(getDivergenceCounters()).toMatchObject({ seen: 3, warned: 2 })
  })

  it('separate sids each get their own first warn', async () => {
    setSnapshotModeForTests('shadow')
    const warnSpy = vi.spyOn(log.session, 'warn')
    for (const sid of ['c28-a', 'c28-b']) {
      await seedSession(sid, { process_status: 'running' })
      await applySnapshot(sid, snap({
        v: 1500, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 1480 },
      }), 'test')
    }
    expect(warnSpy.mock.calls.filter(([msg]) => msg === 'snapshot-shadow divergence').length).toBe(2)
  })
})

// ── enforce-mode legacy-writer gate through the REAL tracker choke point ──
describe('legacy-writer gate inside applyUpdateToSession', () => {
  it('strips a category-① status write for a covered session in enforce mode', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'gate-strip'
    await seedSession(sid, { process_status: 'running' })
    markSnapshotCovered(sid)

    const infoSpy = vi.spyOn(log.session, 'info')
    // A stream-event-driven legacy writer (health-monitor idle_timeout).
    const updated = await updateSessionRecord(sid, {
      process_status: 'stopped',
      errorMessage: 'No output for 90 min',
      activity: undefined,
      status_reason: 'idle_timeout',
      status_changed_by: 'health-monitor',
    } as never)
    // status trio stripped — record still 'running'.
    expect(updated.process_status).toBe('running')
    expect(updated.errorMessage == null).toBe(true)
    expect(infoSpy.mock.calls.find(([msg]) => msg === 'legacy status write suppressed')).toBeTruthy()
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('category-② user write passes through even when covered + enforce', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'gate-user-pass'
    await seedSession(sid, { process_status: 'running' })
    markSnapshotCovered(sid)
    await updateSessionRecord(sid, {
      process_status: 'stopped',
      status_reason: 'user_stopped',
      status_changed_by: 'user',
    } as never)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
  })

  it('uncovered sid passes through (version-skew fallback)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'gate-uncovered'
    await seedSession(sid, { process_status: 'running' })
    // NOT covered — legacy writers stay authoritative.
    await updateSessionRecord(sid, {
      process_status: 'stopped',
      status_reason: 'idle_timeout',
      status_changed_by: 'health-monitor',
    } as never)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
  })

  it('shadow and off modes never gate', async () => {
    for (const mode of ['shadow', 'off'] as const) {
      setSnapshotModeForTests(mode)
      const sid = `gate-mode-${mode}`
      await seedSession(sid, { process_status: 'running' })
      markSnapshotCovered(sid)
      await updateSessionRecord(sid, {
        process_status: 'stopped',
        status_reason: 'idle_timeout',
        status_changed_by: 'health-monitor',
      } as never)
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
    }
  })

  it('a gated category-① patch is dropped ENTIRELY — no partial state lands', async () => {
    // C10: the gate used to strip only the status trio, letting the rest of a
    // category-① writer's patch land — `pid: undefined`, a turn-END
    // `consumedOffset`, `activity: undefined`, `last_status_change` — producing
    // a half-applied state NO writer intended (e.g. a cleared PID on a session
    // the snapshot still reports running, which forces the next send onto the
    // cold --resume path). These writers exist only to publish a status verdict,
    // so it is all-or-nothing.
    setSnapshotModeForTests('enforce')
    const sid = 'gate-whole-patch'
    await seedSession(sid, { process_status: 'running', activity: 'original activity', consumedOffset: 100 })
    markSnapshotCovered(sid)
    const before = await getSessionByClaudeId(sid)
    expect(before?.pid).toBe(process.pid) // seeded live pid

    await updateSessionRecord(sid, {
      process_status: 'stopped',
      status_reason: 'daemon_reported_exit',
      status_changed_by: 'daemon',
      activity: undefined,
      consumedOffset: 5000,
      pid: undefined,
      last_status_change: new Date().toISOString(),
    } as never)

    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running') // status suppressed
    expect(after?.activity).toBe('original activity') // NOT wiped
    expect(after?.consumedOffset).toBe(100) // turn-END watermark NOT advanced
    expect(after?.pid).toBe(process.pid) // PID NOT cleared
    expect(after?.last_status_change).toBe(before?.last_status_change)
  })

  it('C30: an UN-STAMPED status write (the runner stream projector) is gated when covered', async () => {
    // ClaudeCodeSession.emitStatusChanged pushes `this._processStatus` with NO
    // status_reason and NO status_changed_by — the highest-volume status writer
    // in the system, and previously un-gateable (isLegacyGatedStatusWrite
    // returns false for undefined/undefined), so 'sole writer' was unenforced
    // for exactly the writer that mattered most.
    setSnapshotModeForTests('enforce')
    const sid = 'gate-unstamped'
    await seedSession(sid, { process_status: 'running' })
    markSnapshotCovered(sid)
    await updateSessionRecord(sid, { process_status: 'stopped', activity: undefined } as never)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
  })

  it('C30: the un-stamped patch keeps its transport facts (pid/host/outputFile)', async () => {
    // Narrower blast radius than the category-① drop on purpose: the runner's
    // turn-start persists carry load-bearing non-status facts (the pid+host that
    // fixed the orphan dead-pool, outputFile for history reads). Dropping the
    // whole patch would regress those.
    setSnapshotModeForTests('enforce')
    const sid = 'gate-unstamped-facts'
    await seedSession(sid, { process_status: 'idle' })
    markSnapshotCovered(sid)
    await updateSessionRecord(sid, {
      process_status: 'running',
      pid: 31337,
      host: 'devhost',
      outputFile: 'remote://devhost/stream.jsonl',
    } as never)
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('idle') // status suppressed
    expect(after?.pid).toBe(31337) // transport facts survived
    expect(after?.host).toBe('devhost')
    expect(after?.outputFile).toBe('remote://devhost/stream.jsonl')
  })

  it('C30: an un-stamped status write PASSES for an uncovered sid and in shadow mode', async () => {
    setSnapshotModeForTests('enforce')
    const uncovered = 'gate-unstamped-uncovered'
    await seedSession(uncovered, { process_status: 'running' })
    await updateSessionRecord(uncovered, { process_status: 'stopped' } as never)
    expect((await getSessionByClaudeId(uncovered))?.process_status).toBe('stopped')

    setSnapshotModeForTests('shadow')
    const shadowSid = 'gate-unstamped-shadow'
    await seedSession(shadowSid, { process_status: 'running' })
    markSnapshotCovered(shadowSid)
    await updateSessionRecord(shadowSid, { process_status: 'stopped' } as never)
    expect((await getSessionByClaudeId(shadowSid))?.process_status).toBe('stopped')
  })

  it('a PARTIALLY stamped write passes through (PASS-THROUGH when unsure)', async () => {
    // Only the fully un-stamped shape is the runner projector. A patch carrying
    // one of the two labels is some other writer we have not inventoried — the
    // contract's tiebreak is pass-through.
    setSnapshotModeForTests('enforce')
    const sid = 'gate-half-stamped'
    await seedSession(sid, { process_status: 'running' })
    markSnapshotCovered(sid)
    await updateSessionRecord(sid, {
      process_status: 'stopped', status_changed_by: 'user',
    } as never)
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
  })

  it('log churn: info on the FIRST suppression per sid, debug thereafter, with a count', async () => {
    // C17: a suppressed writer keeps refiring (the health monitor retries the
    // same gated write every 30s for as long as the divergence lasts). Info on
    // every one of those buried the log.
    setSnapshotModeForTests('enforce')
    const sid = 'gate-churn'
    await seedSession(sid, { process_status: 'running' })
    markSnapshotCovered(sid)
    const infoSpy = vi.spyOn(log.session, 'info')
    const debugSpy = vi.spyOn(log.session, 'debug')

    const gatedWrite = (): Promise<unknown> => updateSessionRecord(sid, {
      process_status: 'stopped', status_reason: 'idle_timeout', status_changed_by: 'health-monitor',
    } as never)
    await gatedWrite()
    await gatedWrite()
    await gatedWrite()

    const infos = infoSpy.mock.calls.filter(([msg]) => msg === 'legacy status write suppressed')
    const debugs = debugSpy.mock.calls.filter(([msg]) => msg === 'legacy status write suppressed')
    expect(infos.length, 'exactly ONE info per sid').toBe(1)
    expect(debugs.length, 'the repeats drop to debug').toBe(2)
    expect(infos[0][1]).toMatchObject({ sessionId: sid, suppressedCount: 1, shape: 'category-1-pair' })
    expect((debugs[1][1] as { suppressedCount?: number }).suppressedCount).toBe(3)
  })
})

// ── streamEpoch: file-identity watermark reset (incident ab0001cd) ──────────
// The stream file was recreated (reboot wiped /tmp) → v restarted at 0 while
// the record kept the OLD incarnation's 85 MB consumedOffset. Every snapshot
// of the new file was silently 'stale' — the record showed Running for a CLI
// idle for a day, with ZERO divergence logs (drop happened before the compare).
describe('applySnapshot — streamEpoch reset (incident ab0001cd)', () => {
  const OLD_EPOCH = '16777231:111:1754000000000'
  const NEW_EPOCH = '16777231:222:1754600000000'

  it('INCIDENT SHAPE (shadow): epoch change unblocks the v-gate so the divergence is finally VISIBLE', async () => {
    setSnapshotModeForTests('shadow')
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'epoch-shadow'
    // The poisoned record: huge dead-file watermark, stuck 'running'.
    await seedSession(sid, {
      process_status: 'running', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    // New incarnation's settled snapshot: v far BELOW the stale watermark.
    const res = await applySnapshot(sid, snap({
      v: 16_225_380, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 16_225_000 },
    }), 'daemon-push')
    // Without the epoch reset this was outcome:'stale'. Now it reaches the compare.
    expect(res).toMatchObject({ outcome: 'shadow', diverged: true, projected: 'idle' })
    expect(warnSpy.mock.calls.find(([msg]) => msg === 'snapshot stream-epoch changed — resetting watermarks')).toBeTruthy()
    // Shadow never writes: record untouched (incl. the stale watermark + epoch).
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running')
    expect(after?.consumedOffset).toBe(85_688_560)
    expect(after?.streamEpoch).toBe(OLD_EPOCH)
  })

  it('INCIDENT SHAPE (enforce): converges the record and RESETS the watermark to the new file', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epoch-enforce'
    await seedSession(sid, {
      process_status: 'running', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    const res = await applySnapshot(sid, snap({
      v: 16_225_380, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 16_225_000 },
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('idle')
    expect(after?.streamEpoch).toBe(NEW_EPOCH)
    // Settled snapshot → watermark adopted at the NEW file's v (regression
    // 85 MB → 16 MB sanctioned by the epoch-reset arbitration in the tracker).
    expect(after?.consumedOffset).toBe(16_225_380)
  })

  // macOS gives the data volume a new st.dev at every mount: after a reboot the
  // SAME file reads another dev (2026-12-17: 16777234 -> 16777232, 31 sessions
  // took a false reset and mid-turn ones lost their watermark to 0).
  it('a reboot remount (same inode and birth, new st.dev) is NOT an epoch change: the watermark holds', async () => {
    setSnapshotModeForTests('enforce')
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'epoch-remount'
    const REMOUNT_EPOCH = '16777232:111:1754000000000'
    await seedSession(sid, {
      process_status: 'idle', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    const res = await applySnapshot(sid, snap({
      v: 85_700_000, cliState: 'running', turnActive: true, streamEpoch: REMOUNT_EPOCH,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.consumedOffset).toBe(85_688_560)
    // The spy is shared with earlier tests: only this session's lines count.
    const warned = warnSpy.mock.calls
      .filter(([, data]) => (data as { sessionId?: string } | undefined)?.sessionId === sid)
      .map(([msg]) => msg)
    expect(warned).not.toContain('snapshot stream-epoch changed — resetting watermarks')
    expect(warned).not.toContain('consumedOffset epoch reset accepted')
  })

  it('enforce: epoch change on a MID-TURN snapshot resets consumedOffset to 0 (no mid-turn adoption)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epoch-midturn'
    await seedSession(sid, {
      process_status: 'idle', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    const res = await applySnapshot(sid, snap({
      v: 5_000, cliState: 'running', turnActive: true, streamEpoch: NEW_EPOCH,
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    const after = await getSessionByClaudeId(sid)
    // consumedOffset is a TURN-END coordinate (C15): a running snapshot may not
    // plant it mid-turn, but the dead file's 85 MB floor must go — reset to 0.
    expect(after?.consumedOffset).toBe(0)
    expect(after?.streamEpoch).toBe(NEW_EPOCH)
  })

  it('enforce: first sight of an epoch (record has none) stamps it without resetting the watermark', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epoch-first-sight'
    await seedSession(sid, { process_status: 'running', consumedOffset: 1_000 })
    const res = await applySnapshot(sid, snap({
      v: 2_000, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 1_990 },
    }), 'test')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.streamEpoch).toBe(NEW_EPOCH)
    expect(after?.consumedOffset).toBe(2_000) // normal monotonic adoption, not a reset
  })

  it('UNCHANGED epoch keeps the normal v-gate (a below-watermark snapshot is still stale)', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'epoch-same'
    await seedSession(sid, {
      process_status: 'running', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    const res = await applySnapshot(sid, snap({
      v: 16_225_380, cliState: 'idle', turnActive: false, streamEpoch: OLD_EPOCH,
      lastResult: { isError: false, endOffset: 16_225_000 },
    }), 'test')
    expect(res.outcome).toBe('stale')
  })

  it('epoch-less snapshot (old daemon, version skew) never triggers a reset', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'epoch-skew'
    await seedSession(sid, {
      process_status: 'running', consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    const res = await applySnapshot(sid, snap({
      v: 16_225_380, cliState: 'idle', turnActive: false, streamEpoch: null,
      lastResult: { isError: false, endOffset: 16_225_000 },
    }), 'test')
    expect(res.outcome).toBe('stale')
  })

  it('user terminal intent still outranks a same-epoch snapshot, but an epoch change with live evidence supersedes', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epoch-user-intent'
    await seedSession(sid, {
      process_status: 'stopped', status_changed_by: 'user', status_reason: 'user_stopped',
      consumedOffset: 85_688_560, streamEpoch: OLD_EPOCH,
    })
    // Terminal-projecting snapshot of the NEW file: still just a label — user wins.
    const label = await applySnapshot(sid, snap({
      v: 100, cliState: 'dead', turnActive: false, exitCode: 0, streamEpoch: NEW_EPOCH,
    }), 'test')
    expect(label).toMatchObject({ outcome: 'skipped', reason: 'user-terminal-intent' })
    // Contradicting evidence (running) in the new incarnation: beyond-watermark
    // requirement collapses (all of the new file is "beyond" the dead file).
    const contradict = await applySnapshot(sid, snap({
      v: 100, cliState: 'running', turnActive: true, streamEpoch: NEW_EPOCH,
    }), 'test')
    expect(contradict).toMatchObject({ outcome: 'applied', projected: 'running' })
  })
})

// ── tracker arbitration: the epoch-gated consumedOffset regression ──────────
describe('applyUpdateToSession — epoch-gated consumedOffset arbitration', () => {
  it('rejects a watermark regression WITHOUT an epoch change', async () => {
    const sid = 'arb-no-epoch'
    await seedSession(sid, { consumedOffset: 10_000, streamEpoch: 'e1' })
    await updateSessionRecord(sid, { consumedOffset: 500 } as never)
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(10_000)
  })

  it('accepts a watermark regression WITH an epoch change (and logs it)', async () => {
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'arb-epoch-reset'
    await seedSession(sid, { consumedOffset: 10_000, streamEpoch: 'e1' })
    await updateSessionRecord(sid, { consumedOffset: 500, streamEpoch: 'e2' } as never)
    const after = await getSessionByClaudeId(sid)
    expect(after?.consumedOffset).toBe(500)
    expect(after?.streamEpoch).toBe('e2')
    expect(warnSpy.mock.calls.find(([msg]) => msg === 'consumedOffset epoch reset accepted')).toBeTruthy()
  })

  it('rejects a watermark regression when only st.dev changed (the same file after a reboot)', async () => {
    const warnSpy = vi.spyOn(log.session, 'warn')
    const sid = 'arb-remount'
    await seedSession(sid, { consumedOffset: 10_000, streamEpoch: '16777234:2582261370:1797163603826' })
    await updateSessionRecord(sid, { consumedOffset: 0, streamEpoch: '16777232:2582261370:1797163603826' } as never)
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(10_000)
    expect(warnSpy.mock.calls.find(([msg, data]) => msg === 'consumedOffset epoch reset accepted'
      && (data as { sessionId?: string } | undefined)?.sessionId === sid)).toBeUndefined()
  })

  it('an epoch change never excuses an INVALID offset (sentinel still rejected)', async () => {
    const sid = 'arb-epoch-invalid'
    await seedSession(sid, { consumedOffset: 10_000, streamEpoch: 'e1' })
    await updateSessionRecord(sid, { consumedOffset: Number.MAX_SAFE_INTEGER, streamEpoch: 'e2' } as never)
    const after = await getSessionByClaudeId(sid)
    expect(after?.consumedOffset).toBe(10_000) // poisoned sentinel dropped
    expect(after?.streamEpoch).toBe('e2') // the epoch stamp itself still lands
  })

  it('streamEpoch survives the SQL round-trip (payload-spilled field)', async () => {
    const sid = 'arb-epoch-persist'
    await seedSession(sid, { streamEpoch: 'dev:ino:birth' })
    closeDb() // force a re-read from disk
    expect((await getSessionByClaudeId(sid))?.streamEpoch).toBe('dev:ino:birth')
  })
})

describe('applySnapshot — epoch-less record with a provably-stale watermark (incident ab0018cd)', () => {
  const NEW_EPOCH = '16777231:1302716146:1786167189042'

  // The trap: records that predate epoch stamping (streamEpoch NULL) could
  // never take the epoch-reset path (two-sided compare needs both epochs), and
  // could never GET an epoch either (stamping requires an enforce write, which
  // the stale watermark's v-gate blocks). Meanwhile the live replay guards kept
  // swallowing real results ("suppressing replayed result", turn ended but the
  // record stayed Running until the next user message).

  it('INCIDENT SHAPE (enforce): settled snapshot below an over-EOF watermark converges + stamps the epoch', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epochless-stale'
    // No streamEpoch; watermark measured in the pre-move file (134 MB) while
    // the migrated file is only ~119 MB — offsets can never exceed the EOF of
    // the file they were measured in, so this watermark is provably foreign.
    await seedSession(sid, { process_status: 'running', consumedOffset: 134_248_535 })
    liveSessionId = sid

    const res = await applySnapshot(sid, snap({
      v: 115_135_073, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 115_134_908 },
    }), 'pull-30s')

    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('idle')
    expect(after?.streamEpoch).toBe(NEW_EPOCH)
    expect(after?.consumedOffset).toBe(115_135_073)
    // The live instance's in-memory watermark must reset too — it is what the
    // replay guards read; healing only the record leaves the guards swallowing.
    // With where the new file ends (the snapshot's v): the read positions past it drop too.
    expect(liveWatermarkReset).toHaveBeenCalledWith(115_135_073, 115_135_073)
  })

  it('an epoch-less record whose watermark is BELOW the snapshot v is NOT treated as an epoch change', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epochless-fresh'
    // Same-file continuation: watermark < v is perfectly normal ordering.
    await seedSession(sid, { process_status: 'running', consumedOffset: 1_000 })
    const res = await applySnapshot(sid, snap({
      v: 2_000, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 1_900 },
    }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'idle' })
    // First-sight stamp rides the ordinary adoptWatermark write — no reset log needed.
    const after = await getSessionByClaudeId(sid)
    expect(after?.streamEpoch).toBe(NEW_EPOCH)
    expect(after?.consumedOffset).toBe(2_000)
  })

  it('a RUNNING snapshot below an over-EOF watermark does NOT trigger the reset (mid-turn v proves nothing)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epochless-running'
    await seedSession(sid, { process_status: 'running', consumedOffset: 134_248_535 })
    // Mid-turn: v < watermark could just be an early offset of a genuinely
    // huge file — only a settled/dead fold's v is an EOF position.
    const res = await applySnapshot(sid, snap({
      v: 115_000_000, cliState: 'running', turnActive: true, streamEpoch: NEW_EPOCH,
    }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'stale' })
  })

  it('a WAITING snapshot below an over-EOF watermark does NOT trigger the reset (same exclusion as adoptsWatermark)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'epochless-waiting'
    await seedSession(sid, { process_status: 'running', consumedOffset: 134_248_535 })
    const res = await applySnapshot(sid, snap({
      v: 115_000_000, cliState: 'waiting', turnActive: false,
      pendingPermission: { requestId: 'r1', toolName: 'Bash' }, streamEpoch: NEW_EPOCH,
    }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'stale' })
  })

  it('shadow mode: the epoch-less reset unblocks the v-gate so the divergence becomes VISIBLE (no write)', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'epochless-shadow'
    await seedSession(sid, { process_status: 'running', consumedOffset: 134_248_535 })
    const res = await applySnapshot(sid, snap({
      v: 115_135_073, cliState: 'idle', turnActive: false, streamEpoch: NEW_EPOCH,
      lastResult: { isError: false, endOffset: 115_134_908 },
    }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'shadow', diverged: true, projected: 'idle' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running')
    expect(after?.consumedOffset).toBe(134_248_535)
    expect(after?.streamEpoch).toBeUndefined()
  })
})

// ── turn-start phase pullback (inc-1787512825254) ────────────────────────────
// A CLI self-woken turn (background task-notification dequeued from its
// internal queue) emits NO session_state_changed{running}, so the event-lane
// turn-start edges never fire and the task stays on the previous turn's
// NEED_ACTION while the snapshot lane paints the session green. The apply
// path is the one place that observes the new turn, so it must pull the phase
// back — except when the 'running' projection is really a permission pause
// (awaiting-human red row is by design).
describe('applySnapshot — turn-start phase pullback', () => {
  async function seedLinkedTask(phase: string): Promise<string> {
    const { task } = await addTask({ title: 'pullback', project: 'p' })
    await updateTaskRaw(task.id, { phase: phase as never })
    return task.id
  }

  async function seedSessionWithTask(sid: string, taskId: string, extra: Record<string, unknown> = {}): Promise<void> {
    await createSessionRecord(sid, taskId, 'proj', '/tmp/snap-apply', { pid: process.pid })
    await updateSessionRecord(sid, { process_status: 'idle', ...extra } as never)
  }

  async function expectPhaseEventually(taskId: string, phase: string): Promise<void> {
    await vi.waitFor(async () => { expect((await getTask(taskId)).phase).toBe(phase) }, { timeout: 10_000, interval: 25 })
  }

  async function expectPhaseStays(taskId: string, phase: string): Promise<void> {
    await new Promise((r) => setTimeout(r, 200))
    expect((await getTask(taskId)).phase).toBe(phase)
  }

  it('INCIDENT SHAPE: idle record + red task + running snapshot → IN_PROGRESS', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-incident'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId)

    const res = await applySnapshot(sid, snap({ v: 300, cliState: 'running', turnActive: true }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    await expectPhaseEventually(taskId, 'IN_PROGRESS')
  })

  it('heals a boot-adopted mismatch: record already running (predicate-false write) still pulls the phase', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-boot-adopt'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId, { process_status: 'running' })

    const res = await applySnapshot(sid, snap({ v: 300, cliState: 'running', turnActive: true }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    await expectPhaseEventually(taskId, 'IN_PROGRESS')
  })

  it.each([
    { cliState: 'running' as const, turnActive: true },
    { cliState: 'idle' as const, turnActive: false, detachedBgCount: 1 },
  ])('repairs a late handback from the same running snapshot: %j', async (work) => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-same-snapshot'
    const taskId = await seedLinkedTask('IN_PROGRESS')
    await seedSessionWithTask(sid, taskId)
    const snapshot = snap({ v: 300, ...work })
    await applySnapshot(sid, snapshot, 'daemon-push')
    await expectPhaseEventually(taskId, 'IN_PROGRESS')

    await updateTaskRaw(taskId, { phase: 'NEED_ACTION' })
    const before = await getSessionByClaudeId(sid)
    const res = await applySnapshot(sid, snapshot, 'pull-30s')
    expect(res).toMatchObject({ outcome: 'noop', projected: 'running' })
    await expectPhaseEventually(taskId, 'IN_PROGRESS')
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(before?.consumedOffset)
  })

  it('a newer settled snapshot cancels a running pullback already waiting for the task write', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-write-race'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId, { process_status: 'running' })
    const write = taskManager.updateTaskRaw
    vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      await applySnapshot(sid, snap({
        v: 600, cliState: 'idle', turnActive: false,
        lastResult: { isError: false, endOffset: 580 },
      }), 'test-newer')
      return write(...args)
    })
    await applySnapshot(sid, snap({ v: 300 }), 'test-older')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('a rejected equal-v running claim does not pull back a settled task', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-rejected-equal-v'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId, { consumedOffset: 300 })

    const res = await applySnapshot(sid, snap({ v: 300 }), 'pull-30s')
    expect(res).toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    await expectPhaseStays(taskId, 'NEED_ACTION')
  })

  it.each(['NEED_ACTION', 'COMPLETE'])('same-v permission and terminal guards preserve %s', async (phase) => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-same-v-guard'
    const taskId = await seedLinkedTask(phase)
    await seedSessionWithTask(sid, taskId, {
      process_status: 'running', consumedOffset: 300,
      ...(phase === 'NEED_ACTION' ? {
        pendingPermission: { requestId: 'req-pause', toolName: 'Bash', receivedAt: new Date().toISOString() },
      } : {}),
    })
    expect(await applySnapshot(sid, snap({ v: 300 }), 'pull-30s'))
      .toMatchObject({ outcome: 'noop', projected: 'running' })
    await expectPhaseStays(taskId, phase)
  })

  it("permission pause ('waiting' + pendingPermission) keeps the awaiting-human red row", async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-waiting'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId)

    const res = await applySnapshot(sid, snap({
      v: 300, cliState: 'waiting', turnActive: true,
      pendingPermission: { requestId: 'req-1', toolName: 'Bash' },
    }), 'daemon-push')
    expect(res.projected).toBe('running') // waiting projects running for the frozen enum…
    await expectPhaseStays(taskId, 'NEED_ACTION') // …but the phase must NOT be pulled back
  })

  it('record-side pendingPermission also blocks the pullback (out-of-band prompt the fold missed)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-record-pending'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId, {
      pendingPermission: { requestId: 'req-2', toolName: 'AskUserQuestion', receivedAt: new Date().toISOString() },
    })

    await applySnapshot(sid, snap({ v: 300, cliState: 'running', turnActive: true }), 'daemon-push')
    await expectPhaseStays(taskId, 'NEED_ACTION')
  })

  it('never overwrites a terminal phase', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'pullback-terminal'
    const taskId = await seedLinkedTask('COMPLETE')
    await seedSessionWithTask(sid, taskId)

    await applySnapshot(sid, snap({ v: 300, cliState: 'running', turnActive: true }), 'daemon-push')
    await expectPhaseStays(taskId, 'COMPLETE')
  })

  it('shadow mode never touches the phase', async () => {
    setSnapshotModeForTests('shadow')
    const sid = 'pullback-shadow'
    const taskId = await seedLinkedTask('NEED_ACTION')
    await seedSessionWithTask(sid, taskId)

    const res = await applySnapshot(sid, snap({ v: 300, cliState: 'running', turnActive: true }), 'daemon-push')
    expect(res.outcome).toBe('shadow')
    await expectPhaseStays(taskId, 'NEED_ACTION')
  })
})

describe('applySnapshot settled task handback', () => {
  const settled = () => snap({
    v: 600, cliState: 'idle', turnActive: false,
    lastResult: { isError: false, endOffset: 580 }, streamEpoch: 'handback-epoch',
  })
  async function seed(status: 'running' | 'idle' = 'running') {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'Snapshot-only completion' })
    await updateTaskRaw(task.id, { phase: 'IN_PROGRESS', updated_at: '2026-01-01T00:00:00Z' })
    const sid = `handback-${task.id}`
    await createSessionRecord(sid, task.id, 'proj', '/tmp/snap-apply', { pid: 4242 })
    await updateSessionRecord(sid, {
      process_status: status, streamEpoch: 'handback-epoch',
      ...(status === 'idle' ? { consumedOffset: 600, status_reason: 'snapshot_projection', status_changed_by: 'snapshot' } : {}),
    })
    return { taskId: task.id, sid }
  }

  it('hands back a clean turn recovered only by snapshot pull', async () => {
    const { taskId, sid } = await seed()
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('repairs an already-applied idle snapshot without another status edge', async () => {
    const { taskId, sid } = await seed('idle')
    expect(await applySnapshot(sid, settled(), 'pull-30s')).toMatchObject({ outcome: 'noop' })
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('leaves a later human phase choice alone on repeated idle pulls', async () => {
    const { taskId, sid } = await seed()
    await applySnapshot(sid, settled(), 'pull-30s')
    await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', updated_at: '2099-01-01T00:00:00Z' })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it.each(['COMPLETE', 'TODO'] as const)('preserves an explicit %s task', async (phase) => {
    const { taskId, sid } = await seed()
    await updateTaskRaw(taskId, { phase })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe(phase)
  })

  it.each([
    { lastResult: null },
    { detachedBgCount: 1 },
    { gatingBgCount: 1 },
    { teamActive: true },
    { wakeupAt: Date.now() + 3_600_000 },
    { cliState: 'waiting' as const, pendingPermission: { requestId: 'decision' } },
  ])('does not infer completion from incomplete or active evidence: %j', async (work) => {
    const { taskId, sid } = await seed()
    await applySnapshot(sid, { ...settled(), ...work }, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  // 2026-11-03: a worker's background subagent ended; the stream said "no background tasks" about
  // 0.1 s before the CLI's follow-up turn, that snapshot settled the turn, and its lead read "stopped".
  describe('the drain of its own work after the turn', () => {
    const working = () => ({ ...settled(), v: 590, detachedBgCount: 1 })
    afterEach(() => { vi.useRealTimers() })

    it('waits for the follow-up turn: the drain alone neither settles nor hands back', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { taskId, sid } = await seed()
      await applySnapshot(sid, working(), 'daemon-push')
      expect(await applySnapshot(sid, settled(), 'daemon-push')).toMatchObject({ outcome: 'skipped', reason: 'drain-grace' })
      // The 30 s pull of the same snapshot keeps waiting, once.
      expect(await applySnapshot(sid, settled(), 'pull-30s')).toMatchObject({ outcome: 'skipped', reason: 'drain-grace' })
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
      // The follow-up turn starts: the drain is no turn end.
      await applySnapshot(sid, snap({ v: 700, cliState: 'running', turnActive: true, lastResult: { isError: false, endOffset: 580 }, streamEpoch: 'handback-epoch' }), 'daemon-push')
      await vi.advanceTimersByTimeAsync(DRAIN_FOLLOWUP_GRACE_MS + 1_000)
      vi.useRealTimers()
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
      expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
      // Its own result ends the turn.
      await applySnapshot(sid, snap({ v: 800, cliState: 'idle', turnActive: false, lastResult: { isError: false, endOffset: 780 }, streamEpoch: 'handback-epoch' }), 'daemon-push')
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
      expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
    })

    // 2026-11-19: the CLI parks a background subagent ("completed") while its own command runs and
    // starts it again under the same call when the command ends; the subagent read as ended, so
    // the command's end handed the task back three times while the subagent worked.
    it('a parked background subagent started again keeps its task working through its own command\'s end', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { taskId, sid } = await seed()
      const { lines, working, done } = parkedSubagentStream()
      const pushed = (n: number) => ({
        ...assembleSnapshot({ foldState: foldLines(lines.slice(0, n).join('\n') + '\n'), pendingCtrl: null, dead: false, pid: 4242, exitCode: null }),
        streamEpoch: 'handback-epoch',
      })
      // The daemon pushes after every line, the empty level line between the command's end and
      // the subagent's new start included.
      for (let n = 1; n <= working[working.length - 1]; n++) {
        await applySnapshot(sid, pushed(n), 'daemon-push')
        expect((await getTask(taskId)).phase, `after line ${n}`).toBe('IN_PROGRESS')
      }
      await vi.advanceTimersByTimeAsync(DRAIN_FOLLOWUP_GRACE_MS + 1_000)
      expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
      // Its real final report: the turn is over, as before.
      await applySnapshot(sid, pushed(done), 'daemon-push')
      await vi.advanceTimersByTimeAsync(DRAIN_FOLLOWUP_GRACE_MS + 1_000)
      vi.useRealTimers()
      await expect.poll(async () => (await getTask(taskId)).phase).toBe('NEED_ACTION')
    })

    it('settles once the grace passes with no follow-up turn', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { taskId, sid } = await seed()
      await applySnapshot(sid, working(), 'daemon-push')
      await applySnapshot(sid, settled(), 'daemon-push')
      await vi.advanceTimersByTimeAsync(DRAIN_FOLLOWUP_GRACE_MS + 10)
      vi.useRealTimers()
      await expect.poll(async () => (await getSessionByClaudeId(sid))?.process_status).toBe('idle')
      await expect.poll(async () => (await getTask(taskId)).phase).toBe('NEED_ACTION')
    })

    it('a snapshot that already holds the follow-up turn\'s result settles at once', async () => {
      const { taskId, sid } = await seed()
      await applySnapshot(sid, working(), 'daemon-push')
      expect(await applySnapshot(sid, { ...settled(), v: 700, lastResult: { isError: false, endOffset: 680 } }, 'daemon-push'))
        .toMatchObject({ outcome: 'applied', projected: 'idle' })
      expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
    })

    it('a turn that ended in an error waits for the follow-up turn too', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const { sid } = await seed()
      const failed = { isError: true, endOffset: 580 }
      await applySnapshot(sid, { ...settled(), v: 590, detachedBgCount: 1, lastResult: failed }, 'daemon-push')
      expect(await applySnapshot(sid, { ...settled(), lastResult: failed }, 'daemon-push')).toMatchObject({ outcome: 'skipped', reason: 'drain-grace' })
      expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
    })

    it('an expired wakeup is no drain: it converges at once', async () => {
      const { sid } = await seed()
      await applySnapshot(sid, { ...settled(), v: 590, wakeupAt: Date.now() + 3_600_000 }, 'daemon-push')
      expect(await applySnapshot(sid, settled(), 'daemon-push')).toMatchObject({ outcome: 'applied', projected: 'idle' })
    })
  })

  it('refuses a second session for the task, and another task\'s running session does not hold the hand-back', async () => {
    const { taskId, sid } = await seed()
    // One session per task: the task cannot gain a sibling that would keep it busy.
    await expect(createSessionRecord('handback-sibling', taskId, 'proj', '/tmp/snap-apply', { pid: 4243 }))
      .rejects.toMatchObject({ code: 'task_has_session', taskId, existingSessionId: sid })
    const { task: other } = await addTask({ title: 'Another task still running' })
    await createSessionRecord('handback-other-task', other.id, 'proj', '/tmp/snap-apply', { pid: 4243 })
    await updateSessionRecord('handback-other-task', { process_status: 'running' })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('preserves a human choice when later control bytes advance an idle watermark', async () => {
    const { taskId, sid } = await seed()
    await applySnapshot(sid, settled(), 'pull-30s')
    const endedAt = Date.now()
    await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', updated_at: new Date(endedAt + 1000).toISOString() })
    vi.spyOn(Date, 'now').mockReturnValue(endedAt + 2000)
    await updateSessionRecord(sid, { last_status_change: new Date(endedAt + 2000).toISOString(), consumedOffset: 650 })
    await applySnapshot(sid, { ...settled(), v: 650 }, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('a stop that still waits for its host holds the hand-back', async () => {
    const { taskId, sid } = await seed()
    await updateSessionRecord(sid, { stopRequest: { id: 'stop-intent', requestedAt: new Date().toISOString(), state: 'pending' } })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  // A stop that was carried out stays on the record as a fence, and it ended its process: a live one was given words since.
  it.each(['running', 'idle'] as const)('a turn after a stop that was carried out is a finished turn: a %s record', async (status) => {
    const { taskId, sid } = await seed(status)
    await updateSessionRecord(sid, { stopRequest: { id: 'stop-done', requestedAt: new Date().toISOString(), state: 'confirmed' } })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  // A session taken over from a host that ran it alone: its record says stopped from the start, so no status changes.
  it.each([
    ['its result was its last line: the turn is over', 600, 'NEED_ACTION'],
    ['lines came after its last result: it ended inside a turn', 580, 'IN_PROGRESS'],
  ] as const)('a process that ended and never said it was idle, %s', async (_name, endOffset, phase) => {
    const { taskId, sid } = await seed()
    await updateSessionRecord(sid, { process_status: 'stopped' })
    await applySnapshot(sid, { ...settled(), cliState: 'dead', turnActive: true, exitCode: 0, lastResult: { isError: false, endOffset } }, 'pull-30s')
    expect((await getSessionByClaudeId(sid))).toMatchObject({ process_status: 'stopped', status_reason: 'snapshot_projection' })
    expect((await getTask(taskId)).phase).toBe(phase)
  })

  it.each([false, true])('reads undelivered input even when another process wrote it: %s', async (externalWrite) => {
    const { taskId, sid } = await seed()
    if (externalWrite) {
      await getQueue(sid)
      await fsp.writeFile(SESSION_QUEUE_FILE, JSON.stringify({ version: 1, queues: {
        [sid]: [{ id: 'external-input', sessionId: sid, status: 'pending', message: 'Continue' }],
      } }))
    } else await enqueueMessage(sid, 'Continue with another task')
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('keeps the task unread marker unchanged on a duplicate after reading', async () => {
    const { taskId, sid } = await seed()
    await applySnapshot(sid, settled(), 'pull-30s')
    await updateTaskRaw(taskId, { unread: false })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect(await getTask(taskId)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
  })

  it('preserves a legacy task edited after its idle transition', async () => {
    const { taskId, sid } = await seed('idle')
    await updateTaskRaw(taskId, { phase_changed_at: null as never, updated_at: '2099-01-01T00:00:00Z' })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('defers a handback on unreadable queue data and retries the same snapshot', async () => {
    const { taskId, sid } = await seed()
    await fsp.writeFile(SESSION_QUEUE_FILE, 'not-json')
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
    await fsp.writeFile(SESSION_QUEUE_FILE, JSON.stringify({ version: 1, queues: {} }))
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('does not let a later note edit hide a missing handback', async () => {
    const { taskId, sid } = await seed('idle')
    await updateTaskRaw(taskId, { note: 'New summary', updated_at: '2099-01-01T00:00:00Z' })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('does not treat a same-phase sync echo as another phase choice', async () => {
    const { taskId, sid } = await seed('idle')
    const { applyPhase } = await import('../../src/core/phase.js')
    const task = await getTask(taskId)
    const before = task.phase_changed_at
    applyPhase(task, 'IN_PROGRESS')
    expect(task.phase_changed_at).toBe(before)
    await updateTaskRaw(taskId, { phase: task.phase, note: 'Synced summary', updated_at: '2099-01-01T00:00:00Z' })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it('gives consecutive phase choices distinct identities in the same millisecond', async () => {
    const { taskId } = await seed()
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    await updateTaskRaw(taskId, { phase: 'TODO' })
    const first = (await getTask(taskId)).phase_changed_at
    await updateTaskRaw(taskId, { phase: 'IN_PROGRESS' })
    const second = (await getTask(taskId)).phase_changed_at
    expect(Date.parse(second!)).toBeGreaterThan(Date.parse(first!))
  })

  it('checks a human edit again inside the task write lock', async () => {
    const { taskId, sid } = await seed()
    const write = taskManager.updateTaskRaw
    vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      await write(taskId, { phase: 'TODO' })
      await write(taskId, { phase: 'IN_PROGRESS' })
      return write(...args)
    })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('checks a new turn again inside the task write lock', async () => {
    const { taskId, sid } = await seed()
    liveSessionId = sid
    const write = taskManager.updateTaskRaw
    vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      liveSession.turnGen++
      liveSession.processStatus = 'running'
      return write(...args)
    })
    await applySnapshot(sid, settled(), 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })
})

describe('applySnapshot repeated terminal handback', () => {
  async function seed(error = false) {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'Terminal handback retry' })
    await updateTaskRaw(task.id, { phase: 'IN_PROGRESS' })
    await updateTaskRaw(task.id, { phase_changed_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-03T00:00:00Z' })
    const sid = `terminal-${task.id}`
    await createSessionRecord(sid, task.id, 'proj', '/tmp/snap-apply', { host: 'devhost' })
    await updateSessionRecord(sid, {
      process_status: error ? 'error' : 'stopped', status_reason: 'snapshot_projection',
      status_changed_by: 'snapshot', consumedOffset: 600, streamEpoch: 'terminal-epoch',
      last_status_change: '2026-01-02T00:00:00Z',
    })
    const snapshot = snap({
      v: 600, cliState: 'dead', turnActive: false, pid: null,
      lastResult: { isError: error, endOffset: 580 }, streamEpoch: 'terminal-epoch',
    })
    return { taskId: task.id, sid, snapshot }
  }

  it.each([false, true])('repairs the unchanged terminal snapshot, error=%s', async (error) => {
    const { taskId, sid, snapshot } = await seed(error)
    expect(await applySnapshot(sid, snapshot, 'pull-30s')).toMatchObject({ outcome: 'noop' })
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
    expect((await getSessionByClaudeId(sid))?.last_status_change).toBe('2026-01-02T00:00:00Z')
  })

  it('retries terminal handback after the queue becomes readable', async () => {
    const { taskId, sid, snapshot } = await seed()
    await fsp.writeFile(SESSION_QUEUE_FILE, 'not-json')
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
    await fsp.writeFile(SESSION_QUEUE_FILE, JSON.stringify({ version: 1, queues: {} }))
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('NEED_ACTION')
  })

  it.each(['TODO', 'COMPLETE', 'IN_PROGRESS'] as const)('preserves a later %s choice', async (phase) => {
    const { taskId, sid, snapshot } = await seed()
    await updateTaskRaw(taskId, { phase, phase_changed_at: '2099-01-01T00:00:00Z' })
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe(phase)
  })

  it('does not mistake process reaping for a new turn after a human choice', async () => {
    const { taskId, sid, snapshot } = await seed()
    await updateTaskRaw(taskId, { phase_changed_at: '2026-01-01T12:00:00Z' })
    await updateSessionRecord(sid, { status_history: [
      { timestamp: '2026-01-02T00:00:00Z', process_status: 'stopped', reason: 'snapshot_projection' },
      { timestamp: '2026-01-01T00:00:00Z', process_status: 'idle', reason: 'snapshot_projection' },
    ] })
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('a stream compaction (new epoch naming the old one) is not a new turn after a human choice either; a plain new epoch still is', async () => {
    const { taskId, sid, snapshot } = await seed()
    await updateTaskRaw(taskId, { phase_changed_at: '2026-01-01T12:00:00Z' })
    await updateSessionRecord(sid, { status_history: [
      { timestamp: '2026-01-02T00:00:00Z', process_status: 'stopped', reason: 'snapshot_projection' },
      { timestamp: '2026-01-01T00:00:00Z', process_status: 'idle', reason: 'snapshot_projection' },
    ] })
    await updateSessionRecord(sid, { errorMessage: 'Auto-stopped after 120 min idle', errorKind: 'idle_timeout' })
    const compacted = { ...snapshot, v: 240, lastResult: { isError: false, endOffset: 230 }, streamEpoch: 'compacted-epoch', rewrittenFrom: 'terminal-epoch' }
    await applySnapshot(sid, compacted, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
    // The record now describes the new file, and nothing else moved: no status
    // write, so the stopped session does not look newly active.
    expect(await getSessionByClaudeId(sid)).toMatchObject({
      streamEpoch: 'compacted-epoch', consumedOffset: 240, process_status: 'stopped', last_status_change: '2026-01-02T00:00:00Z',
      errorMessage: 'Auto-stopped after 120 min idle', errorKind: 'idle_timeout',
    })

    // Swapped again before this server looked: the snapshot names the epoch it knows among the earlier ones.
    await updateSessionRecord(sid, { streamEpoch: 'terminal-epoch' })
    await applySnapshot(sid, { ...compacted, streamEpoch: 'compacted-twice', rewrittenFrom: 'compacted-epoch', rewrittenEarlier: ['terminal-epoch'] }, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')

    const other = await seed()
    await updateTaskRaw(other.taskId, { phase_changed_at: '2026-01-01T12:00:00Z' })
    await updateSessionRecord(other.sid, { status_history: [
      { timestamp: '2026-01-02T00:00:00Z', process_status: 'stopped', reason: 'snapshot_projection' },
      { timestamp: '2026-01-01T00:00:00Z', process_status: 'idle', reason: 'snapshot_projection' },
    ] })
    await applySnapshot(other.sid, { ...compacted, rewrittenFrom: undefined, streamEpoch: 'recreated-epoch' }, 'pull-30s')
    expect((await getTask(other.taskId)).phase).toBe('NEED_ACTION')
  })

  it('preserves ambiguous legacy phase history', async () => {
    const { taskId, sid, snapshot } = await seed()
    await updateTaskRaw(taskId, { phase_changed_at: null as never })
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it.each(['pending', 'processing'])('respects a queue written by another process: %s', async (status) => {
    // One session per task: the queue that can hold the task is its own session's.
    const { taskId, sid, snapshot } = await seed()
    await getQueue(sid)
    await fsp.writeFile(SESSION_QUEUE_FILE, JSON.stringify({ version: 1, queues: {
      [sid]: [{ id: 'next-input', sessionId: sid, status, message: 'Continue' }],
    } }))
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('rejects a snapshot whose read was superseded', async () => {
    const { taskId, sid, snapshot } = await seed()
    await applySnapshot(sid, snapshot, 'pull-30s', () => false)
    expect((await getTask(taskId)).phase).toBe('IN_PROGRESS')
  })

  it('does not re-mark read output on repeated death evidence', async () => {
    const { taskId, sid, snapshot } = await seed()
    await applySnapshot(sid, snapshot, 'pull-30s')
    await updateTaskRaw(taskId, { unread: false })
    await applySnapshot(sid, snapshot, 'pull-30s')
    expect(await getTask(taskId)).toMatchObject({ phase: 'NEED_ACTION', unread: false })
  })
})

// ── detachedBgCount projection:
// a live run_in_background command means the session is RUNNING even though
// the CLI's turn settled around it. Absent field (pre-field daemon) = idle. ──
describe('projectProcessStatus — detached background work', () => {
  it('idle cliState + detachedBgCount>0 → running', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, detachedBgCount: 1,
      lastResult: { isError: false, numTurns: 1, endOffset: 90 },
    }))).toBe('running')
  })

  it('detached work outranks a trailing error result (work continues; error re-surfaces at drain)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, detachedBgCount: 2,
      lastResult: { isError: true, endOffset: 90 },
    }))).toBe('running')
  })

  it('dead still wins over detached work', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: 0, detachedBgCount: 1,
      lastResult: { isError: false, endOffset: 90 },
    }))).toBe('stopped')
  })

  it('absent field (pre-field daemon) keeps the old idle projection', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false,
      lastResult: { isError: false, numTurns: 1, endOffset: 90 },
    }))).toBe('idle')
  })

  it('detachedBgCount:0 explicitly → idle', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, detachedBgCount: 0,
    }))).toBe('idle')
  })

  it('enforce apply: detached-running snapshot converges an idle record to running AND pulls the phase back', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'detached-running'
    const { task } = await addTask({ title: 'bg', project: 'p' })
    await updateTaskRaw(task.id, { phase: 'NEED_ACTION' as never })
    await createSessionRecord(sid, task.id, 'proj', '/tmp/snap-apply', { pid: process.pid })
    await updateSessionRecord(sid, { process_status: 'idle' } as never)

    const res = await applySnapshot(sid, snap({
      v: 400, cliState: 'idle', turnActive: false, detachedBgCount: 1,
      lastResult: { isError: false, numTurns: 1, endOffset: 380 },
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('running')
    // Phase pullback rides the same running projection (fire-and-forget).
    await vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('IN_PROGRESS') }, { timeout: 10_000, interval: 25 })
  })
})

// ── wakeupAt projection: a
// session that ended its turn ONLY to be re-invoked by its own ScheduleWakeup
// timer is still on the job. Clock-driven: the same bytes project 'running'
// while armed and 'idle' once the fire time (plus grace) passed. ──
describe('projectProcessStatus — armed ScheduleWakeup', () => {
  const NOW = 1_800_000_000_000
  const settled = { isError: false, numTurns: 1, endOffset: 90 }

  it('idle cliState + future wakeupAt → running', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, wakeupAt: NOW + 600_000, lastResult: settled,
    }), NOW)).toBe('running')
  })

  it('an expired wakeup projects idle — time alone disarms it', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, wakeupAt: NOW - 3_600_000, lastResult: settled,
    }), NOW)).toBe('idle')
  })

  it('armed wakeup outranks a trailing error result (the loop continues)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, wakeupAt: NOW + 600_000,
      lastResult: { isError: true, endOffset: 90 },
    }), NOW)).toBe('running')
  })

  it('an EXPIRED wakeup lets the error surface', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, wakeupAt: NOW - 3_600_000,
      lastResult: { isError: true, endOffset: 90 },
    }), NOW)).toBe('error')
  })

  it('dead still wins over an armed wakeup (the CLI cannot be woken)', () => {
    expect(projectProcessStatus(snap({
      cliState: 'dead', turnActive: false, exitCode: 0,
      wakeupAt: NOW + 600_000, lastResult: settled,
    }), NOW)).toBe('stopped')
  })

  it('absent / null field (pre-field daemon) keeps the old idle projection', () => {
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, lastResult: settled,
    }), NOW)).toBe('idle')
    expect(projectProcessStatus(snap({
      cliState: 'idle', turnActive: false, wakeupAt: null, lastResult: settled,
    }), NOW)).toBe('idle')
  })

  it('enforce apply: an armed-wakeup snapshot converges an idle record to running AND pulls the phase back', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'wakeup-running'
    const { task } = await addTask({ title: 'watch loop', project: 'p' })
    await updateTaskRaw(task.id, { phase: 'NEED_ACTION' as never })
    await createSessionRecord(sid, task.id, 'proj', '/tmp/snap-apply', { pid: process.pid })
    await updateSessionRecord(sid, { process_status: 'idle' } as never)

    const res = await applySnapshot(sid, snap({
      v: 400, cliState: 'idle', turnActive: false,
      wakeupAt: Date.now() + 600_000,
      lastResult: { isError: false, numTurns: 1, endOffset: 380 },
    }), 'daemon-push')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'running' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('running')
    await vi.waitFor(async () => { expect((await getTask(task.id)).phase).toBe('IN_PROGRESS') }, { timeout: 10_000, interval: 25 })
  })

  // The equal-v tiebreaker normally refuses a stream-derived projection at an
  // unchanged watermark ("same v = same evidence"). A wakeup snapshot is
  // CLOCK-driven, so that rule would wedge the record at 'running' forever
  // once the timer stopped firing — the clockDriven exception is what lets the
  // expiry land with zero new bytes.
  it('an expired wakeup converges running → idle at an UNCHANGED v', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'wakeup-expiry-same-v'
    await createSessionRecord(sid, '', 'proj', '/tmp/snap-apply', { pid: process.pid })

    const armed = snap({
      v: 500, cliState: 'idle', turnActive: false,
      wakeupAt: Date.now() + 300_000,
      lastResult: { isError: false, numTurns: 1, endOffset: 480 },
    })
    expect(await applySnapshot(sid, armed, 'daemon-push'))
      .toMatchObject({ outcome: 'applied', projected: 'running' })
    // Settled snapshot adopts the watermark, so consumedOffset === v === 500.
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(500)

    // Same bytes, same v — only the clock moved past the (never-renewed) fire time.
    const now = Date.now() + 3_600_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    expect(await applySnapshot(sid, armed, 'pull-30s'))
      .toMatchObject({ outcome: 'applied', projected: 'idle' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
  })

  it.each(['stopped', 'error'] as const)('a wakeup cannot revive %s from the same stream version', async (terminal) => {
    setSnapshotModeForTests('enforce')
    const sid = `wakeup-death-${terminal}`
    await seedSession(sid, { consumedOffset: 100 })
    const pull = snap({
      v: 500, cliState: 'idle', turnActive: false,
      wakeupAt: Date.now() + 300_000,
      lastResult: { isError: false, endOffset: 480 },
    })
    await applySnapshot(sid, { ...pull, cliState: 'dead', exitCode: terminal === 'error' ? 1 : 0 }, 'daemon-push')
    const before = await getSessionByClaudeId(sid)
    for (const now of [Date.now(), Date.now() + 3_600_000]) {
      vi.spyOn(Date, 'now').mockReturnValue(now)
      expect(await applySnapshot(sid, pull, 'pull-30s')).toMatchObject({ outcome: 'skipped' })
      expect(await getSessionByClaudeId(sid)).toEqual(before)
    }
  })

  it('a NON-wakeup snapshot still hits the equal-v tiebreaker (no regression)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'no-wakeup-same-v'
    await createSessionRecord(sid, '', 'proj', '/tmp/snap-apply', { pid: process.pid })
    const settledSnap = snap({
      v: 500, cliState: 'idle', turnActive: false,
      lastResult: { isError: false, numTurns: 1, endOffset: 480 },
    })
    expect(await applySnapshot(sid, settledSnap, 'daemon-push'))
      .toMatchObject({ outcome: 'applied', projected: 'idle' })
    // A same-v 'running' claim carries no new bytes → refused by the predicate.
    const sameVRunning = { ...settledSnap, cliState: 'running' as const, turnActive: true, lastResult: null }
    expect(await applySnapshot(sid, sameVRunning, 'pull-30s'))
      .toMatchObject({ outcome: 'skipped', reason: 'predicate-false' })
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('idle')
  })
})

describe('terminal snapshot task handback', () => {
  it('a same-version death supersedes a running snapshot waiting to write the phase', async () => {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'same-version death during pullback' })
    await updateTaskRaw(task.id, { phase: 'NEED_ACTION' })
    const sid = 'same-version-death-race'
    await seedSession(sid, { taskId: task.id, process_status: 'idle' })
    liveSessionId = sid
    const write = taskManager.updateTaskRaw
    const spy = vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      await applySnapshot(sid, snap({ v: 900, cliState: 'dead', turnActive: false, exitCode: 0 }), 'daemon-push')
      liveRunnerSync.mockClear()
      return write(...args)
    })
    await applySnapshot(sid, snap({ v: 900 }), 'pull-30s')
    expect(spy).toHaveBeenCalledOnce()
    expect((await getSessionByClaudeId(sid))?.process_status).toBe('stopped')
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION')
    expect(liveRunnerSync).not.toHaveBeenCalled()
  })

  it('does not hand back or overwrite the runner after a new turn starts before the task write', async () => {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'new turn races terminal handback' })
    await updateTaskRaw(task.id, { phase: 'IN_PROGRESS' })
    const sid = 'handback-new-turn'
    await seedSession(sid, { taskId: task.id, process_status: 'running' })
    liveSessionId = sid
    const write = taskManager.updateTaskRaw
    const spy = vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      liveSession.turnGen++
      liveSession.processStatus = 'running'
      liveRunnerSync.mockClear()
      return write(...args)
    })
    await applySnapshot(sid, snap({ v: 900, cliState: 'dead', turnActive: false, exitCode: 0 }), 'daemon-push')
    expect(spy).toHaveBeenCalledOnce()
    expect((await getTask(task.id)).phase).toBe('IN_PROGRESS')
    expect(liveRunnerSync).not.toHaveBeenCalled()
  })

  it('does not clear a permission raised before the running phase write', async () => {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'permission races running snapshot' })
    await updateTaskRaw(task.id, { phase: 'NEED_ACTION' })
    const sid = 'pullback-permission-race'
    await seedSession(sid, { taskId: task.id, process_status: 'running' })
    liveSessionId = sid
    const write = taskManager.updateTaskRaw
    const spy = vi.spyOn(taskManager, 'updateTaskRaw').mockImplementationOnce(async (...args) => {
      liveSession.hasPendingPermission = true
      return write(...args)
    })
    await applySnapshot(sid, snap({ v: 900 }), 'pull-30s')
    expect(spy).toHaveBeenCalledOnce()
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION')
  })

  it.each(['watermark', 'epoch'])('keeps human TODO on a metadata-only %s update', async (kind) => {
    setSnapshotModeForTests('enforce')
    const { task } = await addTask({ title: 'parked after session ended' })
    const sid = `metadata-only-${kind}`
    await seedSession(sid, {
      taskId: task.id, process_status: 'stopped', status_changed_by: 'snapshot',
      consumedOffset: kind === 'epoch' ? 85000000 : 100,
    })
    expect(await applySnapshot(sid, snap({
      v: 900, cliState: 'dead', turnActive: false, exitCode: 0,
      streamEpoch: 'new-stream', lastResult: { isError: false, endOffset: 880 },
    }), 'pull-30s')).toMatchObject({ outcome: 'applied', projected: 'stopped' })
    expect((await getSessionByClaudeId(sid))?.consumedOffset).toBe(900)
    expect((await getTask(task.id)).phase).toBe('TODO')
  })
})

// ── Disproven unreachability diagnosis (this session's incident) ──────────────
// A remote host's tunnel dropped, the health monitor recorded
// ('health-monitor','remote_unreachable') + "Connection lost — unable to reach
// remote host", and the tunnel came back one minute later. Because the CLI had
// ALSO been idle-reaped, every later projection was 'error' too, so the
// non-error clear never ran and the record asserted unreachability for hours on
// a host that had been answering the whole time (verified 2026-09-03: tunnel up
// at 01:05:00Z, banner still claiming it at 03:00Z). Receiving a fold at all
// disproves the claim — you cannot get one over a connection you do not have.
describe('applySnapshot — a disproven unreachability claim is dropped', () => {
  const deadSnap = (v: number) => snap({
    v, cliState: 'dead', turnActive: false, exitCode: 137,
    lastResult: { isError: false, numTurns: 2, endOffset: v - 10 },
  })

  it('drops the message when the projection is ALSO error (the frozen shape)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'unreachable-disproven'
    await seedSession(sid, {
      process_status: 'idle',
      errorMessage: 'Connection lost — unable to reach remote host',
      errorKind: 'infra',
      status_reason: 'remote_unreachable',
      status_changed_by: 'health-monitor',
    })

    const res = await applySnapshot(sid, deadSnap(600), 'reconnect-pull')
    expect(res).toMatchObject({ outcome: 'applied', projected: 'error' })

    const after = await getSessionByClaudeId(sid)
    // Status is still honestly 'error' (the process really did die non-zero),
    // but the disproven sentence is gone.
    expect(after?.process_status).toBe('error')
    expect(after?.errorMessage == null).toBe(true)
    // Recoverability classification is a separate question — kind is untouched.
    expect(after?.errorKind).toBe('infra')
  })

  it('keeps a diagnosis that is NOT a reachability claim', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'exit-msg-kept'
    await seedSession(sid, {
      process_status: 'idle',
      errorMessage: 'Remote session exited with code 1',
      errorKind: 'infra',
      // 'daemon_reported_exit' survives a reconnect intact: the process really
      // is gone, so discarding the text would lose true information.
      status_reason: 'daemon_reported_exit',
      status_changed_by: 'daemon',
    })

    expect(await applySnapshot(sid, deadSnap(600), 'pull-30s'))
      .toMatchObject({ outcome: 'applied', projected: 'error' })

    const after = await getSessionByClaudeId(sid)
    expect(after?.errorMessage).toBe('Remote session exited with code 1')
  })

  it('a non-error projection still clears both fields (unchanged path)', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'unreachable-then-stopped'
    await seedSession(sid, {
      process_status: 'idle',
      errorMessage: 'Connection lost — unable to reach remote host',
      errorKind: 'infra',
      status_reason: 'remote_unreachable',
      status_changed_by: 'health-monitor',
    })

    // Clean idle reap → 'stopped', which is what the daemon-side fix produces.
    expect(await applySnapshot(sid, snap({
      v: 600, cliState: 'dead', turnActive: false, exitCode: 0,
      lastResult: { isError: false, numTurns: 2, endOffset: 590 },
    }), 'pull-30s')).toMatchObject({ outcome: 'applied', projected: 'stopped' })

    const after = await getSessionByClaudeId(sid)
    expect(after?.process_status).toBe('stopped')
    expect(after?.errorMessage == null).toBe(true)
    expect(after?.errorKind == null).toBe(true)
  })

  it('a stash may refill a message that was just dropped as disproven', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'disproven-then-stashed'
    await seedSession(sid, {
      process_status: 'idle',
      errorMessage: 'Connection lost — unable to reach remote host',
      errorKind: 'infra',
      status_reason: 'remote_unreachable',
      status_changed_by: 'health-monitor',
    })
    // A gated legacy writer hands over a fresher, first-hand diagnosis.
    const { noteSuppressedErrorReason } = await import('../../src/core/session-snapshot-gate.js')
    noteSuppressedErrorReason(sid, {
      reason: 'process_exited_no_result', message: 'Process exited without result',
      kind: 'infra', at: Date.now(),
    })

    expect(await applySnapshot(sid, deadSnap(600), 'pull-30s'))
      .toMatchObject({ outcome: 'applied', projected: 'error' })

    expect((await getSessionByClaudeId(sid))?.errorMessage).toBe('Process exited without result')
  })

  it('a stash NEVER overwrites a surviving first-hand message', async () => {
    setSnapshotModeForTests('enforce')
    const sid = 'stash-loses-to-firsthand'
    await seedSession(sid, {
      process_status: 'idle',
      errorMessage: 'Error getting AWS credentials',
      status_reason: 'api_error',
      status_changed_by: 'session-runner',
    })
    const { noteSuppressedErrorReason } = await import('../../src/core/session-snapshot-gate.js')
    noteSuppressedErrorReason(sid, {
      reason: 'process_exited_no_result', message: 'Process exited without result',
      kind: 'infra', at: Date.now(),
    })

    expect(await applySnapshot(sid, deadSnap(600), 'pull-30s'))
      .toMatchObject({ outcome: 'applied', projected: 'error' })

    expect((await getSessionByClaudeId(sid))?.errorMessage).toBe('Error getting AWS credentials')
  })
})

describe('when an idle row is dated', () => {
  const THEN = '2026-12-25T16:05:40.000Z'
  const idleSnap = (v: number, over: Partial<SessionSnapshot> = {}) => snap({ v, cliState: 'idle', turnActive: false, pid: process.pid, lastResult: { isError: false, endOffset: 1_000 }, ...over })
  const dated = async (sid: string, row: Record<string, unknown>, s: SessionSnapshot) => {
    setSnapshotModeForTests('enforce')
    await seedSession(sid, { process_status: 'idle', consumedOffset: 1_000, ...row })
    await updateSessionRecord(sid, { last_status_change: THEN })
    expect((await applySnapshot(sid, s, 'test')).outcome).toBe('applied')
    const rec = (await getSessionByClaudeId(sid))!
    expect(rec.process_status).toBe('idle')
    expect(rec.consumedOffset).toBe(s.v)
    return rec.last_status_change !== THEN
  }

  // 2026-12-25: a side question's own lines (or a tool server that came back) dated the row, the status
  // reconcile read a turn end, asked again and wrote over what the task had set itself.
  it('lines after its last result keep the time: no turn ended', async () => {
    expect(await dated('idle-lines', {}, idleSnap(1_400))).toBe(false)
  })

  it('a result past the watermark is a turn that ended unheard, and a real change of status: dated', async () => {
    expect(await dated('idle-unheard', {}, idleSnap(3_000, { lastResult: { isError: false, endOffset: 2_900 } }))).toBe(true)
    expect(await dated('idle-from-running', { process_status: 'running' }, idleSnap(1_400))).toBe(true)
  })

  it('what the snapshot cannot tell is dated as before: no result known', async () => {
    expect(await dated('idle-unknown', {}, idleSnap(1_400, { lastResult: null }))).toBe(true)
  })
})
