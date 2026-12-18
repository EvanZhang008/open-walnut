/**
 * The importer's idle sweep also completes a program's run a plugin's job runs inside Walnut
 * (types.ts PLUGIN_RUN_TAG), once it is finished: phase NEED_ACTION, its stored status the
 * program-run wait (user-status.ts isProgramRunWait), nothing else holding it open (a turn running,
 * an open subtask, a request it asked, a job that still wakes it: sessions/program-run-holds.ts), and
 * its sessions idle past `auto_complete_after_days` in a project the sweep covers
 * (sessions/external-session-import.ts sweepIdleImports). 2026-12-17: 20 finished ticket runs of one
 * plugin sat open for weeks, because the sweep only read tasks with the importer's tag. The sweep
 * writes the row only, and only a row nobody touched since it read it; it never stops a session's
 * process. The run keeps its marker, so its program's next send reopens it as its run.
 *
 * Mocked: the daemon RPC, the config, the trigger store, and the session runner's step for a send it
 * takes (the queue's sendMessageToSession). The task store, session DB, request store and the send
 * path are real; the stop path (session-tracker completeTaskSessions) is the real one, watched.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-program-run-sweep'));
vi.mock('../../src/utils/process.js', () => ({ isProcessAlive: () => true }));

/**
 * The local host's daemon: whether it answers, the transcript times it reports (absent: no
 * transcript), how many ids one describe answers (a host drops the rest without a word), the ids
 * whose call fails, every call's ids, and a step run inside the call that names `onDescribe.id`.
 */
const daemon = {
  up: true,
  activity: new Map<string, string>(),
  cap: Number.POSITIVE_INFINITY,
  failFor: new Set<string>(),
  calls: [] as string[][],
  onDescribe: null as null | { id: string; run: () => Promise<void> },
};
vi.mock('../../src/providers/daemon-connection.js', () => ({
  getConnectedDaemonConnection: (hostKey: string) => (!daemon.up || hostKey !== '__local__' ? null : {
    hasCapability: () => true,
    send: async (cmd: string, params: Record<string, unknown>) => {
      if (cmd !== 'sessions.describeExternal') return { ok: true, candidates: [], truncated: false };
      const asked = params.sessionIds as string[];
      daemon.calls.push(asked);
      if (asked.some((id) => daemon.failFor.has(id))) return { ok: false, error: 'the host could not read its transcripts' };
      const step = daemon.onDescribe;
      if (step && asked.includes(step.id)) { daemon.onDescribe = null; await step.run(); }
      const ids = asked.slice(0, daemon.cap).filter((id) => daemon.activity.has(id));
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

/** Every call of the stop path a task's completion takes for its sessions (task-manager.ts autoCompleteTaskSessions). */
const stops = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../../src/core/session-tracker.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-tracker.js')>();
  return {
    ...real,
    completeTaskSessions: async (...args: Parameters<typeof real.completeTaskSessions>) => {
      stops.calls.push(args);
      return real.completeTaskSessions(...args);
    },
  };
});

/**
 * The session runner's step for a send it takes (claude-code-session.ts handleSendSdk): the session's
 * input, with the send's source, moves the task's phase. Every send it took, with that source.
 */
const runnerTook = vi.hoisted(() => ({ sends: [] as Array<{ sid: string; source?: string; taskId?: string }> }));
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendMessageToSession: async (sid: string, _text: string, opts?: { source?: string; taskId?: string }) => {
    runnerTook.sends.push({ sid, source: opts?.source, taskId: opts?.taskId });
    const { applySessionPhase, sendSourceReopensTerminal } = await import('../../src/core/phase.js');
    if (opts?.taskId) {
      await applySessionPhase(opts.taskId, 'session:input', 'session.ts:handleSendSdk', {
        sessionId: sid, reopenTerminal: sendSourceReopensTerminal(opts.source), sendSource: opts.source,
      });
    }
    return { id: `qm-${runnerTook.sends.length}` };
  },
}));

/**
 * What the session runner tells of each live session's work after its turn (sessions/outliving-work.ts):
 * its outliving work, and the sessions it holds no object of (unknown, never none). The rest of the
 * runner is the real one.
 */
const runnerSees = vi.hoisted(() => ({ outliving: new Map<string, string[]>(), unseen: new Set<string>() }));
vi.mock('../../src/providers/claude-code-session.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/providers/claude-code-session.js')>();
  const sessionRunner = Object.assign(Object.create(real.sessionRunner), {
    outlivingWorkOf: (sid: string) => runnerSees.outliving.get(sid) ?? [],
    seesOutlivingWorkOf: (sid: string) => !runnerSees.unseen.has(sid),
  });
  return { ...real, sessionRunner };
});

import { WALNUT_HOME } from '../../src/constants.js';
import {
  importExternalSessions, externalImportProject, extendImportLifecycle, DESCRIBE_IDS_PER_CALL,
  _resetImportAuditForTesting, _resetImportClaimsForTesting, _resetImportLifecycleForTesting,
} from '../../src/core/sessions/external-session-import.js';
import { deriveUserStatus, isProgramRunWait, type UserStatus, type UserStatusInput } from '../../src/core/user-status.js';
import { statusInputOf, type StatusFacts } from '../../src/core/user-status-sync.js';
import { EXTERNAL_SESSION_IMPORT_TAG, PLUGIN_RUN_TAG, PROGRAM_RUN_MARKERS, PROGRAM_RUN_TAG, isProgramRunTask, type Task } from '../../src/core/types.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecordConditionally, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js';
import { addTask, getTask, linkSession, taskFollowUpsSettled, touchLastSessionUpdate, updateTaskRaw, _resetForTesting as _resetTaskManager } from '../../src/core/task-manager.js';
import { adoptOnInput, PROGRAM_RUN_SEND_SOURCE } from '../../src/core/phase.js';
import { performSessionSend } from '../../src/core/sessions/session-send-core.js';
import { createSessionRequest } from '../../src/core/session-requests.js';
import { closeDb as closeSessionDb } from '../../src/core/session-db.js';
import { closeDb as closeTaskDb } from '../../src/core/task-db.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import { log } from '../../src/logging/index.js';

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
  daemon.cap = Number.POSITIVE_INFINITY;
  daemon.failFor.clear();
  daemon.calls = [];
  daemon.onDescribe = null;
  stops.calls.length = 0;
  runnerTook.sends.length = 0;
  runnerSees.outliving.clear();
  runnerSees.unseen.clear();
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
  /** Its session's CLI is still alive, idle (default: stopped, what a run idle for a week is on a real server). */
  live?: boolean;
}

/**
 * A run whose turn ended and whose status the sync stored, its session's CLI stopped (the idle reaper
 * took it; `live` keeps it idle). By default the plugin job's own run in the plugin's project, last
 * active on Aug 10.
 */
async function finishedRun(sid: string, opts: RunOpts = {}): Promise<Task> {
  const project = opts.project ?? PLUGIN_PROJECT;
  const { task } = await addTask({ title: `Ticket ${sid}`, project, source: 'local', _skipPluginOps: true });
  await updateTaskRaw(task.id, { tags: [...(opts.marker ?? [PLUGIN_RUN_TAG])] }, { pluginRunMarker: true });
  await createSessionRecord(sid, task.id, project, WALNUT_HOME);
  await linkSession(task.id, sid);
  await updateTaskRaw(task.id, { phase: 'NEED_ACTION', unread: false }, { leaveHeld: true });
  await updateSessionRecordConditionally(sid, { process_status: opts.live ? 'idle' : 'stopped' }, () => true, { setLastActiveAt: new Date(opts.lastActiveAt ?? AUG10).toISOString() });
  const status = await derived(task.id, sid, opts.facts);
  const phase = opts.phase ?? 'NEED_ACTION';
  await updateTaskRaw(task.id, { phase, user_status: status, ...(phase === 'WAITING' ? { wait_until: new Date(NOW + DAY).toISOString() } : {}) }, { leaveHeld: true });
  return getTask(task.id);
}

/** An enabled routine that wakes `target` (a session executor), with a check (a trigger) or on a schedule alone. */
function routineInto(target: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: `job-${target}`, name: 'the ticket watch', enabled: true, executor: { type: 'session', config: { target } }, ...over };
}

describe('the idle sweep completes a finished program run a plugin job runs in Walnut', () => {
  it('completes the row quietly and keeps its marker; nobody hears of it', async () => {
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
    // No completion, phase or session-ended event, only the run's one coarse refresh.
    const named = emit.mock.calls.filter(([event]) => event === EventNames.TASK_COMPLETED || event === EventNames.TASK_PHASE_CHANGED || event === EventNames.SESSION_ENDED);
    expect(named).toEqual([]);
    expect(emit).toHaveBeenCalledWith(EventNames.TASK_UPDATED, {}, [], { source: 'external-session-import' });
    // Only once.
    expect((await importExternalSessions({ now: NOW + 30 * DAY })).completed).toBe(0);
  });

  it('never stops a session of a run it completes: the stop path is not taken, and its idle CLI is the idle reaper\'s', async () => {
    const run = await finishedRun('run-kept-live', { live: true });
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(run.id)).phase).toBe('COMPLETE');
    await taskFollowUpsSettled();
    expect(stops.calls).toEqual([]);
    expect((await getSessionByClaudeId('run-kept-live'))?.process_status).toBe('idle');
  });

  it('clears every session slot a person\'s close clears, the ones an older build kept included (phase.ts phaseDerivedFields)', async () => {
    const run = await finishedRun('run-slots');
    await updateTaskRaw(run.id, { plan_session_id: 'run-slots-plan', exec_session_id: 'run-slots' } as Partial<Task>, { leaveHeld: true });
    expect(await getTask(run.id)).toMatchObject({ session_id: 'run-slots', plan_session_id: 'run-slots-plan', exec_session_id: 'run-slots' });
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    const done = await getTask(run.id);
    expect(done.phase).toBe('COMPLETE');
    for (const slot of ['session_id', 'plan_session_id', 'exec_session_id'] as const) expect(done[slot], slot).toBeUndefined();
    // The session stays in the task's history.
    expect(done.session_ids).toContain('run-slots');
  });

  it('the job\'s next task_send (the outside caller its host relays, no force) is taken by the session, whose input reopens the run as the program\'s', async () => {
    const run = await finishedRun('run-reopen');
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(run.id)).phase).toBe('COMPLETE');
    // What POST /api/v1/messages hands the send path for a job's walnut.ops.call relayed by its host's
    // daemon (web/routes/messages-v1.ts): the anonymous outside caller, no sender label. A COMPLETE target
    // refuses only a session's message without force (session-send-core.ts admitCompleteTarget).
    const sent = await performSessionSend({ to: run.id, text: 'The customer replied: still broken', expectReply: false, callerSid: 'external' });
    expect(sent.delivery).toBe('queued');
    // The send carries the program's source (sessions/plugin-run.ts programSendSource), and the runner's
    // phase step for it (session:input with a reopening source) reopens the run.
    expect(runnerTook.sends).toEqual([{ sid: 'run-reopen', source: PROGRAM_RUN_SEND_SOURCE, taskId: run.id }]);
    const reopened = await getTask(run.id);
    expect(reopened.phase).toBe('IN_PROGRESS');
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

  it('never a stale IN_PROGRESS, even with the program-run wait stored and its session idle for weeks', async () => {
    // A send into a run in progress leaves its phase as it is, so a stale one and one its program just
    // wrote to look the same.
    const stale = await finishedRun('run-stale', { phase: 'IN_PROGRESS' });
    expect(isProgramRunWait(stale.user_status)).toBe(true);
    expect((await importExternalSessions({ now: NOW + 30 * DAY })).completed).toBe(0);
    expect((await getTask(stale.id)).phase).toBe('IN_PROGRESS');
  });
});

describe('what still holds a finished run open is read from its own source, never from the stored status', () => {
  it('an open subtask, a request it asked that nobody answered, or a routine aimed at it with no check keeps it open', async () => {
    const parent = await finishedRun('run-parent');
    await addTask({ title: 'Collect the logs', parent_task_id: parent.id, source: 'local', _skipPluginOps: true });
    const asker = await finishedRun('run-asker');
    const { task: other } = await addTask({ title: 'Network review', project: 'Reviews', source: 'local', _skipPluginOps: true });
    await createSessionRequest({ fromSessionId: 'run-asker', toTaskId: other.id, text: 'Is the subnet full?', fromTaskId: asker.id });
    const scheduled = await finishedRun('run-scheduled');
    routineJobs = [routineInto(scheduled.id, { schedule: { kind: 'every', everyMs: DAY } })];
    const free = await finishedRun('run-free');
    // Each status stored still reads the program-run wait: only the source tells.
    for (const t of [parent, asker, scheduled]) expect(isProgramRunWait((await getTask(t.id)).user_status), t.title).toBe(true);
    const info = vi.spyOn(log.session, 'info');

    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(free.id)).phase).toBe('COMPLETE');
    for (const t of [parent, asker, scheduled]) expect((await getTask(t.id)).phase, t.title).toBe('NEED_ACTION');
    // The run's one line names each reason by key.
    const line = info.mock.calls.find(([msg]) => msg === 'external import idle sweep: program runs');
    expect(line?.[1]).toEqual({ due: 4, completed: 1, skipped: { 'open-subtask': 1, 'open-request': 1, 'wakes-it': 1 } });
  });

  it('an armed trigger keeps it open, a paused one does not, and nothing is completed while the store cannot be read', async () => {
    const armed = await finishedRun('run-armed');
    const other = await finishedRun('run-unarmed');
    routineJobs = [
      routineInto(armed.id, { check: { run: 'true' } }),
      routineInto(other.id, { id: 'job-paused', name: 'a paused watch', enabled: false, check: { run: 'true' } }),
    ];
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(armed.id)).phase).toBe('NEED_ACTION');
    expect((await getTask(other.id)).phase).toBe('COMPLETE');

    const unknown = await finishedRun('run-unknown');
    routineJobs = null;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect((await getTask(unknown.id)).phase).toBe('NEED_ACTION');
  });

  it('a one-shot trigger that already fired into it, a turn that took the fire and ended since, no longer holds it', async () => {
    const run = await finishedRun('run-fired');
    const moved = Date.parse(run.phase_changed_at!);
    routineJobs = [routineInto(run.id, { check: { run: 'true' }, state: { fireCount: 1, lastFiredAtMs: moved - 60_000 } })];
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(run.id)).phase).toBe('COMPLETE');
  });

  it('work of its live session that outlives the turn keeps it open, and so does a live session whose work this server cannot see', async () => {
    const background = await finishedRun('run-background', { live: true });
    runnerSees.outliving.set('run-background', ['background']);
    const unseen = await finishedRun('run-unseen', { live: true });
    runnerSees.unseen.add('run-unseen');
    // A session whose CLI is gone carries no work on, whatever the runner holds of it.
    const reaped = await finishedRun('run-reaped');
    await updateSessionRecordConditionally('run-reaped', { process_status: 'stopped' }, () => true, { setLastActiveAt: new Date(AUG10).toISOString() });
    runnerSees.unseen.add('run-reaped');
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(reaped.id)).phase).toBe('COMPLETE');
    for (const t of [background, unseen]) expect((await getTask(t.id)).phase, t.title).toBe('NEED_ACTION');
  });
});

describe('the write is judged again right before it lands', () => {
  it('a turn that started while the sweep asked the host keeps the run open, and nothing is stopped', async () => {
    const run = await finishedRun('run-woke');
    // The program's message resumed it while the describe call was out.
    daemon.onDescribe = { id: 'run-woke', run: async () => { await updateSessionRecordConditionally('run-woke', { process_status: 'running' }, () => true); } };
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect(daemon.onDescribe).toBeNull();
    expect((await getTask(run.id)).phase).toBe('NEED_ACTION');
    await taskFollowUpsSettled();
    expect(stops.calls).toEqual([]);
    expect((await getSessionByClaudeId('run-woke'))?.process_status).toBe('running');
  });

  it('a routine aimed at the run while the sweep asked the host keeps it open: it moves none of the row\'s clocks, so the holds are read again', async () => {
    const run = await finishedRun('run-armed-late');
    daemon.onDescribe = { id: 'run-armed-late', run: async () => { routineJobs = [routineInto(run.id, { schedule: { kind: 'every', everyMs: DAY } })]; } };
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect(daemon.onDescribe).toBeNull();
    expect((await getTask(run.id)).phase).toBe('NEED_ACTION');
  });

  it('a source of the holds that cannot be read completes no program run, and an imported program run is still swept', async () => {
    const run = await finishedRun('run-facts-unknown');
    const imported = await finishedRun('run-imported-swept', { project: IMPORTS, marker: [PROGRAM_RUN_TAG, EXTERNAL_SESSION_IMPORT_TAG] });
    routineJobs = null;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
    expect((await getTask(run.id)).phase).toBe('NEED_ACTION');
    expect((await getTask(imported.id)).phase).toBe('COMPLETE');
  });

  it('a row touched between the sweep\'s read and its write is not completed', async () => {
    const run = await finishedRun('run-touched');
    // An old clock, so the touch below reads as a change whatever the wall clock says.
    await updateTaskRaw(run.id, { last_session_update: new Date(AUG10).toISOString() }, { leaveHeld: true });
    // A send's own write into the row (claude-code-session.ts handleSend), while the describe call was out.
    daemon.onDescribe = { id: 'run-touched', run: () => touchLastSessionUpdate(run.id) };
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect(daemon.onDescribe).toBeNull();
    const after = await getTask(run.id);
    expect(after.phase).toBe('NEED_ACTION');
    expect(after.last_session_update).not.toBe(new Date(AUG10).toISOString());
  });
});

describe('idle evidence comes only from a host that was asked about the session', () => {
  it('completes nothing without evidence from the host, then catches up once it answers', async () => {
    const run = await finishedRun('run-no-host');
    daemon.up = false;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(0);
    expect((await getTask(run.id)).phase).toBe('NEED_ACTION');
    daemon.up = true;
    expect((await importExternalSessions({ now: NOW })).completed).toBe(1);
  });

  it('a batch with more sessions than one describe answers is asked in calls under the cap, and a call that fails is no evidence', async () => {
    daemon.cap = 2;
    // Oldest first, so the fresh one is the third id the sweep asks about.
    const a = await finishedRun('run-cap-a', { lastActiveAt: AUG10 - 2 * 60_000 });
    const b = await finishedRun('run-cap-b', { lastActiveAt: AUG10 - 60_000 });
    const fresh = await finishedRun('run-cap-fresh', { lastActiveAt: AUG10 });
    daemon.activity.set('run-cap-fresh', new Date(NOW - DAY).toISOString());
    expect((await importExternalSessions({ now: NOW, limits: { describe: 2 } })).completed).toBe(2);
    expect(daemon.calls.filter((ids) => ids.some((id) => id.startsWith('run-cap-')))).toEqual([['run-cap-a', 'run-cap-b'], ['run-cap-fresh']]);
    expect((await getTask(a.id)).phase).toBe('COMPLETE');
    expect((await getTask(b.id)).phase).toBe('COMPLETE');
    expect((await getTask(fresh.id)).phase).toBe('NEED_ACTION');

    // A call that fails leaves its ids unasked: none of them is completed on the recorded clock.
    const c = await finishedRun('run-cap-c', { lastActiveAt: AUG10 - 60_000 });
    const d = await finishedRun('run-cap-d', { lastActiveAt: AUG10 });
    const e = await finishedRun('run-cap-e', { lastActiveAt: AUG10 + 60_000 });
    daemon.failFor.add('run-cap-e');
    expect((await importExternalSessions({ now: NOW + DAY, limits: { describe: 2 } })).completed).toBe(2);
    expect((await getTask(c.id)).phase).toBe('COMPLETE');
    expect((await getTask(d.id)).phase).toBe('COMPLETE');
    expect((await getTask(e.id)).phase).toBe('NEED_ACTION');
  });

  it('asks at most as many ids per call as the host\'s describe answers (external-session-scan-core.ts DESCRIBE_LIMIT)', async () => {
    // Read from the source: that file is in the host server's version hash, so the importer keeps its own copy.
    const src = await fsp.readFile(path.join(process.cwd(), 'src/providers/external-session-scan-core.ts'), 'utf8');
    const limit = Number(/const DESCRIBE_LIMIT = (\d+)/.exec(src)?.[1]);
    expect(limit).toBeGreaterThan(0);
    expect(DESCRIBE_IDS_PER_CALL).toBe(limit);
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
