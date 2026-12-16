/**
 * The idle reap reads a cron arm only while its job can still fire, and never reaps a live loop
 * because a restart lost the arm (session-health-monitor.ts checkIdleTimeout, the runner's
 * ClaudeCodeSession cron arm, daemon-fold.ts CRON_JOB_LIFETIME_MS).
 *
 * 2026-12-13/14 on production: a local session whose last CronCreate was 3.5 months old was held past
 * its 15-minute idle exit with reason 'cron' for hours (the arm never expired), and after every server
 * restart it was stopped 2 to 3 minutes in, because the restarted server held no arm until a daemon
 * push carried one, and a push comes only when something changed. A session with a really live loop
 * created hours before a restart would lose it the same way.
 *
 * Real runner sessions (ClaudeCodeSession fed stream lines) behind the monitor's runner seam, and a
 * real snapshot pull ('pull-30s') through a stand-in daemon connection. Same seams as
 * session-health-monitor-idle-held.test.ts.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-health-cron-expiry'));

/** The runner sessions the monitor's runner answers for, by sid. */
const live = vi.hoisted(() => new Map<string, import('../../src/providers/claude-code-session.js').ClaudeCodeSession>());
/** What the stand-in daemon answers a snapshot pull with, by sid; none: the daemon is not reachable yet. */
const daemonSnapshots = vi.hoisted(() => new Map<string, unknown>());
/** Every snapshot pull the stand-in daemon took, in order, with the tick the test was on. */
const pulls = vi.hoisted(() => ({ tick: 0, log: [] as Array<{ sid: string; tick: number }> }));

vi.mock('../../src/core/memory-pressure.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/memory-pressure.js')>()),
  memoryPressureShedding: () => false,
}));

interface FakeManager {
  lastEventAt: number; kill: ReturnType<typeof vi.fn>; isAlive: () => Promise<boolean>
  cliState?: 'running' | 'idle' | 'requires_action' | null
  attachedAt?: number
}
const managers = new Map<string, FakeManager>();
const tasks = new Map<string, { id: string; title: string; phase: string }>();

vi.mock('../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/task-manager.js')>()),
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasks.get(id)).filter(Boolean),
  getTask: async (id: string) => { const t = tasks.get(id); if (!t) throw new Error('no task'); return t; },
}));
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => false, isProcessAliveAsync: async () => false }));
vi.mock('../../src/utils/session-liveness.js', () => ({
  isSessionProcessAlive: async () => true,
  isLocalJsonlFresh: () => 'unknown' as const,
}));
vi.mock('../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  probeDaemonSession: async () => null,
  // The local daemon's pooled connection, once it answers: getState gives its snapshot.
  getPooledSnapshotConnection: () => (daemonSnapshots.size === 0 ? null : {
    hasCapability: () => true,
    send: async (_cmd: string, args: { sid: string }) => {
      pulls.log.push({ sid: args.sid, tick: pulls.tick });
      return daemonSnapshots.has(args.sid)
        ? { ok: true, exists: true, alive: true, state: 'running', snapshot: daemonSnapshots.get(args.sid) }
        : { ok: false };
    },
  }),
}));
vi.mock('../../src/providers/session-manager.js', () => ({
  getRegisteredSessionManager: (sid: string) => managers.get(sid) ?? null,
}));
/** The Mac's own setting by default: a 15-minute idle exit under a 60-minute plain timeout, no live limit. */
let sessionConfig: Record<string, unknown> = {};
vi.mock('../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ session: { idle_timeout_minutes: 60, local_idle_exit_minutes: 15, local_live_limit: 0, ...sessionConfig } }),
  updateConfig: async () => undefined,
  seedConfigDefaults: async () => undefined,
}));
vi.mock('../../src/core/phase.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/phase.js')>()),
  applySessionPhase: vi.fn(async () => undefined),
  standingRoutineWaits: async () => false,
}));

// The real runner class; only the registry the monitor asks is a stand-in over `live`.
vi.mock('../../src/providers/claude-code-session.js', async (orig) => {
  const actual = await orig<typeof import('../../src/providers/claude-code-session.js')>();
  return {
    ...actual,
    sessionRunner: {
      isTeamActive: () => false,
      isCronArmed: (sid: string) => live.get(sid)?.cronArmed ?? false,
      isCronUnknown: (sid: string) => live.get(sid)?.cronUnknown ?? false,
      isBackgroundWorkActive: () => false,
      hasWorkOutlivingTurn: () => false,
      outlivingWorkOf: () => [],
      hasPendingPermission: () => false,
      isInTurn: () => false,
      getSessionTimestamps: () => undefined,
      markExpectedTeardown: vi.fn(),
      reconcilePendingBackgroundTasks: () => Promise.resolve(),
      findSessionByClaudeId: (sid: string) => live.get(sid),
      applySnapshotCron: (sid: string, snap: Parameters<import('../../src/providers/claude-code-session.js').ClaudeCodeSession['setCronArmedFromSnapshot']>[0]) =>
        live.get(sid)?.setCronArmedFromSnapshot(snap),
    },
  };
});

import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js';
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js';
import { ClaudeCodeSession } from '../../src/providers/claude-code-session.js';
import { assembleSnapshot, foldLines } from '../../src/providers/daemon-fold.js';
import { _resetUserAwayForTest } from '../../src/core/org/user-away.js';
import { log } from '../../src/logging/index.js';
import { WALNUT_HOME } from '../../src/constants.js';
import { endKeptWork } from '../helpers/end-kept-work.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const HELD = 'health monitor: idle exit held';
const DEAD_PID = 999999999;
let seeded: string[] = [];
let info: ReturnType<typeof vi.spyOn>;

const iso = (ms: number) => new Date(ms).toISOString();
/** The stream lines of a turn that created a recurring /loop `ago` ms back and ended. */
function loopTurn(sid: string, ago: number): string[] {
  const at = Date.now() - ago;
  return [
    JSON.stringify({ type: 'user', session_id: sid, timestamp: iso(at), message: { role: 'user', content: [{ type: 'text', text: 'watch the build' }] } }),
    JSON.stringify({ type: 'assistant', session_id: sid, timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-cron', name: 'CronCreate', input: { cron: '*/10 * * * *', prompt: 'check the build', recurring: true } }] } }),
    JSON.stringify({ type: 'user', session_id: sid, timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-cron', content: 'Scheduled recurring job job-1' }] }, tool_use_result: { id: 'job-1', recurring: true, durable: false } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'armed', session_id: sid }),
    JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sid }),
  ];
}
/** What the daemon's full fold says of those lines now. */
const daemonSnapshotOf = (lines: string[]) =>
  assembleSnapshot({ foldState: foldLines(lines.join('\n') + '\n'), pendingCtrl: null, dead: false, pid: 4242, exitCode: null, nowMs: Date.now() });

/** A runner session that saw the create and its confirmation live (the turn's end is left out: this
 *  runner has no process, and its turn end would clear the record's pid). */
function runnerSession(sid: string, lines: string[]): ClaudeCodeSession {
  const s = new ClaudeCodeSession(`task-${sid}`, 'proj', 'true');
  (s as unknown as { claudeSessionId: string }).claudeSessionId = sid;
  for (const line of lines.filter((l) => l.includes('CronCreate') || l.includes('tool_use_result'))) {
    (s as unknown as { handleStreamLine(l: string): void }).handleStreamLine(line);
  }
  live.set(sid, s);
  return s;
}

/** The runner session a restarted server attaches: nothing seen live, the attach's cron window open. */
function attachedAfterRestart(sid: string): ClaudeCodeSession {
  const s = new ClaudeCodeSession(`task-${sid}`, 'proj', 'true');
  (s as unknown as { claudeSessionId: string }).claudeSessionId = sid;
  // What attachToExisting sets for every attach (its tail fold here saw no create: it is hours back).
  (s as unknown as { _cronUnknownUntil: number })._cronUnknownUntil = Date.now() + ClaudeCodeSession.CRON_UNKNOWN_AFTER_ATTACH_MS;
  live.set(sid, s);
  return s;
}

async function seed(sid: string, quietMs: number): Promise<FakeManager> {
  const mgr: FakeManager = { lastEventAt: Date.now() - quietMs, kill: vi.fn(), isAlive: async () => true, cliState: 'idle' };
  managers.set(sid, mgr);
  seeded.push(sid);
  tasks.set(`task-${sid}`, { id: `task-${sid}`, title: sid, phase: 'IN_PROGRESS' });
  await createSessionRecord(sid, `task-${sid}`, 'proj', undefined, { pid: DEAD_PID });
  await updateSessionRecord(sid, { process_status: 'idle', last_status_change: new Date(Date.now() - quietMs).toISOString() });
  return mgr;
}

const stopped = (m: FakeManager) => m.kill.mock.calls.length > 0;

/** A clock the test moves: Date.now() is the real time plus this offset. */
const realNow = Date.now.bind(Date);
let offset = 0;
const reasons = (sid: string) => info.mock.calls
  .filter((c) => c[0] === HELD && (c[1] as { sessionId?: string })?.sessionId === sid)
  .map((c) => (c[1] as { reason: string }).reason);

beforeEach(async () => {
  await endKeptWork();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  managers.clear();
  tasks.clear();
  live.clear();
  daemonSnapshots.clear();
  pulls.tick = 0;
  pulls.log = [];
  seeded = [];
  sessionConfig = {};
  offset = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
  _resetUserAwayForTest();
  info = vi.spyOn(log.session, 'info');
});

afterEach(async () => {
  await endKeptWork();
  vi.restoreAllMocks();
  for (const sid of seeded) {
    try { await updateSessionRecord(sid, { archived: true, process_status: 'error', pid: undefined }); } catch { /* torn down */ }
  }
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('a cron arm counts only while its job can still fire', () => {
  it('a session whose only cron was created 9 days ago is stopped at its 15-minute exit', async () => {
    const sid = 'cron-stale';
    const lines = loopTurn(sid, 9 * DAY);
    runnerSession(sid, lines);
    daemonSnapshots.set(sid, daemonSnapshotOf(lines));
    const mgr = await seed(sid, 16 * MIN);

    await new SessionHealthMonitor().check();

    expect(live.get(sid)!.cronArmed).toBe(false);
    expect(stopped(mgr)).toBe(true);
    expect(reasons(sid)).toEqual([]);
  });

  it('a session whose cron was created an hour ago is held as a /loop', async () => {
    const sid = 'cron-fresh';
    const lines = loopTurn(sid, HOUR);
    runnerSession(sid, lines);
    daemonSnapshots.set(sid, daemonSnapshotOf(lines));
    const mgr = await seed(sid, 16 * MIN);

    await new SessionHealthMonitor().check();

    expect(stopped(mgr)).toBe(false);
    expect(reasons(sid)).toEqual(['cron']);
  });
});

describe('a restart never reaps a live loop the attach did not see', () => {
  it('held as cron-unknown before the first snapshot, then held as cron once the pulled snapshot arms it', async () => {
    const sid = 'cron-restart';
    // Before the restart: the runner saw the create live and held it.
    const lines = loopTurn(sid, HOUR);
    runnerSession(sid, lines);
    const before = await seed(sid, 20 * MIN);
    await new SessionHealthMonitor().check();
    expect(stopped(before)).toBe(false);
    expect(reasons(sid)).toEqual(['cron']);

    // The restart: a new server, a new runner session, and the daemon not pulled yet.
    info.mockClear();
    attachedAfterRestart(sid);
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    expect(stopped(before)).toBe(false);
    expect(reasons(sid)).toEqual(['cron-unknown']);

    // The daemon answers the 30 s pull with its full fold: the loop is armed, and stays held.
    daemonSnapshots.set(sid, daemonSnapshotOf(lines));
    await monitor.check();
    expect(live.get(sid)!.cronArmed).toBe(true);
    expect(live.get(sid)!.cronUnknown).toBe(false);
    expect(stopped(before)).toBe(false);
    expect(reasons(sid)).toEqual(['cron-unknown', 'cron']);
  });

  it('the unknown window is bounded: with no snapshot at all, the short exit comes back after it', async () => {
    const sid = 'cron-restart-silent';
    const s = attachedAfterRestart(sid);
    (s as unknown as { _cronUnknownUntil: number })._cronUnknownUntil = Date.now() - 1;
    const mgr = await seed(sid, 20 * MIN);

    await new SessionHealthMonitor().check();

    expect(stopped(mgr)).toBe(true);
  });

  it('a pulled snapshot that clears the session of a cron ends the window at once', async () => {
    const sid = 'cron-restart-none';
    attachedAfterRestart(sid);
    daemonSnapshots.set(sid, daemonSnapshotOf(loopTurn(sid, 9 * DAY)));
    const mgr = await seed(sid, 20 * MIN);

    await new SessionHealthMonitor().check();

    expect(live.get(sid)!.cronUnknown).toBe(false);
    expect(stopped(mgr)).toBe(true);
  });
});

describe('the live limit keeps a session whose cron is not known yet', () => {
  it('right after an attach, the live limit stops the other session, not the one whose cron is unknown', async () => {
    // One live session allowed, idle exit off: the quietest is stopped first, which is the attached one.
    sessionConfig = { local_idle_exit_minutes: 0, local_live_limit: 1 };
    attachedAfterRestart('limit-unknown');
    const unknown = await seed('limit-unknown', 40 * MIN);
    runnerSession('limit-plain', []);
    const plain = await seed('limit-plain', 20 * MIN);

    // The limit announces its stop on one tick and makes it on the next, 25 s on.
    const monitor = new SessionHealthMonitor();
    await monitor.check();
    offset += 26_000;
    await monitor.check();

    expect(live.get('limit-unknown')!.cronUnknown).toBe(true);
    expect(stopped(unknown)).toBe(false);
    expect(stopped(plain)).toBe(true);
  });
});

describe('the pulls after a restart reach a live loop before its unknown window ends', () => {
  it('45 idle sessions: the one with a live loop, pulled last (10 a tick), is never reaped', async () => {
    const cronSid = 'many-cron';
    const others = Array.from({ length: 44 }, (_, i) => `many-${String(i).padStart(2, '0')}`);
    const otherManagers: FakeManager[] = [];
    for (const sid of others) {
      attachedAfterRestart(sid);
      daemonSnapshots.set(sid, daemonSnapshotOf([]));
      otherManagers.push(await seed(sid, 20 * MIN));
    }
    // Its loop was created hours before the restart, outside what the attach's tail fold reads.
    attachedAfterRestart(cronSid);
    daemonSnapshots.set(cronSid, daemonSnapshotOf(loopTurn(cronSid, 3 * HOUR)));
    const cronManager = await seed(cronSid, 20 * MIN);

    // The monitor's first tick comes one interval after the attach, then one every 30 s.
    const monitor = new SessionHealthMonitor();
    for (let tick = 1; tick <= 5; tick++) {
      offset += 30_000;
      pulls.tick = tick;
      await monitor.check();
      expect(stopped(cronManager), `tick ${tick}`).toBe(false);
    }
    // It really was the last one pulled: its first pull came on the 5th tick, 2.5 minutes in.
    expect(pulls.log.find((p) => p.sid === cronSid)?.tick).toBe(5);
    expect(live.get(cronSid)!.cronArmed).toBe(true);
    // Held as unknown until then, as a /loop since.
    expect(new Set(reasons(cronSid))).toEqual(new Set(['cron-unknown', 'cron']));
    expect(reasons(cronSid).at(-1)).toBe('cron');
    // The idle exit itself was live: the sessions the daemon cleared of a cron were stopped.
    expect(otherManagers.some(stopped)).toBe(true);
  });

  it('a session whose cron is unknown is pulled ahead of sessions already answered, within the same cap', async () => {
    const monitor = new SessionHealthMonitor();
    const pulledAt = (monitor as unknown as { snapshotPullAt: Map<string, number> }).snapshotPullAt;
    // Twelve sessions answered a minute ago: more than one tick's 10 pulls, and older than the next.
    for (let i = 0; i < 12; i++) {
      const sid = `answered-${String(i).padStart(2, '0')}`;
      runnerSession(sid, []);
      daemonSnapshots.set(sid, daemonSnapshotOf([]));
      await seed(sid, 5 * MIN);
      pulledAt.set(sid, Date.now() - 60_000);
    }
    // Attached since; its first pull 26 s ago got no answer.
    attachedAfterRestart('late-unknown');
    daemonSnapshots.set('late-unknown', daemonSnapshotOf(loopTurn('late-unknown', HOUR)));
    await seed('late-unknown', 5 * MIN);
    pulledAt.set('late-unknown', Date.now() - 26_000);

    await monitor.check();

    expect(pulls.log.length).toBe(10);
    expect(pulls.log[0]?.sid).toBe('late-unknown');
    expect(live.get('late-unknown')!.cronUnknown).toBe(false);
    expect(live.get('late-unknown')!.cronArmed).toBe(true);
  });
});

