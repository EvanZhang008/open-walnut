/**
 * The importer's idle sweep also completes a program's run a plugin's job runs inside Walnut
 * (types.ts PLUGIN_RUN_TAG), once it is finished: its stored status is the program-run wait
 * (user-status.ts isProgramRunWait), no trigger of its own is armed, and its sessions have been idle
 * past `auto_complete_after_days` in a project the sweep covers (sessions/external-session-import.ts
 * sweepIdleImports). 2026-12-17: 20 finished ticket runs of one plugin sat open for weeks, because
 * the sweep only read tasks with the importer's tag. The run keeps its marker, so its program's next
 * send reopens it as its run.
 *
 * The daemon RPC, the config and the trigger store are the mocks; the task store and session DB are real.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-program-run-sweep'));
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => true }));

/** Whether the local host's daemon answers, and the transcript times it reports (absent: no transcript). */
const daemon = { up: true, activity: new Map<string, string>() };
vi.mock('../../src/providers/daemon-connection.js', () => ({
  getConnectedDaemonConnection: (hostKey: string) => (!daemon.up || hostKey !== '__local__' ? null : {
    hasCapability: () => true,
    send: async (cmd: string, params: Record<string, unknown>) => {
      if (cmd !== 'sessions.describeExternal') return { ok: true, candidates: [], truncated: false };
      const ids = (params.sessionIds as string[]).filter((id) => daemon.activity.has(id));
      return { ok: true, candidates: [], activity: ids.map((id) => ({ sessionId: id, lastActiveAt: daemon.activity.get(id) })) };
    },
  }),
}));

let autoCompleteDays: number | undefined;
vi.mock('../../src/core/config-manager.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfig: async () => ({ hosts: {}, defaults: {}, external_session_import: { excluded_cwds: {}, auto_complete_after_days: autoCompleteDays } }),
}));

/** The trigger store as the sweep reads it; null: it cannot be read. */
let routineJobs: unknown[] | null = [];
vi.mock('../../src/core/routines/routines-core.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  listRoutines: async () => {
    if (!routineJobs) throw new Error('the trigger store is not open');
    return { jobs: routineJobs };
  },
}));

import { WALNUT_HOME } from '../../src/constants.js';
import {
  importExternalSessions, externalImportProject, extendImportLifecycle,
  _resetImportAuditForTesting, _resetImportClaimsForTesting, _resetImportLifecycleForTesting,
} from '../../src/core/sessions/external-session-import.js';
import { deriveUserStatus, isProgramRunWait, type UserStatus, type UserStatusInput } from '../../src/core/user-status.js';
import { statusInputOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import { PLUGIN_RUN_TAG, PROGRAM_RUN_MARKERS, isProgramRunTask, type Task } from '../../src/core/types.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecordConditionally, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js';
import { addTask, getTask, linkSession, taskFollowUpsSettled, updateTaskRaw, _resetForTesting as _resetTaskManager } from '../../src/core/task-manager.js';
import { adoptOnInput, applySessionPhase, PROGRAM_RUN_SEND_SOURCE, sendSourceReopensTerminal } from '../../src/core/phase.js';
import { closeDb as closeSessionDb } from '../../src/core/session-db.js';
import { closeDb as closeTaskDb } from '../../src/core/task-db.js';
import { bus, EventNames } from '../../src/core/event-bus.js';

const DAY = 24 * 60 * 60 * 1000;
const AUG10 = Date.parse('2026-08-10T12:00:00.000Z');
/** A week and a day after the runs last worked: past the default window of 7 days. */
const NOW = AUG10 + 8 * DAY;
const IMPORTS = externalImportProject('__local__');
const PLUGIN_PROJECT = 'acme-runs';

async function resetAll(): Promise<void> {
  await taskFollowUpsSettled();
  closeSessionDb();
  closeTaskDb();
  _resetSessionTrackerForTesting();
  _resetTaskManager();
  _resetImportAuditForTesting();
  _resetImportClaimsForTesting();
  _resetImportLifecycleForTesting();
  for (let i = 0; i < 3; i++) {
    try { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }); break; } catch { await new Promise<void>((r) => setImmediate(r)); }
  }
}

let releaseExtension: (() => void) | null = null;
beforeEach(async () => {
  await resetAll();
  daemon.up = true;
  daemon.activity.clear();
  autoCompleteDays = undefined;
  routineJobs = [];
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  // The plugin keeps the sweep on its own project (plugin API sessionImports.extendTo).
  releaseExtension = extendImportLifecycle(PLUGIN_PROJECT);
});
afterEach(async () => {
  releaseExtension?.();
  bus.clear();
  vi.restoreAllMocks();
  await resetAll();
});

/** The status the sync derives for a run's row and its session record, with `extra` facts on top. */
async function derived(taskId: string, sid: string, extra: Partial<UserStatusInput> = {}): Promise<UserStatus> {
  const rec = await getSessionByClaudeId(sid);
  const facts: StatusFacts = {
    sessions: new Map([[sid, { processStatus: rec?.process_status, taskId, errorReason: rec?.status_reason }]]),
    letters: new Map(), choices: new Map(), requestsFrom: new Map(), triggers: new Map(), schedules: new Map(),
    titles: new Map(), sessionsOf: new Map([[taskId, [sid]]]),
  };
  return deriveUserStatus({ ...statusInputOf(await getTask(taskId), facts), ...extra });
}

interface RunOpts {
  project?: string;
  /** The tags it carries, put on through the takeover's permit (default: the job's own marker). */
  marker?: readonly string[];
  /** When its session last worked. */
  lastActiveAt?: number;
  phase?: Task['phase'];
  /** Facts the stored status is derived with beside the row's (an ask, a watch). */
  facts?: Partial<UserStatusInput>;
}

/**
 * A run whose turn ended and whose status the sync stored, its session's CLI still idle (live). By
 * default the plugin job's own run in the plugin's project, last active on Aug 10.
 */
async function finishedRun(sid: string, opts: RunOpts = {}): Promise<Task> {
  const project = opts.project ?? PLUGIN_PROJECT;
  const { task } = await addTask({ title: `Ticket ${sid}`, project, source: 'local', _skipPluginOps: true });
  await updateTaskRaw(task.id, { tags: [...(opts.marker ?? [PLUGIN_RUN_TAG])] }, { pluginRunMarker: true });
  await createSessionRecord(sid, task.id, project, WALNUT_HOME);
  await linkSession(task.id, sid);
  await updateTaskRaw(task.id, { phase: 'NEED_ACTION', unread: false }, { leaveHeld: true });
  await updateSessionRecordConditionally(sid, { process_status: 'idle' }, () => true, { setLastActiveAt: new Date(opts.lastActiveAt ?? AUG10).toISOString() });
  const status = await derived(task.id, sid, opts.facts);
  const phase = opts.phase ?? 'NEED_ACTION';
  await updateTaskRaw(task.id, { phase, user_status: status, ...(phase === 'WAITING' ? { wait_until: new Date(NOW + DAY).toISOString() } : {}) }, { leaveHeld: true });
  return getTask(task.id);
}

describe('the idle sweep completes a finished program run a plugin job runs in Walnut', () => {
  it('completes it quietly, keeps its marker, and ends its live session as a person\'s close does', async () => {
    const run = await finishedRun('run-done');
    const inImports = await finishedRun('run-in-imports', { project: IMPORTS });
    expect(isProgramRunWait(run.user_status)).toBe(true);
    const emit = vi.spyOn(bus, 'emit');

    expect((await importExternalSessions({ now: NOW })).completed).toBe(2);
    for (const id of [run.id, inImports.id]) {
      const done = await getTask(id);
      expect(done).toMatchObject({ phase: 'COMPLETE', status: 'done', completed_at: new Date(NOW).toISOString(), user_status: { state: 'done' } });
      expect(done.session_id).toBeUndefined();
      expect(done.tags).toContain(PLUGIN_RUN_TAG);
    }
    await taskFollowUpsSettled();
    expect((await getSessionByClaudeId('run-done'))?.process_status).toBe('stopped');
    // Nobody hears of it: no completion or phase event, only the run's one coarse refresh.
    const named = emit.mock.calls.filter(([event]) => event === EventNames.TASK_COMPLETED || event === EventNames.TASK_PHASE_CHANGED);
    expect(named).toEqual([]);
    expect(emit).toHaveBeenCalledWith(EventNames.TASK_UPDATED, {}, [], { source: 'external-session-import' });
    // Only once.
    expect((await importExternalSessions({ now: NOW + 30 * DAY })).completed).toBe(0);
  });

  it('a forced program send into a swept run reopens it, and it stays the program\'s run', async () => {
    const run = await finishedRun('run-reopen');
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    // The plugin's job sends its next message (session-send-core: the program's own source reopens).
    expect(sendSourceReopensTerminal(PROGRAM_RUN_SEND_SOURCE)).toBe(true);
    await applySessionPhase(run.id, 'session:input', 'session.ts:handleSend', {
      sessionId: 'run-reopen', sendSource: PROGRAM_RUN_SEND_SOURCE, reopenTerminal: sendSourceReopensTerminal(PROGRAM_RUN_SEND_SOURCE),
    });
    const reopened = await getTask(run.id);
    expect(reopened).toMatchObject({ phase: 'IN_PROGRESS', session_id: 'run-reopen' });
    expect(reopened.tags).toContain(PLUGIN_RUN_TAG);
    expect(isProgramRunTask(reopened)).toBe(true);
  });

  it('is rolling: not inside the window, and a transcript the host saw written since keeps it open', async () => {
    const fresh = await finishedRun('run-fresh', { lastActiveAt: NOW - 6 * DAY });
    const stillUsed = await finishedRun('run-still-used');
    daemon.activity.set('run-still-used', new Date(NOW - DAY).toISOString());
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect((await getTask(fresh.id)).phase).toBe('NEED_ACTION');
    expect((await getTask(stillUsed.id)).phase).toBe('NEED_ACTION');
    expect((await importExternalSessions({ now: NOW + 2 * DAY })).completed).toBe(1);
    expect((await getTask(fresh.id)).phase).toBe('COMPLETE');
  });

  it('never outside a swept project, and never with 0 days', async () => {
    const elsewhere = await finishedRun('run-elsewhere', { project: 'My real work' });
    expect((await importExternalSessions({ now: NOW + 365 * DAY })).completed).toBe(0);
    expect((await getTask(elsewhere.id)).phase).toBe('NEED_ACTION');
    autoCompleteDays = 0;
    const off = await finishedRun('run-off');
    expect((await importExternalSessions({ now: NOW + 365 * DAY })).completed).toBe(0);
    expect((await getTask(off.id)).phase).toBe('NEED_ACTION');
  });

  it('never a run that asks the user, waits on anything else, is parked, or someone adopted', async () => {
    const asks = await finishedRun('run-asks', { facts: { openLetter: 'Approve the refund' } });
    expect(asks.user_status?.state).toBe('needs');
    const watch = await finishedRun('run-watch', { facts: { triggers: ['the deploy watch'] } });
    expect(watch.user_status?.state).toBe('waiting');
    expect(isProgramRunWait(watch.user_status)).toBe(false);
    // Parked: WAITING, even with the program-run wait stored.
    const parked = await finishedRun('run-parked', { phase: 'WAITING' });
    expect(isProgramRunWait(parked.user_status)).toBe(true);
    // A person took it over: the marker is gone, whatever status was stored before.
    const adopted = await finishedRun('run-adopted');
    await adoptOnInput(adopted.id, 'ui', 'test');
    expect((await getTask(adopted.id)).tags ?? []).not.toContain(PLUGIN_RUN_TAG);

    expect((await importExternalSessions({ now: NOW + 30 * DAY })).completed).toBe(0);
    for (const t of [asks, watch, parked, adopted]) expect((await getTask(t.id)).phase, t.title).not.toBe('COMPLETE');
  });

  it('never a run with an armed trigger of its own, nor any run while the trigger store cannot be read', async () => {
    const armed = await finishedRun('run-armed');
    const other = await finishedRun('run-unarmed');
    routineJobs = [{ id: 'trg-1', name: 'the ticket watch', enabled: true, check: { run: 'true' }, executor: { type: 'session', config: { target: armed.id } } }];
    routineJobs = [...routineJobs, { id: 'trg-2', name: 'a paused watch', enabled: false, check: { run: 'true' }, executor: { type: 'session', config: { target: other.id } } }];
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(armed.id)).phase).toBe('NEED_ACTION');
    expect((await getTask(other.id)).phase).toBe('COMPLETE');

    const unknown = await finishedRun('run-unknown');
    routineJobs = null;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect((await getTask(unknown.id)).phase).toBe('NEED_ACTION');
  });

  it('completes nothing without evidence from the host, then catches up once it answers', async () => {
    const run = await finishedRun('run-no-host');
    daemon.up = false;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect((await getTask(run.id)).phase).toBe('NEED_ACTION');
    daemon.up = true;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
  });
});

describe('class guard: every kind of program run is swept', () => {
  it('for each marker isProgramRunTask accepts, an idle finished run in a swept project is completed by one run', async () => {
    // A third kind added to PROGRAM_RUN_MARKERS fails here until the sweep completes it too.
    expect(PROGRAM_RUN_MARKERS.length).toBeGreaterThan(1);
    const runs: Task[] = [];
    for (const [i, marker] of PROGRAM_RUN_MARKERS.entries()) {
      const run = await finishedRun(`run-kind-${i}`, { project: IMPORTS, marker });
      expect(isProgramRunTask(run), marker.join('+')).toBe(true);
      expect(isProgramRunWait(run.user_status), marker.join('+')).toBe(true);
      runs.push(run);
    }
    expect((await importExternalSessions({ now: NOW })).completed).toBe(runs.length);
    for (const run of runs) expect((await getTask(run.id)).phase, run.tags?.join('+')).toBe('COMPLETE');
  });

  it('isProgramRunTask reads the markers from PROGRAM_RUN_MARKERS only, so no kind exists outside the list', async () => {
    const src = await fsp.readFile(path.join(process.cwd(), 'src/core/types.ts'), 'utf8');
    const start = src.indexOf('export function isProgramRunTask(');
    const body = src.slice(start, src.indexOf('\n}\n', start));
    expect(body).toMatch(/PROGRAM_RUN_MARKERS\.some\(/);
    expect(body).not.toMatch(/_TAG\b/);
  });
});
