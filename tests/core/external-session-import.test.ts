/**
 * External-session importer tests — the server half: daemon scan results in,
 * per-host project + one task per session out.
 *
 * The daemon RPC is the only mock (there is no real daemon in a unit run);
 * task store and session DB are the real ones, so the 1-session-per-task slot
 * rule, project registry, and duplicate protection are genuinely exercised.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => true }));

// Daemon layer: one fake connection per host, capability-gated like the real one.
interface FakeHost {
  capabilities: string[];
  candidates: unknown[];
  /** Answer to sessions.describeExternal (by-id re-read), keyed by session id. */
  described?: Record<string, unknown>;
  /** Answer to an activityOnly describe: session id → transcript mtime (ISO).
   *  An id absent here is "no transcript on this host". */
  activity?: Record<string, string>;
  activityCalls: string[][];
  truncated?: boolean;
  /** Set to make the RPC reject, exercising the per-host failure path. */
  fail?: boolean;
  calls: Array<Record<string, unknown>>;
  describeCalls: string[][];
  /** Runs inside the scan RPC before it answers (a slow host, a stop mid-scan). */
  duringScan?: () => Promise<void> | void;
}
const hosts = new Map<string, FakeHost>();

vi.mock('../../src/providers/daemon-connection.js', () => ({
  getConnectedDaemonConnection: (hostKey: string) => {
    const entry = hosts.get(hostKey);
    if (!entry) return null;
    return {
      hasCapability: (cap: string) => entry.capabilities.includes(cap),
      send: async (cmd: string, params: Record<string, unknown>) => {
        if (entry.fail) throw new Error('ssh exploded');
        if (cmd === 'sessions.describeExternal') {
          const ids = params.sessionIds as string[];
          if (params.activityOnly === true) {
            entry.activityCalls.push(ids);
            return {
              ok: true, candidates: [],
              activity: ids.filter((id) => entry.activity?.[id]).map((id) => ({ sessionId: id, lastActiveAt: entry.activity![id] })),
            };
          }
          entry.describeCalls.push(ids);
          return { ok: true, candidates: ids.map((id) => entry.described?.[id]).filter(Boolean), activity: [] };
        }
        entry.calls.push(params);
        await entry.duringScan?.();
        return { ok: true, candidates: entry.candidates, truncated: entry.truncated === true };
      },
    };
  },
}));

let configHosts: Record<string, { hostname: string; enabled?: boolean }> = {};
let excludedCwds: Record<string, string[]> = {};
/** Idle window in days; undefined = the production default (7). The import-shape
 *  tests seed sessions last active on 2026-08-10 and run on the real clock, so
 *  they switch the sweep off (0) to keep the two behaviours separately pinned. */
let autoCompleteDays: number | undefined = 0;
vi.mock('../../src/core/config-manager.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getConfig: async () => ({
      hosts: configHosts, defaults: {},
      external_session_import: { excluded_cwds: excludedCwds, auto_complete_after_days: autoCompleteDays },
    }),
  };
});

import {
  importExternalSessions,
  externalImportProject,
  adoptImportedTask,
  importFolderLabel,
  isStaleImportTitle,
  _resetImportAuditForTesting,
  _resetImportClaimsForTesting,
  claimSessionImports,
  releaseSessionImportClaims,
  importSessionsById,
  extendImportLifecycle,
  importAutoCompleteAfterDays,
  startExternalSessionImporter,
  IMPORTED_PHASE,
} from '../../src/core/sessions/external-session-import.js';
import { deriveUserStatus } from '../../src/core/user-status.js';
import { statusInputOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import { describeExternalSessions } from '../../src/providers/external-session-scan-core.js';
import { EXTERNAL_SESSION_IMPORT_TAG } from '../../src/core/types.js';
import {
  getSessionByClaudeId,
  importSessionRecord,
  _resetSessionTrackerForTesting,
} from '../../src/core/session-tracker.js';
import {
  getTask,
  queryTasks,
  addTask,
  updateTask,
  updateTaskRaw,
  linkSession,
  getStoreProjects,
  listGroups,
  _resetForTesting as _resetTaskManager,
} from '../../src/core/task-manager.js';
import { closeDb as closeSessionDb, getDb as getSessionDb } from '../../src/core/session-db.js';
import { closeDb as closeTaskDb } from '../../src/core/task-db.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { log } from '../../src/logging/index.js';
import { WALNUT_HOME } from '../../src/constants.js';

/** rm with retries — WAL checkpoint files can reappear mid-delete (ENOTEMPTY). */
async function rmWalnutHome(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    try { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); return; }
    catch { await new Promise((r) => setTimeout(r, 50)); }
  }
}

function candidate(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sessionId: 'ext-1',
    engine: 'claude',
    cwd: '/Users/dev/proj',
    title: 'Fix the login bug',
    origin: 'cli',
    startedAt: '2026-08-10T10:00:00.000Z',
    lastActiveAt: '2026-08-10T12:00:00.000Z',
    messageCount: 12,
    transcriptPath: '/Users/dev/.claude/projects/x/ext-1.jsonl',
    ...over,
  };
}

function setHost(host: string, over: Partial<FakeHost> = {}): FakeHost {
  const entry: FakeHost = {
    capabilities: ['external-scan-v1', 'external-scan-filter-v1', 'external-describe-v1'],
    candidates: [], calls: [], describeCalls: [], activityCalls: [], ...over,
  };
  hosts.set(host, entry);
  return entry;
}

/** The imported task for a session id (session slot → task). */
async function taskForSession(sessionId: string) {
  const record = await getSessionByClaudeId(sessionId);
  expect(record?.taskId).toBeTruthy();
  return getTask(record!.taskId);
}

/** `before` with `patch` applied: the write also stamps each changed field's time (`field_at`). */
function changedTask<T extends { field_at?: Record<string, string> }>(before: T, patch: Record<string, unknown>): Record<string, unknown> {
  const stamped = Object.fromEntries(Object.keys(patch).map((f) => [f, expect.any(String)]));
  return { ...before, ...patch, field_at: { ...before.field_at, ...stamped } };
}

// BOTH dbs must close before the rm: each is a module-level singleton, and
// deleting the file under a live handle leaves it on an unlinked inode — the
// next test then reads the PREVIOUS test's tasks.
async function resetAll(): Promise<void> {
  closeSessionDb();
  closeTaskDb();
  _resetSessionTrackerForTesting();
  _resetTaskManager();
  _resetImportAuditForTesting();
  _resetImportClaimsForTesting();
  await rmWalnutHome();
}

beforeEach(async () => {
  await resetAll();
  hosts.clear();
  configHosts = {};
  excludedCwds = {};
  autoCompleteDays = 0;
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
});

afterEach(async () => {
  vi.restoreAllMocks();
  bus.clear();
  await resetAll();
});

describe('importExternalSessions — one task per session', () => {
  it('creates a task per session, titled with the session name, in the per-host project', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'a-1', title: 'Fix the login bug' }),
        candidate({ sessionId: 'a-2', title: '排查 Bedrock proxy 502 错误' }),
      ],
    });

    const result = await importExternalSessions();
    expect(result.imported).toBe(2);
    expect(result.projectByHost['__local__']).toBe(externalImportProject('__local__'));

    const t1 = await taskForSession('a-1');
    const t2 = await taskForSession('a-2');
    expect(t1.id).not.toBe(t2.id);
    // Task title IS the session's auto-generated name.
    expect(t1.title).toBe('Fix the login bug');
    expect(t2.title).toBe('排查 Bedrock proxy 502 错误');
    // Both grouped under the host's project.
    expect(t1.project).toBe(externalImportProject('__local__'));
    expect(t2.project).toBe(t1.project);
    // Normal 1-session-per-task shape: session sits in the SLOT.
    expect(t1.session_id).toBe('a-1');
    expect(t2.session_id).toBe('a-2');
    expect(t1.pinned).not.toBe(true);
    expect(t2.pinned).not.toBe(true);
  });

  it('imports the session record with real metadata and timestamps', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'meta-1', engine: 'codex', origin: 'codex-tui' })] });
    await importExternalSessions();
    const record = await getSessionByClaudeId('meta-1');
    expect(record).toMatchObject({
      title: 'Fix the login bug',
      cwd: '/Users/dev/proj',
      process_status: 'stopped',
      provider: 'cli',
      engine: 'codex',
      messageCount: 12,
      startedAt: '2026-08-10T10:00:00.000Z',
      lastActiveAt: '2026-08-10T12:00:00.000Z',
      project: externalImportProject('__local__'),
    });
    expect(record?.host).toBeUndefined(); // local stores no host sentinel
    expect(record?.human_note).toContain('outside Walnut');
    // A terminal session the user ran themselves wakes up ASKING. Bypass is now
    // an option on importSessionRecord (an adopted ✦ search already ran
    // unattended, so continuing it must not prompt) — this pins that the option
    // stays opt-in: resuming someone's own session must not silently hand it
    // more than it had at their prompt.
    expect(record?.mode).toBe('default');
  });

  it('groups each host under its own project and persists the remote host', async () => {
    configHosts = { buildbox: { hostname: 'cloud.example' } };
    setHost('__local__', { candidates: [candidate({ sessionId: 'local-1' })] });
    setHost('buildbox', { candidates: [candidate({ sessionId: 'remote-1' })] });

    const result = await importExternalSessions();
    expect(result.imported).toBe(2);
    expect((await taskForSession('local-1')).project).toBe('Imported from this Mac');
    expect((await taskForSession('remote-1')).project).toBe('Imported from buildbox');
    expect((await getSessionByClaudeId('remote-1'))?.host).toBe('buildbox');
  });

  it('creates the project registry row as local so no sync provider can claim it', async () => {
    setHost('__local__', { candidates: [candidate()] });
    await importExternalSessions();
    const projects = await getStoreProjects();
    const key = Object.keys(projects).find(
      (k) => k.toLowerCase() === externalImportProject('__local__').toLowerCase());
    expect(key).toBeTruthy();
    expect(projects[key!].source).toBe('local');
  });

  it('never re-imports a session that already has its task', async () => {
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'dup' })] });
    await importExternalSessions();
    const second = await importExternalSessions();
    expect(second.imported).toBe(0);
    expect(second.skipped).toBe(1);
    // The now-known id is passed down so the daemon never parses it again.
    expect(host.calls[1].knownSessionIds).toContain('dup');
    // Still exactly one task for it.
    expect((await queryTasks({ tagsAll: ['walnut:external-sessions'] }))).toHaveLength(1);
  });

  it('untitled sessions fall back to an engine-labeled name', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'nt-claude', title: undefined }),
        candidate({ sessionId: 'nt-codex', title: undefined, engine: 'codex' }),
      ],
    });
    await importExternalSessions();
    expect((await taskForSession('nt-claude')).title).toContain('Claude session');
    expect((await taskForSession('nt-codex')).title).toContain('Codex session');
  });

  it('skips hosts whose daemon lacks the capability', async () => {
    setHost('__local__', { capabilities: ['changes-v1'], candidates: [candidate()] });
    const result = await importExternalSessions();
    expect(result.imported).toBe(0);
    expect(result.hostsScanned).toEqual([]);
    expect(result.hostsSkipped).toContain('__local__');
  });

  it('skips a disabled config host', async () => {
    configHosts = { offbox: { hostname: 'off.example', enabled: false } };
    setHost('__local__', { candidates: [] });
    setHost('offbox', { candidates: [candidate({ sessionId: 'nope' })] });
    const result = await importExternalSessions();
    expect(result.hostsScanned).toEqual(['__local__']);
    expect(await getSessionByClaudeId('nope')).toBeNull();
  });

  it('keeps going when one host fails', async () => {
    configHosts = { badbox: { hostname: 'bad.example' } };
    setHost('__local__', { candidates: [candidate({ sessionId: 'good' })] });
    setHost('badbox', { fail: true });
    const result = await importExternalSessions();
    expect(result.imported).toBe(1);
    expect(await getSessionByClaudeId('good')).not.toBeNull();
  });

  it('reports daemon-side truncation rather than hiding it', async () => {
    setHost('__local__', { candidates: [candidate()], truncated: true });
    expect((await importExternalSessions()).truncated).toBe(true);
  });

  it('drops malformed candidates without failing the run', async () => {
    setHost('__local__', {
      candidates: [{ engine: 'claude' }, null, candidate({ sessionId: 'ok' })],
    });
    const result = await importExternalSessions();
    expect(result.imported).toBe(1);
    expect(await getSessionByClaudeId('ok')).not.toBeNull();
  });

  it('does not leave an orphan task when the session id races in mid-import', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'race-1' })] });
    // Pre-claim the session id AFTER the scan would have run: simulate by
    // seeding the record now — importCandidate re-checks and then
    // importSessionRecord throws, and the freshly-minted task must be removed.
    const { task: preTask } = await addTask({
      title: 'pre-existing owner', project: '', source: 'local', _skipPluginOps: true,
    });
    await importSessionRecord({
      claudeSessionId: 'race-1', taskId: preTask.id, project: '',
    });

    const result = await importExternalSessions();
    expect(result.imported).toBe(0);
    // No import-tagged task minted for the raced id.
    expect(await queryTasks({ tagsAll: ['walnut:external-sessions'] })).toHaveLength(0);
  });

  it('applies exclusions by host and rechecks daemon candidates before creating tasks', async () => {
    excludedCwds = { __local__: ['/Users/dev/probes'] };
    configHosts = { buildbox: { hostname: 'build.example' } };
    const local = setHost('__local__', { candidates: [
      candidate({ sessionId: 'probe', cwd: '/Users/dev/probes/run' }),
      candidate({ sessionId: 'real', cwd: '/Users/dev/probes-app' }),
    ] });
    setHost('buildbox', { candidates: [candidate({ sessionId: 'remote', cwd: '/Users/dev/probes/run' })] });
    const result = await importExternalSessions();
    expect(result.imported).toBe(2);
    expect(await getSessionByClaudeId('probe')).toBeNull();
    expect(await getSessionByClaudeId('remote')).not.toBeNull();
    expect(local.calls[0].excludedCwds).toEqual(['/Users/dev/probes']);
    excludedCwds = {};
    expect((await importExternalSessions()).imported).toBe(1);
  });

  it('does not scan an old daemon that cannot apply configured exclusions before its limit', async () => {
    excludedCwds = { __local__: ['/Users/dev/probes'] };
    const host = setHost('__local__', { capabilities: ['external-scan-v1'], candidates: [candidate()] });
    const info = vi.spyOn(log.session, 'info');
    const result = await importExternalSessions();
    expect(info).toHaveBeenCalledWith('external session scan requires daemon filter capability', { host: '__local__' });
    expect(result.hostsSkipped).toContain('__local__');
    expect(host.calls).toHaveLength(0);
    expect(result.imported).toBe(0);
  });

  it('serializes concurrent imports and does not duplicate tasks', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'same' })] });
    const results = await Promise.all([importExternalSessions(), importExternalSessions()]);
    expect(results.reduce((n, result) => n + result.imported, 0)).toBe(1);
    expect(await queryTasks({ tagsAll: ['walnut:external-sessions'] })).toHaveLength(1);
  });

  it('forwards the requested window to the daemon', async () => {
    const host = setHost('__local__', { candidates: [] });
    await importExternalSessions({ windowMs: 7 * 24 * 60 * 60 * 1000 });
    expect(host.calls[0].sinceMs).toBe(7 * 24 * 60 * 60 * 1000);
  });
});

describe('importExternalSessions — fallback-name re-title', () => {
  it('retitles in place without losing task identity or session timestamps', async () => {
    // Seed what the buggy scanner produced: fallback-named task, no title.
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: undefined })] });
    await importExternalSessions();
    const before = await taskForSession('deadbeef-1111');
    expect(before.title).toBe('Claude session deadbeef');

    // Fixed scanner now returns the real title for the same session.
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: 'Investigate ticket 12345' })] });
    const result = await importExternalSessions();
    expect(result.imported).toBe(0);
    expect(result.retitled).toBe(1);
    const after = await taskForSession('deadbeef-1111');
    expect(after.title).toBe('Investigate ticket 12345');
    expect(after.id).toBe(before.id);
    expect(after.created_at).toBe(before.created_at);
    expect((await getSessionByClaudeId('deadbeef-1111'))).toMatchObject({
      title: 'Investigate ticket 12345',
      startedAt: '2026-08-10T10:00:00.000Z',
      lastActiveAt: '2026-08-10T12:00:00.000Z',
    });
    // Exactly one task remains for the session.
    expect(await queryTasks({ tagsAll: ['walnut:external-sessions'] })).toHaveLength(1);
  });

  it('preserves filing, completion, notes, pins and historical sessions when a title arrives late', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: undefined })] });
    await importExternalSessions();
    const original = await taskForSession('deadbeef-1111');
    await updateTask(original.id, { project: 'Actual work', phase: 'COMPLETE' }, { source: 'api' });
    await updateTaskRaw(original.id, { note: 'Keep my notes', pinned: true, group_id: 'my-folder' });
    const before = await getTask(original.id);
    const sessionBefore = await getSessionByClaudeId('deadbeef-1111');
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: 'Real work' })] });
    const emit = vi.spyOn(bus, 'emit');
    const info = vi.spyOn(log.session, 'info');
    expect((await importExternalSessions()).retitled).toBe(1);
    expect(emit.mock.calls.some(([event]) => event === EventNames.TASK_COMPLETED)).toBe(false);
    expect(emit).toHaveBeenCalledWith(EventNames.TASK_UPDATED, expect.objectContaining({ task: expect.objectContaining({ id: original.id }) }), ['web-ui'], { source: 'external-session-import' });
    expect(info).toHaveBeenCalledWith('imported external sessions', expect.objectContaining({ imported: 0, retitled: 1 }));
    const after = await getTask(original.id);
    expect(after).toEqual(changedTask(before, { title: 'Real work' }));
    expect(host.calls[0].knownSessionIds).not.toContain('deadbeef-1111');
    expect(await getSessionByClaudeId('deadbeef-1111')).toEqual({ ...sessionBefore, title: 'Real work' });
  });

  it('does not loop on a transcript that truly has no title', async () => {
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'cafebabe-2222', title: undefined })] });
    await importExternalSessions();
    const first = await taskForSession('cafebabe-2222');
    expect(first.title).toBe('Claude session cafebabe');

    // Next tick still yields no title: the task must survive untouched. The id
    // is deliberately left OUT of knownSessionIds so the daemon keeps offering
    // it — the upgrade happens the tick its transcript finally has a title.
    const second = await importExternalSessions();
    expect(second.imported).toBe(0);
    expect((await taskForSession('cafebabe-2222')).id).toBe(first.id);
    expect(host.calls[1].knownSessionIds).not.toContain('cafebabe-2222');
  });

  it('does not overwrite a human title applied before a delayed write acquires the task lock', async () => {
    const { task } = await addTask({ title: 'Claude session deadbeef', source: 'local', _skipPluginOps: true });
    await updateTaskRaw(task.id, { title: 'My chosen title' });
    const result = await updateTaskRaw(task.id, { title: 'Late scanner title' }, {
      shouldUpdate: current => current.title === 'Claude session deadbeef',
    });
    expect(result.changed).toBe(false);
    expect((await getTask(task.id)).title).toBe('My chosen title');
  });

  it.each(['Scanner title', undefined])('uses the human session title and stops rescanning (scanner title: %s)', async (title) => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: undefined })] });
    await importExternalSessions();
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js');
    await updateSessionRecord('deadbeef-1111', { title: 'My session title' });
    const before = await taskForSession('deadbeef-1111');
    const sessionBefore = await getSessionByClaudeId('deadbeef-1111');
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title })] });
    expect((await importExternalSessions()).retitled).toBe(1);
    expect(await taskForSession('deadbeef-1111')).toEqual(changedTask(before, { title: 'My session title' }));
    expect(await getSessionByClaudeId('deadbeef-1111')).toEqual(sessionBefore);
    expect((await importExternalSessions()).retitled).toBe(0);
    expect(host.calls[1].knownSessionIds).toContain('deadbeef-1111');
  });

  it('recovers after the task write fails without rebuilding the session', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: undefined })] });
    await importExternalSessions();
    const before = await taskForSession('deadbeef-1111');
    const trackerBefore = await getSessionByClaudeId('deadbeef-1111');
    const tasks = await import('../../src/core/task-manager.js');
    vi.spyOn(tasks, 'updateTaskRaw').mockRejectedValueOnce(new Error('Injected task write failure'));
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: 'Recovered title' })] });
    expect(await importExternalSessions()).toMatchObject({ imported: 0, retitled: 0, skipped: 1 });
    expect(await taskForSession('deadbeef-1111')).toEqual(before);
    expect(await getSessionByClaudeId('deadbeef-1111')).toEqual({ ...trackerBefore, title: 'Recovered title' });
    expect((await importExternalSessions()).retitled).toBe(1);
    expect(await taskForSession('deadbeef-1111')).toEqual(changedTask(before, { title: 'Recovered title' }));
  });

  it('preserves a task renamed between the session write and the task write', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: undefined })] });
    await importExternalSessions();
    const before = await taskForSession('deadbeef-1111');
    const tracker = await import('../../src/core/session-tracker.js');
    const writeSession = tracker.updateSessionRecordConditionally;
    vi.spyOn(tracker, 'updateSessionRecordConditionally').mockImplementationOnce(async (...args) => {
      const session = await writeSession(...args);
      await updateTaskRaw(before.id, { title: 'Human task title' });
      return session;
    });
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'deadbeef-1111', title: 'Scanner title' })] });
    expect((await importExternalSessions()).retitled).toBe(0);
    expect(await taskForSession('deadbeef-1111')).toEqual(changedTask(before, { title: 'Human task title' }));
    expect((await importExternalSessions()).retitled).toBe(0);
    expect(host.calls[1].knownSessionIds).toContain('deadbeef-1111');
  });

  it('never touches a user-renamed task that merely looks fallback-ish', async () => {
    // A task the user created themselves with a similar name but no import tag.
    await addTask({ title: 'Claude session 12345678', project: '', source: 'local', _skipPluginOps: true });
    setHost('__local__', { candidates: [] });
    await importExternalSessions();
    expect((await queryTasks({}))).toHaveLength(1);
  });
});

describe('importExternalSessions — v1 bucket migration', () => {
  /** Seed a v1-shape bucket: one task holding N sessions in session_ids history. */
  async function seedLegacyBucket(host: string, sessionIds: string[]) {
    const hostTag = `walnut:host:${host}`;
    const { task } = await addTask({
      title: host === '__local__'
        ? 'Sessions opened outside Walnut (this Mac)'
        : `Sessions opened outside Walnut (${host})`,
      project: 'Imported Sessions',
      source: 'local',
      priority: 'none',
      tags: ['walnut:external-sessions', hostTag],
      _skipPluginOps: true,
    });
    // v1 data predates one session per task, which the store now refuses to
    // write: import each row unlinked, then link it the way the old store did.
    for (const sid of sessionIds) {
      await importSessionRecord({
        claudeSessionId: sid, taskId: '', project: 'Imported Sessions',
        title: `old ${sid}`, startedAt: '2026-08-01T00:00:00.000Z',
        lastActiveAt: '2026-08-01T01:00:00.000Z', messageCount: 3,
      });
      getSessionDb()!.prepare('UPDATE sessions SET task_id = ? WHERE claude_session_id = ?').run(task.id, sid);
    }
    _resetSessionTrackerForTesting();
    await updateTaskRaw(task.id, { session_ids: [...sessionIds] }, { source: 'test' });
    return task;
  }

  it('replaces a v1 bucket with per-session tasks via re-import', async () => {
    await seedLegacyBucket('__local__', ['v1-a', 'v1-b']);
    // The daemon scan re-offers those sessions (their transcripts still exist).
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'v1-a', title: 'Real title A' }),
        candidate({ sessionId: 'v1-b', title: 'Real title B' }),
      ],
    });

    const result = await importExternalSessions();
    expect(result.cleanedLegacyBuckets).toBe(1);
    expect(result.imported).toBe(2);

    // The bucket and the v1 project are gone…
    const holders = await queryTasks({ tagsAll: ['walnut:external-sessions'] });
    expect(holders.map((t) => t.title).sort()).toEqual(['Real title A', 'Real title B']);
    const projects = await getStoreProjects();
    expect(Object.keys(projects).find((k) => k === 'Imported Sessions')).toBeUndefined();
    // …and each session now owns a task with the transcript's title.
    expect((await taskForSession('v1-a')).title).toBe('Real title A');
    expect((await taskForSession('v1-b')).project).toBe(externalImportProject('__local__'));
  });

  it('keeps the v1 project alive when the user filed their own tasks in it', async () => {
    await seedLegacyBucket('__local__', ['v1-x']);
    await addTask({
      title: 'my own note', project: 'Imported Sessions', source: 'local', _skipPluginOps: true,
    });
    setHost('__local__', { candidates: [candidate({ sessionId: 'v1-x', title: 'Back' })] });

    await importExternalSessions();
    const projects = await getStoreProjects();
    expect(Object.keys(projects)).toContain('Imported Sessions');
  });

  it('preserves legacy buckets on excluded hosts so filtering cannot erase their history', async () => {
    const bucket = await seedLegacyBucket('buildbox', ['v1-hidden']);
    const before = await getTask(bucket.id);
    const sessionBefore = await getSessionByClaudeId('v1-hidden');
    excludedCwds = { buildbox: ['/Users/dev/probes'] };
    setHost('__local__', { candidates: [candidate({ sessionId: 'local-new' })] });

    const result = await importExternalSessions();
    expect(result.cleanedLegacyBuckets).toBe(0);
    expect(result.imported).toBe(1);
    expect(await getTask(bucket.id)).toEqual(before);
    expect(await getSessionByClaudeId('v1-hidden')).toEqual(sessionBefore);
    expect(Object.keys(await getStoreProjects())).toContain('Imported Sessions');
  });

  it('cleanup is a no-op once buckets are gone', async () => {
    setHost('__local__', { candidates: [] });
    const result = await importExternalSessions();
    expect(result.cleanedLegacyBuckets).toBe(0);
    expect(result.imported).toBe(0);
  });
});

// ── Imported type lifecycle: idle sweep + adoption ────────────────────────

const TAG = EXTERNAL_SESSION_IMPORT_TAG;
/** candidate()'s lastActiveAt. */
const AUG10 = Date.parse('2026-08-10T12:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

describe('importExternalSessions — idle auto-complete (rolling window)', () => {
  beforeEach(() => { autoCompleteDays = undefined; }); // production default: 7 days

  it('completes an import already idle past the window in the same tick, and leaves a fresh one TODO', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'old-1' }),
        candidate({ sessionId: 'new-1', lastActiveAt: new Date(AUG10 + 6 * DAY).toISOString() }),
      ],
    });
    const now = AUG10 + 8 * DAY;
    const result = await importExternalSessions({ now });
    expect(result).toMatchObject({ imported: 2, completed: 1 });

    const old = await taskForSession('old-1');
    expect(old.phase).toBe('COMPLETE');
    expect(old.status).toBe('done');
    expect(old.completed_at).toBe(new Date(now).toISOString());
    // Mirrors applyPhase('COMPLETE'): no session slot; the association survives.
    expect(old.session_id).toBeUndefined();
    expect((await getSessionByClaudeId('old-1'))?.taskId).toBe(old.id);
    // Still the imported TYPE: the pill stays, adoption is still possible.
    expect(old.tags).toContain(TAG);

    const fresh = await taskForSession('new-1');
    expect(fresh.phase).toBe('NEED_ACTION');
    expect(fresh.session_id).toBe('new-1');
  });

  it('is rolling: the task is completed on the tick it crosses the line, not before, and only once', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'roll-1' })] });
    expect((await importExternalSessions({ now: AUG10 + 6 * DAY })).completed).toBe(0);
    expect((await taskForSession('roll-1')).phase).toBe('NEED_ACTION');

    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ now: AUG10 + 7 * DAY - 1 })).completed).toBe(0);
    expect((await importExternalSessions({ now: AUG10 + 7 * DAY })).completed).toBe(1);
    expect((await taskForSession('roll-1')).phase).toBe('COMPLETE');
    expect((await importExternalSessions({ now: AUG10 + 30 * DAY })).completed).toBe(0);
  });

  it('honours the configured window; 0 disables the sweep', async () => {
    autoCompleteDays = 2;
    setHost('__local__', { candidates: [candidate({ sessionId: 'cfg-1' })] });
    expect((await importExternalSessions({ now: AUG10 + 2 * DAY })).completed).toBe(1);

    autoCompleteDays = 0;
    setHost('__local__', { candidates: [candidate({ sessionId: 'cfg-2' })] });
    expect((await importExternalSessions({ now: AUG10 + 400 * DAY })).completed).toBe(0);
    expect((await taskForSession('cfg-2')).phase).toBe('NEED_ACTION');
  });

  it('completes nothing without evidence from the host, then catches up once it answers', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'nohost-1' })] });
    await importExternalSessions({ now: AUG10 });
    hosts.clear();
    expect((await importExternalSessions({ now: AUG10 + 8 * DAY })).completed).toBe(0);
    expect((await taskForSession('nohost-1')).phase).toBe('NEED_ACTION');

    // An old daemon without the describe capability is no evidence either.
    setHost('__local__', { capabilities: ['external-scan-v1', 'external-scan-filter-v1'], candidates: [] });
    expect((await importExternalSessions({ now: AUG10 + 8 * DAY })).completed).toBe(0);

    const host = setHost('__local__', { candidates: [] });
    const emit = vi.spyOn(bus, 'emit');
    expect((await importExternalSessions({ now: AUG10 + 8 * DAY })).completed).toBe(1);
    expect(host.activityCalls).toEqual([['nohost-1']]);
    // Rows are written silently; ONE coarse refresh tells the web to refetch.
    expect(emit.mock.calls.filter(([event]) => event === EventNames.TASK_COMPLETED)).toHaveLength(0);
    expect(emit).toHaveBeenCalledWith(EventNames.TASK_UPDATED, {}, [], { source: 'external-session-import' });
  });

  it('keeps a session someone still uses in a terminal open, and refreshes its recorded clock', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'live-1' })] });
    await importExternalSessions({ now: AUG10 });
    // Ten days later the transcript was written yesterday: the user is still in it.
    const yesterday = new Date(AUG10 + 9 * DAY).toISOString();
    setHost('__local__', { candidates: [], activity: { 'live-1': yesterday } });
    expect((await importExternalSessions({ now: AUG10 + 10 * DAY })).completed).toBe(0);
    expect((await taskForSession('live-1')).phase).toBe('NEED_ACTION');
    expect((await getSessionByClaudeId('live-1'))?.lastActiveAt).toBe(yesterday);

    // Once it really goes quiet for a week past that, it is completed.
    const host = setHost('__local__', { candidates: [], activity: { 'live-1': yesterday } });
    expect((await importExternalSessions({ now: AUG10 + 15 * DAY })).completed).toBe(0);
    expect(host.activityCalls).toEqual([]); // the refreshed record says not due: no RPC
    expect((await importExternalSessions({ now: AUG10 + 16 * DAY })).completed).toBe(1);
  });

  it('never completes an import the user filed into a project of their own', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'moved-1' })] });
    await importExternalSessions({ now: AUG10 });
    const task = await taskForSession('moved-1');
    await updateTask(task.id, { project: 'My real work' }, { source: 'api' });
    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ now: AUG10 + 365 * DAY })).completed).toBe(0);
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION');
  });

  it('keeps the sweep on a project a plugin extended it to: only there, only imports, only while held', async () => {
    setHost('__local__', { candidates: ['ext-filed', 'ext-adopted', 'ext-elsewhere', 'ext-late'].map((sessionId) => candidate({ sessionId })) });
    await importExternalSessions({ now: AUG10 });
    const [filed, adopted, elsewhere, late] = await Promise.all(['ext-filed', 'ext-adopted', 'ext-elsewhere', 'ext-late'].map(taskForSession));
    for (const task of [filed, adopted, late]) await updateTask(task.id, { project: 'virtual-teammate-import' }, { source: 'api' });
    await updateTask(elsewhere.id, { project: 'My real work' }, { source: 'api' });
    await adoptImportedTask(adopted.id, 'test');

    // Two holders (a plugin reload overlaps its old instance): releasing one keeps the sweep.
    const releaseFirst = extendImportLifecycle('Virtual-Teammate-Import');
    const releaseSecond = extendImportLifecycle('virtual-teammate-import');
    setHost('__local__', { candidates: [] });
    try {
      expect((await importExternalSessions({ now: AUG10 + 6 * DAY, limits: { sweep: 1 } })).completed).toBe(0);
      releaseFirst();
      releaseFirst(); // idempotent: never releases the other holder
      expect((await importExternalSessions({ now: AUG10 + 8 * DAY, limits: { sweep: 1 } })).completed).toBe(1);
    } finally {
      releaseSecond();
    }
    const phases = await Promise.all([filed, late, adopted, elsewhere].map(async (task) => (await getTask(task.id)).phase));
    // One of the two unadopted runs went (the cap was 1); the adopted and the user-filed ones stay open.
    expect(phases.slice(0, 2).sort()).toEqual(['COMPLETE', 'NEED_ACTION']);
    expect(phases.slice(2)).toEqual(['NEED_ACTION', 'NEED_ACTION']);
    // Released: the rest of that project is out of the sweep's reach again.
    expect((await importExternalSessions({ now: AUG10 + 30 * DAY })).completed).toBe(0);
  });

  it("answers the importer's idle window for plugins: the configured days, else 7", async () => {
    autoCompleteDays = 3;
    expect(await importAutoCompleteAfterDays()).toBe(3);
    autoCompleteDays = 0;
    expect(await importAutoCompleteAfterDays()).toBe(0);
    autoCompleteDays = undefined;
    expect(await importAutoCompleteAfterDays()).toBe(7);
    expect(() => extendImportLifecycle('   ')).toThrow(/cannot be empty/);
  });

  it('never completes a task the importer does not own, even inside the import project', async () => {
    await addTask({ title: 'My own todo', project: externalImportProject('__local__'), source: 'local', _skipPluginOps: true });
    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ now: Date.now() + 365 * DAY })).completed).toBe(0);
    expect((await queryTasks({}))[0].phase).toBe('TODO');
  });

  it('retires the longest-idle rows first when a run is capped, and finishes next tick', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'cap-newer', lastActiveAt: new Date(AUG10 + 1 * DAY).toISOString() }),
        candidate({ sessionId: 'cap-oldest', lastActiveAt: new Date(AUG10 - 5 * DAY).toISOString() }),
        candidate({ sessionId: 'cap-mid' }),
      ],
    });
    const now = AUG10 + 30 * DAY;
    expect((await importExternalSessions({ now, limits: { sweep: 2 } })).completed).toBe(2);
    expect((await taskForSession('cap-oldest')).phase).toBe('COMPLETE');
    expect((await taskForSession('cap-mid')).phase).toBe('COMPLETE');
    expect((await taskForSession('cap-newer')).phase).toBe('NEED_ACTION');
    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ now, limits: { sweep: 2 } })).completed).toBe(1);
    expect((await taskForSession('cap-newer')).phase).toBe('COMPLETE');
  });
});

describe('adoptImportedTask — a message into the session ends the imported type', () => {
  beforeEach(() => { autoCompleteDays = undefined; });

  it('removes the tag, announces the task, is idempotent, and the task is never swept afterwards', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'adopt-1' })] });
    await importExternalSessions({ now: AUG10 });
    const task = await taskForSession('adopt-1');
    expect(task.tags).toContain(TAG);

    const emit = vi.spyOn(bus, 'emit');
    expect(await adoptImportedTask(task.id, 'test')).toBe(true);
    const adopted = await getTask(task.id);
    expect(adopted.tags ?? []).not.toContain(TAG);
    // Project and folder are kept: adoption changes the type, not the filing.
    expect(adopted.project).toBe(task.project);
    expect(adopted.group_id).toBe(task.group_id);
    expect(emit).toHaveBeenCalledWith(
      EventNames.TASK_UPDATED,
      expect.objectContaining({ task: expect.objectContaining({ id: task.id }) }),
      expect.anything(), expect.objectContaining({ source: 'external-session-import' }),
    );
    expect(await adoptImportedTask(task.id, 'test')).toBe(false);

    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ now: AUG10 + 365 * DAY })).completed).toBe(0);
    expect((await getTask(task.id)).phase).toBe('NEED_ACTION');
  });

  it('is a no-op for a task the importer never owned', async () => {
    const { task } = await addTask({ title: 'Mine', source: 'local', tags: ['mine'], _skipPluginOps: true });
    const emit = vi.spyOn(bus, 'emit');
    expect(await adoptImportedTask(task.id, 'test')).toBe(false);
    expect(await adoptImportedTask('no-such-task', 'test')).toBe(false);
    expect((await getTask(task.id)).tags).toEqual(['label:mine']);
    expect(emit).not.toHaveBeenCalled();
  });
});

// ── Placeholder titles: compaction summaries are replaced like fallbacks ───

const COMPACT_TITLE = 'This session is being continued from a previous conversation that ran out of context. The conversation is summarized below:';

describe('importExternalSessions — compaction-summary titles', () => {
  it('classifies placeholders', () => {
    expect(isStaleImportTitle('Claude session deadbeef')).toBe(true);
    expect(isStaleImportTitle(COMPACT_TITLE)).toBe(true);
    expect(isStaleImportTitle('<walnut-cache-warmup>This is a cache warm-up')).toBe(true);
    expect(isStaleImportTitle('<system-reminder>ctx</system-reminder>')).toBe(true);
    expect(isStaleImportTitle('[Request interrupted by user]')).toBe(true);
    expect(isStaleImportTitle('/deploy staging now')).toBe(false);
    expect(isStaleImportTitle('/model some-model[1m]')).toBe(true);
    expect(isStaleImportTitle('/modelling notes')).toBe(false);
    expect(isStaleImportTitle('! git status')).toBe(false);
    expect(isStaleImportTitle('Fix the flaky test')).toBe(false);
    expect(isStaleImportTitle('Claude session notahex!')).toBe(false);
  });

  it('never mints a task titled with a compaction summary, even if a daemon offers one', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee01-mint', title: COMPACT_TITLE })] });
    await importExternalSessions();
    expect((await taskForSession('c0ffee01-mint')).title).toBe('Claude session c0ffee01');
  });

  it('renames a task the old scanner titled with a compaction summary once a real title arrives', async () => {
    // Seed the pre-fix state: task and session both carry the summary as title.
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee02-0001', title: 'placeholder' })] });
    await importExternalSessions();
    const task = await taskForSession('c0ffee02-0001');
    await updateTaskRaw(task.id, { title: COMPACT_TITLE });
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js');
    await updateSessionRecord('c0ffee02-0001', { title: COMPACT_TITLE });

    // The fixed daemon re-reads the transcript and finds the human's message.
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee02-0001', title: 'now fix the flaky test' })] });
    const result = await importExternalSessions();
    expect(host.calls[0].knownSessionIds).not.toContain('c0ffee02-0001');
    expect(result).toMatchObject({ imported: 0, retitled: 1 });
    expect((await getTask(task.id)).title).toBe('now fix the flaky test');
    expect((await getSessionByClaudeId('c0ffee02-0001'))?.title).toBe('now fix the flaky test');
    // Fixed: leaves the re-offer set.
    const again = setHost('__local__', { candidates: [] });
    await importExternalSessions();
    expect(again.calls[0].knownSessionIds).toContain('c0ffee02-0001');
  });

  it('renames a task an older scanner titled with a Walnut warm-up turn', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee08-0008', title: 'placeholder' })] });
    await importExternalSessions();
    const task = await taskForSession('c0ffee08-0008');
    const warm = '<walnut-cache-warmup>This is a cache warm-up from Walnut.';
    await updateTaskRaw(task.id, { title: warm });
    const { updateSessionRecord } = await import('../../src/core/session-tracker.js');
    await updateSessionRecord('c0ffee08-0008', { title: warm });
    setHost('__local__', { candidates: [], described: { 'c0ffee08-0008': candidate({ sessionId: 'c0ffee08-0008', title: 'look at the failing build' }) } });
    expect((await importExternalSessions()).retitled).toBe(1);
    expect((await getTask(task.id)).title).toBe('look at the failing build');
  });

  it('never swaps one placeholder for another and keeps waiting for a real title', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee03-0002', title: undefined })] });
    await importExternalSessions();
    const task = await taskForSession('c0ffee03-0002');
    await updateTaskRaw(task.id, { title: COMPACT_TITLE });
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee03-0002', title: COMPACT_TITLE })] });
    expect((await importExternalSessions()).retitled).toBe(0);
    expect((await getTask(task.id)).title).toBe(COMPACT_TITLE);
    expect(host.calls[0].knownSessionIds).not.toContain('c0ffee03-0002');
  });
});

// ── cwd folders ───────────────────────────────────────────────────────────

describe('importFolderLabel', () => {
  it('collapses the known home and keeps the last two segments', () => {
    expect(importFolderLabel('/Users/me/workplace/myCode/walnut', '/Users/me')).toBe('myCode/walnut');
    expect(importFolderLabel('/Users/me/.claude', '/Users/me')).toBe('~/.claude');
    expect(importFolderLabel('/Users/me', '/Users/me')).toBe('~');
    expect(importFolderLabel('/Users/me/', '/Users/me/')).toBe('~');
  });
  it('recognises common home roots on a host whose home is unknown', () => {
    expect(importFolderLabel('/local/home/alice/.claude')).toBe('~/.claude');
    expect(importFolderLabel('/home/alice/src/app')).toBe('src/app');
    expect(importFolderLabel('/Users/bob')).toBe('~');
    expect(importFolderLabel('/local/home/alice')).toBe('~');
  });
  it('falls back to plain path segments elsewhere', () => {
    expect(importFolderLabel('/opt/x')).toBe('opt/x');
    expect(importFolderLabel('/srv')).toBe('srv');
    expect(importFolderLabel('/')).toBe('/');
    expect(importFolderLabel('/Usersx/bob/proj')).toBe('bob/proj');
  });
});

describe('importExternalSessions — one folder per working directory', () => {
  it('files imports into a folder per cwd under the host project, labelled by the cwd', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'f-1', cwd: '/Users/dev/proj' }),
        candidate({ sessionId: 'f-2', cwd: '/Users/dev/proj' }),
        candidate({ sessionId: 'f-3', cwd: '/Users/dev/other/thing' }),
        candidate({ sessionId: 'f-4', cwd: undefined }),
      ],
    });
    const emit = vi.spyOn(bus, 'emit');
    await importExternalSessions();
    const [a, b, c, d] = await Promise.all(['f-1', 'f-2', 'f-3', 'f-4'].map(taskForSession));
    expect(a.group_id).toBeTruthy();
    expect(b.group_id).toBe(a.group_id);
    expect(c.group_id).toBeTruthy();
    expect(c.group_id).not.toBe(a.group_id);
    expect(d.group_id).toBeUndefined(); // nothing to group by

    const groups = await listGroups();
    const fa = groups.find((g) => g.group_id === a.group_id);
    const fc = groups.find((g) => g.group_id === c.group_id);
    expect(fa).toMatchObject({ label: '~/proj', project: externalImportProject('__local__') });
    expect(fc).toMatchObject({ label: 'other/thing', project: externalImportProject('__local__') });
    // One folder event per folder created, none for the reuse.
    expect(emit.mock.calls.filter(([event]) => event === EventNames.TASK_GROUPS_CHANGED)).toHaveLength(2);
  });

  it('reuses the cwd folder on later ticks and keeps hosts apart', async () => {
    configHosts = { devbox: { hostname: 'devbox.local' } };
    setHost('__local__', { candidates: [candidate({ sessionId: 'r-1', cwd: '/Users/dev/proj' })] });
    setHost('devbox', { candidates: [candidate({ sessionId: 'r-2', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    setHost('__local__', { candidates: [candidate({ sessionId: 'r-3', cwd: '/Users/dev/proj' })] });
    setHost('devbox', { candidates: [] });
    await importExternalSessions();
    const [r1, r2, r3] = await Promise.all(['r-1', 'r-2', 'r-3'].map(taskForSession));
    expect(r3.group_id).toBe(r1.group_id);
    expect(r2.group_id).not.toBe(r1.group_id);
    expect((await listGroups()).find((g) => g.group_id === r2.group_id)?.project).toBe(externalImportProject('devbox'));
  });

  it('backfills folders for imports that predate them, bounded per run', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'b-1', cwd: '/Users/dev/proj' }),
        candidate({ sessionId: 'b-2', cwd: '/Users/dev/proj' }),
        candidate({ sessionId: 'b-3', cwd: '/Users/dev/other' }),
      ],
    });
    await importExternalSessions();
    // Simulate an install from before cwd folders existed: members without a folder.
    const ids = await Promise.all(['b-1', 'b-2', 'b-3'].map(async (sid) => (await taskForSession(sid)).id));
    for (const id of ids) await updateTaskRaw(id, { group_id: null as unknown as undefined });
    for (const id of ids) expect((await getTask(id)).group_id).toBeUndefined();

    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ limits: { folderBackfill: 2 } })).foldered).toBe(2);
    expect((await importExternalSessions({ limits: { folderBackfill: 2 } })).foldered).toBe(1);
    expect((await importExternalSessions()).foldered).toBe(0);
    const [b1, b2, b3] = await Promise.all(ids.map((id) => getTask(id)));
    expect(b1.group_id).toBeTruthy();
    expect(b2.group_id).toBe(b1.group_id);
    expect(b3.group_id).not.toBe(b1.group_id);
    expect((await listGroups()).find((g) => g.group_id === b1.group_id)?.label).toBe('~/proj');
  });

  it('leaves a user-filed import alone and never folders a task the importer does not own', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'u-1', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    const imported = await taskForSession('u-1');
    await updateTaskRaw(imported.id, { group_id: 'users-own-folder' });
    const { task: mine } = await addTask({
      title: 'Mine', project: externalImportProject('__local__'), cwd: '/Users/dev/proj', source: 'local', _skipPluginOps: true,
    });
    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions()).foldered).toBe(0);
    expect((await getTask(imported.id)).group_id).toBe('users-own-folder');
    expect((await getTask(mine.id)).group_id).toBeUndefined();
  });
});

describe('importExternalSessions — placeholder titles outside the scan window', () => {
  it('asks the host for the placeholder-titled ids the scan no longer offers and retitles from the answer', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee04-0004', title: undefined })] });
    await importExternalSessions();
    const task = await taskForSession('c0ffee04-0004');
    expect(task.title).toBe('Claude session c0ffee04');

    // The file aged out of the window: the scan returns nothing, describe knows it.
    const host = setHost('__local__', {
      candidates: [],
      described: { 'c0ffee04-0004': candidate({ sessionId: 'c0ffee04-0004', title: 'Found by id' }) },
    });
    const result = await importExternalSessions();
    expect(host.describeCalls).toEqual([['c0ffee04-0004']]);
    expect(result).toMatchObject({ imported: 0, retitled: 1 });
    expect((await getTask(task.id)).title).toBe('Found by id');
    // Fixed: no longer asked for.
    await importExternalSessions();
    expect(host.describeCalls).toHaveLength(1);
  });

  it('does not ask twice for a session the scan already offered, and asks only the owning host', async () => {
    configHosts = { devbox: { hostname: 'devbox.local' } };
    setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee05-0005', title: undefined })] });
    setHost('devbox', { candidates: [candidate({ sessionId: 'c0ffee06-0006', title: undefined })] });
    await importExternalSessions();
    const local = setHost('__local__', { candidates: [candidate({ sessionId: 'c0ffee05-0005', title: undefined })] });
    const devbox = setHost('devbox', { candidates: [] });
    await importExternalSessions();
    expect(local.describeCalls).toEqual([]);
    expect(devbox.describeCalls).toEqual([['c0ffee06-0006']]);
  });

  it('keeps working against a daemon without the describe capability', async () => {
    setHost('__local__', { capabilities: ['external-scan-v1', 'external-scan-filter-v1'], candidates: [candidate({ sessionId: 'c0ffee07-0007', title: undefined })] });
    await importExternalSessions();
    const host = setHost('__local__', { capabilities: ['external-scan-v1', 'external-scan-filter-v1'], candidates: [] });
    expect((await importExternalSessions()).retitled).toBe(0);
    expect(host.describeCalls).toEqual([]);
    expect((await taskForSession('c0ffee07-0007')).title).toBe('Claude session c0ffee07');
  });
});

describe('adoptImportedTask — edge cases', () => {
  it('keeps a tag added by someone else and never re-announces a completed task as completed', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'adopt-2' })] });
    await importExternalSessions();
    const task = await taskForSession('adopt-2');
    await updateTask(task.id, { add_tags: ['mine'], phase: 'COMPLETE' }, { source: 'api' });
    const emit = vi.spyOn(bus, 'emit');
    expect(await adoptImportedTask(task.id, 'test')).toBe(true);
    const after = await getTask(task.id);
    expect(after.tags).toEqual(['label:mine']);
    expect(after.phase).toBe('COMPLETE');
    expect(emit.mock.calls.filter(([event]) => event === EventNames.TASK_COMPLETED)).toHaveLength(0);
  });
});

describe('importExternalSessions — folder identity outlives its imported members', () => {
  it('reuses the cwd folder after every member was adopted', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'fa-1', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    const first = await taskForSession('fa-1');
    await adoptImportedTask(first.id, 'test');
    setHost('__local__', { candidates: [candidate({ sessionId: 'fa-2', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    expect((await taskForSession('fa-2')).group_id).toBe(first.group_id);
    expect((await listGroups()).filter((g) => g.label === '~/proj')).toHaveLength(1);
  });

  it('reuses an emptied same-label folder instead of minting a twin, but never one holding another dir', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'fe-1', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    const first = await taskForSession('fe-1');
    // Moving the only member to another project empties the folder (a move
    // always drops folder membership).
    await updateTask(first.id, { project: 'Elsewhere' }, { source: 'api' });
    expect((await getTask(first.id)).group_id).toBeUndefined();
    setHost('__local__', { candidates: [candidate({ sessionId: 'fe-2', cwd: '/Users/dev/proj' })] });
    await importExternalSessions();
    expect((await taskForSession('fe-2')).group_id).toBe(first.group_id);

    // A real label collision: two cwds whose last two segments match.
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'fc-1', cwd: '/srv/a/team/app' }),
        candidate({ sessionId: 'fc-2', cwd: '/srv/b/team/app' }),
      ],
    });
    await importExternalSessions();
    const [c1, c2] = await Promise.all(['fc-1', 'fc-2'].map(taskForSession));
    expect(c1.group_id).not.toBe(c2.group_id);
    expect((await listGroups()).filter((g) => g.label === 'team/app')).toHaveLength(2);
  });

  it('removes a folder it minted for an import that lost the race', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'race-f', cwd: '/Users/dev/brand-new' })] });
    const tracker = await import('../../src/core/session-tracker.js');
    vi.spyOn(tracker, 'importSessionRecord').mockRejectedValueOnce(new Error('id raced in'));
    await importExternalSessions();
    expect((await listGroups()).filter((g) => g.label === '~/brand-new')).toHaveLength(0);
    // Next tick imports it normally, into a fresh folder.
    await importExternalSessions();
    expect((await taskForSession('race-f')).group_id).toBeTruthy();
    expect((await listGroups()).filter((g) => g.label === '~/brand-new')).toHaveLength(1);
  });
});

describe('importExternalSessions — placeholder re-read rotates', () => {
  it('asks the least recently asked ids first, so hopeless transcripts cannot starve the rest', async () => {
    const ids = ['c0ffee11-0001', 'c0ffee12-0002', 'c0ffee13-0003'];
    setHost('__local__', { candidates: ids.map((sessionId) => candidate({ sessionId, title: undefined })) });
    await importExternalSessions();
    const host = setHost('__local__', { candidates: [] });
    await importExternalSessions({ limits: { retitle: 2 } });
    await importExternalSessions({ limits: { retitle: 2 } });
    const asked = host.describeCalls.flat();
    expect(new Set(asked)).toEqual(new Set(ids));
    expect(host.describeCalls.every((call) => call.length <= 2)).toBe(true);
  });
});

// ── Provenance audit: imports that were never outside sessions ─────────────

describe('importExternalSessions — removes imports that were never outside sessions', () => {
  const described = (sessionId: string, notExternal: string | null = null) => candidate({ sessionId, notExternal });

  it('removes a Walnut fork and a reply-less probe with their session rows, keeps a real one, and never re-imports', async () => {
    setHost('__local__', { candidates: [
      candidate({ sessionId: 'fork-1', title: 'continue [Rich output mode is still on' }),
      candidate({ sessionId: 'probe-1', title: 'Say only Z.' }),
      candidate({ sessionId: 'real-1' }),
    ] });
    await importExternalSessions();
    // An older scanner took these in; the server restarts on the new build.
    _resetImportAuditForTesting();
    const fork = await taskForSession('fork-1');
    const real = await taskForSession('real-1');

    // The next tick: the scan (new rule) offers none of them again; describe
    // says why the first two are not outside sessions.
    const host = setHost('__local__', { candidates: [], described: {
      'fork-1': described('fork-1', 'walnut-driven'),
      'probe-1': described('probe-1', 'no-reply'),
      'real-1': described('real-1'),
    } });
    const emit = vi.spyOn(bus, 'emit');
    const res = await importExternalSessions();
    expect(res.removed).toBe(2);
    await expect(getTask(fork.id)).rejects.toThrow();
    expect(await getSessionByClaudeId('fork-1')).toBeNull();
    expect(await getSessionByClaudeId('probe-1')).toBeNull();
    expect((await getTask(real.id)).tags).toContain(TAG);
    expect(emit).toHaveBeenCalledWith(EventNames.TASK_UPDATED, {}, [], expect.objectContaining({ source: 'external-session-import' }));
    expect(host.describeCalls.flat().sort()).toEqual(['fork-1', 'probe-1', 'real-1']);

    // Audited once per process: the next tick asks nothing.
    host.describeCalls.length = 0;
    expect((await importExternalSessions()).removed).toBe(0);
    expect(host.describeCalls.flat()).toEqual([]);
  });

  it('leaves an adopted task, one filed elsewhere, and everything on a host with no answer', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'kept-a' }), candidate({ sessionId: 'kept-b' })] });
    setHost('buildbox', { candidates: [candidate({ sessionId: 'far-1' })] });
    configHosts = { buildbox: { hostname: 'buildbox.example' } };
    await importExternalSessions();
    _resetImportAuditForTesting();
    const adopted = await taskForSession('kept-a');
    const moved = await taskForSession('kept-b');
    const far = await taskForSession('far-1');
    await adoptImportedTask(adopted.id, 'test');
    await updateTask(moved.id, { project: 'My Work' });

    setHost('__local__', { candidates: [], described: {
      'kept-a': described('kept-a', 'walnut-driven'), 'kept-b': described('kept-b', 'walnut-driven'),
    } });
    // buildbox: daemon gone (no connection) → no evidence.
    hosts.delete('buildbox');
    expect((await importExternalSessions()).removed).toBe(0);
    expect((await getTask(adopted.id)).id).toBe(adopted.id);
    expect((await getTask(moved.id)).project).toBe('My Work');
    expect((await getTask(far.id)).tags).toContain(TAG);

    // The host comes back: it is asked then (not marked audited while silent).
    setHost('buildbox', { candidates: [], described: { 'far-1': described('far-1', 'no-reply') } });
    expect((await importExternalSessions()).removed).toBe(1);
    await expect(getTask(far.id)).rejects.toThrow();
  });

  it('a disconnected host with a big backlog does not starve a reachable one', async () => {
    configHosts = { buildbox: { hostname: 'buildbox.example' } };
    setHost('buildbox', { candidates: [1, 2, 3].map((n) => candidate({ sessionId: 'far-' + n })) });
    setHost('__local__', { candidates: [candidate({ sessionId: 'near-1' })] });
    await importExternalSessions();
    _resetImportAuditForTesting();
    hosts.delete('buildbox');
    const local = setHost('__local__', { candidates: [], described: { 'near-1': described('near-1', 'no-reply') } });
    expect((await importExternalSessions({ limits: { audit: 2 } })).removed).toBe(1);
    expect(local.describeCalls.flat()).toEqual(['near-1']);
  });

  it('asks again when an older daemon answered without a verdict', async () => {
    setHost('__local__', { candidates: [candidate({ sessionId: 'old-d' })] });
    await importExternalSessions();
    _resetImportAuditForTesting();
    const task = await taskForSession('old-d');
    // Pre-rule daemon: the candidate comes back without the notExternal key.
    const host = setHost('__local__', { candidates: [], described: { 'old-d': candidate({ sessionId: 'old-d' }) } });
    expect((await importExternalSessions()).removed).toBe(0);
    expect((await importExternalSessions()).removed).toBe(0);
    expect(host.describeCalls).toEqual([['old-d'], ['old-d']]);
    // After the upgrade it answers, and the fork is removed.
    host.described = { 'old-d': described('old-d', 'walnut-driven') };
    expect((await importExternalSessions()).removed).toBe(1);
    await expect(getTask(task.id)).rejects.toThrow();
  });

  it('asks once more when the host daemon learns the human-only rule, and removes the program runs', async () => {
    // The pre-upgrade daemon imported a script's `claude -p` runs one task each.
    const host = setHost('__local__', { candidates: [
      candidate({ sessionId: 'w-1', origin: 'sdk-cli', title: 'You review ONE dashboard widget' }),
      candidate({ sessionId: 'w-2', origin: 'sdk-cli', title: 'You review ONE dashboard widget' }),
      candidate({ sessionId: 'real-1' }),
    ] });
    await importExternalSessions();
    const real = await taskForSession('real-1');
    const worker = await taskForSession('w-1');
    // Judged by that daemon's rules already: the audit asks nothing.
    await importExternalSessions();
    expect(host.describeCalls.flat()).toEqual([]);

    // The daemon upgrades (same server process): every import is asked again once.
    const upgraded = setHost('__local__', {
      capabilities: ['external-scan-v1', 'external-scan-filter-v1', 'external-describe-v1', 'external-human-v1'],
      candidates: [],
      described: { 'w-1': described('w-1', 'programmatic'), 'w-2': described('w-2', 'programmatic'), 'real-1': described('real-1') },
    });
    expect((await importExternalSessions()).removed).toBe(2);
    expect(upgraded.describeCalls.flat().sort()).toEqual(['real-1', 'w-1', 'w-2']);
    await expect(getTask(worker.id)).rejects.toThrow();
    expect(await getSessionByClaudeId('w-2')).toBeNull();
    expect((await getTask(real.id)).tags).toContain(TAG);

    // Settled at the new level: no more asks, and a session this host imports now is not asked about.
    upgraded.describeCalls.length = 0;
    upgraded.candidates = [candidate({ sessionId: 'new-2' })];
    await importExternalSessions();
    await importExternalSessions();
    expect(upgraded.describeCalls.flat()).toEqual([]);
  });

  it('does not re-ask about a session this process imported (the scan already applied the rule)', async () => {
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'new-1' })] });
    await importExternalSessions();
    await importExternalSessions();
    expect(host.describeCalls.flat()).toEqual([]);
  });

  it('removes a completed import too, open ones first under the cap', async () => {
    setHost('__local__', { candidates: [
      candidate({ sessionId: 'done-1' }), candidate({ sessionId: 'open-1' }), candidate({ sessionId: 'open-2' }),
    ] });
    await importExternalSessions();
    _resetImportAuditForTesting();
    const done = await taskForSession('done-1');
    await updateTask(done.id, { phase: 'COMPLETE' });
    const all = { 'done-1': described('done-1', 'walnut-driven'), 'open-1': described('open-1', 'walnut-driven'), 'open-2': described('open-2', 'walnut-driven') };
    const host = setHost('__local__', { candidates: [], described: all });
    expect((await importExternalSessions({ limits: { audit: 2 } })).removed).toBe(2);
    expect(host.describeCalls.flat().sort()).toEqual(['open-1', 'open-2']);
    expect((await importExternalSessions({ limits: { audit: 2 } })).removed).toBe(1);
    await expect(getTask(done.id)).rejects.toThrow();
  });
});

/**
 * A program's runs stay out of the import, but a plugin that owns the program
 * names its runs by id (plugin API sessionImports.include) and the importer
 * files those, and a person can ask for any session by id.
 */
describe('importExternalSessions — sessions claimed by id', () => {
  const HUMAN_ONLY = ['external-scan-v1', 'external-scan-filter-v1', 'external-describe-v1', 'external-human-v1'];
  const recent = () => new Date(Date.now() - 60_000).toISOString();
  const run = (sessionId: string, notExternal: string | null, over: Record<string, unknown> = {}) =>
    candidate({ sessionId, origin: 'sdk-cli', title: 'Investigate ticket ' + sessionId, lastActiveAt: recent(), notExternal, ...over });

  it('imports a claimed run the scan leaves out, keeps it through the audit, and asks again only about runs that may still change', async () => {
    const host = setHost('__local__', { capabilities: HUMAN_ONLY, candidates: [], described: {
      'vt-1': run('vt-1', 'programmatic'),
      'vt-2': run('vt-2', 'no-reply'),
      'vt-3': run('vt-3', 'fork'),
      'vt-old': run('vt-old', 'programmatic', { lastActiveAt: '2026-01-01T00:00:00.000Z' }),
    } });
    expect(claimSessionImports('plugin:vt:1', '__local__', ['vt-1', 'vt-2', 'vt-3', 'vt-old', 'vt-gone', 'not an id!'])).toBe(5);
    const res = await importExternalSessions();
    expect(res.imported).toBe(1);
    const task = await taskForSession('vt-1');
    expect(task).toMatchObject({ title: 'Investigate ticket vt-1', project: externalImportProject('__local__') });
    expect(task.tags).toContain(TAG);
    expect(host.describeCalls.flat().sort()).toEqual(['vt-1', 'vt-2', 'vt-3', 'vt-gone', 'vt-old']);

    // Next run: the imported one is tracked, a fork and a run older than the
    // window are settled; a run with no reply yet and one with no transcript
    // yet are asked again.
    host.describeCalls.length = 0;
    await importExternalSessions();
    expect(host.describeCalls.flat().sort()).toEqual(['vt-2', 'vt-gone']);

    // A restarted server audits it: claimed, it stays.
    _resetImportAuditForTesting();
    expect((await importExternalSessions()).removed).toBe(0);
    expect((await getTask(task.id)).tags).toContain(TAG);
    // The plugin stopped: nobody claims it now, but it was filed as a program's run
    // (walnut:program-run), and that tag is the fact: it stays
    // (tests/core/program-run-imports.test.ts covers an untagged one, which goes).
    releaseSessionImportClaims('plugin:vt:1');
    _resetImportAuditForTesting();
    expect((await importExternalSessions()).removed).toBe(0);
    expect((await getTask(task.id)).id).toBe(task.id);
  });

  it('a later claim replaces the earlier list for that host; another claimant keeps its own', async () => {
    const host = setHost('__local__', { capabilities: HUMAN_ONLY, candidates: [], described: {
      'a-1': run('a-1', 'no-reply'), 'b-1': run('b-1', 'no-reply'),
    } });
    claimSessionImports('plugin:a:1', '__local__', ['a-1']);
    claimSessionImports('plugin:a:1', 'local', []);
    claimSessionImports('plugin:b:2', '', ['b-1']);
    await importExternalSessions();
    expect(host.describeCalls.flat()).toEqual(['b-1']);
  });

  it('imports sessions a person asks for by id: theirs, so not the imported type, and never audited away', async () => {
    const host = setHost('__local__', { capabilities: HUMAN_ONLY, candidates: [], described: {
      'p-1': run('p-1', 'programmatic', { lastActiveAt: '2026-01-01T00:00:00.000Z' }),
      'own-1': run('own-1', 'walnut-spawned'),
      'quiet-1': run('quiet-1', 'no-reply'),
    } });
    const res = await importSessionsById('__local__', ['p-1', 'own-1', 'quiet-1', 'missing-1', 'p-1']);
    expect(res.imported.sort()).toEqual(['p-1', 'quiet-1']);
    expect(res.skipped).toEqual([{ sessionId: 'own-1', reason: 'walnut-spawned' }, { sessionId: 'missing-1', reason: 'not-found' }]);
    const task = await taskForSession('p-1');
    expect(task.project).toBe(externalImportProject('__local__'));
    expect(task.tags ?? []).not.toContain(TAG);
    expect(task.description).toMatch(/^Imported on request/);

    expect(await importSessionsById('local', ['p-1'])).toEqual({ imported: [], skipped: [{ sessionId: 'p-1', reason: 'already-tracked' }] });
    _resetImportAuditForTesting();
    host.describeCalls.length = 0;
    expect((await importExternalSessions()).removed).toBe(0);
    expect(host.describeCalls.flat()).toEqual([]);

    await expect(importSessionsById('elsewhere', ['p-2'])).rejects.toThrow(/not connected/);
    await expect(importSessionsById('__local__', ['bad id'])).rejects.toThrow(/at least one/);
  });
});

describe('importExternalSessions: imported folders feed the folder picker', () => {
  interface StoredDir { cwd: string; host: string | null; count: number; lastUsed: string; projectVotes: Record<string, number> }
  async function storedDirs(): Promise<StoredDir[]> {
    const { FREQUENT_DIRS_FILE } = await import('../../src/constants.js');
    return (JSON.parse(await fsp.readFile(FREQUENT_DIRS_FILE, 'utf-8')) as { directories: StoredDir[] }).directories;
  }
  const byKey = (dirs: StoredDir[]) => new Map(dirs.map((d) => [`${d.host ?? '__local__'}::${d.cwd}`, d]));

  it('a fresh install: the first run builds the store from sessions, each session counted once', async () => {
    configHosts = { buildbox: { hostname: 'cloud.example' } };
    setHost('__local__', { candidates: [
      candidate({ sessionId: 'fd-1', cwd: '/Users/dev/proj' }),
      candidate({ sessionId: 'fd-2', cwd: '/Users/dev/proj' }),
      candidate({ sessionId: 'fd-3', cwd: '/Users/dev/other' }),
      candidate({ sessionId: 'fd-4', cwd: undefined }),
    ] });
    setHost('buildbox', { candidates: [candidate({ sessionId: 'fd-r1', cwd: '/home/dev/api' })] });

    expect((await importExternalSessions()).imported).toBe(5);
    const dirs = byKey(await storedDirs());
    expect(dirs.get('__local__::/Users/dev/proj')).toMatchObject({ count: 2, host: null });
    expect(dirs.get('__local__::/Users/dev/other')).toMatchObject({ count: 1, host: null });
    // A remote session keeps its host, so the picker offers it on that host's tab.
    expect(dirs.get('buildbox::/home/dev/api')).toMatchObject({ count: 1, host: 'buildbox' });
    expect(dirs.size).toBe(3); // the session with no cwd adds nothing
  });

  it('an existing store: one entry per new folder, dated by the session, never double counted', async () => {
    const { FREQUENT_DIRS_FILE } = await import('../../src/constants.js');
    await fsp.writeFile(FREQUENT_DIRS_FILE, JSON.stringify({
      version: 1, compiledAt: '2026-09-01T00:00:00.000Z',
      directories: [{ cwd: '/Users/dev/proj', host: null, count: 3, lastUsed: '2026-09-01T00:00:00.000Z', projectVotes: { Mine: 3 } }],
    }));
    excludedCwds = { __local__: ['/Users/dev/probes'] };
    setHost('__local__', { candidates: [
      candidate({ sessionId: 'ex-1', cwd: '/Users/dev/proj', lastActiveAt: '2026-08-10T12:00:00.000Z' }),
      candidate({ sessionId: 'ex-2', cwd: '/Users/dev/newdir', lastActiveAt: '2026-08-11T09:30:00.000Z' }),
      candidate({ sessionId: 'ex-3', cwd: '/Users/dev/probes/p1' }),
    ] });

    const first = await importExternalSessions();
    expect(first.imported).toBe(2);
    let dirs = byKey(await storedDirs());
    const proj = dirs.get('__local__::/Users/dev/proj')!;
    expect(proj.count).toBe(4);
    // An older session never makes a folder look less recent than it was.
    expect(proj.lastUsed).toBe('2026-09-01T00:00:00.000Z');
    expect(proj.projectVotes).toEqual({ Mine: 3, [externalImportProject('__local__')]: 1 });
    // A new folder is dated by when its session last ran, not by the import tick.
    expect(dirs.get('__local__::/Users/dev/newdir')).toMatchObject({
      count: 1, host: null, lastUsed: '2026-08-11T09:30:00.000Z',
      projectVotes: { [externalImportProject('__local__')]: 1 },
    });
    // An excluded folder was never imported, so the picker never offers it either.
    expect(dirs.has('__local__::/Users/dev/probes/p1')).toBe(false);

    // The next tick re-offers nothing new: the store is unchanged.
    expect((await importExternalSessions()).imported).toBe(0);
    dirs = byKey(await storedDirs());
    expect(dirs.get('__local__::/Users/dev/proj')!.count).toBe(4);
    expect(dirs.get('__local__::/Users/dev/newdir')!.count).toBe(1);
  });
});

// 2026-11-12: a deploy's smoke boot was stopped 13 s into an import pass, and
// its shutdown waited on the whole pass into the 7 s bail. A stop ends a pass
// at its next row.
describe('an import pass stops at its next row when aborted', () => {
  it('a pass whose signal is already aborted scans and imports nothing', async () => {
    const host = setHost('__local__', { candidates: [candidate({ sessionId: 'ab-1' })] });
    const abort = new AbortController();
    abort.abort();
    const result = await importExternalSessions({ signal: abort.signal });
    expect(result.imported).toBe(0);
    expect(host.calls).toHaveLength(0);
  });

  it('an abort during the host scan imports none of its candidates', async () => {
    const abort = new AbortController();
    const host = setHost('__local__', {
      candidates: [candidate({ sessionId: 'ab-2' }), candidate({ sessionId: 'ab-3', title: 'Second' })],
      duringScan: () => abort.abort(),
    });
    const result = await importExternalSessions({ signal: abort.signal });
    expect(host.calls).toHaveLength(1);
    expect(result.imported).toBe(0);
    expect(await getSessionByClaudeId('ab-2')).toBeFalsy();
  });

  it("the importer's stop aborts a pass in flight and returns once it ends", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let scanning!: () => void;
    const reached = new Promise<void>((r) => { scanning = r; });
    setHost('__local__', {
      candidates: [candidate({ sessionId: 'ab-4' })],
      duringScan: async () => { scanning(); await gate; },
    });
    const handle = startExternalSessionImporter();
    const pass = handle.runNow();
    await reached;
    const stopping = handle.stop();
    release();
    await stopping;
    expect((await pass).imported).toBe(0);
    expect(await getSessionByClaudeId('ab-4')).toBeFalsy();
  });
});

/**
 * 2026-11-16, the user: "not starrted means no sesisonc reate". An import's session already ran,
 * so its task is filed as started on every path that mints one (the scan, a plugin's claimed run,
 * a person's import by id), imports minted before that move once, and a plugin's run whose first
 * prompt is a Walnut envelope gets a real title, never the "<Engine> session <id>" placeholder.
 */
describe('importExternalSessions: an imported session is never Not started', () => {
  const recent = () => new Date(Date.now() - 60_000).toISOString();
  const PLACEHOLDER = /^\S+ session [0-9a-f]{8}$/i;

  /** The status the sync derives for the stored row and its stored session record. */
  async function statusOfStored(taskId: string, sessionId: string) {
    const task = await getTask(taskId);
    const rec = await getSessionByClaudeId(sessionId);
    const facts: StatusFacts = {
      sessions: new Map([[sessionId, { processStatus: rec?.process_status, taskId: rec?.taskId, errorReason: rec?.status_reason }]]),
      letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(),
      titles: new Map(), sessionsOf: new Map([[taskId, [sessionId]]]),
    };
    return deriveUserStatus(statusInputOf(task, facts));
  }

  async function expectStarted(sessionId: string, programRun = false): Promise<void> {
    const task = await taskForSession(sessionId);
    expect(task.phase).toBe(IMPORTED_PHASE);
    // A plugin's claimed run is its program's work: filed read, it waits on that program
    // (tests/core/program-run-imports.test.ts).
    expect(task.unread).toBe(!programRun);
    const status = await statusOfStored(task.id, sessionId);
    expect(status.kind).not.toBe('not-started');
    expect(status.state).toBe(programRun ? 'waiting' : 'read');
  }

  it('files every path that mints an import as started', async () => {
    setHost('__local__', {
      capabilities: ['external-scan-v1', 'external-scan-filter-v1', 'external-describe-v1', 'external-human-v1'],
      candidates: [candidate({ sessionId: 'scan-1', lastActiveAt: recent() })],
      described: {
        'claim-1': candidate({ sessionId: 'claim-1', origin: 'sdk-cli', lastActiveAt: recent(), notExternal: 'programmatic' }),
        'ask-1': candidate({ sessionId: 'ask-1', origin: 'sdk-cli', lastActiveAt: recent(), notExternal: 'programmatic' }),
      },
    });
    claimSessionImports('plugin:test:1', '__local__', ['claim-1']);
    expect((await importExternalSessions()).imported).toBe(2);
    expect((await importSessionsById('__local__', ['ask-1'])).imported).toEqual(['ask-1']);
    for (const id of ['scan-1', 'ask-1']) await expectStarted(id);
    await expectStarted('claim-1', true);
  });

  it('moves an import minted as Not started once, and leaves a reopened one and a task of the person alone', async () => {
    // The shape an older importer left: TODO, its session in the slot, the phase never moved.
    const mint = async (sid: string): Promise<string> => {
      const { task } = await addTask({ title: `Older ${sid}`, project: externalImportProject('__local__'), source: 'local', tags: [TAG], _skipPluginOps: true });
      await importSessionRecord({ claudeSessionId: sid, taskId: task.id, project: task.project, title: task.title, lastActiveAt: recent(), messageCount: 3, provider: 'cli' });
      await linkSession(task.id, sid);
      return task.id;
    };
    const older = await mint('old-imp-1');
    const reopened = await mint('old-imp-2');
    await updateTask(reopened, { phase: 'COMPLETE' }, { source: 'api' });
    await linkSession(reopened, 'old-imp-2');
    await updateTask(reopened, { phase: 'TODO' }, { source: 'api' });
    const mine = (await addTask({ title: 'My own todo', source: 'local', _skipPluginOps: true })).task.id;
    expect((await getTask(older)).phase).toBe('TODO');
    // Before any pass of this build, the stored row already reads what its session left.
    expect((await statusOfStored(older, 'old-imp-1')).kind).not.toBe('not-started');

    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions()).started).toBe(1);
    expect((await getTask(older)).phase).toBe(IMPORTED_PHASE);
    expect((await getTask(reopened)).phase).toBe('TODO');
    expect((await getTask(mine)).phase).toBe('TODO');
    // Converged: the next pass moves nothing.
    expect((await importExternalSessions()).started).toBe(0);
  });

  it('moves older imports a bounded number per pass, and the rest on the next', async () => {
    for (const sid of ['cap-a', 'cap-b', 'cap-c']) {
      const { task } = await addTask({ title: `Older ${sid}`, project: externalImportProject('__local__'), source: 'local', tags: [TAG], _skipPluginOps: true });
      await importSessionRecord({ claudeSessionId: sid, taskId: task.id, project: task.project, title: task.title, lastActiveAt: recent(), messageCount: 3, provider: 'cli' });
      await linkSession(task.id, sid);
    }
    setHost('__local__', { candidates: [] });
    expect((await importExternalSessions({ limits: { started: 2 } })).started).toBe(2);
    expect((await importExternalSessions({ limits: { started: 2 } })).started).toBe(1);
  });

  it('renames an older import still wearing the placeholder title, from the real transcript', async () => {
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-import-retitle-'));
    try {
      const sid = 'a1b2c3d4-0000-4000-8000-000000000002';
      const dir = path.join(home, '.claude', 'projects', '-work-sample');
      await fsp.mkdir(dir, { recursive: true });
      const prompt = '<walnut-message kind="peer-note" from="automation: sample">\nInvestigate this sample ticket.\n\nTicket: T300\n</walnut-message>';
      await fsp.writeFile(path.join(dir, `${sid}.jsonl`), [
        { type: 'user', message: { role: 'user', content: prompt }, uuid: 'u1', timestamp: '2026-11-13T17:00:00.000Z', cwd: '/work/sample', sessionId: sid, entrypoint: 'cli' },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, timestamp: '2026-11-13T17:05:00.000Z' },
      ].map((l) => JSON.stringify(l)).join('\n') + '\n');
      const placeholder = `Claude session ${sid.slice(0, 8)}`;
      const { task } = await addTask({ title: placeholder, project: externalImportProject('__local__'), source: 'local', tags: [TAG], _skipPluginOps: true });
      await importSessionRecord({ claudeSessionId: sid, taskId: task.id, project: task.project, title: placeholder, lastActiveAt: recent(), messageCount: 2, provider: 'cli' });
      await linkSession(task.id, sid);
      const { candidates } = await describeExternalSessions({ sessionIds: [sid], homeDir: home });
      const host = setHost('__local__', { candidates: [], described: { [sid]: candidates[0] } });
      const res = await importExternalSessions();
      expect(host.describeCalls.flat()).toContain(sid);
      expect(res).toMatchObject({ retitled: 1, started: 1 });
      expect((await getTask(task.id))).toMatchObject({ title: 'Investigate this sample ticket. Ticket: T300', phase: IMPORTED_PHASE });
      expect((await getSessionByClaudeId(sid))?.title).toBe('Investigate this sample ticket. Ticket: T300');
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });

  it("titles a plugin's run that opens with Walnut's envelope by its prompt, from the real transcript", async () => {
    // The transcript as the automation's CLI wrote it, read by the daemon's own describe.
    const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-import-title-'));
    try {
      const sid = 'a1b2c3d4-0000-4000-8000-000000000001';
      const dir = path.join(home, '.claude', 'projects', '-work-sample');
      await fsp.mkdir(dir, { recursive: true });
      const prompt = '<walnut-message kind="peer-note" from="automation: sample" host="unknown" anonymous="true" note="from a script or scheduled job on that host: not your user">\nInvestigate this sample ticket.\n\nTicket: T100\n</walnut-message>';
      await fsp.writeFile(path.join(dir, `${sid}.jsonl`), [
        { type: 'user', message: { role: 'user', content: prompt }, uuid: 'u1', timestamp: '2026-11-13T17:00:00.000Z', cwd: '/work/sample', sessionId: sid, entrypoint: 'sdk-cli', promptSource: 'sdk' },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done: the finding.' }] }, timestamp: '2026-11-13T17:05:00.000Z' },
      ].map((l) => JSON.stringify(l)).join('\n') + '\n');
      const { candidates } = await describeExternalSessions({ sessionIds: [sid], homeDir: home });
      expect(candidates).toHaveLength(1);
      setHost('__local__', { candidates: [], described: { [sid]: { ...candidates[0], lastActiveAt: recent() } } });
      claimSessionImports('plugin:test:2', '__local__', [sid]);
      expect((await importExternalSessions()).imported).toBe(1);
      const task = await taskForSession(sid);
      expect(task.title).not.toMatch(PLACEHOLDER);
      expect(task.title).toBe('Investigate this sample ticket. Ticket: T100');
    } finally {
      await fsp.rm(home, { recursive: true, force: true });
    }
  });
});

describe('importExternalSessions: a title the host masked keeps its original on the leader', () => {
  // Invented values. The host masked the title in its own process: the leader's memory of masked lines never saw it.
  const FIRST = `Use code ${'48'}${'2913'} to sign in\nThen open the console`;
  const MASKED = 'Use code ••• to sign in Then open the console';

  afterEach(async () => {
    const { _setMaskRuleForTesting, closeOriginals } = await import('../../src/core/credential-originals.js');
    _setMaskRuleForTesting(null);
    closeOriginals();
  });

  async function redoWithARuleThatMasksNothing(): Promise<void> {
    const { _setMaskRuleForTesting, regenerateMaskedText } = await import('../../src/core/credential-originals.js');
    const { maskedStores } = await import('../../src/core/credential-stores.js');
    _setMaskRuleForTesting((_h, t) => t);
    await regenerateMaskedText(await maskedStores(), { force: true });
  }

  it('the task and the session cut their title from the words the host sent, and a better rule redoes them', async () => {
    setHost('__local__', {
      candidates: [
        candidate({ sessionId: 'src-1', title: MASKED, titleSource: { text: FIRST, message: true } }),
        // A host that predates the source: its masked title alone (another session's words, never cut here).
        candidate({ sessionId: 'src-2', title: 'Door code ••• for the lab' }),
      ],
    });
    expect((await importExternalSessions()).imported).toBe(2);
    expect((await taskForSession('src-1')).title).toBe(MASKED);
    expect((await getSessionByClaudeId('src-1'))?.title).toBe(MASKED);
    await redoWithARuleThatMasksNothing();
    expect((await taskForSession('src-1')).title).toBe('Use code 482913 to sign in Then open the console');
    expect((await getSessionByClaudeId('src-1'))?.title).toBe('Use code 482913 to sign in Then open the console');
    expect((await taskForSession('src-2')).title).toBe('Door code ••• for the lab');
  });

  it("a host whose rule masked more than the leader's keeps its masked title", async () => {
    const { leaderTitle } = await import('../../src/core/sessions/external-session-import.js');
    expect(leaderTitle({ title: 'Plan ••• for ••• today', titleSource: { text: 'Plan alpha for beta today' } })).toBe('Plan ••• for ••• today');
    expect(leaderTitle({ title: MASKED, titleSource: { text: FIRST, message: true } })).toBe(MASKED);
    expect(leaderTitle({ title: MASKED, titleSource: { text: 7 } as never })).toBe(MASKED);
  });
});
