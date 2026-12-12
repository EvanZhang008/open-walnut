/**
 * An idle stop the owner declines is its answer, not a blip to retry on the next
 * 30 s tick. 2026-10-28: the local daemon had never recorded one CLI's start time
 * (its `ps` timed out under load at spawn), so it refused every stop of that
 * process ("process identity is unknown"), and the health monitor asked again
 * every tick for over a day: about 115 refusals an hour in the daemon log.
 * Same seams as session-health-monitor-idle-clock.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

// ── Controllable seams ──────────────────────────────────────────────────────

/** Idle threshold the monitor should read (minutes). 60 keeps the maths obvious. */
let idleTimeoutMinutes: number | undefined = 60;

/** Per-session runner exemptions (team / background work / pending permission). */
const exemptions = {
  teamActive: new Set<string>(),
  backgroundActive: new Set<string>(),
  pendingPermission: new Set<string>(),
  cronArmed: new Set<string>(),
  outlivingWork: new Set<string>(),
};


/** Fake SessionManagers keyed by sid — lastEventAt drives the idle clock. */
interface FakeManager {
  lastEventAt: number; kill: ReturnType<typeof vi.fn>; isAlive: () => Promise<boolean>
  stopForIdle: ReturnType<typeof vi.fn>
  /** A host session's manager asks its host whether a turn is open (RemoteSessionManager). */
  quietForRespawn?: () => Promise<boolean>
}

/** The daemon's reply to a stop of a process it cannot prove is the session's (daemon-session-stop.ts). */
const IDENTITY_REFUSAL = { ok: false, error: 'stop: process identity is unknown; refusing to signal', code: 'IDENTITY_UNKNOWN' }
const managers = new Map<string, FakeManager>();

/** Liveness verdict for every session (the reaper's last exemption). */
let processAlive = true;

vi.mock('../../src/utils/process.js', () => ({
  isProcessAlive: () => false,
  isProcessAliveAsync: async () => false,
}));

vi.mock('../../src/utils/session-liveness.js', () => ({
  isSessionProcessAlive: async () => processAlive,
  isLocalJsonlFresh: () => 'unknown' as const,
}));

vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  probeDaemonSession: async () => null,
  getPooledSnapshotConnection: () => null,
}));

vi.mock('../../src/providers/session-manager.js', () => ({
  getRegisteredSessionManager: (sid: string) => managers.get(sid) ?? null,
}));

vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ session: { idle_timeout_minutes: idleTimeoutMinutes, local_idle_exit_minutes: 0, local_live_limit: 0 } }),
  // task-manager's store init reaches these; without them the task lookup phase
  // logs a mock-shape warning that has nothing to do with what we're testing.
  updateConfig: async () => undefined,
  seedConfigDefaults: async () => undefined,
}));

// Snapshot pull off — it would dial daemon RPCs that have nothing to do with the reaper.
vi.mock('../../src/core/session-snapshot-gate.js', () => ({
  getSnapshotStatusMode: () => 'off',
}));

// Phase sync is a downstream effect of the kill, not of the warning.
vi.mock('../../src/core/phase.js', () => ({
  applySessionPhase: vi.fn(async () => undefined),
  TERMINAL_PHASES: new Set(['COMPLETE', 'CANCELLED']),
}));

vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    isTeamActive: (sid: string) => exemptions.teamActive.has(sid),
    isCronArmed: (sid: string) => exemptions.cronArmed.has(sid),
    isBackgroundWorkActive: (sid: string) => exemptions.backgroundActive.has(sid),
    hasWorkOutlivingTurn: (sid: string) => exemptions.outlivingWork.has(sid),
    hasPendingPermission: (sid: string) => exemptions.pendingPermission.has(sid),
    getSessionTimestamps: () => undefined,
    markExpectedTeardown: vi.fn(),
    reconcilePendingBackgroundTasks: async () => undefined,
    findSessionByClaudeId: () => undefined,
  },
}));

import {
  createSessionRecord,
  listSessions,
  updateSessionRecord,
} from '../../src/core/session-tracker.js';
import { SessionHealthMonitor, IDLE_REAP_RETRY_BACKOFF_MS, IDLE_REAP_LASTING_BACKOFF_MS } from '../../src/core/session-health-monitor.js';
import { idleStopRefusalLasts } from '../../src/core/sessions/idle-stop-declined.js';
import { WALNUT_HOME, IDLE_STOP_DECLINED_FILE } from '../../src/constants.js';
import { log } from '../../src/logging/index.js';
import { __resetSleepLedgerForTest } from '../../src/lib/sleep-ledger.js';

const MIN = 60_000;
const DEAD_PID = 999999999;
let seeded: string[] = [];

type Outcome = 'stopped' | 'refused' | 'unreachable' | 'unknown';

async function seedIdleSession(sid: string, idleMs: number, outcome: Outcome, pid: number | null = DEAD_PID, host?: string, reply?: Record<string, unknown>): Promise<FakeManager> {
  const mgr: FakeManager = {
    lastEventAt: Date.now() - idleMs,
    kill: vi.fn(),
    isAlive: async () => true,
    stopForIdle: vi.fn(async (onRefusal?: (r: Record<string, unknown>) => void) => {
      if (outcome === 'refused') onRefusal?.(reply ?? { ok: true, stopped: false, reason: 'protected', detail: 'turn-active' });
      return outcome;
    }),
    // The host says no turn is open: the idle stop is the owner's to refuse, which is what these cases test.
    ...(host ? { quietForRespawn: async () => true } : {}),
  };
  managers.set(sid, mgr);
  seeded.push(sid);
  await createSessionRecord(sid, '', 'proj', undefined, { ...(pid === null ? {} : { pid }), ...(host ? { host } : {}) });
  await updateSessionRecord(sid, {
    process_status: 'idle',
    last_status_change: new Date(Date.now() - idleMs).toISOString(),
  });
  return mgr;
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  managers.clear();
  for (const set of Object.values(exemptions)) set.clear();
  processAlive = true;
  idleTimeoutMinutes = 60;
  seeded = [];
  // These tests move Date.now forward by hand: the machine was awake all along, so the sleep
  // ledger's monotonic clock follows it (idle time is awake time, quietMsOf).
  __resetSleepLedgerForTest({ now: () => Date.now(), monoNow: () => Date.now() });
});

afterEach(async () => {
  __resetSleepLedgerForTest(null);
  vi.restoreAllMocks();
  for (const sid of seeded) {
    try { await updateSessionRecord(sid, { archived: true, process_status: 'error', pid: undefined }); } catch { /* torn down */ }
  }
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('idle stop declined by the owner', () => {
  it('is not asked again on the next ticks, and is asked again after the backoff', async () => {
    const mgr = await seedIdleSession('declined-idle', 61 * MIN, 'refused');
    const monitor = new SessionHealthMonitor();

    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    // The next ticks, 30 s apart: the refusal stands.
    await monitor.check();
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    // Past the backoff the owner is asked once more.
    const later = Date.now() + IDLE_REAP_RETRY_BACKOFF_MS + 1000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    mgr.lastEventAt = later - 61 * MIN;
    await updateSessionRecord('declined-idle', { last_status_change: new Date(later - 61 * MIN).toISOString() });
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it('a new process for the session is asked at once', async () => {
    const mgr = await seedIdleSession('declined-respawn', 61 * MIN, 'refused');
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    await updateSessionRecord('declined-respawn', { pid: DEAD_PID - 1 });
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it.each<[Outcome]>([['unreachable'], ['unknown']])('no answer (%s) is asked again on the next tick', async (outcome) => {
    const mgr = await seedIdleSession(`no-answer-${outcome}`, 61 * MIN, outcome);
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it('a refusal for a record with no pid is not held: there is no process to key it on', async () => {
    // Remote: a LOCAL record without a pid is drained as an orphan on the first tick.
    const mgr = await seedIdleSession('declined-no-pid', 61 * MIN, 'refused', null, 'devbox');
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it('a confirmed stop is not held back', async () => {
    const mgr = await seedIdleSession('stopped-idle', 61 * MIN, 'stopped');
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);
  });
});

/** Move the clock to `at` and keep the session `idleMs` idle there. */
async function idleAt(sid: string, mgr: FakeManager, at: number, idleMs = 61 * MIN): Promise<void> {
  vi.spyOn(Date, 'now').mockReturnValue(at);
  mgr.lastEventAt = at - idleMs;
  await updateSessionRecord(sid, { last_status_change: new Date(at - idleMs).toISOString() });
}

// 2026-12-06: the log said "asking again later, retryInMinutes 30", and the owner was asked again
// 5 to 25 minutes later all day: the refusal lived only in the monitor, and the production server
// restarts with each deploy. A new server (a new monitor) keeps the interval the old one stated.
describe('a refused idle stop across a server restart', () => {
  it('the next server does not ask before the stated interval, and asks after it', async () => {
    const mgr = await seedIdleSession('declined-restart', 61 * MIN, 'refused');
    const t0 = Date.now();
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);
    const kept = JSON.parse(await fsp.readFile(IDLE_STOP_DECLINED_FILE, 'utf8'));
    expect(kept.sessions['declined-restart']).toMatchObject({ pid: DEAD_PID, lasting: false });

    // A restart 8 minutes later, and another at 29: neither asks.
    await idleAt('declined-restart', mgr, t0 + 8 * MIN);
    await new SessionHealthMonitor().check();
    await idleAt('declined-restart', mgr, t0 + IDLE_REAP_RETRY_BACKOFF_MS - MIN);
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    // Past the interval the owner is asked once more.
    await idleAt('declined-restart', mgr, t0 + IDLE_REAP_RETRY_BACKOFF_MS + MIN);
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it('a stopped session leaves nothing held for the next server', async () => {
    const mgr = await seedIdleSession('declined-then-stopped', 61 * MIN, 'refused');
    const t0 = Date.now();
    await new SessionHealthMonitor().check();
    mgr.stopForIdle.mockImplementation(async () => 'stopped');
    await idleAt('declined-then-stopped', mgr, t0 + IDLE_REAP_RETRY_BACKOFF_MS + MIN);
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
    const kept = JSON.parse(await fsp.readFile(IDLE_STOP_DECLINED_FILE, 'utf8'));
    expect(kept.sessions['declined-then-stopped']).toBeUndefined();
  });
});

// The daemon cannot prove the process is the session's CLI: that answer stands while the process
// lives, so asking every 30 minutes only repeats it. It is asked again hours later (a daemon
// update that can prove it gets its turn) and said once per process.
describe('an idle stop refused because the process identity is unknown', () => {
  it('is asked again only after the long interval, across restarts, and said once', async () => {
    const warn = vi.spyOn(log.session, 'warn');
    const mgr = await seedIdleSession('identity-unknown', 61 * MIN, 'refused', DEAD_PID, undefined, IDENTITY_REFUSAL);
    const t0 = Date.now();
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    await idleAt('identity-unknown', mgr, t0 + IDLE_REAP_RETRY_BACKOFF_MS + MIN);
    await new SessionHealthMonitor().check();
    await idleAt('identity-unknown', mgr, t0 + IDLE_REAP_LASTING_BACKOFF_MS - MIN);
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(1);

    await idleAt('identity-unknown', mgr, t0 + IDLE_REAP_LASTING_BACKOFF_MS + MIN);
    await new SessionHealthMonitor().check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);

    const said = warn.mock.calls.filter(([msg]) => String(msg).startsWith('health monitor: owner cannot prove this process'));
    expect(said).toHaveLength(1);
    expect(said[0]![1]).toMatchObject({ sessionId: 'identity-unknown', pid: DEAD_PID, retryInMinutes: IDLE_REAP_LASTING_BACKOFF_MS / MIN });
  });

  it('a new process of the session is asked at once', async () => {
    const mgr = await seedIdleSession('identity-unknown-respawn', 61 * MIN, 'refused', DEAD_PID, undefined, IDENTITY_REFUSAL);
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    await updateSessionRecord('identity-unknown-respawn', { pid: DEAD_PID - 1 });
    await monitor.check();
    expect(mgr.stopForIdle).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Record<string, unknown> | undefined, boolean]>([
    ['the daemon\'s code', { ok: false, error: 'anything', code: 'IDENTITY_UNKNOWN' }, true],
    // Without the code: a read that failed, or an older daemon that may be updated minutes later.
    ['the words without the code', { ok: false, error: 'stop: process identity is unknown; refusing to signal' }, false],
    ['a turn in progress', { ok: true, stopped: false, reason: 'protected', detail: 'turn-active' }, false],
    ['another Walnut\'s session', { ok: true, stopped: false, reason: 'not_owned', detail: 'other_walnut' }, false],
    ['a liveness that cannot be told', { ok: false, error: 'stop: process liveness is unknown; refusing to signal' }, false],
    ['no reply', undefined, false],
  ])('%s: lasting %s', (_label, reply, lasting) => {
    expect(idleStopRefusalLasts(reply)).toBe(lasting);
  });
});
