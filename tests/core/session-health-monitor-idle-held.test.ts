/**
 * A session past its idle exit is never kept silently (session-health-monitor.ts checkIdleTimeout,
 * sessions/idle-exit-held.ts). 2026-12-13: a local session whose turn ended at 05:01Z stayed 85 awake
 * minutes past its 15-minute exit, with no warning and no row saying which rule kept it: they were
 * all logged at debug or not at all. Each keep past the exit now writes one info row per quiet
 * episode, again only when its reason changes; a session stopped normally writes none.
 * Same seams as session-health-monitor-live-sessions.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

let sessionConfig: Record<string, unknown> = {};

const exemptions = {
  teamActive: new Set<string>(),
  backgroundActive: new Set<string>(),
  pendingPermission: new Set<string>(),
  cronArmed: new Set<string>(),
  outlivingWork: new Set<string>(),
  inTurn: new Set<string>(),
};

/** Sessions whose process is gone. */
const dead = new Set<string>();
/** Sessions whose background-work probe never answers. */
const bgHangs = new Set<string>();
/** Sessions whose background-task reconcile never ends. */
const reconcileHangs = new Set<string>();
let shedding = false;
vi.mock('../../src/core/memory-pressure.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/memory-pressure.js')>()),
  memoryPressureShedding: () => shedding,
}));

interface FakeManager {
  lastEventAt: number; kill: ReturnType<typeof vi.fn>; isAlive: () => Promise<boolean>
  cliState?: 'running' | 'idle' | 'requires_action' | null
  attachedAt?: number
  quietForRespawn?: () => Promise<boolean>
}

/** Host sessions whose host says a turn is open (RemoteSessionManager.quietForRespawn false). */
const hostBusy = new Set<string>()

/** The memory each host's server reported (hosts/host-loads.ts cachedHostLoad). */
const hostMemory = new Map<string, number>();
vi.mock('../../src/core/hosts/host-loads.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/hosts/host-loads.js')>()),
  cachedHostLoad: (host: string) => (hostMemory.has(host) ? { memTotalBytes: hostMemory.get(host)! } : null),
  hostLoads: async () => [],
}));
const managers = new Map<string, FakeManager>();

/** Tasks the monitor reads (id → org role). */
const tasks = new Map<string, { id: string; title: string; phase: string; org_role?: string }>();

vi.mock('../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/task-manager.js')>()),
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasks.get(id)).filter(Boolean),
  getTask: async (id: string) => { const t = tasks.get(id); if (!t) throw new Error('no task'); return t; },
}));

vi.mock('../../src/utils/process.js', () => ({
  isProcessAlive: () => false,
  isProcessAliveAsync: async () => false,
}));

vi.mock('../../src/utils/session-liveness.js', () => ({
  isSessionProcessAlive: async (s: { claudeSessionId: string }) => !dead.has(s.claudeSessionId),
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
  getConfig: async () => ({ session: { idle_timeout_minutes: 60, ...sessionConfig } }),
  updateConfig: async () => undefined,
  seedConfigDefaults: async () => undefined,
}));

vi.mock('../../src/core/session-snapshot-gate.js', () => ({
  getSnapshotStatusMode: () => 'off',
}));

vi.mock('../../src/core/phase.js', () => ({
  applySessionPhase: vi.fn(async () => undefined),
  standingRoutineWaits: async () => false,
  TERMINAL_PHASES: new Set(['COMPLETE', 'CANCELLED']),
}));

vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    isTeamActive: (sid: string) => exemptions.teamActive.has(sid),
    isCronArmed: (sid: string) => exemptions.cronArmed.has(sid),
    // A probe of a host that answers nothing: it times out (WALNUT_HEALTH_PROBE_TIMEOUT_MS).
    isBackgroundWorkActive: (sid: string) => (bgHangs.has(sid) ? new Promise<boolean>(() => {}) : exemptions.backgroundActive.has(sid)),
    hasWorkOutlivingTurn: (sid: string) => exemptions.outlivingWork.has(sid),
    outlivingWorkOf: (sid: string) => (exemptions.outlivingWork.has(sid) ? ['background'] : []),
    hasPendingPermission: (sid: string) => exemptions.pendingPermission.has(sid),
    isInTurn: (sid: string) => exemptions.inTurn.has(sid),
    getSessionTimestamps: () => undefined,
    markExpectedTeardown: vi.fn(),
    // A host that answers nothing: the reconcile of these sessions never ends.
    reconcilePendingBackgroundTasks: (sid: string) => (reconcileHangs.has(sid) ? new Promise<void>(() => {}) : Promise.resolve()),
    findSessionByClaudeId: () => undefined,
  },
}));

import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { SessionHealthMonitor, OUTLIVING_WORK_IDLE_TIMEOUT_MS } from '../../src/core/session-health-monitor.js';
import { _resetUserAwayForTest, noteSeen } from '../../src/core/org/user-away.js';
import { log } from '../../src/logging/index.js';
import { WALNUT_HOME } from '../../src/constants.js';

const MIN = 60_000;
const DEAD_PID = 999999999;
const HELD = 'health monitor: idle exit held';
let seeded: string[] = [];
let info: ReturnType<typeof vi.spyOn>;

async function seed(sid: string, quietMs: number, opts: { chatInputAgoMs?: number; cliState?: FakeManager['cliState'] } = {}): Promise<FakeManager> {
  const mgr: FakeManager = { lastEventAt: Date.now() - quietMs, kill: vi.fn(), isAlive: async () => true, cliState: opts.cliState ?? 'idle' };
  managers.set(sid, mgr);
  seeded.push(sid);
  const taskId = `task-${sid}`;
  tasks.set(taskId, { id: taskId, title: sid, phase: 'IN_PROGRESS' });
  await createSessionRecord(sid, taskId, 'proj', undefined, { pid: DEAD_PID });
  await updateSessionRecord(sid, {
    process_status: 'idle',
    last_status_change: new Date(Date.now() - quietMs).toISOString(),
    ...(opts.chatInputAgoMs != null ? { chatInputAt: new Date(Date.now() - opts.chatInputAgoMs).toISOString() } : {}),
  });
  return mgr;
}

const stopped = (m: FakeManager) => m.kill.mock.calls.length > 0;
/** The held rows written for `sid`, their fields. */
const rows = (sid: string) => info.mock.calls
  .filter((c) => c[0] === HELD && (c[1] as { sessionId?: string })?.sessionId === sid)
  .map((c) => c[1] as Record<string, unknown>);

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  managers.clear();
  tasks.clear();
  for (const s of Object.values(exemptions)) s.clear();
  reconcileHangs.clear();
  bgHangs.clear();
  dead.clear();
  hostMemory.clear();
  hostBusy.clear();
  // The Mac's own setting: a 15-minute idle exit under a 60-minute plain timeout.
  sessionConfig = { local_idle_exit_minutes: 15, local_live_limit: 0 };
  shedding = false;
  seeded = [];
  _resetUserAwayForTest();
  info = vi.spyOn(log.session, 'info');
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const sid of seeded) {
    try { await updateSessionRecord(sid, { archived: true, process_status: 'error', pid: undefined }); } catch { /* torn down */ }
  }
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('a session past its idle exit is kept with one row saying why', () => {
  it('outliving work: one row per quiet episode, with its sources; again for a new episode or a new reason', async () => {
    const mgr = await seed('held-outliving', 20 * MIN);
    exemptions.outlivingWork.add('held-outliving');
    const monitor = new SessionHealthMonitor();

    await monitor.check();
    await monitor.check();
    await monitor.check();

    expect(stopped(mgr)).toBe(false);
    expect(rows('held-outliving')).toHaveLength(1);
    expect(rows('held-outliving')[0]).toMatchObject({
      reason: 'outliving-work', sources: ['background'], idleMinutes: 20, thresholdMinutes: 15, timeoutMinutes: OUTLIVING_WORK_IDLE_TIMEOUT_MS / MIN,
      taskId: 'task-held-outliving',
    });

    // It spoke and went quiet again: a new episode, a new row once its quiet reaches the exit.
    mgr.lastEventAt = Date.now() - 16 * MIN;
    await monitor.check();
    await monitor.check();
    expect(rows('held-outliving').map((r) => r.idleMinutes)).toEqual([20, 16]);

    // The same episode, kept by another rule now: one more row.
    exemptions.outlivingWork.delete('held-outliving');
    exemptions.cronArmed.add('held-outliving');
    await monitor.check();
    await monitor.check();
    expect(rows('held-outliving').map((r) => r.reason)).toEqual(['outliving-work', 'outliving-work', 'cron']);
  });

  it('the user is here: one row naming what made him here', async () => {
    const mgr = await seed('held-user', 20 * MIN, { chatInputAgoMs: 5 * MIN });
    const monitor = new SessionHealthMonitor();

    await monitor.check();
    await monitor.check();

    expect(stopped(mgr)).toBe(false);
    expect(rows('held-user')).toHaveLength(1);
    expect(rows('held-user')[0]).toMatchObject({ reason: 'user-here', here: ['typed'], idleMinutes: 20, thresholdMinutes: 15, timeoutMinutes: 60 });

    // What makes him here changed (his phone's heartbeat now too): the same reason, no new row.
    noteSeen('session:held-user', Date.now());
    await monitor.check();
    expect(rows('held-user')).toHaveLength(1);
  });

  it('before its exit there is no row, and a session stopped at its exit writes none', async () => {
    const young = await seed('held-young', 10 * MIN);
    exemptions.outlivingWork.add('held-young');
    const due = await seed('held-due', 16 * MIN);

    await new SessionHealthMonitor().check();

    expect(stopped(due)).toBe(true);
    expect(stopped(young)).toBe(false);
    expect(rows('held-young')).toEqual([]);
    expect(rows('held-due')).toEqual([]);
  });

  it('checks that keep it whatever its timeout say so too: team, permission, a turn still running', async () => {
    await seed('held-team', 20 * MIN);
    exemptions.teamActive.add('held-team');
    await seed('held-permission', 20 * MIN);
    exemptions.pendingPermission.add('held-permission');
    await seed('held-turn', 20 * MIN, { cliState: 'running' });

    await new SessionHealthMonitor().check();

    expect(rows('held-team').map((r) => r.reason)).toEqual(['team-active']);
    expect(rows('held-permission').map((r) => r.reason)).toEqual(['permission']);
    expect(rows('held-turn').map((r) => r.reason)).toEqual(['turn-running']);
  });

  it('a background probe that flips between busy and no answer writes one row for the episode', async () => {
    vi.stubEnv('WALNUT_HEALTH_PROBE_TIMEOUT_MS', '50');
    try {
      const mgr = await seed('held-flapping', 16 * MIN);
      const monitor = new SessionHealthMonitor();
      for (const hangs of [false, true, false, true]) {
        exemptions.backgroundActive.clear();
        bgHangs.clear();
        if (hangs) bgHangs.add('held-flapping');
        else exemptions.backgroundActive.add('held-flapping');
        await monitor.check();
      }
      expect(stopped(mgr)).toBe(false);
      expect(rows('held-flapping').map((r) => r.reason)).toEqual(['background-active']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('after a restart (nothing heard yet), a team-active session is timed from its attach', async () => {
    const mgr = await seed('held-team-restart', 20 * MIN);
    mgr.lastEventAt = 0;
    mgr.attachedAt = Date.now() - 20 * MIN;
    exemptions.teamActive.add('held-team-restart');

    await new SessionHealthMonitor().check();

    expect(rows('held-team-restart')).toHaveLength(1);
    expect(rows('held-team-restart')[0]).toMatchObject({ reason: 'team-active', idleMinutes: 20, thresholdMinutes: 15 });
  });
});

describe('a session whose process is gone is held by nothing', () => {
  // 2026-12-13 on production: a session stopped at 17:03Z read "held: not-alive" at 17:18Z, as if a
  // rule kept it. Its process was gone: a held row there is a wrong answer.
  it('writes no held row for a dead process past its exit', async () => {
    const mgr = await seed('held-dead', 20 * MIN);
    mgr.isAlive = async () => false;
    dead.add('held-dead');
    const monitor = new SessionHealthMonitor();

    await monitor.check();
    await monitor.check();

    expect(rows('held-dead')).toEqual([]);
  });
});
