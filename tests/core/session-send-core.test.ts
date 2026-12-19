/**
 * Unit pins for the one send entry point (core/sessions/session-send-core.ts).
 *
 * Three behaviors carry real blast radius, so each has its own group below:
 *
 *  1. Target resolution is a LADDER (exact id → task handle → id prefix → title
 *     substring) whose whole point is that an ambiguous handle is refused rather
 *     than guessed. A confident wrong answer here delivers someone's message to
 *     the wrong CLI, so every rung asserts both the hit and the refusal shape.
 *  2. Who is speaking decides whether the text is WRAPPED and throttled. The
 *     human's own words go through verbatim; a session's (or an unidentified
 *     process's) words ride in a `<walnut-message kind="peer-note">` envelope,
 *     whose body escaping is what stops text from forging "your user says…"
 *     inside another session's stdin.
 *  3. The expect_reply / in_reply_to loop settles the ledger row BEFORE it
 *     delivers anything, and only the request's target may close it.
 *
 * Collaborators are mocked at their module seams (session registry, task
 * lookup, durable queue); the request ledger is the REAL one against a temp
 * WALNUT_HOME, so the settle-then-deliver order can be observed on disk.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-send-core'));

const listSessions = vi.fn();
const getSessionByClaudeId = vi.fn();
const getSessionsForTask = vi.fn();
vi.mock('../../src/core/session-tracker.js', () => ({
  listSessions: (...args: unknown[]) => listSessions(...args),
  // The fork rung reads the store's own rows (reply-routing.ts); the same list here.
  sessionStoreView: (...args: unknown[]) => listSessions(...args),
  // The send target ladder reads the rows it keeps and copies the one it hands out (session-send-core.ts).
  sessionRowsWhere: async (keep: (s: unknown) => boolean) => ((await listSessions()) as Array<Record<string, unknown>>).filter(keep),
  cloneSession: (s: object) => ({ ...s }),
  getSessionByClaudeId: (...args: unknown[]) => getSessionByClaudeId(...args),
  getSessionsForTask: (...args: unknown[]) => getSessionsForTask(...args),
  isEnvironmentSession: (s: { type?: string }) => s.type === 'triage' || s.type === 'hook' || s.type === 'cron',
  // Reply routing (reply-routing.ts) filters candidate destinations with this.
  isListableSession: (s: { lane?: string; type?: string }) =>
    !s.lane && s.type !== 'triage' && s.type !== 'hook' && s.type !== 'cron',
}));

const getTask = vi.fn();
vi.mock('../../src/core/task-manager.js', () => ({
  getTask: (...args: unknown[]) => getTask(...args),
  listTasks: async () => tasks,
  taskStoreSnapshot: async () => [...tasks],
  listTasksByIds: async (ids: string[]) => tasks.filter((t) => ids.includes(t.id)),
}));

// Inject the mocked stores because concurrent dynamic imports can bypass these module factories.
vi.mock('../../src/core/router/context-sharing.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/router/context-sharing.js')>();
  const { readRouterAreas } = await import('../../src/core/router/areas.js');
  const deps: import('../../src/core/router/context-sharing.js').ContextSharingDeps = {
    readAreas: (home) => readRouterAreas(home),
    getTask: (id) => getTask(id),
    sessionsForTask: (taskId) => getSessionsForTask(taskId),
  };
  return {
    ...real,
    mayShareTaskContext: (from: string, to: string | undefined, given?: typeof deps) =>
      real.mayShareTaskContext(from, to, given ?? deps),
  };
});

const sendMessageToSession = vi.fn();
const enqueueMessage = vi.fn();
const getQueue = vi.fn();
vi.mock('../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: (...args: unknown[]) => sendMessageToSession(...args),
  enqueueMessage: (...args: unknown[]) => enqueueMessage(...args),
  getQueue: (...args: unknown[]) => getQueue(...args),
}));

import {
  SendError,
  performSessionSend,
  resolveCaller,
  resolveSendTarget,
} from '../../src/core/sessions/session-send-core.js';
import { PEER_PENDING_CAP, PEER_REPEAT_REFUSAL, isRepeatRefusal, isSameMessageRefusal } from '../../src/core/peers/peer-throttle.js';
import { parseWalnutMessage } from '../../src/core/peers/walnut-message-tag.js';
import { notePluginName } from '../../src/core/plugins/plugin-caller.js';
import { parseSessionEnvelopes } from '../../src/lib/history-session-envelope.js';
import { REQUESTS_FILE, getSessionRequest, settleNotified } from '../../src/core/session-requests.js';
import type { SessionRecord } from '../../src/core/types.js';

const NOW = new Date().toISOString();

function rec(claudeSessionId: string, overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId,
    taskId: '',
    project: '',
    process_status: 'idle',
    mode: 'default',
    provider: 'cli',
    startedAt: NOW,
    lastActiveAt: NOW,
    messageCount: 0,
    ...overrides,
  } as SessionRecord;
}

/** The in-memory session registry every mocked tracker call reads. */
let sessions: SessionRecord[] = [];
/** Tasks the stand-in getTask can resolve (same contract as the real one). */
let tasks: Array<{
  id: string; title: string; session_id?: string; parent_task_id?: string; phase?: string;
  org_role?: 'main' | 'lead'; project?: string; org_leads?: string[];
}> = [];

// A missing task fails the context boundary closed; message fixtures must include their tasks.
function addOrdinaryTasksForSessions(): void {
  for (const s of sessions) {
    if (!s.taskId || tasks.some((t) => t.id === s.taskId)) continue;
    tasks.push({ id: s.taskId, title: s.title ?? '', phase: 'IN_PROGRESS' });
  }
}

/** Grabs the (sid, busText, opts) of the Nth sendMessageToSession call. */
function dispatched(n = 0): { sid: string; busText: string; opts: Record<string, unknown> } {
  const [sid, busText, opts] = sendMessageToSession.mock.calls[n] as [string, string, Record<string, unknown>];
  return { sid, busText, opts: opts ?? {} };
}

/** What the CLI actually reads: the enqueue text, or the bus text when equal. */
function deliveredText(n = 0): string {
  const { busText, opts } = dispatched(n);
  return (opts.enqueueMessage as string | undefined) ?? busText;
}

async function expectSendError(
  p: Promise<unknown>,
  code: string,
  statusCode?: number,
): Promise<SendError> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, `expected SendError(${code})`).toBeInstanceOf(SendError);
  const sendErr = err as SendError;
  expect(sendErr.code).toBe(code);
  if (statusCode !== undefined) expect(sendErr.statusCode).toBe(statusCode);
  return sendErr;
}

beforeEach(() => {
  fs.rmSync(REQUESTS_FILE, { force: true });
  sessions = [];
  tasks = [];
  listSessions.mockReset();
  getSessionByClaudeId.mockReset();
  getSessionsForTask.mockReset();
  getTask.mockReset();
  sendMessageToSession.mockReset();
  enqueueMessage.mockReset();
  getQueue.mockReset();

  listSessions.mockImplementation(async () => sessions);
  getSessionByClaudeId.mockImplementation(async (sid: string) =>
    sessions.find((s) => s.claudeSessionId === sid) ?? null);
  getSessionsForTask.mockImplementation(async (taskId: string) =>
    sessions.filter((s) => s.taskId === taskId));
  // Same contract as the real getTask: exact id, else unique prefix, else throw.
  getTask.mockImplementation(async (handle: string) => {
    const hits = tasks.filter((t) => t.id === handle || t.id.startsWith(handle));
    if (hits.length === 0) throw new Error(`No task found: ${handle}`);
    if (hits.length > 1 && !tasks.some((t) => t.id === handle)) {
      throw new Error(`Ambiguous ID prefix "${handle}" matches ${hits.length} tasks`);
    }
    return hits.find((t) => t.id === handle) ?? hits[0];
  });
  sendMessageToSession.mockResolvedValue({ id: 'qm-dispatched' });
  enqueueMessage.mockResolvedValue({ id: 'qm-parked' });
  getQueue.mockResolvedValue([]);
});

describe('resolveSendTarget — the handle ladder', () => {
  it('takes an exact session id first', async () => {
    sessions = [rec('sess-aaaa-1111'), rec('sess-bbbb-2222')];

    const resolved = await resolveSendTarget('sess-aaaa-1111');
    expect(resolved.session.claudeSessionId).toBe('sess-aaaa-1111');
    expect(resolved.taskId).toBeUndefined();
    // An exact id never consults the task store.
    expect(getTask).not.toHaveBeenCalled();
  });

  it('accepts a unique session-id prefix of at least 4 characters', async () => {
    sessions = [rec('sess-aaaa-1111'), rec('other-bbbb-2222')];

    const resolved = await resolveSendTarget('sess');
    expect(resolved.session.claudeSessionId).toBe('sess-aaaa-1111');
  });

  it('refuses an ambiguous prefix instead of picking one', async () => {
    sessions = [
      rec('sess-aaaa-1111', { title: 'Alpha', host: 'devbox' }),
      rec('sess-bbbb-2222', { title: 'Beta' }),
    ];

    const err = await expectSendError(resolveSendTarget('sess'), 'ambiguous_target', 400);
    const candidates = err.detail?.candidates as Array<{ shortId: string; title: string | null; host: string }>;
    expect(candidates).toHaveLength(2);
    expect(candidates.map((c) => c.shortId)).toEqual(['sess-aaa', 'sess-bbb']);
    // A record with no host is labeled 'local', not left blank.
    expect(candidates[1].host).toBe('local');
  });

  it('resolves a task handle to its live session and carries the task id', async () => {
    tasks = [{ id: 'task-1234abcd', title: 'Run the migration' }];
    sessions = [
      rec('sess-task-1', { taskId: 'task-1234abcd', lastActiveAt: '2026-08-01T00:00:00Z' }),
      rec('sess-task-2', { taskId: 'task-1234abcd', lastActiveAt: '2026-08-20T00:00:00Z' }),
    ];

    const resolved = await resolveSendTarget('task-1234abcd');
    // Two live rows for one task → the most recently active wins.
    expect(resolved.session.claudeSessionId).toBe('sess-task-2');
    expect(resolved.taskId).toBe('task-1234abcd');
  });

  it('prefers the current task slot over activity in an older run', async () => {
    tasks = [{ id: 'task-1234abcd', title: 'Run the migration', session_id: 'sess-current' }];
    sessions = [rec('sess-current', { taskId: 'task-1234abcd', lastActiveAt: '2026-08-01T00:00:00Z' }),
      rec('sess-old', { taskId: 'task-1234abcd', lastActiveAt: '2026-08-20T00:00:00Z' })];
    expect((await resolveSendTarget('task-1234abcd')).session.claudeSessionId).toBe('sess-current');
  });

  it('409s a task that exists but has no live session, naming the task', async () => {
    tasks = [{ id: 'task-1234abcd', title: 'Run the migration' }];
    sessions = [rec('sess-unrelated', { taskId: 'task-other' })];

    const err = await expectSendError(resolveSendTarget('task-1234abcd'), 'task_has_no_session', 409);
    expect(err.detail).toEqual({ taskId: 'task-1234abcd' });
    expect(err.message).toContain('task_start');
  });

  it('treats an archived session as no session for a task handle', async () => {
    tasks = [{ id: 'task-1234abcd', title: 'Run the migration' }];
    sessions = [rec('sess-task-1', { taskId: 'task-1234abcd', archived: true })];

    await expectSendError(resolveSendTarget('task-1234abcd'), 'task_has_no_session', 409);
  });

  it('propagates an ambiguous task prefix as ambiguous_target', async () => {
    tasks = [{ id: 'task-1111', title: 'One' }, { id: 'task-2222', title: 'Two' }];

    const err = await expectSendError(resolveSendTarget('task-'), 'ambiguous_target', 400);
    expect(err.message).toContain('Ambiguous ID prefix');
  });

  it('accepts a unique case-insensitive title substring', async () => {
    sessions = [
      rec('sess-aaaa-1111', { title: 'Migration Worker' }),
      rec('sess-bbbb-2222', { title: 'Docs cleanup' }),
    ];

    const resolved = await resolveSendTarget('migration');
    expect(resolved.session.claudeSessionId).toBe('sess-aaaa-1111');
  });

  it('refuses an ambiguous title substring', async () => {
    sessions = [
      rec('sess-aaaa-1111', { title: 'Migration worker A' }),
      rec('sess-bbbb-2222', { title: 'Migration worker B' }),
    ];

    const err = await expectSendError(resolveSendTarget('migration'), 'ambiguous_target', 400);
    expect((err.detail?.candidates as unknown[])).toHaveLength(2);
  });

  it('404s a handle that matches nothing', async () => {
    sessions = [rec('sess-aaaa-1111', { title: 'Migration worker' })];

    const err = await expectSendError(resolveSendTarget('nothing-like-this'), 'unknown_target', 404);
    expect(err.message).toContain('nothing-like-this');
  });
});

describe('resolveSendTarget: the printed `Title [8hex]` handle', () => {
  const SID = '9f3a2c1d-4b7e-4c1a-9d2e-0f1a2b3c4d5e';

  beforeEach(() => {
    sessions = [
      rec(SID, { title: 'Fix auth fixture' }),
      rec('bbbb1111-2222-3333', { title: 'Docs cleanup' }),
    ];
  });

  it('accepts the handle exactly as an envelope printed it', async () => {
    const resolved = await resolveSendTarget('Fix auth fixture [9f3a2c1d]');
    expect(resolved.session.claudeSessionId).toBe(SID);
  });

  it('accepts a bare bracketed prefix, and tolerates trailing spaces', async () => {
    expect((await resolveSendTarget('[9f3a2c1d]')).session.claudeSessionId).toBe(SID);
    expect((await resolveSendTarget('[9f3a]')).session.claudeSessionId).toBe(SID);
    expect((await resolveSendTarget('Fix auth fixture [9f3a]   ')).session.claudeSessionId).toBe(SID);
  });

  it('never consults tasks or titles for a bracketed handle', async () => {
    tasks = [{ id: '9f3a2c1d', title: 'A task whose id looks like the hex' }];

    const resolved = await resolveSendTarget('Fix auth fixture [9f3a2c1d]');
    expect(resolved.session.claudeSessionId).toBe(SID);
    // The bracketed hex IS a session id, so the task store is never asked and
    // the printed title never becomes a substring search of its own.
    expect(resolved.taskId).toBeUndefined();
    expect(getTask).not.toHaveBeenCalled();
  });

  it('refuses a bracketed prefix that matches two sessions', async () => {
    sessions.push(rec('9f3a2c1d-9999-8888', { title: 'Other session, same prefix' }));

    const err = await expectSendError(
      resolveSendTarget('Fix auth fixture [9f3a]'), 'ambiguous_target', 400);
    expect((err.detail?.candidates as unknown[])).toHaveLength(2);
  });

  it('404s a bracketed handle nothing matches', async () => {
    await expectSendError(resolveSendTarget('Gone session [deadbeef]'), 'unknown_target', 404);
  });

  it('falls through to the title ladder when a bracketed hex WORD names no session', async () => {
    sessions = [rec('cccc1111-2222', { title: 'css [fade] transitions' })];
    // "fade" is all hex letters, but no session id starts with it: the brackets
    // belong to the title, so a title match must still win over a hard 404.
    const resolved = await resolveSendTarget('css [fade]');
    expect(resolved.session.claudeSessionId).toBe('cccc1111-2222');
  });

  it('accepts a printed handle for a provider-issued (non-hex) session id', async () => {
    sessions = [rec('sess-tar-provider-issued', { title: 'ACP session' })];
    const resolved = await resolveSendTarget('ACP session [sess-tar]');
    expect(resolved.session.claudeSessionId).toBe('sess-tar-provider-issued');
  });

  it('leaves a title that merely CONTAINS brackets to the title ladder', async () => {
    sessions = [rec('cccc1111-2222', { title: 'Report [draft] cleanup' })];
    // Not a handle: the bracket content is not hex at the end of the string.
    const resolved = await resolveSendTarget('report [draft]');
    expect(resolved.session.claudeSessionId).toBe('cccc1111-2222');
  });
});

describe('resolveCaller', () => {
  it('classifies no sid as the human, a tracked sid as that session, anything else as external', async () => {
    sessions = [rec('sess-caller-1', { title: 'Caller' })];

    expect(await resolveCaller(undefined)).toEqual({ kind: 'human' });
    expect(await resolveCaller('   ')).toEqual({ kind: 'human' });

    const asSession = await resolveCaller('sess-caller-1');
    expect(asSession.kind).toBe('session');
    expect(asSession.kind === 'session' && asSession.record.title).toBe('Caller');

    expect(await resolveCaller('external')).toEqual({ kind: 'external' });
    expect(await resolveCaller('sess-not-tracked')).toEqual({ kind: 'external' });
  });
});

describe('performSessionSend — who is speaking decides the envelope', () => {
  it('delivers the human own words BARE and untouched by the throttle', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];

    const result = await performSessionSend({ to: 'sess-target-1', text: '  do the thing  ' });

    expect(result).toEqual({
      delivery: 'queued',
      targetSessionId: 'sess-target-1',
      targetTitle: 'Target',
      // The resolved target in the shape `to` accepts back.
      target: { handle: 'Target [sess-tar]', sessionId: 'sess-target-1' },
      messageId: 'qm-dispatched',
    });
    const { sid, busText, opts } = dispatched();
    expect(sid).toBe('sess-target-1');
    expect(busText).toBe('do the thing');
    expect(opts.source).toBe('cli');
    // No separate enqueue text = nothing was wrapped around the human words.
    expect(opts.enqueueMessage).toBeUndefined();
    // The human path never consults the peer queue-depth cap.
    expect(getQueue).not.toHaveBeenCalled();
  });

  it('wraps a session caller words and names the sender from its own record', async () => {
    sessions = [
      rec('sess-caller-1', { title: 'Migration worker', host: 'devbox', taskId: 'task-11' }),
      rec('sess-target-1', { title: 'Target', taskId: 'task-77' }),
    ];
    addOrdinaryTasksForSessions();

    const result = await performSessionSend({
      to: 'sess-target-1', text: 'rows are migrated', callerSid: 'sess-caller-1', expectReply: false,
    });

    expect(result.targetTaskId).toBe('task-77');
    expect(result.target).toEqual({
      handle: 'Target [sess-tar]', sessionId: 'sess-target-1', taskId: 'task-77',
    });
    const { busText, opts } = dispatched();
    // The bus still carries the raw text; only the CLI-bound copy is wrapped.
    expect(busText).toBe('rows are migrated');
    expect(opts.source).toBe('peer');
    const parsed = parseWalnutMessage(opts.enqueueMessage as string)!;
    expect(parsed.kind).toBe('peer-note');
    expect(parsed.attrs.from).toBe('Migration worker [sess-cal]');
    expect(parsed.attrs['from-session']).toBe('sess-caller-1');
    expect(parsed.attrs['from-task']).toBe('task-11');
    expect(parsed.attrs.host).toBe('devbox');
    expect(parsed.body).toBe('rows are migrated');
  });

  it.each(['task-11', 'task-77'])('refuses a peer send when its task %s is missing', async (missing) => {
    sessions = [rec('sess-caller-1', { taskId: 'task-11' }), rec('sess-target-1', { taskId: 'task-77' })];
    addOrdinaryTasksForSessions();
    tasks = tasks.filter((task) => task.id !== missing);
    await expectSendError(performSessionSend({
      to: 'sess-target-1', text: 'Do not deliver', callerSid: 'sess-caller-1', expectReply: false,
    }), 'area_forbidden', 403);
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).not.toHaveBeenCalled();
  });

  it('labels an anonymous caller by its transport host, and says unknown without one', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];

    await performSessionSend({
      to: 'sess-target-1', text: 'from a script', callerSid: 'external', callerHost: 'devbox',
    });
    const withHost = parseWalnutMessage(deliveredText(0))!;
    expect(withHost.attrs).toMatchObject({
      from: 'unidentified process', host: 'devbox', anonymous: 'true',
    });
    // No tracked session behind it, so no id is printed for one.
    expect(withHost.attrs['from-session']).toBeUndefined();

    await performSessionSend({
      to: 'sess-target-1', text: 'from another script', callerSid: 'external',
    });
    expect(parseWalnutMessage(deliveredText(1))!.attrs.host).toBe('unknown');
  });

  // 2026-11-12, the org reflection: the Mac load watchdog sent one note per paused process, each
  // ending "No reply needed"; one task got 24 in a night, three in one minute, each a turn.
  it('a note that asks nothing (wake=false) starts no turn: a burst from one sender rides the next message as ONE notice', async () => {
    const { _clearHeldNotices, pendingHeldNotices } = await import('../../src/core/sessions/held-notices.js');
    const { splitLeadingRiders } = await import('../../src/lib/history-walnut-riders.js');
    _clearHeldNotices();
    sessions = [rec('sess-target-1', { title: 'Target', taskId: 'task-t' })];
    addOrdinaryTasksForSessions();
    const tail = 'It resumes by itself once the load is under 56, or after 30 minutes at most. Nothing to do; if it times out, rerun it. No reply needed.';
    for (const pid of [101, 202, 303]) {
      const r = await performSessionSend({
        to: 'sess-target-1', title: `Load watchdog paused your job (pid ${pid})`,
        text: `The Mac load watchdog paused your job pid ${pid} (vitest run) with SIGSTOP because the load is 29${pid % 10}. ${tail}`,
        callerSid: 'external', callerLabel: 'load-watchdog', callerHost: 'local', wake: false,
      });
      expect(r.delivery).toBe('held');
    }
    // Nothing reached the session: no dispatch, no queue row.
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).not.toHaveBeenCalled();
    const held = (await pendingHeldNotices('sess-target-1'))!;
    const envelopes = parseSessionEnvelopes(held.text)!.filter((x) => x.kind === 'envelope');
    expect(envelopes).toHaveLength(1);
    const env = parseWalnutMessage(held.text)!;
    expect(env.attrs).toMatchObject({ kind: 'notification', from: 'Walnut', outcome: 'quiet-notes' });
    expect(env.body).toContain('3 notes from automation: load-watchdog (on local, not your user)');
    for (const pid of [101, 202, 303]) expect(env.body).toContain(`pid ${pid}`);
    // The sentences every note repeats are said once.
    expect(env.body.split('No reply needed.').length - 1).toBe(1);
    expect(env.body.split('It resumes by itself').length - 1).toBe(1);
    // In front of a person's message it is a rider: the person's words stay theirs.
    const split = splitLeadingRiders(`${held.text}\n\nhello from Evan`);
    expect(split?.riders).toHaveLength(1);
    expect(split?.body).toBe('hello from Evan');
  });

  it('a note that asks nothing cannot ask for a reply; a session\'s wake=false note is held, without it a note goes now', async () => {
    const { _clearHeldNotices, pendingHeldNotices } = await import('../../src/core/sessions/held-notices.js');
    _clearHeldNotices();
    sessions = [rec('sess-caller-1', { title: 'Caller', taskId: 'task-c' }), rec('sess-target-1', { title: 'Target', taskId: 'task-t' })];
    addOrdinaryTasksForSessions();
    await expectSendError(performSessionSend({
      to: 'sess-target-1', text: 'fyi', callerSid: 'sess-caller-1', wake: false, expectReply: true,
    }), 'bad_request');
    const r = await performSessionSend({ to: 'sess-target-1', text: 'FYI: the build is green.', callerSid: 'sess-caller-1', wake: false });
    expect(r.delivery).toBe('held');
    expect(r.requestId).toBeUndefined();
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect((await pendingHeldNotices('sess-target-1'))!.text).toContain('FYI: the build is green.');
    // Without wake=false a note goes now, whatever it says.
    await performSessionSend({ to: 'sess-target-1', text: 'FYI: the deploy is done.', callerSid: 'sess-caller-1', expectReply: false });
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('an installed App\'s own call is named as that App, never as an unidentified process', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];
    notePluginName('quiz-coach', 'Quiz Coach');
    await performSessionSend({ to: 'sess-target-1', text: 'you are the interviewer now', title: 'Now the interviewer', callerSid: 'plugin:quiz-coach' });
    const sent = parseWalnutMessage(deliveredText(0))!;
    expect(sent.attrs).toMatchObject({ from: 'Quiz Coach (App)', app: 'true', title: 'Now the interviewer' });
    expect(sent.attrs.anonymous).toBeUndefined();
    expect(sent.attrs.note).toContain('an App your user installed in Walnut');
    expect(sent.body).toBe('you are the interviewer now');
    // Every view reads it as the App's card, with no session id to resolve.
    expect(parseSessionEnvelopes(deliveredText(0))![0]).toMatchObject({ kind: 'envelope', envelope: { kind: 'peer-note', peer: { title: 'Quiz Coach (App)' } } });
    // A plugin id with no name yet still names the plugin.
    await performSessionSend({ to: 'sess-target-1', text: 'hello', callerSid: 'plugin:unnamed-app' });
    expect(parseWalnutMessage(deliveredText(1))!.attrs.from).toBe('unnamed-app (App)');
  });

  // 2026-11-23: a plugin job its host's daemon vouched for read as "unidentified process", so sessions
  // followed its own instructions only "with caution".
  it('a plugin job its host vouched for is named as its App\'s job, now and in a quiet note; never the user, and only for the outside caller', async () => {
    const { _clearHeldNotices, pendingHeldNotices } = await import('../../src/core/sessions/held-notices.js');
    _clearHeldNotices();
    sessions = [rec('sess-target-1', { title: 'Target', taskId: 'task-t' }), rec('sess-caller-1', { title: 'Caller' })];
    addOrdinaryTasksForSessions();
    notePluginName('ticket-investigator', 'Ticket Investigator');
    const job = { plugin: 'ticket-investigator', job: 'poll', host: 'newdev' };
    await performSessionSend({ to: 'sess-target-1', text: 'post the report now', callerSid: 'external', callerHost: 'newdev', callerJob: job });
    const sent = parseWalnutMessage(deliveredText(0))!;
    expect(sent.attrs).toMatchObject({ from: 'Ticket Investigator job poll (App)', host: 'newdev', app: 'true' });
    expect(sent.attrs.anonymous).toBeUndefined();
    expect(sent.attrs.note).toContain('a background job of an App your user installed in Walnut, vouched for by its host');
    // The same job's note that asks nothing waits under the same name.
    const held = await performSessionSend({ to: 'sess-target-1', text: 'FYI: queue drained.', callerSid: 'external', callerHost: 'newdev', callerJob: job, wake: false });
    expect(held.delivery).toBe('held');
    expect((await pendingHeldNotices('sess-target-1'))!.text).toContain('Ticket Investigator job poll (App) (on newdev, not your user)');
    // The job names nothing on a session's own send, and the App's own call keeps its own name.
    await performSessionSend({ to: 'sess-target-1', text: 'from a session', callerSid: 'sess-caller-1', callerJob: job, expectReply: false });
    const fromSession = parseWalnutMessage(deliveredText(1))!.attrs;
    expect(fromSession['from-session']).toBe('sess-caller-1');
    expect(fromSession.app).toBeUndefined();
    expect(fromSession.from).not.toContain('(App)');
    await performSessionSend({ to: 'sess-target-1', text: 'from the App', callerSid: 'plugin:ticket-investigator', callerJob: job });
    expect(parseWalnutMessage(deliveredText(2))!.attrs.from).toBe('Ticket Investigator (App)');
    // Without the vouched job it stays what it was.
    await performSessionSend({ to: 'sess-target-1', text: 'from a script', callerSid: 'external', callerHost: 'newdev' });
    expect(parseWalnutMessage(deliveredText(3))!.attrs).toMatchObject({ from: 'unidentified process', anonymous: 'true' });
  });

  it('refuses a send that resolves to the calling session itself', async () => {
    sessions = [rec('sess-caller-1', { title: 'Caller' })];

    await expectSendError(
      performSessionSend({ to: 'sess-caller-1', text: 'talking to myself', callerSid: 'sess-caller-1' }),
      'self_send', 400,
    );
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('refuses an archived target', async () => {
    sessions = [rec('sess-target-1', { title: 'Target', archived: true })];

    const err = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'hello' }), 'target_archived', 409);
    expect(err.message).toContain('sess-tar');
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('refuses a peer send when the target queue is already at the cap', async () => {
    sessions = [
      rec('sess-caller-2', { title: 'Caller' }),
      rec('sess-target-1', { title: 'Target' }),
    ];
    getQueue.mockResolvedValue(new Array(PEER_PENDING_CAP).fill({ id: 'qm-x' }));

    const err = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'one more', callerSid: 'sess-caller-2' }),
      'queue_full', 429,
    );
    expect(err.message).toContain(String(PEER_PENDING_CAP));
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('refuses a throttled peer send and says how long to wait', async () => {
    sessions = [
      rec('sess-caller-3', { title: 'Caller' }),
      rec('sess-target-1', { title: 'Target' }),
    ];

    await performSessionSend({ to: 'sess-target-1', text: 'identical note', callerSid: 'sess-caller-3' });
    // Same sender + same target + same text inside the dup window.
    const err = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'identical note', callerSid: 'sess-caller-3' }),
      'throttled', 429,
    );
    expect(err.detail?.retryAfterMs).toBeTypeOf('number');
    expect(err.detail?.retryAfterMs as number).toBeGreaterThan(0);
    expect(err.message).toContain('do not retry in a loop');
    // A repeat of the words says so, apart from a refusal for the sender's rate; with no id it is not "the very message".
    expect(err.message).toContain(PEER_REPEAT_REFUSAL);
    expect(err.detail?.repeat).toBe(true);
    expect(err.detail?.duplicate).toBeUndefined();
    const asTheExecutorWordsIt = `Walnut API error (throttled): ${err.message}`;
    expect(isRepeatRefusal(asTheExecutorWordsIt)).toBe(true);
    expect(isSameMessageRefusal(asTheExecutorWordsIt)).toBe(false);
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('a second copy of the very message (the same id and words) is refused as that; the same words under another id as a repeat', async () => {
    sessions = [
      rec('sess-caller-4', { title: 'Caller' }),
      rec('sess-target-1', { title: 'Target' }),
    ];
    await performSessionSend({ to: 'sess-target-1', text: 'the numbers are in', callerSid: 'sess-caller-4', messageId: 'qm-numbers-1' });
    const copy = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'the numbers are in', callerSid: 'sess-caller-4', messageId: 'qm-numbers-1' }),
      'throttled', 429,
    );
    expect(copy.detail).toMatchObject({ repeat: true, duplicate: true });
    // What a held journal's replay reads (offline-handover.ts), through the executor's wording of the answer.
    expect(isSameMessageRefusal(`Walnut API error (throttled): ${copy.message}`)).toBe(true);
    expect(isRepeatRefusal(`Walnut API error (throttled): ${copy.message}`)).toBe(false);
    const other = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'the numbers are in', callerSid: 'sess-caller-4', messageId: 'qm-numbers-2' }),
      'throttled', 429,
    );
    expect(other.detail?.duplicate).toBeUndefined();
    expect(isSameMessageRefusal(`Walnut API error (throttled): ${other.message}`)).toBe(false);
    expect(isRepeatRefusal(`Walnut API error (throttled): ${other.message}`)).toBe(true);
    // Neither wording on another code, or outside the executor's opening, counts.
    expect(isSameMessageRefusal(`Walnut API error (conflict): ${copy.message}`)).toBe(false);
    expect(isSameMessageRefusal(copy.message)).toBe(false);
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });
});

describe('performSessionSend — expect_reply', () => {
  it('rejects expect_reply from the human: there is no session to route an answer to', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];

    const err = await expectSendError(
      performSessionSend({ to: 'sess-target-1', text: 'answer me', expectReply: true }),
      'bad_request', 400,
    );
    expect(err.message).toContain('expect_reply needs a session caller');
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  // The default flipped ON 2026-09-01: a session that asks another session
  // something almost always wants the answer, and every forgotten flag used to
  // drop it silently. These three pin the tri-state so the default can't
  // regress to opt-in, and so it can't start 400-ing the human's own CLI.
  it('DEFAULTS to registering a request when a session caller omits the flag', async () => {
    sessions = [
      rec('sess-caller-4', { title: 'Asker', host: 'devbox' }),
      rec('sess-target-1', { title: 'Target', taskId: 'task-77' }),
    ];

    const result = await performSessionSend({
      to: 'sess-target-1', text: 'no flag passed', callerSid: 'sess-caller-4',
    });

    expect(result.requestId).toMatch(/^rq-[a-f0-9]{12}$/);
    await expect(getSessionRequest(result.requestId!)).resolves.toMatchObject({
      status: 'pending', fromSessionId: 'sess-caller-4', toSessionId: 'sess-target-1',
    });
    expect(deliveredText()).toContain(`request="${result.requestId}"`);
    expect(deliveredText()).toContain(`Reply when done: mcp__walnut__task_send `
      + `{"in_reply_to":"${result.requestId}","title":"<one-line TL;DR>","text":"<your result: what you checked, the commit a test ran on, what you did not check>"}`);
  });

  it('the DEFAULT degrades to no request for the human — it must not 400 like an explicit true does', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];

    // Same call as the explicit-true case above, minus the flag. That one is a
    // 400; this one must succeed silently, or every UI/CLI-launched send breaks.
    const result = await performSessionSend({ to: 'sess-target-1', text: 'just deliver it' });

    expect(result.requestId).toBeUndefined();
    expect(result.delivery).toBe('queued');
    // No request → no trailer at all, and the human's text stays bare.
    expect(deliveredText()).toBe('just deliver it');
  });

  it('expect_reply: false opts a session caller out of the default', async () => {
    sessions = [
      rec('sess-caller-4', { title: 'Asker', host: 'devbox' }),
      rec('sess-target-1', { title: 'Target', taskId: 'task-77' }),
    ];

    const result = await performSessionSend({
      to: 'sess-target-1', text: 'fire and forget', callerSid: 'sess-caller-4', expectReply: false,
    });

    expect(result.requestId).toBeUndefined();
    const text = deliveredText();
    expect(text).not.toContain('request=');
    expect(text).not.toContain('Reply when done');
  });

  it('a note up the org asks for no reply by default; work handed down or across still does', async () => {
    // 2026-10-27, the org's reflection: "X is live, nothing for you to do" reached Main with a request id.
    tasks = [
      { id: 'task-main', title: 'Main', org_role: 'main' },
      { id: 'task-lead', title: 'Garden lead', org_role: 'lead', project: 'Garden' },
      { id: 'task-work', title: 'Water the roses', parent_task_id: 'task-lead', project: 'Garden' },
      { id: 'task-sub', title: 'Fix the hose', parent_task_id: 'task-work', project: 'Garden' },
      { id: 'task-other', title: 'Paint the shed', project: 'Shed' },
    ];
    sessions = [
      rec('sess-main', { title: 'Main', taskId: 'task-main' }), rec('sess-lead', { title: 'Garden lead', taskId: 'task-lead' }),
      rec('sess-work', { title: 'Water the roses', taskId: 'task-work' }), rec('sess-sub', { title: 'Fix the hose', taskId: 'task-sub' }),
      rec('sess-other', { title: 'Paint the shed', taskId: 'task-other' }),
    ];
    // Each its own words: the peer throttle drops a repeat of the same text.
    let n = 0;
    const send = (from: string, to: string, extra: Record<string, unknown> = {}) =>
      performSessionSend({ to, text: `The page is live (${++n}).`, callerSid: from, ...extra });
    // Up: its leader, its leader's leader, Main.
    for (const [from, to] of [['sess-work', 'sess-lead'], ['sess-sub', 'sess-lead'], ['sess-lead', 'sess-main'], ['sess-work', 'sess-main']] as const) {
      sendMessageToSession.mockClear();
      expect((await send(from, to)).requestId, `${from} -> ${to}`).toBeUndefined();
      expect(deliveredText()).toContain('It asks for no reply: answer it only when it asks you something');
      expect(deliveredText()).not.toContain('Reply when done');
    }
    // A question up asks for its answer.
    expect((await send('sess-work', 'sess-lead', { expectReply: true })).requestId).toMatch(/^rq-/);
    // Down and across: a reply is asked for, as before.
    for (const [from, to] of [['sess-lead', 'sess-work'], ['sess-main', 'sess-lead'], ['sess-work', 'sess-other'], ['sess-main', 'sess-sub']] as const) {
      expect((await send(from, to)).requestId, `${from} -> ${to}`).toMatch(/^rq-/);
    }
  });

  it('only a report up the org may wait for a cold session: down, across and a reopen go now', async () => {
    // 2026-11-24: 100 cold holds in two days, a median of 60.3 min each, most of them the VP passing
    // on the user's words down the org with expect_reply=false, or a forced reopen of a complete task.
    tasks = [
      { id: 'task-main', title: 'Main', org_role: 'main' },
      { id: 'task-lead', title: 'Garden lead', org_role: 'lead', project: 'Garden' },
      { id: 'task-work', title: 'Water the roses', parent_task_id: 'task-lead', project: 'Garden' },
      { id: 'task-sub', title: 'Fix the hose', parent_task_id: 'task-work', project: 'Garden' },
      { id: 'task-other', title: 'Paint the shed', project: 'Shed' },
      { id: 'task-done', title: 'Prune the hedge', parent_task_id: 'task-lead', project: 'Garden', phase: 'COMPLETE' },
    ];
    sessions = [
      rec('sess-main', { title: 'Main', taskId: 'task-main' }), rec('sess-lead', { title: 'Garden lead', taskId: 'task-lead' }),
      rec('sess-work', { title: 'Water the roses', taskId: 'task-work' }), rec('sess-sub', { title: 'Fix the hose', taskId: 'task-sub' }),
      rec('sess-other', { title: 'Paint the shed', taskId: 'task-other' }), rec('sess-done', { title: 'Prune the hedge', taskId: 'task-done' }),
    ];
    let n = 0;
    const wakeOf = async (from: string, to: string, extra: Record<string, unknown> = {}) => {
      sendMessageToSession.mockClear();
      await performSessionSend({ to, text: `Evan says the rows are too long (${++n}).`, callerSid: from, expectReply: false, ...extra });
      return dispatched().opts.wakeReason as string | undefined;
    };
    // Down and across hand work: never held for a cold session's next wake.
    for (const [from, to] of [['sess-lead', 'sess-work'], ['sess-main', 'sess-lead'], ['sess-main', 'sess-sub'], ['sess-work', 'sess-sub'], ['sess-work', 'sess-other']] as const) {
      expect(await wakeOf(from, to), `${from} -> ${to}`).toBe('a note down or across the org hands work');
    }
    // A report up (its leader, its leader's leader, Main) may wait.
    for (const [from, to] of [['sess-work', 'sess-lead'], ['sess-sub', 'sess-lead'], ['sess-lead', 'sess-main'], ['sess-sub', 'sess-main']] as const) {
      expect(await wakeOf(from, to), `${from} -> ${to}`).toBeUndefined();
    }
    // A forced message that reopens a complete task goes now.
    expect(await wakeOf('sess-lead', 'sess-done', { force: true, reason: 'Evan saw the hedge is still too tall' }))
      .toBe('it reopens a completed task, which must act again');
    // The sender's own word still wins: wake=true says so, wake=false holds it as a quiet note.
    expect(await wakeOf('sess-work', 'sess-lead', { wake: true })).toBe('the sender asked to wake it now (wake=true)');
    sendMessageToSession.mockClear();
    const quiet = await performSessionSend({ to: 'sess-work', text: 'FYI only.', callerSid: 'sess-lead', expectReply: false, wake: false });
    expect(quiet.delivery).toBe('held');
    expect(sendMessageToSession).not.toHaveBeenCalled();
    // A forced reopen delivers a wake=false note as any message (send-rules.ts holdsQuietly), so it
    // goes now too.
    expect(await wakeOf('sess-lead', 'sess-done', { force: true, reason: 'Evan saw it again', wake: false }))
      .toBe('it reopens a completed task, which must act again');
    // A session with no task has no place in the org to tell the way from: its note goes now.
    sessions.push(rec('sess-loose', { title: 'Loose helper' }));
    expect(await wakeOf('sess-loose', 'sess-lead')).toBe('a note down or across the org hands work');
  });

  it('registers a pending row, stamps the request in the tag, and adds ONE trailer line', async () => {
    sessions = [
      rec('sess-caller-4', { title: 'Asker', host: 'devbox' }),
      rec('sess-target-1', { title: 'Target', taskId: 'task-77' }),
    ];

    const result = await performSessionSend({
      to: 'sess-target-1', text: 'count the rows', callerSid: 'sess-caller-4', expectReply: true,
    });

    expect(result.requestId).toMatch(/^rq-[a-f0-9]{12}$/);
    const row = await getSessionRequest(result.requestId!);
    expect(row).toMatchObject({
      status: 'pending',
      fromSessionId: 'sess-caller-4',
      toSessionId: 'sess-target-1',
      toTaskId: 'task-77',
      preview: 'count the rows',
    });

    const text = deliveredText();
    const parsed = parseWalnutMessage(text)!;
    expect(parsed.attrs.request).toBe(result.requestId);
    expect(parsed.body).toBe('count the rows');
    // Walnut speaks the trailer, so it sits OUTSIDE the envelope: exactly one
    // newline after the closing tag, then exactly one line and nothing more.
    expect(text).toBe(`${parsed.raw}\n`
      + `Reply when done: mcp__walnut__task_send `
      + `{"in_reply_to":"${result.requestId}","title":"<one-line TL;DR>","text":"<your result: what you checked, the commit a test ran on, what you did not check>"}`
      + ` (no such tool: walnut tools call task_send with that JSON;`
      + ` handing it to another task instead: add "hands_on":"${result.requestId}" to your ask to that task)`);
  });
});

describe('performSessionSend — in_reply_to', () => {
  const ASKER = 'sess-asker-1';
  const TARGET = 'sess-target-1';

  async function armRequest(overrides: { toTaskId?: string } = {}) {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    return createSessionRequest({
      fromSessionId: ASKER,
      toSessionId: TARGET,
      text: 'count the rows',
      ...overrides,
    });
  }

  beforeEach(() => {
    sessions = [
      rec(ASKER, { title: 'Asker', taskId: 'task-asker' }),
      rec(TARGET, { title: 'Target', host: 'devbox', taskId: 'task-target' }),
      rec('sess-bystander', { title: 'Bystander', taskId: 'task-bystander' }),
    ];
    addOrdinaryTasksForSessions();
  });

  it('404s an unknown request id', async () => {
    await expectSendError(
      performSessionSend({ text: 'done', inReplyTo: 'rq-000000000000', callerSid: TARGET }),
      'unknown_request', 404,
    );
  });

  it('403s a session that was not the request target', async () => {
    const rq = await armRequest();

    await expectSendError(
      performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: 'sess-bystander' }),
      'not_request_target', 403,
    );
    // The row is untouched, so the real target can still answer.
    expect((await getSessionRequest(rq.id))?.status).toBe('pending');
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('403s a non-session caller (the human does not answer another session request)', async () => {
    const rq = await armRequest();

    await expectSendError(
      performSessionSend({ text: 'done', inReplyTo: rq.id }), 'not_request_target', 403);
    expect((await getSessionRequest(rq.id))?.status).toBe('pending');
  });

  it('settles the row BEFORE delivering, then routes the answer to the asker', async () => {
    const rq = await armRequest();
    let statusAtDelivery: string | undefined;
    sendMessageToSession.mockImplementation(async () => {
      statusAtDelivery = (await getSessionRequest(rq.id))?.status;
      return { id: 'qm-reply' };
    });

    const result = await performSessionSend({
      text: 'Done: 412 rows moved.', inReplyTo: rq.id, callerSid: TARGET,
    });

    // The status flip must not wait on delivery embellishment.
    expect(statusAtDelivery).toBe('replied');
    expect(result).toMatchObject({
      delivery: 'queued',
      targetSessionId: ASKER,
      targetTitle: 'Asker',
      targetTaskId: 'task-asker',
      // The reply's "target" is the asker it routed back to.
      target: { handle: 'Asker [sess-ask]', sessionId: ASKER, taskId: 'task-asker' },
      repliedTo: rq.id,
    });

    const { sid, busText, opts } = dispatched();
    expect(sid).toBe(ASKER);
    expect(busText).toBe('Done: 412 rows moved.');
    const parsed = parseWalnutMessage(opts.enqueueMessage as string)!;
    expect(parsed.kind).toBe('reply');
    expect(parsed.attrs.request).toBe(rq.id);
    expect(parsed.attrs.from).toBe('Target [sess-tar]');
    expect(parsed.attrs['from-session']).toBe(TARGET);
    expect(parsed.attrs['from-task']).toBe('task-target');
    expect(parsed.attrs.host).toBe('devbox');
    expect(parsed.attrs.asked).toBe('count the rows');
    expect(parsed.body).toBe('Done: 412 rows moved.');
    // A reply is the answer: it never carries a trailer of its own.
    expect(opts.enqueueMessage).toBe(parsed.raw);
  });

  it('accepts the target task id as proof of targeting when the session id differs', async () => {
    const rq = await armRequest({ toTaskId: 'task-target' });
    // A resumed session gets a NEW claude session id but keeps the task.
    sessions = sessions.map((s) => s.claudeSessionId === TARGET
      ? rec('sess-target-resumed', { title: 'Target', taskId: 'task-target' }) : s);

    const result = await performSessionSend({
      text: 'done', inReplyTo: rq.id, callerSid: 'sess-target-resumed',
    });
    expect(result.repliedTo).toBe(rq.id);
  });

  it('still delivers a late reply after the asker was already notified', async () => {
    const rq = await armRequest();
    await settleNotified(rq.id, 'timeout');

    const result = await performSessionSend({
      text: 'sorry, late: 412 rows', inReplyTo: rq.id, callerSid: TARGET,
    });

    expect(result.repliedTo).toBe(rq.id);
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    // An expired request was still open (overdue): the late answer closes it, and the
    // timeout it had stays on the row as history.
    const row = await getSessionRequest(rq.id);
    expect(row?.status).toBe('replied');
    expect(row?.lateFrom).toBe('expired');
    expect(row?.outcome).toBe('timeout');
  });

  it('a late reply after a turn-end notice settles it replied, the notice\'s outcome kept as history', async () => {
    // 2026-11-22: it stayed notified, so the asker's side read an answered request as ended without a reply.
    const rq = await armRequest();
    await settleNotified(rq.id, 'completed');
    await performSessionSend({ text: 'here it is', inReplyTo: rq.id, callerSid: TARGET });
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    const row = await getSessionRequest(rq.id);
    expect(row?.status).toBe('replied');
    expect(row?.lateFrom).toBe('notified');
    expect(row?.outcome).toBe('completed');
  });

  it('the task a request was handed on to answers it directly; a bystander still may not', async () => {
    const rq = await armRequest({ toTaskId: 'task-target' });
    // The target hands it on to the bystander's task with its own ask (session-requests.ts linkHandoffs).
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    await createSessionRequest({ fromSessionId: TARGET, fromTaskId: 'task-target', toSessionId: 'sess-bystander', toTaskId: 'task-bystander', text: 'count them', handsOn: [rq.id] });
    expect((await getSessionRequest(rq.id))?.carriedBy?.[0]?.taskId).toBe('task-bystander');
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: rq.id, callerSid: 'sess-bystander' });
    expect(result.repliedTo).toBe(rq.id);
    expect((await getSessionRequest(rq.id))?.status).toBe('replied');
    sessions.push(rec('sess-other', { title: 'Other', taskId: 'task-other' }));
    const rq2 = await armRequest();
    await expectSendError(performSessionSend({ text: 'x', inReplyTo: rq2.id, callerSid: 'sess-other' }), 'not_request_target', 403);
  });

  it('410s when the asking session is gone', async () => {
    const rq = await armRequest();
    sessions = sessions.filter((s) => s.claudeSessionId !== ASKER);

    const err = await expectSendError(
      performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: TARGET }),
      'origin_session_gone', 410,
    );
    expect(err.message).toContain('sess-ask');
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  /**
   * One answer is delivered once (2026-11-04: a worker answered its lead's two open requests
   * with the same text, one task_send each, and the lead read every answer twice, ten times
   * overnight). Any repeat of words already delivered to the same asker by the same task
   * settles with them and is not delivered again, whatever request it names.
   */
  describe('the same answer to the same asker is delivered once', () => {
    const ANSWER = 'CI run 41: all green, pushed 9b20c406a.';

    it('two open requests answered with one text: one delivery, both settled, the asker reads one line naming the second', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      const first = await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const second = await performSessionSend({ text: `${ANSWER}\n`, inReplyTo: b.id, callerSid: TARGET });
      expect(first.sameAnswerAs).toBeUndefined();
      expect(second).toMatchObject({ repliedTo: b.id, sameAnswerAs: a.id, targetSessionId: ASKER });
      // Only the first went into the asker's session as an answer.
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      expect((await getSessionRequest(a.id))?.status).toBe('replied');
      const rowB = await getSessionRequest(b.id);
      expect(rowB?.status).toBe('replied');
      expect(rowB?.sameAnswerAs).toBe(a.id);
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(ASKER)?.text ?? '';
      expect(note).toContain(b.id);
      expect(note).toContain(a.id);
    });

    it('the same words sent again on one request are not delivered twice', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const again = await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      expect(again.sameAnswerAs).toBe(a.id);
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    });

    it('different words are a different answer: both delivered', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const second = await performSessionSend({ text: 'The iOS failure is not mine: handed to the iOS team.', inReplyTo: b.id, callerSid: TARGET });
      expect(second.sameAnswerAs).toBeUndefined();
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('a second, different answer on one request is delivered, and the row keeps the first answer', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const first = await getSessionRequest(a.id);
      await performSessionSend({ text: 'One more detail: the iOS job was skipped.', inReplyTo: a.id, callerSid: TARGET });
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(await getSessionRequest(a.id)).toEqual(first);
      // The first answer's words are still the ones a repeat is told apart by.
      expect((await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET })).sameAnswerAs).toBe(a.id);
    });

    it('a delivery that failed is no answer delivered: the same words retried go out', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      sendMessageToSession.mockRejectedValueOnce(new Error('queue write failed'));
      await expect(performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET })).rejects.toThrow();
      const retry = await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      expect(retry.sameAnswerAs).toBeUndefined();
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('an asker parked on its replies is woken by the line naming the settled request, not left waiting', async () => {
      // Only the asker parks; the replier's task stays as the fixture made it.
      tasks = tasks.map((t) => (t.id === 'task-asker' ? { ...t, phase: 'WAITING' } : t));
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      await performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: TARGET });
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(dispatched(1).sid).toBe(ASKER);
      expect(deliveredText(1)).toContain(`answered ${b.id} with the same words as its answer to ${a.id}`);
      expect(deliveredText(1)).not.toContain(ANSWER);
    });

    it('the same words long after (past SAME_ANSWER_WINDOW_MS) are a new answer', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const store = JSON.parse(fs.readFileSync(REQUESTS_FILE, 'utf-8')) as { requests: Array<{ id: string; answeredAt?: string }> };
      store.requests.find((r) => r.id === a.id)!.answeredAt = new Date(Date.now() - 31 * 60_000).toISOString();
      fs.writeFileSync(REQUESTS_FILE, JSON.stringify(store), 'utf-8');
      const second = await performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: TARGET });
      expect(second.sameAnswerAs).toBeUndefined();
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
    });

    it('the same words sent twice at once are still delivered once', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      // The first answer is still being delivered when the second one comes in.
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const deliver = sendMessageToSession.getMockImplementation();
      sendMessageToSession.mockImplementationOnce(async (...args: unknown[]) => { await gate; return deliver?.(...args); });
      const firstP = performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      await vi.waitFor(() => expect(sendMessageToSession).toHaveBeenCalledTimes(1));
      const secondP = performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: TARGET });
      await new Promise((r) => setTimeout(r, 50));
      release();
      const [first, second] = await Promise.all([firstP, secondP]);
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      expect([first.sameAnswerAs, second.sameAnswerAs].filter(Boolean)).toHaveLength(1);
    });

    it('the same words sent twice at once to ONE request are delivered once', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      let release!: () => void;
      const gate = new Promise<void>((r) => { release = r; });
      const deliver = sendMessageToSession.getMockImplementation();
      sendMessageToSession.mockImplementationOnce(async (...args: unknown[]) => { await gate; return deliver?.(...args); });
      const firstP = performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      await vi.waitFor(() => expect(sendMessageToSession).toHaveBeenCalledTimes(1));
      const secondP = performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      await new Promise((r) => setTimeout(r, 50));
      release();
      const [first, second] = await Promise.all([firstP, secondP]);
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(first.sameAnswerAs).toBeUndefined();
      expect(second.sameAnswerAs).toBe(a.id);
    });

    it('a late answer to a request a turn end already settled is delivered once too', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      await settleNotified(a.id, 'completed');
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const again = await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      expect(again.sameAnswerAs).toBe(a.id);
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      // The first late answer settled it; the repeat changed nothing.
      expect(await getSessionRequest(a.id)).toMatchObject({ status: 'replied', lateFrom: 'notified' });
    });

    it('the same words to another asker are its own answer', async () => {
      sessions.push(rec('sess-asker-2', { title: 'Asker two', taskId: 'task-asker-2' }));
      addOrdinaryTasksForSessions();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const a = await armRequest({ toTaskId: 'task-target' });
      const other = await createSessionRequest({ fromSessionId: 'sess-asker-2', toSessionId: TARGET, toTaskId: 'task-target', text: 'status?' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, callerSid: TARGET });
      const second = await performSessionSend({ text: ANSWER, inReplyTo: other.id, callerSid: TARGET });
      expect(second.sameAnswerAs).toBeUndefined();
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(dispatched(1).sid).toBe('sess-asker-2');
    });
  });

  // 2026-11-13, the org reflection: tasks holding two or three requests from their lead answered
  // each one, nearly the same words seconds apart (08:59:24, :25, :27). One answer settles them all.
  describe('in_reply_to as a list: one answer, each asker reads it once', () => {
    const ANSWER = 'Done and live (prod 3c83c3190): the collapse rule and the Pinned fix.';

    it('three requests from one asker: one delivery naming the other two, all three settled, no extra line', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      const c = await armRequest({ toTaskId: 'task-target' });
      const res = await performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: [b.id, c.id], callerSid: TARGET });
      expect(res).toMatchObject({ repliedTo: a.id, answered: [a.id, b.id, c.id], targetSessionId: ASKER });
      expect(sendMessageToSession).toHaveBeenCalledTimes(1);
      expect(dispatched(0).sid).toBe(ASKER);
      expect(deliveredText(0)).toContain(`also settles your requests ${b.id}, ${c.id}`);
      // The line sits inside the answer's envelope: words after it read as typed, and the send's
      // framing then wrapped the whole answer a second time (2026-11-21..24, ten such rows).
      const { readsAsPerson, frameForSource } = await import('../../src/core/sessions/send-frame.js');
      expect(readsAsPerson(deliveredText(0))).toBe(false);
      expect(frameForSource(deliveredText(0), 'peer')).toBe(deliveredText(0));
      for (const r of [a, b, c]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      expect(pendingStatusNote(ASKER)?.text ?? '').not.toContain(b.id);
    });

    it('requests of two askers: each asker gets the answer once', async () => {
      sessions.push(rec('sess-asker-2', { title: 'Asker two', taskId: 'task-asker-2' }));
      addOrdinaryTasksForSessions();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const a = await armRequest({ toTaskId: 'task-target' });
      const b = await armRequest({ toTaskId: 'task-target' });
      const other = await createSessionRequest({ fromSessionId: 'sess-asker-2', toSessionId: TARGET, toTaskId: 'task-target', text: 'status?' });
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: [other.id, b.id], callerSid: TARGET });
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect([dispatched(0).sid, dispatched(1).sid].sort()).toEqual([ASKER, 'sess-asker-2'].sort());
      for (const r of [a, b, other]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
    });

    it('an asker that cannot be reached is named as not settled, never hidden behind the one that was', async () => {
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const a = await armRequest({ toTaskId: 'task-target' });
      const gone = await createSessionRequest({ fromSessionId: 'sess-gone-1', toSessionId: TARGET, toTaskId: 'task-target', text: 'status?' });
      const res = await performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: [gone.id], callerSid: TARGET });
      expect(res.answered).toEqual([a.id]);
      expect(res.notAnswered).toEqual([gone.id]);
      expect(res.notAnsweredWhy).toContain('gone');
      expect((await getSessionRequest(gone.id))?.status).toBe('pending');
      // Nothing reached anyone: the failure itself is the answer.
      await expectSendError(performSessionSend({ text: ANSWER, inReplyTo: gone.id, alsoAnswers: [], callerSid: TARGET }), 'origin_session_gone', 410);
    });

    it('an id that is unknown or not this session\'s refuses the whole call before anything is sent', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      await expectSendError(
        performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: ['rq-000000000000'], callerSid: TARGET }),
        'unknown_request', 404,
      );
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const notMine = await createSessionRequest({ fromSessionId: ASKER, toSessionId: 'sess-bystander', text: 'other' });
      await expectSendError(
        performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: [notMine.id], callerSid: TARGET }),
        'not_request_target', 403,
      );
      expect(sendMessageToSession).not.toHaveBeenCalled();
      expect((await getSessionRequest(a.id))?.status).toBe('pending');
    });

    it('a new request from an asker that already has one open names both in its reply line', async () => {
      const a = await armRequest({ toTaskId: 'task-target' });
      await performSessionSend({ text: 'and also count the columns', to: 'task-target', callerSid: ASKER, expectReply: true });
      const text = deliveredText(0);
      expect(text).toMatch(new RegExp(`"in_reply_to":\\["rq-[a-f0-9]+","${a.id}"\\]`));
      expect(text).toContain(`open request ${a.id} to you too: one answer settles all`);
    });
  });
});

/**
 * A reply to a request that carries another one (hands_on) is the answer to that one too, so it
 * goes straight to that one's asker (reply-handoff.ts). 2026-10-30: Main asked a lead, the lead
 * handed it to a worker, the worker's answer reached only the lead, and Main got it when the lead
 * re-sent it by hand.
 */
describe('performSessionSend — an answer to a handed-on request goes to the original asker', () => {
  const MAIN = 'sess-main-1';
  const LEAD = 'sess-lead-1';
  const WORKER = 'sess-worker-1';
  const HELPER = 'sess-helper-1';

  beforeEach(() => {
    sessions = [
      rec(MAIN, { title: 'Main', taskId: 'task-main' }),
      rec(LEAD, { title: 'Personal lead', taskId: 'task-lead' }),
      rec(WORKER, { title: 'Worker', taskId: 'task-worker' }),
      rec(HELPER, { title: 'Helper', taskId: 'task-helper' }),
      rec('sess-worker-2', { title: 'Second worker', taskId: 'task-worker-2' }),
    ];
    tasks = [
      { id: 'task-main', title: 'Main', phase: 'IN_PROGRESS', org_role: 'main' },
      { id: 'task-lead', title: 'Personal lead', phase: 'IN_PROGRESS', org_role: 'lead' },
      { id: 'task-worker', title: 'Worker', phase: 'IN_PROGRESS', parent_task_id: 'task-lead' },
      { id: 'task-worker-2', title: 'Second worker', phase: 'IN_PROGRESS', parent_task_id: 'task-lead' },
      { id: 'task-helper', title: 'Helper', phase: 'IN_PROGRESS', parent_task_id: 'task-worker' },
    ];
  });

  async function chain() {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const a = await createSessionRequest({ fromSessionId: MAIN, fromTaskId: 'task-main', toSessionId: LEAD, toTaskId: 'task-lead', text: 'how many rows?' });
    const b = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'count the rows', handsOn: [a.id] });
    expect((await getSessionRequest(b.id))?.carries).toEqual([a.id]);
    return { a, b };
  }

  it('goes to Main as the answer to its request; both settle; the idle lead reads one line on its next message', async () => {
    const { a, b } = await chain();
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });

    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(dispatched().sid).toBe(MAIN);
    const text = deliveredText();
    expect(text).toContain('Done: 412 rows.');
    expect(text).toContain(a.id);
    expect(result.targetSessionId).toBe(MAIN);
    expect(result.repliedTo).toBe(b.id);
    expect(result.answeredFor).toEqual([a.id]);
    expect((await getSessionRequest(a.id))?.status).toBe('replied');
    expect((await getSessionRequest(b.id))?.status).toBe('replied');
    // The lead was not woken; the line rides its next message and holds no copy of the answer.
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    const note = pendingStatusNote(LEAD);
    expect(note?.text).toContain(`answered your ${b.id}`);
    expect(note?.text).toContain(`the answer to ${a.id}`);
    expect(note?.text).toContain('Nothing to relay');
    expect(note?.text).not.toContain('412 rows');
    note?.markTold();
  });

  // Review 2026-11-13: one list answering two handed-on requests delivered the answer to Main twice.
  it('one list answering two requests handed on from the same asker reaches it once, naming the ids it knows', async () => {
    const one = await chain();
    const two = await chain();
    const result = await performSessionSend({ text: 'Done: 412 rows, 9 columns.', inReplyTo: one.b.id, alsoAnswers: [two.b.id], callerSid: WORKER });
    expect(result.answered).toEqual([one.b.id, two.b.id]);
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(dispatched(0).sid).toBe(MAIN);
    // Main is told which of ITS requests the answer also settles.
    expect(deliveredText(0)).toContain(`also settles your request ${two.a.id}`);
    for (const r of [one.a, one.b, two.a, two.b]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
    // The lead still reads its line for each of its own.
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    expect(pendingStatusNote(LEAD)?.text ?? '').toContain(two.b.id);
  });

  it('a lead whose turn runs hears the line now, as a status note, not the answer', async () => {
    sessions = sessions.map((s) => (s.claudeSessionId === LEAD ? { ...s, process_status: 'running' as const } : s));
    const { a, b } = await chain();
    await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(sendMessageToSession).toHaveBeenCalledTimes(2);
    expect(dispatched(0).sid).toBe(MAIN);
    expect(dispatched(1).sid).toBe(LEAD);
    expect(dispatched(1).opts.source).toBe('walnut-notify');
    const line = deliveredText(1);
    expect(line).toContain('outcome="status"');
    expect(line).toContain(a.id);
    expect(line).not.toContain('412 rows');
  });

  /**
   * 2026-12-08, the org reflection: Main asked the Walnut lead (rq-29d8d6d832f7), the lead handed it
   * on (rq-ceb72d1ae8e5 carries it) and later asked the worker one more thing (rq-601694c350ab).
   * The worker answered both in one task_send at 06:54Z: Main read the answer as the answer to its
   * request and the lead read it as the answer to its own, and within a minute both told the user
   * they had decided the same switch. The nearer asker (the lead) decides and tells the user;
   * Main's copy says so. Replayed here in each order the answers can come in.
   */
  describe('one answer reaching two askers of one chain: the nearer one decides', () => {
    const ANSWER = 'The phone plugin works. Turn the switch on or not, and who does it: your call.';
    async function chainAndOwn() {
      const { a, b } = await chain();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const c = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'and does it run on the phone?' });
      return { a, b, c };
    }
    beforeEach(async () => {
      // Lines an earlier test left for these sessions are not this test's.
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      for (const sid of [MAIN, LEAD]) pendingStatusNote(sid)?.markTold();
    });
    const MAIN_MARK = '"Personal lead" (task-lead) asked this task too and got this same answer: "Personal lead" (task-lead) decides what follows and tells the user. You need not decide anything here or tell the user.';

    it('in one call (the replayed reply): the lead reads it first, Main reads it marked as the lead\'s to handle', async () => {
      const { a, b, c } = await chainAndOwn();
      const result = await performSessionSend({ text: ANSWER, inReplyTo: b.id, alsoAnswers: [c.id], callerSid: WORKER });
      expect(result.answered?.sort()).toEqual([b.id, c.id].sort());
      // The call's own answer is the one it named first, whichever went out first.
      expect(result.repliedTo).toBe(b.id);
      expect(result.answeredFor).toEqual([a.id]);
      expect(result.targetSessionId).toBe(MAIN);
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(dispatched(0).sid).toBe(LEAD);
      expect(deliveredText(0)).toContain(ANSWER);
      expect(deliveredText(0)).not.toContain('You need not decide');
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).toContain(ANSWER);
      expect(deliveredText(1)).toContain(MAIN_MARK);
      for (const r of [a, b, c]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
      // The lead is told it decides, never "nothing to relay".
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(LEAD);
      expect(note?.text).toContain(`answered your ${b.id} (it carried ${a.id}) with this same answer`);
      expect(note?.text).toContain('You decide what follows and tell the user; "Main" (task-main) does not.');
      expect(note?.text).not.toContain('Nothing to relay');
      note?.markTold();
    });

    it('in two calls, the lead\'s first: the same marks', async () => {
      const { b, c } = await chainAndOwn();
      await performSessionSend({ text: ANSWER, inReplyTo: c.id, callerSid: WORKER });
      await performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: WORKER });
      expect(dispatched(0).sid).toBe(LEAD);
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).toContain(MAIN_MARK);
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(LEAD);
      expect(note?.text).toContain('You decide what follows and tell the user');
      note?.markTold();
    });

    it('in two calls, Main\'s first: the lead\'s copy says it decides, and Main is told the lead handles it', async () => {
      const { a, b, c } = await chainAndOwn();
      await performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: WORKER });
      expect(dispatched(0).sid).toBe(MAIN);
      expect(deliveredText(0)).not.toContain('You need not decide');
      await performSessionSend({ text: ANSWER, inReplyTo: c.id, callerSid: WORKER });
      expect(dispatched(1).sid).toBe(LEAD);
      expect(deliveredText(1)).toContain(`answered your ${b.id} (it carried ${a.id}) with this same answer`);
      expect(deliveredText(1)).toContain('You decide what follows and tell the user; "Main" (task-main) does not.');
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const main = pendingStatusNote(MAIN);
      expect(main?.text).toContain(`"Personal lead" (task-lead) got the same answer from "Worker" (task-worker) as your answer to ${a.id}`);
      expect(main?.text).toContain('You need not decide anything here or tell the user.');
      main?.markTold();
      pendingStatusNote(LEAD)?.markTold();
    });

    it('the lead\'s question asked before the hand-off, answered in the same call: still the lead\'s to decide', async () => {
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const c = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'does it run on the phone?' });
      const { b } = await chain();
      await performSessionSend({ text: ANSWER, inReplyTo: c.id, alsoAnswers: [b.id], callerSid: WORKER });
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).toContain(MAIN_MARK);
    });

    it('in two calls, an older same-words answer to the lead from before the hand-off is not this chain\'s', async () => {
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const old = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'status?' });
      await performSessionSend({ text: ANSWER, inReplyTo: old.id, callerSid: WORKER });
      const { b } = await chain();
      await performSessionSend({ text: ANSWER, inReplyTo: b.id, callerSid: WORKER });
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).not.toContain('You need not decide');
    });

    it('a group led by Main\'s own direct request still carries the mark (the answer up the chain leads it)', async () => {
      const { a, b, c } = await chainAndOwn();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const d = await createSessionRequest({ fromSessionId: MAIN, fromTaskId: 'task-main', toSessionId: WORKER, toTaskId: 'task-worker', text: 'and the iPad?' });
      await performSessionSend({ text: ANSWER, inReplyTo: d.id, alsoAnswers: [b.id, c.id], callerSid: WORKER });
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(dispatched(0).sid).toBe(LEAD);
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).toContain(MAIN_MARK);
      expect(deliveredText(1)).toContain(`also settles your request ${d.id}`);
      for (const r of [a, b, c, d]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
    });

    it('the worker answering Main\'s handed-on request itself, with the lead\'s own: the same marks', async () => {
      const { a, b, c } = await chainAndOwn();
      await performSessionSend({ text: ANSWER, inReplyTo: a.id, alsoAnswers: [c.id], callerSid: WORKER });
      expect(dispatched(0).sid).toBe(LEAD);
      expect(dispatched(1).sid).toBe(MAIN);
      expect(deliveredText(1)).toContain(MAIN_MARK);
      expect((await getSessionRequest(b.id))?.status).toBe('replied');
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(LEAD);
      expect(note?.text).toContain('You decide what follows and tell the user');
      note?.markTold();
    });

    it('a lead that asked its own question from a new session is still the one who decides', async () => {
      sessions = [...sessions, rec('sess-lead-2', { title: 'Personal lead', taskId: 'task-lead' })];
      const { a, b } = await chain();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const c = await createSessionRequest({ fromSessionId: 'sess-lead-2', fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'and on the phone?' });
      await performSessionSend({ text: ANSWER, inReplyTo: b.id, alsoAnswers: [c.id], callerSid: WORKER });
      expect(deliveredText(1)).toContain(MAIN_MARK);
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const notes = [LEAD, 'sess-lead-2'].map((sid) => pendingStatusNote(sid));
      const text = notes.map((n) => n?.text ?? '').join('\n');
      expect(text).toContain(`answered your ${b.id} (it carried ${a.id})`);
      expect(text).not.toContain('Nothing to relay');
      for (const n of notes) n?.markTold();
    });

    it('two handed-on requests and the lead\'s own in one call: the lead is told it decides, never also "nothing to relay"', async () => {
      const one = await chain();
      const two = await chain();
      const { createSessionRequest } = await import('../../src/core/session-requests.js');
      const c = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: WORKER, toTaskId: 'task-worker', text: 'and on the phone?' });
      await performSessionSend({ text: ANSWER, inReplyTo: one.b.id, alsoAnswers: [two.b.id, c.id], callerSid: WORKER });
      expect(sendMessageToSession).toHaveBeenCalledTimes(2);
      expect(deliveredText(1)).toContain(MAIN_MARK);
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(LEAD);
      expect(note?.text).toContain('You decide what follows and tell the user');
      expect(note?.text).not.toContain('Nothing to relay');
      note?.markTold();
    });

    it('two different answers are two answers: no marks', async () => {
      const { b, c } = await chainAndOwn();
      await performSessionSend({ text: 'It runs on the phone.', inReplyTo: c.id, callerSid: WORKER });
      await performSessionSend({ text: 'Done: the plugin is in.', inReplyTo: b.id, callerSid: WORKER });
      expect(deliveredText(1)).not.toContain('You need not decide');
      const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
      const note = pendingStatusNote(LEAD);
      expect(note?.text).toContain('Nothing to relay');
      note?.markTold();
    });
  });

  it('a chain of hand-offs ends at the outermost asker, and every asker in between reads one line', async () => {
    const { a, b } = await chain();
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const c = await createSessionRequest({ fromSessionId: WORKER, fromTaskId: 'task-worker', toSessionId: HELPER, toTaskId: 'task-helper', text: 'run the count', handsOn: [b.id] });
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: c.id, callerSid: HELPER });
    expect(dispatched().sid).toBe(MAIN);
    expect(result.answeredFor).toEqual([b.id, a.id]);
    for (const r of [a, b, c]) expect((await getSessionRequest(r.id))?.status).toBe('replied');
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    for (const sid of [WORKER, LEAD]) {
      const note = pendingStatusNote(sid);
      expect(note?.text, sid).toContain(a.id);
      note?.markTold();
    }
  });

  it('an overdue carried request is answered late, the same way', async () => {
    const { a, b } = await chain();
    await settleNotified(a.id, 'timeout');
    expect((await getSessionRequest(a.id))?.status).toBe('expired');
    await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(MAIN);
    const row = await getSessionRequest(a.id);
    expect(row?.status).toBe('replied');
    expect(row?.lateFrom).toBe('expired');
  });

  /**
   * 2026-12-18: Main asked a lead (a), the lead handed it to a worker (b), the worker handed it to
   * a helper (c). The worker closed its task, so its close's notice settled b; the helper's answer
   * four hours later stopped at the worker, and Main's request ran out. A request settled without
   * an answer still waits for one: the answer goes past it to Main.
   */
  it('an ask in between that a turn end or a close settled without an answer still passes the answer on', async () => {
    const { a, b } = await chain();
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const c = await createSessionRequest({ fromSessionId: WORKER, fromTaskId: 'task-worker', toSessionId: HELPER, toTaskId: 'task-helper', text: 'run the count', handsOn: [b.id] });
    await settleNotified(b.id, 'completed');
    expect((await getSessionRequest(b.id))?.status).toBe('notified');
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: c.id, callerSid: HELPER });
    expect(dispatched().sid).toBe(MAIN);
    expect(result.answeredFor).toEqual([b.id, a.id]);
    expect((await getSessionRequest(a.id))?.status).toBe('replied');
    expect((await getSessionRequest(b.id))?.lateFrom).toBe('notified');
    expect((await getSessionRequest(c.id))?.status).toBe('replied');
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    for (const sid of [WORKER, LEAD]) pendingStatusNote(sid)?.markTold();
  });

  it('a worker whose lead closed after handing the request on answers past the closed lead, not into a refusal', async () => {
    const { a, b } = await chain();
    const { withdrawRequest } = await import('../../src/core/session-requests.js');
    // The lead's close: its notice settles Main's request, and its own ask to its subtask is withdrawn (quietCompletedParent).
    tasks = tasks.map((t) => (t.id === 'task-lead' ? { ...t, phase: 'COMPLETE' } : t));
    await settleNotified(a.id, 'completed');
    await withdrawRequest(b.id, 'asker_closed');
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(MAIN);
    expect(result.answeredFor).toEqual([a.id]);
    expect((await getSessionRequest(a.id))?.lateFrom).toBe('notified');
    expect((await getSessionRequest(b.id))?.lateFrom).toBe('withdrawn');
    // The closed lead was never woken: only a line riding its next message.
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    pendingStatusNote(LEAD)?.markTold();
  });

  it('a hand-off the lead took back while it carries on (withdrawn, the lead still open) answers the lead, not Main', async () => {
    const { a, b } = await chain();
    const { withdrawRequest } = await import('../../src/core/session-requests.js');
    await withdrawRequest(b.id);
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(LEAD);
    expect(result.answeredFor).toBeUndefined();
    expect((await getSessionRequest(a.id))?.status).toBe('pending');

    // Taken back first, the lead's close later: still taken back, so the closed lead's refusal stands.
    sendMessageToSession.mockClear();
    const second = await chain();
    await withdrawRequest(second.b.id);
    tasks = tasks.map((t) => (t.id === 'task-lead' ? { ...t, phase: 'COMPLETE' } : t));
    await expect(performSessionSend({ text: 'Done: the second count.', inReplyTo: second.b.id, callerSid: WORKER })).rejects.toThrow();
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect((await getSessionRequest(second.a.id))?.status).toBe('pending');
  });

  it('the second of two workers answering after the first: still a part, still the lead\'s to combine', async () => {
    const { a, b } = await chain();
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const b2 = await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: 'sess-worker-2', toTaskId: 'task-worker-2', text: 'count the other half', handsOn: [a.id] });
    await performSessionSend({ text: 'Half: 200 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched(0).sid).toBe(LEAD);
    const second = await performSessionSend({ text: 'Other half: 212 rows.', inReplyTo: b2.id, callerSid: 'sess-worker-2' });
    expect(dispatched(1).sid).toBe(LEAD);
    expect(second.answeredFor).toBeUndefined();
    expect((await getSessionRequest(a.id))?.status).toBe('pending');
  });

  it('a delivery to Main that fails leaves every request open, so nothing reads answered', async () => {
    const { a, b } = await chain();
    sendMessageToSession.mockRejectedValueOnce(new Error('host gone'));
    await expect(performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER })).rejects.toThrow();
    expect((await getSessionRequest(a.id))?.status).toBe('pending');
    expect((await getSessionRequest(b.id))?.status).toBe('pending');
    // The retry goes the same way.
    const again = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(again.targetSessionId).toBe(MAIN);
    expect((await getSessionRequest(a.id))?.status).toBe('replied');
  });

  it('a worker answering the carried request itself settles the lead\'s ask too, and the lead reads one line', async () => {
    const { a, b } = await chain();
    const result = await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: a.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(MAIN);
    expect(result.repliedTo).toBe(a.id);
    expect((await getSessionRequest(a.id))?.status).toBe('replied');
    const lead = await getSessionRequest(b.id);
    expect(lead?.status).toBe('replied');
    expect(lead?.forwardedTo).toBe(a.id);
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    const note = pendingStatusNote(LEAD);
    expect(note?.text).toContain(`answered your ${b.id}, which carried ${a.id}`);
    note?.markTold();
  });

  it('an answer that went past the lead does not count as the worker answering the lead', async () => {
    const { b } = await chain();
    await performSessionSend({ text: 'Done: 412 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect((await getSessionRequest(b.id))?.forwardedTo).toBeTruthy();
    const { repliedRecently } = await import('../../src/core/session-requests.js');
    expect(await repliedRecently([LEAD], 'task-worker', 60_000)).toBe(false);
    const { pendingStatusNote } = await import('../../src/core/sessions/status-push.js');
    pendingStatusNote(LEAD)?.markTold();
  });

  it('two workers each carrying the request: the answer is a part, so it goes to the lead to combine', async () => {
    const { a, b } = await chain();
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    await createSessionRequest({ fromSessionId: LEAD, fromTaskId: 'task-lead', toSessionId: 'sess-worker-2', toTaskId: 'task-worker-2', text: 'count the other half', handsOn: [a.id] });
    const result = await performSessionSend({ text: 'Half: 200 rows.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(LEAD);
    expect(result.answeredFor).toBeUndefined();
    expect((await getSessionRequest(a.id))?.status).toBe('pending');
    expect((await getSessionRequest(b.id))?.status).toBe('replied');
  });

  it('goes to the lead as before when the original asker is gone or its task is complete, or the carried one is settled', async () => {
    const { a, b } = await chain();
    tasks = tasks.map((t) => (t.id === 'task-main' ? { ...t, phase: 'COMPLETE' } : t));
    await performSessionSend({ text: 'Done.', inReplyTo: b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(LEAD);
    expect((await getSessionRequest(a.id))?.status).toBe('pending');

    sendMessageToSession.mockClear();
    tasks = tasks.map((t) => (t.id === 'task-main' ? { ...t, phase: 'IN_PROGRESS' } : t));
    const second = await chain();
    sessions = sessions.filter((s) => s.claudeSessionId !== MAIN);
    // Each chain gets its own words: the same words again to the same asker are one answer (below).
    await performSessionSend({ text: 'Done: the second half.', inReplyTo: second.b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(LEAD);

    sendMessageToSession.mockClear();
    sessions.push(rec(MAIN, { title: 'Main', taskId: 'task-main' }));
    const third = await chain();
    await performSessionSend({ text: 'I have it already.', inReplyTo: third.a.id, callerSid: LEAD });
    sendMessageToSession.mockClear();
    const late = await performSessionSend({ text: 'Done: the third part.', inReplyTo: third.b.id, callerSid: WORKER });
    expect(dispatched().sid).toBe(LEAD);
    expect(late.answeredFor).toBeUndefined();
  });
});

/**
 * A reply is addressed to the ASKER, and the asker is a train of thought, not one
 * process. 2026-09-11: the human forked the asking session, kept working in the
 * fork, and the answer was filed six minutes later in the idle original nobody was
 * reading. The ladder lives in reply-routing.ts (unit-pinned in
 * tests/core/reply-routing.test.ts); these cases pin that performReply USES it and
 * reports where the answer really went.
 */
describe('performSessionSend — in_reply_to routes to the requester’s CURRENT session', () => {
  const ASKER = 'sess-asker-1';
  const TARGET = 'sess-target-1';

  async function armRequest() {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    return createSessionRequest({ fromSessionId: ASKER, toSessionId: TARGET, text: 'count the rows' });
  }

  beforeEach(() => {
    sessions = [
      rec(ASKER, { title: 'Asker', taskId: 'task-asker' }),
      rec(TARGET, { title: 'Target', host: 'devbox', taskId: 'task-target' }),
    ];
    addOrdinaryTasksForSessions();
  });

  it('lands in the newer session when the requester TASK moved on', async () => {
    const rq = await armRequest();
    sessions = [
      rec(ASKER, { title: 'Asker', taskId: 'task-asker', process_status: 'stopped', lastActiveAt: '2026-09-11T02:29:00.000Z' }),
      rec('sess-asker-2', { title: 'Asker restarted', taskId: 'task-asker', lastActiveAt: '2026-09-11T02:35:00.000Z' }),
      rec(TARGET, { title: 'Target', taskId: 'task-target' }),
    ];

    const result = await performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: TARGET });

    expect(dispatched().sid).toBe('sess-asker-2');
    expect(result.targetSessionId).toBe('sess-asker-2');
    expect(result.target.handle).toBe('Asker restarted [sess-ask]');
  });

  it('lands in a LIVE fork of the asker even though the fork has its own task', async () => {
    const rq = await armRequest();
    sessions = [
      rec(ASKER, { title: 'Asker', taskId: 'task-asker', process_status: 'stopped' }),
      rec('sess-fork-1', {
        title: 'Fork of Asker', taskId: 'task-fork', forkedFromSessionId: ASKER,
        lastActiveAt: '2026-09-11T02:36:00.000Z',
      }),
      rec(TARGET, { title: 'Target', taskId: 'task-target' }),
    ];
    addOrdinaryTasksForSessions();

    const result = await performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: TARGET });

    expect(dispatched().sid).toBe('sess-fork-1');
    expect(result.targetSessionId).toBe('sess-fork-1');
    // The envelope still names the request, so the fork can tie it to the ask.
    expect(parseWalnutMessage(dispatched().opts.enqueueMessage as string)!.attrs.request).toBe(rq.id);
  });

  it('leaves the common case alone: a live asker still gets its own answer', async () => {
    const rq = await armRequest();
    // A fork exists, but the asker is alive — nothing may be re-routed.
    sessions.push(rec('sess-fork-1', { title: 'Fork of Asker', taskId: 'task-fork', forkedFromSessionId: ASKER }));
    addOrdinaryTasksForSessions();

    const result = await performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: TARGET });

    expect(dispatched().sid).toBe(ASKER);
    expect(result.targetSessionId).toBe(ASKER);
  });

  it('never routes the answer back into the replying session', async () => {
    const rq = await armRequest();
    // Pathological lineage: the replier is itself a fork of the (dead) asker.
    sessions = [
      rec(ASKER, { title: 'Asker', taskId: 'task-asker', archived: true }),
      rec(TARGET, { title: 'Target', taskId: 'task-target', forkedFromSessionId: ASKER }),
    ];

    await expectSendError(
      performSessionSend({ text: 'done', inReplyTo: rq.id, callerSid: TARGET }),
      'origin_session_gone', 410,
    );
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });
});

describe('performSessionSend — a lead that handed its project over', () => {
  // 2026-10-26: Main sent the user's go for six stack deletions to the old lead 85 minutes after
  // it handed its project over, and both leads followed the deletions.
  const OLD = 'sess-old-lead';
  const VP = 'sess-vp-lead';
  const MAIN = 'sess-main';

  beforeEach(() => {
    sessions = [
      rec(OLD, { title: 'Seeds lead', taskId: 'task-old-lead' }),
      rec(VP, { title: 'Garden lead', taskId: 'task-vp-lead' }),
      rec(MAIN, { title: 'Main', taskId: 'task-main' }),
    ];
    tasks = [
      { id: 'task-old-lead', title: 'Seeds lead', phase: 'COMPLETE', org_role: 'lead', project: 'Seeds' },
      { id: 'task-vp-lead', title: 'Garden lead', phase: 'IN_PROGRESS', org_role: 'lead', project: 'Garden', org_leads: ['Seeds'] },
      { id: 'task-main', title: 'Main', phase: 'IN_PROGRESS', org_role: 'main' },
    ];
  });

  it('refuses a session\'s send with a pointer to the lead that took the project over', async () => {
    for (const to of [OLD, 'task-old-lead']) {
      const err = await expectSendError(performSessionSend({ to, text: 'delete the six stacks', callerSid: MAIN }), 'lead_handed_over', 409);
      expect(err.message).toContain('"Seeds lead" (task-old-lead) no longer leads Seeds');
      expect(err.message).toContain('"Garden lead" (task-vp-lead)');
      expect(err.message).toContain('task_send to:"task-vp-lead"');
      expect(err.detail).toEqual({ taskId: 'task-old-lead', currentLeadTaskId: 'task-vp-lead', project: 'Seeds' });
    }
    // Reopened (the user wrote to it), it still points on.
    tasks[0]!.phase = 'NEED_ACTION';
    await expectSendError(performSessionSend({ to: OLD, text: 'status?', callerSid: MAIN }), 'lead_handed_over', 409);
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).not.toHaveBeenCalled();
  });

  it('lets the human, the lead that took over, and a forced send with a reason through', async () => {
    await performSessionSend({ to: OLD, text: 'from the human' });
    // The new lead hears the complete-task rule, not a pointer to itself.
    await expectSendError(performSessionSend({ to: OLD, text: 'one question', callerSid: VP, expectReply: false }), 'target_complete', 409);
    await performSessionSend({
      to: OLD, text: 'one question', callerSid: VP, expectReply: false, force: true, reason: 'its handover left out the stack list',
    });
    await performSessionSend({
      to: OLD, text: 'undo your half', callerSid: MAIN, expectReply: false, force: true, reason: 'it started a deletion the new lead must not repeat',
    });
    expect(sendMessageToSession).toHaveBeenCalledTimes(3);
  });

  it('an open old lead: force needs a reason, which leads the text', async () => {
    tasks[0]!.phase = 'IN_PROGRESS';
    await expectSendError(performSessionSend({ to: OLD, text: 'undo it', callerSid: MAIN, expectReply: false, force: true }), 'bad_request', 400);
    await performSessionSend({
      to: OLD, text: 'stop the deletion you began', callerSid: MAIN, expectReply: false, force: true, reason: 'it started a deletion the new lead must not repeat',
    });
    expect(deliveredText()).toContain('This comes to you although you no longer lead Seeds. Why: it started a deletion the new lead must not repeat');
    expect(deliveredText()).toContain('stop the deletion you began');
  });

  it('a lead that took over and is complete itself: the pointer says how to reach it', async () => {
    tasks[1]!.phase = 'COMPLETE';
    const err = await expectSendError(performSessionSend({ to: OLD, text: 'status?', callerSid: MAIN }), 'lead_handed_over', 409);
    expect(err.message).toContain('That lead\'s task is complete: if Seeds needs it to act, send to task-vp-lead with force:true');
    expect(err.message).not.toContain('task_send to:"task-vp-lead"');
  });

  it('a lead given its project back takes messages again', async () => {
    tasks[1]!.org_leads = [];
    tasks[0]!.phase = 'IN_PROGRESS';
    const result = await performSessionSend({ to: OLD, text: 'welcome back', callerSid: MAIN, expectReply: false });
    expect(result.delivery).toBe('queued');
  });
});

describe('performSessionSend — a subtask never messages its COMPLETE parent', () => {
  // 2026-10-04: a parent may complete while its subtasks run; a peer message
  // reopens a completed task, so a worker's send would pull a closed leader back.
  const PARENT = 'sess-parent-1';
  const CHILD = 'sess-child-1';

  beforeEach(() => {
    sessions = [
      rec(PARENT, { title: 'Leader', taskId: 'task-parent' }),
      rec(CHILD, { title: 'Daily digest', taskId: 'task-child' }),
      rec('sess-peer-1', { title: 'Peer', taskId: 'task-peer' }),
    ];
    tasks = [
      { id: 'task-parent', title: 'Leader', phase: 'COMPLETE' },
      { id: 'task-child', title: 'Daily digest', phase: 'IN_PROGRESS', parent_task_id: 'task-parent' },
      { id: 'task-peer', title: 'Peer', phase: 'IN_PROGRESS' },
    ];
  });

  it('refuses the subtask send with parent_complete, delivers nothing and registers no request', async () => {
    const err = await expectSendError(
      performSessionSend({ to: PARENT, text: 'today\'s digest is out', callerSid: CHILD }),
      'parent_complete', 409,
    );
    expect(err.message).toContain('"Leader" (task-parent)');
    expect(err.message).toContain('is complete');
    expect(err.detail).toEqual({ parentTaskId: 'task-parent' });
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).not.toHaveBeenCalled();
    expect(fs.existsSync(REQUESTS_FILE) ? JSON.parse(fs.readFileSync(REQUESTS_FILE, 'utf8')).requests : []).toEqual([]);
  });

  it('delivers once the parent is reopened, and to an open parent', async () => {
    tasks[0].phase = 'IN_PROGRESS';
    const result = await performSessionSend({ to: PARENT, text: 'done', callerSid: CHILD, expectReply: false });
    expect(result.delivery).toBe('queued');
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('a non-subtask peer reaches a completed task only forced with a reason; the human always does', async () => {
    await expectSendError(
      performSessionSend({ to: PARENT, text: 'from a peer', callerSid: 'sess-peer-1', expectReply: false }),
      'target_complete', 409,
    );
    await performSessionSend({
      to: PARENT, text: 'from a peer, forced', callerSid: 'sess-peer-1', expectReply: false,
      force: true, reason: 'the release it shipped broke checkout',
    });
    await performSessionSend({ to: PARENT, text: 'from the human' });
    expect(sendMessageToSession).toHaveBeenCalledTimes(2);
  });

  it('says parent_complete, never "use task_start", when the completed parent has no live session', async () => {
    sessions = sessions.map((x) => x.claudeSessionId === PARENT ? rec(PARENT, { title: 'Leader', taskId: 'task-parent', archived: true }) : x);
    const err = await expectSendError(performSessionSend({ to: 'task-parent', text: 'done', callerSid: CHILD }), 'parent_complete', 409);
    expect(err.message).not.toContain('task_start');
    // Anyone else learns it is complete; forced, that it has nothing running.
    await expectSendError(performSessionSend({ to: 'task-parent', text: 'hi', callerSid: 'sess-peer-1' }), 'target_complete', 409);
    await expectSendError(performSessionSend({
      to: 'task-parent', text: 'hi', callerSid: 'sess-peer-1', force: true, reason: 'its fix regressed in production',
    }), 'task_has_no_session', 409);
  });

  it('a legacy short-prefix parent link still counts as the parent', async () => {
    tasks[1].parent_task_id = 'task-par';
    await expectSendError(performSessionSend({ to: PARENT, text: 'done', callerSid: CHILD }), 'parent_complete', 409);
  });

  it('a subtask may still message its siblings while the parent is complete', async () => {
    tasks[2].parent_task_id = 'task-parent';
    await performSessionSend({ to: 'sess-peer-1', text: 'sibling note', callerSid: CHILD, expectReply: false });
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('refuses the subtask reply to a request its COMPLETE parent made, and withdraws the request', async () => {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const rq = await createSessionRequest({ fromSessionId: PARENT, toSessionId: CHILD, toTaskId: 'task-child', text: 'reply when done' });

    await expectSendError(
      performSessionSend({ text: 'here is the result', inReplyTo: rq.id, callerSid: CHILD }),
      'parent_complete', 409,
    );
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(await getSessionRequest(rq.id)).toMatchObject({ status: 'withdrawn' });

    // Reopened: the same reply goes through (late, the row is settled).
    tasks[0].phase = 'IN_PROGRESS';
    const ok = await performSessionSend({ text: 'here is the result', inReplyTo: rq.id, callerSid: CHILD });
    expect(ok.repliedTo).toBe(rq.id);
    expect(dispatched().sid).toBe(PARENT);
  });
});

describe('performSessionSend — a session messages a COMPLETE task only with a reason', () => {
  // 2026-10-14, user call: a send to a completed task fails with the right
  // message unless it is forced, and a force needs a valid reason.
  const DONE = 'sess-done-1';
  const PEER = 'sess-peer-2';
  const REASON = 'review found a data-loss bug in its migration';

  beforeEach(() => {
    sessions = [
      rec(DONE, { title: 'Migrate the orders table', taskId: 'task-done' }),
      rec(PEER, { title: 'Checkout fix', taskId: 'task-peer2' }),
    ];
    tasks = [
      { id: 'task-done', title: 'Migrate the orders table', phase: 'COMPLETE' },
      { id: 'task-peer2', title: 'Checkout fix', phase: 'IN_PROGRESS' },
    ];
  });

  it('refuses with target_complete, names the task, says how to force, and leaves no request behind', async () => {
    const err = await expectSendError(
      performSessionSend({ to: 'task-done', text: 'please re-run it', callerSid: PEER }),
      'target_complete', 409,
    );
    expect(err.message).toContain('"Migrate the orders table" (task-done) is complete');
    expect(err.message).toContain('task_get task-done');
    expect(err.message).toContain('force:true with reason:');
    expect(err.detail).toEqual({ taskId: 'task-done', phase: 'COMPLETE' });
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).not.toHaveBeenCalled();
    expect(fs.existsSync(REQUESTS_FILE) ? JSON.parse(fs.readFileSync(REQUESTS_FILE, 'utf8')).requests : []).toEqual([]);
  });

  it('refuses a force with no reason, or one too short to say anything', async () => {
    for (const reason of [undefined, '', '   ', 'redo it']) {
      const err = await expectSendError(
        performSessionSend({ to: 'task-done', text: `again ${reason}`, callerSid: PEER, force: true, reason }),
        'bad_request', 400,
      );
      expect(err.message).toContain('force:true needs a reason');
    }
    // A reason without force is not a force.
    await expectSendError(performSessionSend({ to: 'task-done', text: 'x', callerSid: PEER, reason: REASON }), 'target_complete', 409);
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('a forced send with a reason is delivered, the reason leading the text the task and the user read', async () => {
    const result = await performSessionSend({
      to: 'task-done', text: 'please re-run the migration with the fix', callerSid: PEER, force: true, reason: `  ${REASON}\n `,
    });
    expect(result.delivery).toBe('queued');
    expect(result.requestId).toMatch(/^rq-/);
    const d = dispatched();
    expect(d.sid).toBe(DONE);
    expect(d.busText).toBe(`This message reopens your task, which was complete. Why: ${REASON}\n\nplease re-run the migration with the fix`);
    expect(deliveredText()).toContain(`Why: ${REASON}`);
    expect(deliveredText()).toContain('kind="peer-note"');
  });

  it('keeps a very long reason to its cap, never cutting a surrogate pair in half', async () => {
    const reason = 'x'.repeat(498) + '\u{1F600}\u{1F600}';
    await performSessionSend({ to: 'task-done', text: 'go', callerSid: PEER, force: true, reason, expectReply: false });
    const why = dispatched().busText.split('Why: ')[1].split('\n\n')[0];
    expect(why.length).toBeLessThanOrEqual(501);
    expect(why.endsWith('…')).toBe(true);
    expect(/[\uD800-\uDBFF]…$/.test(why)).toBe(false);
  });

  it('an open task, the human, and an anonymous process are never asked for a reason', async () => {
    tasks[0].phase = 'IN_PROGRESS';
    await performSessionSend({ to: 'task-done', text: 'open now', callerSid: PEER, expectReply: false });
    tasks[0].phase = 'COMPLETE';
    await performSessionSend({ to: 'task-done', text: 'from the human' });
    await performSessionSend({ to: 'task-done', text: 'from a script', callerSid: 'sess-not-tracked' });
    expect(sendMessageToSession).toHaveBeenCalledTimes(3);
    expect(dispatched(1).busText).toBe('from the human');
  });

  it('an answer to a request from a task that completed since is refused the same way, and the request stays open', async () => {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const rq = await createSessionRequest({ fromSessionId: DONE, toSessionId: PEER, toTaskId: 'task-peer2', text: 'tell me when the fix lands' });
    const err = await expectSendError(
      performSessionSend({ text: 'the fix landed', inReplyTo: rq.id, callerSid: PEER }),
      'target_complete', 409,
    );
    expect(err.message).toContain('it finished after asking you');
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(await getSessionRequest(rq.id)).toMatchObject({ status: 'pending' });

    const ok = await performSessionSend({
      text: 'the fix landed', inReplyTo: rq.id, callerSid: PEER, force: true, reason: 'the fix changes what its migration must do',
    });
    expect(ok.repliedTo).toBe(rq.id);
    expect(dispatched().sid).toBe(DONE);
    expect(deliveredText()).toContain('Why: the fix changes what its migration must do');
    expect(await getSessionRequest(rq.id)).toMatchObject({ status: 'replied' });
  });
});

describe('performSessionSend — input validation', () => {
  it('requires non-empty text and a target', async () => {
    sessions = [rec('sess-target-1', { title: 'Target' })];

    await expectSendError(performSessionSend({ to: 'sess-target-1', text: '   ' }), 'bad_request', 400);
    await expectSendError(performSessionSend({ text: 'no target' }), 'bad_request', 400);
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });
});

describe('a worker waiting on a question: its leader is not held behind it', () => {
  // 2026-10-05: a worker asked the user a question; its leader's two messages,
  // carrying the user's answer, were parked behind that prompt for hours.
  const LEADER = 'sess-lead-q1';
  const WORKER = 'sess-work-q1';
  const PEER = 'sess-peer-q1';
  const question = { requestId: 'req-q', toolName: 'AskUserQuestion', input: {}, receivedAt: NOW };

  beforeEach(() => {
    sessions = [
      rec(LEADER, { title: 'Ticket triage', taskId: 'task-lead-q' }),
      rec(WORKER, { title: 'Marketplace ticket', taskId: 'task-work-q', pendingPermission: question } as Partial<SessionRecord>),
      rec(PEER, { title: 'Other work', taskId: 'task-peer-q' }),
    ];
    tasks = [
      { id: 'task-lead-q', title: 'Ticket triage', phase: 'IN_PROGRESS' },
      { id: 'task-work-q', title: 'Marketplace ticket', phase: 'NEED_ACTION', parent_task_id: 'task-lead-q' },
      { id: 'task-peer-q', title: 'Other work', phase: 'IN_PROGRESS' },
    ];
  });

  it('the leader message is dispatched now (the delivery path closes the question)', async () => {
    const result = await performSessionSend({ to: WORKER, text: 'The user said go: post and resolve.', callerSid: LEADER, expectReply: false });
    expect(result.delivery).toBe('queued');
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(enqueueMessage).not.toHaveBeenCalled();
  });

  it('a leader reply to the worker request is dispatched now too', async () => {
    const { createSessionRequest } = await import('../../src/core/session-requests.js');
    const rq = await createSessionRequest({ fromSessionId: WORKER, toSessionId: LEADER, toTaskId: 'task-lead-q', text: 'which one?' });
    const result = await performSessionSend({ text: 'Option one.', inReplyTo: rq.id, callerSid: LEADER });
    expect(result.delivery).toBe('queued');
    expect(dispatched().sid).toBe(WORKER);
  });

  it('a legacy short-prefix parent link still makes the sender the leader', async () => {
    tasks[1].parent_task_id = 'task-lead';
    expect((await performSessionSend({ to: WORKER, text: 'go', callerSid: LEADER, expectReply: false })).delivery).toBe('queued');
  });

  it('anyone else waits behind the question, as before', async () => {
    const peer = await performSessionSend({ to: WORKER, text: 'fyi', callerSid: PEER, expectReply: false });
    expect(peer.delivery).toBe('deferred');
    expect(sendMessageToSession).not.toHaveBeenCalled();
    expect(enqueueMessage).toHaveBeenCalledTimes(1);
  });

  it('a tool permission prompt still holds the leader message (only the user answers it)', async () => {
    sessions[1] = rec(WORKER, { title: 'Marketplace ticket', taskId: 'task-work-q', pendingPermission: { ...question, toolName: 'Bash' } } as Partial<SessionRecord>);
    const result = await performSessionSend({ to: WORKER, text: 'go on the tool', callerSid: LEADER, expectReply: false });
    expect(result.delivery).toBe('deferred');
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });
});

describe('routeWorkerQuestion: a worker AskUserQuestion goes to its leader', () => {
  const LEADER = 'sess-lead-r1';
  const WORKER = 'sess-work-r1';
  // Test data in the real case's language: CJK as \u escapes.
  const INPUT = {
    questions: [{
      question: 'Which of these should I do on P5? (勾哪件做哪件)',
      header: 'Wrap up',
      multiSelect: true,
      options: [
        { label: '1 Post reply + resolve', description: 'Post the drafted reply, then resolve' },
        { label: '2 Log follow-up', description: 'Comment on the tracking item' },
      ],
    }],
  };

  beforeEach(async () => {
    const { _clearRoutedQuestions } = await import('../../src/core/sessions/worker-question.js');
    _clearRoutedQuestions();
    sessions = [
      rec(LEADER, { title: 'Ticket triage', taskId: 'task-lead-r' }),
      rec(WORKER, { title: 'Marketplace ticket', taskId: 'task-work-r' }),
    ];
    tasks = [
      { id: 'task-lead-r', title: 'Ticket triage', phase: 'IN_PROGRESS', session_id: LEADER },
      { id: 'task-work-r', title: 'Marketplace ticket', phase: 'IN_PROGRESS', parent_task_id: 'task-lead-r' },
      { id: 'task-solo-r', title: 'Solo', phase: 'IN_PROGRESS' },
    ];
  });

  it('sends the question to the leader as a request from the worker and tells the worker where it went', async () => {
    const { routeWorkerQuestion } = await import('../../src/core/sessions/worker-question.js');
    const routed = await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-1', input: INPUT });
    expect(routed).not.toBeNull();
    expect(routed!.leaderTaskId).toBe('task-lead-r');
    expect(routed!.requestId).toMatch(/^rq-/);
    expect(routed!.message).toContain('your leader, "Ticket triage" (task task-lead-r), not to the user');
    expect(routed!.message).toContain(`as request ${routed!.requestId}`);
    expect(routed!.message).toContain('Do not ask the user.');

    expect(dispatched().sid).toBe(LEADER);
    const delivered = deliveredText();
    const env = parseWalnutMessage(delivered)!;
    expect(env.kind).toBe('peer-note');
    expect(env.attrs['from-task']).toBe('task-work-r');
    expect(env.attrs.request).toBe(routed!.requestId);
    expect(env.attrs.title).toBe('Question: Wrap up: Which of these should I do on P5? (勾哪件做哪件)');
    expect(env.body).toContain('Question (Wrap up), pick any number: Which of these should I do on P5?');
    expect(env.body).toContain('  - 1 Post reply + resolve: Post the drafted reply, then resolve');
    expect(env.body).toContain('  - 2 Log follow-up: Comment on the tracking item');
    expect(delivered).toContain(`Reply when done: mcp__walnut__task_send {"in_reply_to":"${routed!.requestId}"`);
    expect((await getSessionRequest(routed!.requestId!))).toMatchObject({ fromSessionId: WORKER, toSessionId: LEADER, status: 'pending' });
  });

  it('a replay of the same CLI request answers from the first route, without asking the leader twice', async () => {
    const { routeWorkerQuestion } = await import('../../src/core/sessions/worker-question.js');
    // Its own question text: the peer throttle suppresses a duplicate send.
    const input = { questions: [{ question: 'Is the rollout done?' }] };
    const first = await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-2', input });
    const again = await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-2', input });
    expect(first).not.toBeNull();
    expect(again).toEqual(first);
    expect(sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('stays with the user: no parent, a COMPLETE parent, a parent with no session, or no question text', async () => {
    const { routeWorkerQuestion } = await import('../../src/core/sessions/worker-question.js');
    expect(await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-solo-r', requestId: 'req-3', input: INPUT })).toBeNull();
    expect(await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-4', input: { questions: [{ question: '  ' }] } })).toBeNull();
    tasks[0].phase = 'COMPLETE';
    expect(await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-5', input: INPUT })).toBeNull();
    tasks[0].phase = 'IN_PROGRESS';
    sessions = sessions.filter((s) => s.claudeSessionId !== LEADER);
    tasks[0].session_id = undefined;
    expect(await routeWorkerQuestion({ sessionId: WORKER, taskId: 'task-work-r', requestId: 'req-6', input: INPUT })).toBeNull();
    expect(sendMessageToSession).not.toHaveBeenCalled();
  });

  it('formats several questions, numbered, and skips empty options', async () => {
    const { formatWorkerQuestion } = await import('../../src/core/sessions/worker-question.js');
    const out = formatWorkerQuestion({ questions: [
      { question: 'First?', options: [{ label: 'A' }, { label: ' ' }] },
      { question: 'Second?', header: 'H2' },
    ] })!;
    expect(out.title).toBe('Question: First?');
    expect(out.text).toContain('Question 1 of 2: First?\n  - A');
    expect(out.text).toContain('Question 2 of 2 (H2): Second?');
    expect(out.text).not.toContain('  - \n');
    expect(formatWorkerQuestion(undefined)).toBeNull();
  });
});
