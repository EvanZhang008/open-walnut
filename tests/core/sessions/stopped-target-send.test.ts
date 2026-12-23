/**
 * A task_send to a task whose session stands on an error (sessions/stopped-target.ts), through the one
 * send entry point: the answer says since when and why; a request goes to the nearest working task
 * above, and the stopped one never gets it; every one above stopped, it is queued as before and the
 * machine-stop watch is told (reportChainStopped). Collaborators are mocked at their seams, the
 * request ledger is the real one against a temp WALNUT_HOME.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-stopped-target-send'));

let sessions: import('../../../src/core/types.js').SessionRecord[] = [];
let tasks: Array<{ id: string; title: string; parent_task_id?: string; phase?: string; org_role?: 'main' | 'lead' }> = [];
let flagOn = true;

vi.mock('../../../src/core/session-tracker.js', () => ({
  listSessions: async () => sessions,
  sessionStoreView: async () => sessions,
  sessionRowsWhere: async (keep: (s: unknown) => boolean) => sessions.filter(keep),
  cloneSession: (s: object) => ({ ...s }),
  getSessionByClaudeId: async (sid: string) => sessions.find((s) => s.claudeSessionId === sid) ?? null,
  getSessionsForTask: async (taskId: string) => sessions.filter((s) => s.taskId === taskId),
  isEnvironmentSession: () => false,
  isListableSession: () => true,
}));

vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => {
    const t = tasks.find((x) => x.id === id);
    if (!t) throw new Error(`No task found: ${id}`);
    return t;
  },
  listTasks: async () => tasks,
  taskStoreSnapshot: async () => [...tasks],
  listTasksByIds: async (ids: string[]) => tasks.filter((t) => ids.includes(t.id)),
}));

vi.mock('../../../src/core/router/context-sharing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/router/context-sharing.js')>()),
  mayShareTaskContext: async () => true,
}));

const sendMessageToSession = vi.fn();
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: (...args: unknown[]) => sendMessageToSession(...args),
  enqueueMessage: vi.fn(async () => ({ id: 'qm-parked' })),
  getQueue: async () => [],
}));

vi.mock('../../../src/core/config-manager.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../src/core/config-manager.js')>();
  return {
    ...real,
    getConfig: async () => ({ ...(await real.getConfig()), experimental: { stopped_target_goes_up: flagOn } }),
    experimentalConfig: async () => ({ experimental: { stopped_target_goes_up: flagOn } }),
  };
});

const reportChainStopped = vi.fn();
vi.mock('../../../src/core/sessions/machine-stop.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/machine-stop.js')>()),
  reportChainStopped: (...args: unknown[]) => reportChainStopped(...args),
}));

// Walnut continues none of these turns here (the guard test covers each wait's own rule).
vi.mock('../../../src/core/sessions/turn-run.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/core/sessions/turn-run.js')>()),
  turnRunOf: async () => ({ attempts: [], wait: null, stop: null, waits: [], stops: [] }),
}));

import { performSessionSend } from '../../../src/core/sessions/session-send-core.js';
import { REQUESTS_FILE, getSessionRequest } from '../../../src/core/session-requests.js';
import type { SessionRecord } from '../../../src/core/types.js';

const SINCE = '2026-12-22T07:48:00.000Z';
/** A fresh sender per test: the peer throttle is the module's own and counts every send. */
let SENDER = 'sess-sender-0';
let senders = 0;
// A cause of the machine (machine-stop-model.ts causeOf), so a request to it goes up.
const REASON = 'API Error: 400 Claude Code 2.1.322 is too old for this model: version 2.1.323 or newer is required';

function rec(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: id, taskId: '', project: '', process_status: 'idle', mode: 'default', provider: 'cli',
    startedAt: SINCE, lastActiveAt: SINCE, messageCount: 0, ...over,
  } as SessionRecord;
}
const down = (id: string, taskId: string) => rec(id, { taskId, process_status: 'error', errorMessage: REASON, statusUpdatedAt: SINCE });

const queuedTo = () => sendMessageToSession.mock.calls.map((c) => c[0] as string);
const queuedText = (n = 0) => {
  const [, busText, opts] = sendMessageToSession.mock.calls[n] as [string, string, Record<string, unknown>];
  return (opts?.enqueueMessage as string | undefined) ?? busText;
};

beforeEach(() => {
  SENDER = `sess-sender-${++senders}`;
  fs.rmSync(REQUESTS_FILE, { force: true });
  flagOn = true;
  sendMessageToSession.mockReset();
  sendMessageToSession.mockResolvedValue({ id: 'qm-dispatched' });
  reportChainStopped.mockReset();
  reportChainStopped.mockResolvedValue({ told: true, stopIds: ['ms-1'] });
  // A sender beside the target, under one lead, under Main.
  tasks = [
    { id: 'task-sender', title: 'Sender', parent_task_id: 'task-lead', phase: 'IN_PROGRESS' },
    { id: 'task-target', title: 'Target', parent_task_id: 'task-lead', phase: 'IN_PROGRESS' },
    { id: 'task-lead', title: 'Lead', parent_task_id: 'task-vp', phase: 'IN_PROGRESS' },
    { id: 'task-vp', title: 'VP', phase: 'IN_PROGRESS', org_role: 'lead' },
    { id: 'task-main', title: 'Main', phase: 'IN_PROGRESS', org_role: 'main' },
  ];
  // The target stopped on this machine; the ones above run on another, so they still work.
  sessions = [
    rec(SENDER, { taskId: 'task-sender', title: 'Sender', host: 'devbox' }),
    down('sess-target', 'task-target'),
    rec('sess-lead', { taskId: 'task-lead', title: 'Lead', host: 'devbox' }),
    rec('sess-vp', { taskId: 'task-vp', title: 'VP', host: 'devbox' }),
    rec('sess-main', { taskId: 'task-main', title: 'Main', host: 'devbox' }),
  ];
});

describe('a request to a stopped task', () => {
  it('goes to the nearest working task above, and the stopped one never gets it', async () => {
    const result = await performSessionSend({ to: 'task-target', text: 'run the trunk tests', callerSid: SENDER, expectReply: true });

    expect(queuedTo()).toEqual(['sess-lead']);
    expect(result.targetTaskId).toBe('task-lead');
    expect(result.stoppedTarget).toMatchObject({
      taskId: 'task-target', sessionId: 'sess-target', since: SINCE, reason: REASON, outcome: 'hand_up',
      handedTo: { taskId: 'task-lead', sessionId: 'sess-lead' },
    });
    // The lead reads why it got it, and the sender's request is owed by the lead.
    expect(queuedText()).toContain('This message was sent to "Target" (task-target)');
    expect(queuedText()).toContain('run the trunk tests');
    const request = await getSessionRequest(result.requestId!);
    expect(request).toMatchObject({ fromSessionId: SENDER, toSessionId: 'sess-lead', toTaskId: 'task-lead' });
    expect(reportChainStopped).not.toHaveBeenCalled();
  });

  it('the same words to two stopped tasks under one lead both go up: the throttle counts the task each names', async () => {
    tasks.push({ id: 'task-target-2', title: 'Target 2', parent_task_id: 'task-lead', phase: 'IN_PROGRESS' });
    sessions.push(down('sess-target-2', 'task-target-2'));
    await performSessionSend({ to: 'task-target', text: 'the same words', callerSid: SENDER, expectReply: true });
    await performSessionSend({ to: 'task-target-2', text: 'the same words', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-lead', 'sess-lead']);
  });

  it('goes past a stopped lead to the VP', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === 'sess-lead' ? down('sess-lead', 'task-lead') : s));
    const result = await performSessionSend({ to: 'task-target', text: 'decide this', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-vp']);
    expect(result.stoppedTarget?.passed?.map((p) => p.taskId)).toEqual(['task-lead']);
  });

  it('a question up to a stopped lead goes to the working one above it', async () => {
    const result = await performSessionSend({ to: 'task-lead', text: 'please decide', callerSid: SENDER, expectReply: true });
    // The lead works here: nothing changes.
    expect(result.stoppedTarget).toBeUndefined();
    sessions = sessions.map((s) => (s.claudeSessionId === 'sess-lead' ? down('sess-lead', 'task-lead') : s));
    sendMessageToSession.mockClear();
    const up = await performSessionSend({ to: 'task-lead', text: 'please decide again', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-vp']);
    expect(up.requestId).toBeTruthy();
  });

  it('every one above stopped too: queued for the target as before, and the user told once by the machine-stop watch', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === SENDER ? s : down(s.claudeSessionId, s.taskId)));
    const result = await performSessionSend({ to: 'task-target', text: 'run the trunk tests', callerSid: SENDER, expectReply: true, title: 'Trunk tests' });

    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'all_stopped', userTold: true });
    expect(reportChainStopped).toHaveBeenCalledTimes(1);
    expect(reportChainStopped.mock.calls[0]![0]).toEqual({
      sessionIds: ['sess-target', 'sess-lead', 'sess-vp', 'sess-main'],
      request: { id: result.requestId, toTaskId: 'task-target', fromTaskId: 'task-sender', title: 'Trunk tests' },
    });
  });

  it('the watch could not be told: the send still goes, and says so', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === SENDER ? s : down(s.claudeSessionId, s.taskId)));
    reportChainStopped.mockRejectedValue(new Error('watch down'));
    const result = await performSessionSend({ to: 'task-target', text: 'x', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'all_stopped', userTold: 'unknown' });
  });

  it('the sender is the nearest working one above: queued as before, the sender told', async () => {
    tasks = tasks.map((t) => (t.id === 'task-target' ? { ...t, parent_task_id: 'task-sender' } : t));
    const result = await performSessionSend({ to: 'task-target', text: 'do it', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'sender_is_next', since: SINCE });
  });

  it('with the switch off the sender is told, and nothing moves', async () => {
    flagOn = false;
    const result = await performSessionSend({ to: 'task-target', text: 'do it with the switch off', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'told', since: SINCE, reason: REASON });
  });

  it('with the switch off, a stopped chain still tells the user', async () => {
    flagOn = false;
    sessions = sessions.map((s) => (s.claudeSessionId === SENDER ? s : down(s.claudeSessionId, s.taskId)));
    const result = await performSessionSend({ to: 'task-target', text: 'stopped chain, switch off', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'all_stopped', userTold: true });
    expect(reportChainStopped).toHaveBeenCalledTimes(1);
  });

  it('a slow watch does not hold the answer past its wait', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === SENDER ? s : down(s.claudeSessionId, s.taskId)));
    // The watch never answers: a send that waited for it would never return.
    reportChainStopped.mockImplementation(() => new Promise(() => {}));
    const result = await performSessionSend({ to: 'task-target', text: 'a slow watch', callerSid: SENDER, expectReply: true });
    expect(result.stoppedTarget).toMatchObject({ outcome: 'all_stopped', userTold: 'unknown' });
  });

  it('a plain turn error moves nothing: the message starts a new turn there', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === 'sess-target'
      ? rec('sess-target', { taskId: 'task-target', process_status: 'error', errorMessage: 'API Error: 500', statusUpdatedAt: SINCE }) : s));
    const result = await performSessionSend({ to: 'task-target', text: 'after a blip', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toMatchObject({ outcome: 'told', cause: 'error' });
  });

  it.each([
    ['a restart by task_start', { replyKind: 'start' as const }],
    ['a forced send', { force: true, reason: 'it must act again' }],
  ])('%s stays with its target', async (_name, extra) => {
    const result = await performSessionSend({ to: 'task-target', text: `stays: ${_name}`, callerSid: SENDER, expectReply: true, ...extra });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget?.outcome).toBe('told');
  });

  it('a send by session id stays with that session', async () => {
    const result = await performSessionSend({ to: 'sess-target', text: 'by session id', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget?.outcome).toBe('told');
  });

  it('a note held for later tells its sender too', async () => {
    const result = await performSessionSend({ to: 'task-target', text: 'a quiet fyi', callerSid: SENDER, expectReply: false, wake: false });
    expect(result.delivery).toBe('held');
    expect(result.stoppedTarget).toMatchObject({ outcome: 'told', since: SINCE });
  });

  it.each([['expect_reply=false', 'task-target'], ['a note up the org', 'task-lead']])('%s goes up too, and still asks for no reply', async (how, to) => {
    const lead = to === 'task-lead';
    if (lead) sessions = sessions.map((s) => (s.claudeSessionId === 'sess-lead' ? down('sess-lead', 'task-lead') : s));
    const result = await performSessionSend({ to, text: `please decide: ${how}`, callerSid: SENDER, ...(lead ? {} : { expectReply: false }) });
    expect(queuedTo()).toEqual([lead ? 'sess-vp' : 'sess-lead']);
    expect(result.requestId).toBeUndefined();
    expect(result.stoppedTarget?.outcome).toBe('hand_up');
    expect(queuedText()).toContain('It asks for no reply.');
  });

  it('a working target: no word about stops', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === 'sess-target' ? rec('sess-target', { taskId: 'task-target' }) : s));
    const result = await performSessionSend({ to: 'task-target', text: 'do it while it works', callerSid: SENDER, expectReply: true });
    expect(queuedTo()).toEqual(['sess-target']);
    expect(result.stoppedTarget).toBeUndefined();
  });
});
