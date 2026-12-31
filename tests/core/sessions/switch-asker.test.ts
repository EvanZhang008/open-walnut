/**
 * An agent that asked for an engine switch or a move, and was answered before it ended, hears once
 * when it does not happen and what became of its message (src/core/sessions/switch-asker.ts).
 * Real task, session and queue stores and the real routes; only the edges that start or stop a CLI
 * or read a host are stubbed. A move over two hosts is in task-move.test.ts; that no new way to
 * end is left out is switch-asker-guard.test.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { endKeptWork } from '../../helpers/end-kept-work.js';
import { createMockConstants } from '../../helpers/mock-constants.js';

const edges = vi.hoisted(() => ({ starts: [] as string[], fail: undefined as unknown, gate: undefined as Promise<void> | undefined, n: 0 }));
vi.mock('../../../src/constants.js', () => createMockConstants('switch-asker'));
vi.mock('../../../src/utils/process.js', () => ({ isProcessAlive: () => true, isProcessAliveAsync: async () => true }));
vi.mock('../../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class { async writeFile() { /* no host here */ } async readFileBytes() { return null; } },
}));
vi.mock('../../../src/core/transfer/daemon-transfer-client.js', () => ({
  findTranscript: async () => ({ kind: 'none' }), writeFileInParts: async () => {},
}));
vi.mock('../../../src/core/agents/host-engines.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/host-engines.js')>()), hostEngineAvailability: async () => null,
}));
vi.mock('../../../src/providers/codex-engine-source.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/providers/codex-engine-source.js')>()), codexStartRefusal: async () => null,
}));
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  readProviderSessionHistory: async () => ({ messages: [{ role: 'user', text: 'Fix the parser', timestamp: '2026-12-01T10:00:00Z' }] }),
  terminateSession: async (sid: string) => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    await updateSessionRecord(sid, { process_status: 'stopped' } as never);
    return { status: 'terminated', sessionId: sid };
  },
}));
vi.mock('../../../src/core/sessions/task-start.js', () => ({
  startSessionForTask: async (params: Record<string, unknown>) => {
    edges.starts.push(String(params.message));
    if (edges.gate) await edges.gate;
    if (edges.fail) throw edges.fail;
    const { createSessionRecord, updateSessionRecord } = await import('../../../src/core/session-tracker.js');
    const sid = `new-sid-${++edges.n}`;
    await createSessionRecord(sid, String(params.taskIdPrefix), 'Marina', '/work/repo');
    await updateSessionRecord(sid, { engine: params.engine, process_status: 'idle', messageCount: 1 } as never);
    return { started: true, sessionId: sid };
  },
}));

import { WALNUT_HOME } from '../../../src/constants.js';
// A switch reads what runs from the runner: loaded here, so its cold load (over 10 s on a busy host) is no part of the first test's wait.
import '../../../src/providers/claude-code-session.js';
import { addTask, getTask, linkSession, updateTaskRaw, _resetForTesting } from '../../../src/core/task-manager.js';
import { closeDb as closeTaskDb } from '../../../src/core/task-db.js';
import { closeDb as closeSessionDb } from '../../../src/core/session-db.js';
import { createSessionRecord, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { getStore, mutateStore } from '../../../src/core/session-queue-store.js';
import { cancelPendingSwitch, requestEngineSwitch, runEngineSwitch, runLine } from '../../../src/core/sessions/engine-switch.js';
import { tellSwitchFailed } from '../../../src/core/sessions/switch-asker.js';
import { SWITCH_PENDING_MAX_MS, resumeEngineSwitches, watchPendingSwitch } from '../../../src/core/sessions/engine-switch-watch.js';
import { ServerStoppingError, markServerStopping, resetServerStopping } from '../../../src/core/server-stopping.js';
import { __setOwnerViewForTesting } from '../../../src/core/sessions/replaced-session.js';
import { _resetSwitchFlightForTesting, inFlight } from '../../../src/core/sessions/switch-flight.js';
import { pendingHeldNotices } from '../../../src/core/sessions/held-notices.js';
import { engineSwitchV1Router } from '../../../src/web/routes/engine-switch-v1.js';

const ASKER = 'asker-sid';
let askerTask = '';

beforeEach(async () => {
  closeTaskDb(); closeSessionDb(); _resetForTesting(); _resetSessionTrackerForTesting(); _resetSwitchFlightForTesting();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  edges.starts.length = 0; edges.fail = undefined; edges.gate = undefined;
  await mutateStore((st) => { st.queues = {}; }, false, true);
  __setOwnerViewForTesting(async () => null);
  askerTask = await taskWith(ASKER, 'Parser lead');
});
afterEach(async () => {
  resetServerStopping();
  __setOwnerViewForTesting(null);
  await endKeptWork();
  closeTaskDb(); closeSessionDb();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
});

async function taskWith(sid: string, title: string, status = 'idle'): Promise<string> {
  const { task } = await addTask({ title, project: 'Marina', cwd: '/work/repo' } as never);
  await createSessionRecord(sid, task.id, 'Marina', '/work/repo');
  await updateSessionRecord(sid, { process_status: status, messageCount: 2 } as never);
  await linkSession(task.id, sid);
  return task.id;
}
/** What waits in a session's queue, as its CLI would read it. */
const inbox = async (sid: string): Promise<string[]> => ((await getStore()).queues[sid] ?? []).map((r) => r.message);
const told = async (sid = ASKER): Promise<string> => {
  await vi.waitFor(async () => expect(await inbox(sid)).toHaveLength(1), { timeout: 10_000, interval: 50 });
  return (await inbox(sid))[0];
};
const failed = (taskId: string) => vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('failed'), { timeout: 10_000, interval: 50 });
const ask = (taskId: string, extra: Record<string, unknown> = {}) =>
  requestEngineSwitch({ taskId, engine: 'codex', message: 'Run the parser tests first.', source: 'api-agent', callerSid: ASKER, ...extra });

describe('a switch that ends after its asker was answered', () => {
  it('failed in the background: told once, with why, where the task is and the message that reached nobody', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    edges.fail = new Error('the engine would not start.');
    expect((await ask(taskId, { detach: true })).state).toBe('switching');
    const note = await told();
    expect(note).toContain('outcome="switch-failed"');
    expect(note).toContain(`The switch of "Fix the parser" (${taskId}) to Codex, which you asked for, did not happen: the engine would not start. It is still on Claude.`);
    expect(note).toContain('reached nobody: "Run the parser tests first."');
    expect((await getTask(taskId)).engine_switch?.state).toBe('failed');
    // The words are not given to the old session behind the asker's back.
    expect(await inbox('worker')).toEqual([]);
  }, 20_000);

  it('one that worked says nothing', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    await ask(taskId, { detach: true });
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 10_000, interval: 50 });
    expect(await inbox(ASKER)).toEqual([]);
  }, 20_000);

  it('waited for the turn to end and then failed: told in the session its asker has by then', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    expect((await ask(taskId)).state).toBe('pending');
    await updateSessionRecord(ASKER, { archived: true, archive_reason: 'engine_switched:codex' } as never);
    await createSessionRecord('asker-next', askerTask, 'Marina', '/work/repo');
    await linkSession(askerTask, 'asker-next');
    edges.fail = new Error('the engine would not start');
    await updateSessionRecord('worker', { process_status: 'idle' } as never);
    watchPendingSwitch(taskId, 'worker');
    expect(await told('asker-next')).toContain('the engine would not start');
    expect(await inbox(ASKER)).toEqual([]);
  }, 20_000);

  it('a task that asked to switch itself is told too: it stopped its turn to wait for it', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    await ask(taskId, { callerSid: 'worker' });
    edges.fail = new Error('the engine would not start');
    await updateSessionRecord('worker', { process_status: 'idle' } as never);
    watchPendingSwitch(taskId, 'worker');
    expect(await told('worker')).toContain('outcome="switch-failed"');
  }, 20_000);

  it('waited until its limit: its asker is told now, the task\'s own session with its next turn', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    await ask(taskId);
    await updateTaskRaw(taskId, (cur) => ({ engine_switch: { ...cur.engine_switch!, at: new Date(Date.now() - SWITCH_PENDING_MAX_MS - 1).toISOString() } }), { source: 'ui' });
    watchPendingSwitch(taskId, 'worker');
    expect(await told()).toContain('still in a turn');
    await vi.waitFor(async () => {
      const held = await pendingHeldNotices('worker');
      held?.release();
      expect(held?.text ?? '').toContain('switch-expired');
    }, { timeout: 5_000, interval: 50 });
  }, 20_000);

  it('cancelled by the user: told, and that its message went to the task when it did; never told of its own cancel', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    await ask(taskId);
    await cancelPendingSwitch(taskId, { callerSid: ASKER });
    expect(await inbox(ASKER)).toEqual([]);
    await ask(taskId);
    await cancelPendingSwitch(taskId, { deliver: true });
    const note = await told();
    expect(note).toContain('the user cancelled it before it ran');
    expect(note).toContain('went to its current session');
    expect(note).not.toContain('reached nobody');
  }, 20_000);

  it('gave way to the user\'s newer pick: told, with its message', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    await ask(taskId);
    await requestEngineSwitch({ taskId, engine: 'gemini', source: 'ui', when: 'now' }).catch(() => {});
    const note = await told();
    expect(note).toContain('a newer switch the user asked for took its place');
    expect(note).toContain('reached nobody: "Run the parser tests first."');
  }, 40_000);

  it('another switch of the task began first: refused, never answered with the other one\'s result', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    let open!: () => void;
    edges.gate = new Promise<void>((r) => { open = r; });
    await ask(taskId, { detach: true, message: 'First.' });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000, interval: 20 });
    const other = { ...(await getTask(taskId)).engine_switch!, id: 'es-other', state: 'pending' as const };
    await expect(runEngineSwitch(taskId, other)).rejects.toMatchObject({ code: 'switch_in_progress' });
    open();
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.state).toBe('done'), { timeout: 10_000, interval: 50 });
  }, 20_000);

  it('an asker that is itself on the move gets it on the session it leaves, whose messages go with it', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    let open!: () => void;
    await updateSessionRecord(ASKER, { archived: true, archive_reason: 'engine_switched:claude' } as never);
    inFlight.set(askerTask, { switchId: 'es-asker', from: ASKER, work: new Promise((r) => { open = () => r({} as never); }), maxMs: 60_000, move: true });
    edges.fail = new Error('the engine would not start');
    await runEngineSwitch(taskId, { id: 'es-w', state: 'pending', at: new Date().toISOString(), from_session_id: 'worker', to: { engine: 'codex' }, by: `task:${askerTask}` })
      .catch((err: unknown) => tellSwitchFailed(taskId, { id: 'es-w', state: 'pending', at: '', from_session_id: 'worker', to: { engine: 'codex' }, by: `task:${askerTask}` }, err));
    expect(await told()).toContain('the engine would not start');
    inFlight.delete(askerTask);
    open();
  }, 20_000);

  it('a team\'s members wait in line, on record: run one by one when their place comes, never by a resume pass meanwhile', async () => {
    const [a, b] = [await taskWith('worker', 'Fix the parser'), await taskWith('worker-2', 'Fix the lexer')];
    const line = [];
    for (const taskId of [a, b]) line.push({ taskId, switchId: (await ask(taskId, { inLine: true })).switchId });
    for (const id of [a, b]) expect((await getTask(id)).engine_switch).toMatchObject({ state: 'pending', in_line: true });
    // The pass counts what it takes up: none of these.
    expect(await resumeEngineSwitches()).toBe(0);
    expect(edges.starts).toEqual([]);
    // Two hours in line are no wait for a turn: the count starts when its place comes.
    await updateTaskRaw(b, (cur) => ({ engine_switch: { ...cur.engine_switch!, at: new Date(Date.now() - SWITCH_PENDING_MAX_MS - 1).toISOString() } }), { source: 'ui' });
    await updateSessionRecord('worker-2', { process_status: 'running' } as never);
    edges.fail = new Error('the engine would not start');
    const asked = new Date().toISOString();
    await runLine(line);
    expect(await inbox(ASKER)).toHaveLength(1);
    const waits = (await getTask(b)).engine_switch!;
    expect(waits.state).toBe('pending');
    expect(waits.in_line).toBeUndefined();
    expect(waits.at >= asked).toBe(true);
    // One already over never runs again.
    await runLine([line[0]]);
    expect(edges.starts).toHaveLength(1);
  }, 30_000);

  it('a restart that ends a team\'s line leaves none behind: the next server runs them one by one, each failure told once', async () => {
    const ids = [await taskWith('worker', 'Fix the parser'), await taskWith('worker-2', 'Fix the lexer')];
    for (const taskId of ids) await ask(taskId, { inLine: true });
    // The server that held the line is gone, its records are not.
    _resetSwitchFlightForTesting();
    let open!: () => void;
    edges.gate = new Promise<void>((r) => { open = r; });
    edges.fail = new Error('the engine would not start');
    await resumeEngineSwitches();
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000, interval: 20 });
    // Another pass while the first one runs takes nobody out of the line.
    expect(await resumeEngineSwitches()).toBe(0);
    expect((await getTask(ids[1])).engine_switch).toMatchObject({ state: 'pending', in_line: true });
    open();
    for (const id of ids) await failed(id);
    await vi.waitFor(async () => expect(await inbox(ASKER)).toHaveLength(2), { timeout: 10_000, interval: 50 });
    await endKeptWork();
    expect(await inbox(ASKER)).toHaveLength(2);
    expect(edges.starts).toHaveLength(2);
  }, 30_000);

  it('cut by this server\'s stop: nothing is said, the next boot runs it again', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    let cut!: () => void;
    edges.gate = new Promise<void>((r) => { cut = r; });
    await ask(taskId, { detach: true });
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000, interval: 20 });
    markServerStopping();
    edges.fail = new ServerStoppingError('the server stops');
    cut();
    await vi.waitFor(async () => expect((await getTask(taskId)).engine_switch?.interrupted).toBeTruthy(), { timeout: 10_000, interval: 50 });
    await endKeptWork();
    expect(await inbox(ASKER)).toEqual([]);
  }, 20_000);
});

describe('POST /tasks/:id/switch-engine', () => {
  const app = () => { const a = express(); a.use(express.json()); a.use(engineSwitchV1Router); return a; };
  const post = (taskId: string, body: Record<string, unknown>) => request(app()).post(`/tasks/${taskId}/switch-engine`)
    .set('x-walnut-caller-sid', ASKER).send({ engine: 'codex', text: 'Run the parser tests first.', ...body });

  it('a failure after the wait ran out is told; one the call answers is not told again', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    let open!: () => void;
    edges.gate = new Promise<void>((r) => { open = r; });
    edges.fail = new Error('the engine would not start');
    expect((await post(taskId, { wait_ms: 1 })).status).toBe(202);
    expect(await inbox(ASKER)).toEqual([]);
    open();
    expect(await told()).toContain('did not happen: the engine would not start.');
    await failed(taskId);

    await mutateStore((st) => { st.queues = {}; }, false, true);
    expect((await post(taskId, {})).status).toBe(502);
    expect(await inbox(ASKER)).toEqual([]);
  }, 30_000);

  it('names no way for the conversation, so it takes the default one, as every page\'s own switch or move does', async () => {
    const { saveConfig, getConfig } = await import('../../../src/core/config-manager.js');
    await saveConfig({ ...(await getConfig()), experimental: { move_summary_first: true } } as never);
    const taskId = await taskWith('worker', 'Fix the parser');
    await post(taskId, {});
    expect((await getTask(taskId)).engine_switch).toMatchObject({ state: 'done', carry: 'summary' });
    // A new route or socket call that switches a task and leaves the default out would take the whole text again.
    const routes = path.resolve(import.meta.dirname, '../../../src/web/routes');
    const askers = (await fsp.readdir(routes)).filter((f) => f.endsWith('.ts'));
    const texts = await Promise.all(askers.map(async (f) => ({ f, text: await fsp.readFile(path.join(routes, f), 'utf8') })));
    const asking = texts.filter(({ text }) => /\brequestEngineSwitch\(/.test(text));
    expect(asking.map(({ f }) => f)).toEqual(expect.arrayContaining(['engine-switch-v1.ts', 'session-chat.ts', 'task-move-v1.ts']));
    expect(asking.filter(({ text }) => !/\bdefaultCarry\(\)/.test(text)).map(({ f }) => f)).toEqual([]);
  }, 30_000);

  it('the message an earlier ask left, carried by this one, is named when both reached nobody', async () => {
    const taskId = await taskWith('worker', 'Fix the parser', 'running');
    expect((await post(taskId, { text: 'Keep these words.' })).body.state).toBe('pending');
    await updateSessionRecord('worker', { process_status: 'idle' } as never);
    let open!: () => void;
    edges.gate = new Promise<void>((r) => { open = r; });
    edges.fail = new Error('the engine would not start');
    expect((await post(taskId, { text: '', when: 'now', wait_ms: 1 })).status).toBe(202);
    await vi.waitFor(() => expect(edges.starts).toHaveLength(1), { timeout: 10_000, interval: 20 });
    open();
    expect(await told()).toContain('reached nobody: "Keep these words."');
  }, 30_000);

  it('a refusal that comes after the wait, before the switch began, is told too', async () => {
    const taskId = await taskWith('worker', 'Fix the parser');
    expect((await post(taskId, { wait_ms: 0, engine: 'claude' })).status).toBeGreaterThanOrEqual(202);
    // Answered as a refusal or told as one: never neither.
    const again = await post(taskId, { wait_ms: 0, engine: 'claude' });
    if (again.status === 202) await vi.waitFor(async () => expect((await inbox(ASKER)).length).toBeGreaterThan(0), { timeout: 5_000, interval: 50 });
    else expect(again.body.code).toBe('same_engine');
  }, 20_000);
});
