/**
 * The `session` executor: where a fire actually lands.
 *
 * The four answers it must get right, in this order:
 *   live session on the task     → send into it;
 *   only a stopped one, or one the infrastructure killed
 *                                → send anyway (a cold --resume keeps the transcript);
 *   no resumable session, task open → start a new session ON THAT TASK;
 *   task gone or completed       → error + notify, and never a new task.
 *
 * The delivery seam is injected (same shape as the watcher's toolDeps) so these
 * assert the RESOLUTION, not four modules' internals.
 */
import { describe, it, expect, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-session-executor'));

import { WALNUT_HOME } from '../../../src/constants.js';
import { createSessionExecutor, type SessionDelivery } from '../../../src/core/routines/executors/session.js';
import { triggerRunSessionId, triggerRunSessionIds } from '../../../src/core/routines/routine-run-ids.js';
import { buildTriggerMessage } from '../../../src/core/routines/trigger-envelope.js';
import { parseWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js';
import type { CronJob } from '../../../src/core/cron/types.js';

type Sessions = Awaited<ReturnType<SessionDelivery['sessionsForTask']>>;

function fakeDelivery(over: Partial<SessionDelivery> = {}) {
  const calls = {
    sent: [] as Array<{ sessionId: string; message: string; taskId: string; messageId?: string }>,
    started: [] as Array<{ message: string; taskId: string; cwd: string; host?: string; title?: string }>,
    notified: [] as Array<{ title: string; body?: string; dedupKey: string; taskId?: string }>,
  };
  const delivery: SessionDelivery = {
    sessionsForTask: async () => [] as Sessions,
    sendToSession: async (sessionId, message, taskId, opts) => { calls.sent.push({ sessionId, message, taskId, ...(opts?.messageId ? { messageId: opts.messageId } : {}) }); opts?.onStored?.(); },
    getTask: async () => null,
    startSession: async (params) => { calls.started.push(params); },
    notify: async (input) => { calls.notified.push(input); },
    ...over,
  };
  // No real launch behind these fakes, so nothing will ever show up to wait for.
  return { delivery, calls, launchVisibleWaitMs: 0 };
}

function job(over: Partial<CronJob> = {}): CronJob {
  return {
    id: 'job-1',
    name: 'PR comments',
    enabled: true,
    createdAtMs: 1,
    updatedAtMs: 1,
    schedule: { kind: 'every', everyMs: 300_000 },
    sessionTarget: 'isolated',
    wakeMode: 'now',
    payload: { kind: 'agentTurn', message: 'read them' },
    executor: { type: 'session', config: { target: 'task-1', prompt: 'read them', instructions: 'read them' } },
    check: { run: 'bash check.sh', host: '__local__', cwd: '/repo' },
    state: {},
    ...over,
  };
}

const REF = { type: 'session', config: { target: 'task-1', prompt: 'read them', instructions: 'read them' } };
const FIRE = buildTriggerMessage({ name: 'PR comments' }, { atMs: 1, items: [{ id: 'c1' }] }, 'read them');

describe('session executor: accepted capacity wait', () => {
  it('reports the original message queued without a fake session delivery or record wait', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }),
      startSession: vi.fn(async () => ({ queued: true as const })) });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE);
    expect(result.status).toBe('ok');
    expect(result.summary).toContain('waiting for a free slot');
    expect(result.delivered).toBeUndefined();
    expect(f.delivery.startSession).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'task-1', jobId: 'job-1' }));
  });
});

describe('session executor: validate', () => {
  const exec = createSessionExecutor(fakeDelivery());

  it('requires both a target task and a prompt', () => {
    expect(exec.validate({ prompt: 'x' }).ok).toBe(false);
    expect(exec.validate({ target: 'task-1' }).ok).toBe(false);
    expect(exec.validate({ target: '  ', prompt: 'x' }).ok).toBe(false);
  });

  it('trims and mirrors the prompt into `instructions` for the cron engine', () => {
    const out = exec.validate({ target: ' task-1 ', prompt: ' read them ' });
    expect(out).toEqual({ ok: true, config: { target: 'task-1', prompt: 'read them', instructions: 'read them' } });
  });

  it('preserves declared portable work and required capabilities through the real config validator', () => {
    const out = exec.validate({ target: 'task-1', prompt: 'Read server notes', placement: { portable: true, capabilities: ['always-on'] } });
    expect(out.ok && out.config.placement).toEqual({ portable: true, capabilities: ['always-on'] });
    expect(exec.validate({ target: 'task-1', prompt: 'x', placement: { portable: false } })).toEqual({ ok: true, config: { target: 'task-1', prompt: 'x', instructions: 'x' } });
    expect(exec.validate({ target: 'task-1', prompt: 'x', placement: { portable: false, capabilities: ['linux'] } }).ok).toBe(false);
  });

  it('accepts a legacy payload edit that only set `instructions`', () => {
    const out = exec.validate({ target: 'task-1', instructions: 'from the legacy payload' });
    expect(out.ok && out.config.prompt).toBe('from the legacy payload');
  });
});

describe('session executor: delivery', () => {
  it('sends the fire into the live session and names it in the summary', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'dead-1', process_status: 'stopped' },
        { claudeSessionId: 'sid-abcdef12', process_status: 'idle', title: 'PR work' },
      ] as Sessions,
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.status).toBe('ok');
    expect(result.summary).toBe('sent to session PR work [sid-abcd]');
    expect(calls.sent).toHaveLength(1);
    expect(calls.sent[0].sessionId).toBe('sid-abcdef12');
    expect(calls.sent[0].taskId).toBe('task-1');
    // The envelope reaches the session unchanged — it was already built.
    expect(calls.sent[0].message).toBe(FIRE);
    expect(calls.started).toEqual([]);
  });

  // The same fires get the same id on every try (trigger-check-core.ts fireMessageId): a fire
  // delivered before a restart lost its mark is kept once by the session's queue.
  it('sends under the id the run was given, into a live session and into a stopped one alike', async () => {
    for (const status of ['idle', 'stopped']) {
      const { delivery, calls } = fakeDelivery({
        sessionsForTask: async () => [{ claudeSessionId: 'sid-abcdef12', process_status: status }] as Sessions,
        getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
      });
      const exec = createSessionExecutor({ delivery, launchVisibleWaitMs: 0 });
      expect((await exec.run(job(), REF, FIRE, { messageId: 'qm-trigger-f0123456789abcdef0123' })).status).toBe('ok');
      // A run with no id (a scheduled run, an older caller) leaves it to the queue to mint one.
      expect((await exec.run(job(), REF, FIRE)).status).toBe('ok');
      expect(calls.sent.map((s) => s.messageId), status).toEqual(['qm-trigger-f0123456789abcdef0123', undefined]);
    }
  });

  it('ignores an archived session, even a running one', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'old', process_status: 'running', archived: true }] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.status).toBe('ok');
    expect(calls.sent).toEqual([]);
    expect(calls.started).toHaveLength(1);
  });

  // The idle reaper kills the CLI after ~2h of quiet and the record reads
  // 'stopped'; a trigger typically fires hours after the session that set it up
  // went quiet, so this is THE common case. The transcript is intact and a send
  // cold-resumes it, which is what the user's own next message would do too.
  it('resumes a STOPPED session instead of starting a new one (the conversation keeps its memory)', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'sid-stopped1', process_status: 'stopped', title: 'Watch the PR' },
      ] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result).toEqual({
      status: 'ok',
      summary: 'resumed session Watch the PR [sid-stop]',
      // The audit trail's record of this fire: which session, and the exact
      // text it received. Without both, the flyout can only say "delivered".
      delivered: { sessionId: 'sid-stopped1', text: FIRE },
    });
    expect(calls.sent).toEqual([{ sessionId: 'sid-stopped1', message: FIRE, taskId: 'task-1' }]);
    expect(calls.started).toEqual([]);
  });

  it('prefers a live session over a stopped one, and the most recent among equals', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'stopped-new', process_status: 'stopped', lastActiveAt: '2026-09-15T12:00:00Z' },
        { claudeSessionId: 'idle-old', process_status: 'idle', lastActiveAt: '2026-09-14T08:00:00Z' },
        { claudeSessionId: 'idle-new', process_status: 'idle', lastActiveAt: '2026-09-14T09:00:00Z' },
      ] as Sessions,
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(calls.sent[0].sessionId).toBe('idle-new');
    expect(result.summary).toMatch(/^sent to session/);
  });

  it("an 'error' of unknown cause is terminal: the task gets a new session, as everywhere else", async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'crashed', process_status: 'error' }] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(calls.sent).toEqual([]);
    expect(calls.started).toHaveLength(1);
  });

  // A host outage is what piles fires up, and the replay arrives while the session
  // the same outage killed still reads 'error'. Replacing it threw away a
  // six-week conversation and, with seven fires in flight, started seven.
  it('resumes a session the INFRASTRUCTURE killed instead of replacing it', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'sid-killed01', process_status: 'error', status_reason: 'remote_unreachable', title: 'Slack sweep' },
      ] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.summary).toBe('resumed session Slack sweep [sid-kill]');
    expect(calls.sent.map((c) => c.sessionId)).toEqual(['sid-killed01']);
    expect(calls.started).toEqual([]);
  });

  // A send to a session whose host is still down would only queue behind a
  // resume that cannot happen; the fire proves only ITS OWN host is up.
  it('does not resume an infrastructure-killed session on a host other than the fire\'s', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'elsewhere', process_status: 'error', status_reason: 'remote_unreachable', host: 'old-box' },
      ] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(calls.sent).toEqual([]);
    expect(calls.started).toHaveLength(1);
    // A plain scheduled run has no fire, so no host is known to be up either.
    const scheduled = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'killed', process_status: 'error', status_reason: 'remote_unreachable' }] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    await createSessionExecutor({ delivery: scheduled.delivery, launchVisibleWaitMs: 0 }).run(job({ check: undefined }), REF, 'read them');
    expect(scheduled.calls.started).toHaveLength(1);
  });

  it('an error the WORK caused stays terminal, whatever else the record says', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'refused', process_status: 'error', status_reason: 'remote_unreachable', errorKind: 'terminal' },
        { claudeSessionId: 'user-ended', process_status: 'error', status_reason: 'user_terminated' },
      ] as Sessions,
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
    });
    await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(calls.sent).toEqual([]);
    expect(calls.started).toHaveLength(1);
  });

  it('starts a new session on the SAME task when none is resumable, using the task cwd', async () => {
    const { delivery, calls } = fakeDelivery({
      getTask: async () => ({ id: 'task-1', cwd: '/repo/checkout', phase: 'TODO' }),
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result).toEqual({
      status: 'ok',
      summary: 'restarted session on task task-1',
      // No session id: the launch reported none and no record showed up, so the
      // audit says nothing rather than guessing. The text is still recorded.
      delivered: { text: FIRE },
    });
    expect(calls.started).toEqual([{
      message: FIRE, taskId: 'task-1', cwd: '/repo/checkout', title: 'Trigger: PR comments', jobId: 'job-1',
    }]);
  });

  // A session's title is derived from its launch message when the caller gives
  // none, so a trigger's restart used to name it `<walnut-message kind="trigger"…`
  // and nothing renamed it afterwards (observed on prod).
  it('names a restarted session after the trigger, never after the envelope', async () => {
    const { delivery, calls } = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO' }) });
    await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job({ name: 'Nightly deploy watch' }), REF, FIRE);
    expect(calls.started[0].title).toBe('Trigger: Nightly deploy watch');
    expect(calls.started[0].title).not.toContain('walnut-message');
  });

  it('falls back to the check cwd, then to the Walnut home', async () => {
    const { delivery, calls } = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO' }) });
    const exec = createSessionExecutor({ delivery, launchVisibleWaitMs: 0 });
    await exec.run(job(), REF, FIRE);
    expect(calls.started[0].cwd).toBe('/repo');
    await exec.run(job({ check: { run: 'x', host: '__local__' } }), REF, FIRE);
    expect(calls.started[1].cwd).toBe(WALNUT_HOME);
  });

  it('restarts on the trigger host, or the host the old session ran on', async () => {
    const remote = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO' }) });
    await createSessionExecutor(remote).run(job({ check: { run: 'x', host: 'devbox' } }), REF, FIRE);
    expect(remote.calls.started[0].host).toBe('devbox');

    const inherited = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'gone', process_status: 'error', host: 'devbox' }] as Sessions,
      getTask: async () => ({ id: 'task-1', phase: 'TODO' }),
    });
    await createSessionExecutor(inherited).run(job(), REF, FIRE);
    expect(inherited.calls.started[0].host).toBe('devbox');
  });

  it('L3: a task whose conversation lives on another host than the trigger restarts there, never on the trigger\'s host', async () => {
    // Its errored session on this machine (no host) and the trigger on a dev host: naming the dev host is refused by task-start.
    const local = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'here', process_status: 'error', status_reason: 'remote_unreachable' }] as Sessions,
      getTask: async () => ({ id: 'task-1', phase: 'IN_PROGRESS' }),
    })
    await createSessionExecutor(local).run(job({ check: { run: 'x', host: 'devbox' } }), REF, FIRE)
    expect(local.calls.started).toHaveLength(1)
    expect(local.calls.started[0].host).toBeUndefined()
    // The newest conversation's host wins over an older one's.
    const two = fakeDelivery({
      sessionsForTask: async () => [
        { claudeSessionId: 'old', process_status: 'stopped', archived: true, host: 'old-box', lastActiveAt: '2026-11-01T00:00:00Z' },
        { claudeSessionId: 'new', process_status: 'error', host: 'new-box', lastActiveAt: '2026-11-20T00:00:00Z' },
      ] as Sessions,
      getTask: async () => ({ id: 'task-1', phase: 'IN_PROGRESS' }),
    })
    await createSessionExecutor(two).run(job({ check: { run: 'x', host: 'devbox' } }), REF, FIRE)
    expect(two.calls.started[0].host).toBe('new-box')
  })

  it('a missing task is an error plus a notification, never a new task', async () => {
    const { delivery, calls } = fakeDelivery({ getTask: async () => null });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.status).toBe('error');
    expect(result.error).toContain('task task-1 is gone');
    expect(result.error).toContain('will not resurrect it');
    expect(calls.started).toEqual([]);
    expect(calls.notified[0].dedupKey).toBe('trigger-target:job-1:gone');
  });

  it('a COMPLETE task is the same refusal (the human closed it)', async () => {
    const { delivery, calls } = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'COMPLETE' }) });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.status).toBe('error');
    expect(result.error).toContain('is complete');
    expect(calls.started).toEqual([]);
    expect(calls.notified[0].taskId).toBe('task-1');
  });

  it('a plain scheduled run (no envelope yet) is wrapped before delivery', async () => {
    const { delivery, calls } = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'sid-1', process_status: 'running' }] as Sessions,
    });
    await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job({ check: undefined }), REF, 'read them');
    const parsed = parseWalnutMessage(calls.sent[0].message)!;
    expect(parsed.kind).toBe('trigger');
    expect(parsed.attrs.note).toBe('scheduled');
    expect(parsed.body).toBe('read them');
  });
});

describe('session executor: one delivery per task at a time', () => {
  it('reports the id the launch minted, never the slot of the session it replaced', async () => {
    const { delivery } = fakeDelivery({
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
      startSession: async () => ({ sessionId: 'minted-1' }),
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE);
    expect(result.delivered).toEqual({ sessionId: 'minted-1', text: FIRE });
  });

  // Two deliveries to one task that overlap both see "no session" and each start
  // one; two triggers on one task firing at a reconnect is how that happens.
  it('a delivery queued behind a launch sends into the session that launch started', async () => {
    let launched = false;
    const { delivery, calls } = fakeDelivery({
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'IN_PROGRESS' }),
      sessionsForTask: async () => (launched
        ? [{ claudeSessionId: 'new-1', process_status: 'idle', title: 'Trigger: PR comments' }]
        : []) as Sessions,
      // An engine that issues its own ids: the record appears a moment AFTER the
      // launch returns, and the executor must wait for it.
      startSession: async (params) => {
        calls.started.push(params);
        setTimeout(() => { launched = true; }, 30);
      },
    });
    const exec = createSessionExecutor({ delivery, launchVisibleWaitMs: 2_000 });
    const [first, second] = await Promise.all([
      exec.run(job(), REF, FIRE),
      exec.run(job({ id: 'job-2', name: 'CI status' }), REF, FIRE),
    ]);
    expect(calls.started).toHaveLength(1);
    expect(calls.sent.map((c) => c.sessionId)).toEqual(['new-1']);
    expect(first.delivered?.sessionId).toBe('new-1');
    expect(second.summary).toBe('sent to session Trigger: PR comments [new-1]');
  });

  it('never makes one task wait on another', async () => {
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    const order: string[] = [];
    const { delivery } = fakeDelivery({
      getTask: async (taskId) => ({ id: taskId, cwd: '/repo', phase: 'IN_PROGRESS' }),
      startSession: async (params) => {
        if (params.taskId === 'task-a') await gateA;
        order.push(params.taskId);
        return { sessionId: `sid-${params.taskId}` };
      },
    });
    const exec = createSessionExecutor({ delivery, launchVisibleWaitMs: 0 });
    const refFor = (target: string) => ({ type: 'session', config: { target, prompt: 'p', instructions: 'p' } });
    const a = exec.run(job(), refFor('task-a'), FIRE);
    await exec.run(job(), refFor('task-b'), FIRE);
    expect(order).toEqual(['task-b']);
    releaseA();
    await a;
    expect(order).toEqual(['task-b', 'task-a']);
  });

  it('a send that waited for an engine switch is recorded with the session that took over, not the one it was aimed at', async () => {
    const marked: unknown[] = [];
    const { delivery } = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'sid-1', process_status: 'idle' }] as Sessions,
      sendToSession: async (_sid, message, _task, opts) => { opts?.onStored?.({ id: 'qm-1', sessionId: 'sid-2', message }); },
    });
    const result = await createSessionExecutor({ delivery, launchVisibleWaitMs: 0 }).run(job(), REF, FIRE, { markSent: async (i: unknown) => { marked.push(i); } } as never);
    expect(result).toMatchObject({ status: 'ok', delivered: { sessionId: 'sid-2' }, summary: expect.stringContaining('sid-2') });
    expect(marked).toMatchObject([{ sessionId: 'sid-2' }]);
  });

  // A delivery that ran after its caller had given up would deliver twice (the
  // daemon replays the unacked fire), so a waiter gives up BEFORE doing anything.
  it('a delivery stuck behind another gives up without delivering, and the task frees up', async () => {
    let releaseHolder!: () => void;
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve; });
    let sends = 0;
    const { delivery } = fakeDelivery({
      sessionsForTask: async () => [{ claudeSessionId: 'sid-1', process_status: 'idle' }] as Sessions,
      sendToSession: async () => {
        sends += 1;
        if (sends === 1) await holderGate;
      },
    });
    const exec = createSessionExecutor({ delivery, launchVisibleWaitMs: 0, taskWaitMaxMs: 50, taskHoldMaxMs: 200 });
    const holder = exec.run(job(), REF, FIRE);
    await expect(exec.run(job(), REF, FIRE)).rejects.toThrow(/still running/);
    expect(sends).toBe(1);
    // The hold lease ends a stuck holder's claim, so the task is not blocked forever.
    await new Promise((r) => setTimeout(r, 250));
    await expect(exec.run(job(), REF, FIRE)).resolves.toMatchObject({ status: 'ok' });
    expect(sends).toBe(2);
    releaseHolder();
    await holder;
  });
});

describe('session executor: a Start the host gate refuses', () => {
  function gateRefusal(kind = 'claude_outdated') {
    const err = new Error('Claude Code on Build box is 2.1.220, but Opus 5.5 needs 2.1.280 or newer.') as Error & { statusCode: number; body: Record<string, unknown> };
    err.name = 'QuickStartError';
    err.statusCode = 409;
    err.body = { error: err.message, code: 'host_not_ready', kind, host: 'buildbox' };
    return err;
  }
  const remoteJob = () => job({ id: `job-gate-${Math.random().toString(36).slice(2, 8)}`, check: { run: 'bash check.sh', host: 'buildbox', cwd: '/repo' } });

  it('is a terminal error RESULT (never a throw, so the fire is not replayed), told once per problem', async () => {
    let refuse = true;
    const { delivery, calls, launchVisibleWaitMs } = fakeDelivery({
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'TODO' }),
      startSession: async () => { if (refuse) throw gateRefusal(); return { sessionId: 'minted-1' }; },
    });
    const exec = createSessionExecutor({ delivery, launchVisibleWaitMs });
    const j = remoteJob();
    for (let i = 0; i < 3; i++) {
      expect(await exec.run(j, REF as never, FIRE)).toEqual({ status: 'error', error: gateRefusal().message });
    }
    expect(calls.notified).toHaveLength(1);
    expect(calls.notified[0]).toEqual({
      title: 'Trigger "PR comments" could not start a session', body: gateRefusal().message,
      dedupKey: `${j.id}|buildbox|host_not_ready|claude_outdated`, taskId: 'task-1',
      // A trigger (a job with a check), not a routine the user made: no bell for the user.
      userRoutine: false,
    });
    // The problem clears and a later one comes back: told again.
    refuse = false;
    expect((await exec.run(j, REF as never, FIRE)).status).toBe('ok');
    refuse = true;
    await exec.run(j, REF as never, FIRE);
    expect(calls.notified).toHaveLength(2);
  });

  it('any other launch failure still throws (the registry decides whether to retry it)', async () => {
    const { delivery, launchVisibleWaitMs } = fakeDelivery({
      getTask: async () => ({ id: 'task-1', cwd: '/repo', phase: 'TODO' }),
      startSession: async () => { throw new Error('disk full'); },
    });
    await expect(createSessionExecutor({ delivery, launchVisibleWaitMs }).run(remoteJob(), REF as never, FIRE)).rejects.toThrow('disk full');
  });
});

describe('session executor: the run is marked sent only by a real store', () => {
  const live = [{ claudeSessionId: 'live-1', process_status: 'running', lastActiveAt: '2026-11-21T00:00:00Z' }] as Sessions;

  it('marks the run when the row is stored, with the slot\'s fixed message id', async () => {
    const markSent = vi.fn(async () => {});
    let seen: { messageId?: string } | undefined;
    const f = fakeDelivery({
      sessionsForTask: async () => live,
      getTask: async () => ({ id: 'task-1', phase: 'IN_PROGRESS' }),
      sendToSession: async (_sid, _msg, _task, opts) => { seen = opts; opts?.onStored?.(); },
    });
    await createSessionExecutor(f).run(job({ check: undefined }), REF, 'read them', { slotMs: 1_000, markSent });
    expect(markSent).toHaveBeenCalledTimes(1);
    expect(markSent).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'live-1' }));
    expect(seen?.messageId).toMatch(/^qm-routine-[0-9a-f]{16}$/);
  });

  it('marks nothing when the send returned without storing a row (a notice held in memory)', async () => {
    const markSent = vi.fn(async () => {});
    const f = fakeDelivery({
      sessionsForTask: async () => live,
      getTask: async () => ({ id: 'task-1', phase: 'IN_PROGRESS' }),
      sendToSession: async () => {},
    });
    const result = await createSessionExecutor(f).run(job({ check: undefined }), REF, 'read them', { slotMs: 1_000, markSent });
    expect(result.status).toBe('ok');
    expect(markSent).not.toHaveBeenCalled();
  });
});

/**
 * With the leader switch's automatic takeover on, a trigger fire's message is taken once by its id
 * (ctx.onceById: session-message-queue.ts enqueueMessage `onceById`, its fate kept in the queue file,
 * leader data a standby copy carries). A fire another machine may have delivered already
 * (ctx.inDoubt: its op has no outcome at the witnesses) goes only where its id is taken once: into
 * a session's queue, never into a session launched for it (a second launch is a second session).
 */
describe('session executor: a trigger fire with the automatic takeover on', () => {
  const live = async () => [{ claudeSessionId: 'sid-abcdef12', process_status: 'idle' }] as Sessions;

  it('sends with onceById, so the queue takes the message id once', async () => {
    const seen: Array<{ messageId?: string; onceById?: boolean }> = [];
    const f = fakeDelivery({ sessionsForTask: live, sendToSession: async (_s, _m, _t, opts) => { seen.push({ messageId: opts?.messageId, onceById: opts?.onceById }); opts?.onStored?.(); } });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true });
    expect(result.status).toBe('ok');
    expect(seen).toEqual([{ messageId: 'qm-trigger-fabc', onceById: true }]);
  });

  it('a fire in doubt with a session to send into is sent there, by its id once', async () => {
    const seen: Array<{ onceById?: boolean }> = [];
    const f = fakeDelivery({ sessionsForTask: live, sendToSession: async (_s, _m, _t, opts) => { seen.push({ onceById: opts?.onceById }); opts?.onStored?.(); } });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(result.status).toBe('ok');
    expect(seen).toEqual([{ onceById: true }]);
  });

  it('a fire in doubt with no session to send into is launched again, under the fire\'s own session id', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async () => null, takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(f.calls.started).toHaveLength(1);
    expect((f.calls.started[0] as { sessionId?: string }).sessionId).toBe(triggerRunSessionId('qm-trigger-fabc'));
    expect(result.status).toBe('ok');
    expect(result.setAside).toBeUndefined();
  });

  it('a fire whose own session exists already (the previous machine launched it) launches and sends nothing: it ran', async () => {
    const asked: string[] = [];
    const f = fakeDelivery({
      getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }),
      sessionsForTask: async () => [{ claudeSessionId: triggerRunSessionId('qm-trigger-fabc'), process_status: 'idle' }] as Sessions,
      sessionStart: async (sid) => { asked.push(sid); return sid === triggerRunSessionId('qm-trigger-fabc') ? 'started' : null; },
      takenOnce: async () => false,
    });
    const markSent = vi.fn(async () => {});
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true, markSent });
    expect(f.calls.started).toEqual([]);
    expect(f.calls.sent).toEqual([]);
    expect(result).toMatchObject({ status: 'ok', ranAlready: true, delivered: { sessionId: triggerRunSessionId('qm-trigger-fabc') } });
    expect(markSent).toHaveBeenCalled();
  });

  it('a fire whose own session is recorded and not started yet is tried again, never launched a second time', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async () => 'pending', takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(f.calls.started).toEqual([]);
    expect(result).toMatchObject({ status: 'error', retryable: true });
  });

  it('a fire whose own session never ran (its start failed) gives that id up and launches under its next one', async () => {
    const ids = triggerRunSessionIds('qm-trigger-fabc');
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async (sid) => sid === ids[0] ? 'failed' : null, takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(result.status).toBe('ok');
    expect((f.calls.started[0] as { sessionId?: string }).sessionId).toBe(ids[1]);
  });

  it('a fire whose own session failed and whose host did not confirm it stopped is not launched again (a final error)', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async () => 'unsure', takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(f.calls.started).toEqual([]);
    expect(result.status).toBe('error');
    expect(result.retryable).toBeUndefined();
  });

  it('a fire whose every own session failed is not launched again', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async () => 'failed', takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(f.calls.started).toEqual([]);
    expect(result.status).toBe('error');
    expect(result.retryable).toBeUndefined();
  });

  it('a fire whose own session waits for a free slot on the task (its start queue names it) is followed: nothing launched', async () => {
    const sid = triggerRunSessionId('qm-trigger-fabc');
    const markSent = vi.fn(async () => {});
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo', start_queue: { routine_session_id: sid } }), sessionStart: async () => null, takenOnce: async () => false });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true, markSent });
    expect(f.calls.started).toEqual([]);
    expect(result).toMatchObject({ status: 'ok', followed: true });
    expect(markSent).toHaveBeenCalled();
  });

  it('a fire whose id the queue took once already (a launch an engine gave its own id) launches nothing', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), sessionStart: async () => null, takenOnce: async (id) => id === 'qm-trigger-fabc' });
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true, inDoubt: true });
    expect(f.calls.started).toEqual([]);
    expect(result).toMatchObject({ status: 'ok', ranAlready: true });
  });

  it('with the takeover off a launch takes no derived id', async () => {
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }) });
    await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc' });
    expect((f.calls.started[0] as { sessionId?: string }).sessionId).toBeUndefined();
  });

  it('a launch of a fire taken by its id once records the id, so a replay into the launched session queues nothing', async () => {
    const noted: string[] = []
    const f = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), noteTakenOnce: async (id) => { noted.push(id) } })
    const result = await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc', onceById: true })
    expect(result.status).toBe('ok')
    expect(f.calls.started).toHaveLength(1)
    expect(noted).toEqual(['qm-trigger-fabc'])
    // With the takeover off a launch records nothing.
    const off = fakeDelivery({ getTask: async () => ({ id: 'task-1', phase: 'TODO', cwd: '/repo' }), noteTakenOnce: async (id) => { noted.push(id) } })
    await createSessionExecutor(off).run(job(), REF, FIRE, { messageId: 'qm-trigger-fdef' })
    expect(noted).toEqual(['qm-trigger-fabc'])
  });

  it('with the takeover off nothing changes: no onceById on the send', async () => {
    const seen: Array<{ onceById?: boolean }> = [];
    const f = fakeDelivery({ sessionsForTask: live, sendToSession: async (_s, _m, _t, opts) => { seen.push({ onceById: opts?.onceById }); opts?.onStored?.(); } });
    await createSessionExecutor(f).run(job(), REF, FIRE, { messageId: 'qm-trigger-fabc' });
    expect(seen).toEqual([{ onceById: undefined }]);
  });
});
