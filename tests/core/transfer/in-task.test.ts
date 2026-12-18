/**
 * Every transfer keeps its task (2026-12-18, the user: "the trasnfer shoudl always be the same task").
 * transferInTask maps each pick of the Transfer dialog onto a path inside the task; the paths
 * themselves (the move, the switch, the live controls) are stubbed and record what they were asked.
 *
 * The class guard: every pick the planner accepts answers with the SAME task id, and nothing here
 * ever makes a task (task-manager's addTask is wired to fail the test).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const E = vi.hoisted(() => ({
  switches: [] as Array<Record<string, unknown>>,
  models: [] as Array<{ sid: string; model: unknown; choice?: unknown }>,
  efforts: [] as Array<{ sid: string; effort: unknown }>,
  modes: [] as Array<{ sid: string; mode: unknown }>,
  sends: [] as Array<Record<string, unknown>>,
  switchError: null as Error | null,
  session: {
    claudeSessionId: 'sid-1', taskId: 't-1', engine: 'claude', host: undefined as string | undefined,
    cwd: '/work/marina', mode: 'default', cliModel: 'opus', effort: 'high', process_status: 'idle',
  } as Record<string, unknown>,
  capRefuses: false,
}));

vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => {
    if (id !== 't-1') throw new Error(`No task found: ${id}`);
    return { id: 't-1', title: 'Speed up the parser', phase: 'IN_PROGRESS', project: 'Marina' };
  },
  addTask: async () => { throw new Error('a transfer must never make a task'); },
}));
vi.mock('../../../src/core/sessions/task-session-claim.js', () => ({
  taskConversation: async () => E.session,
}));
vi.mock('../../../src/core/config-manager.js', () => ({
  getConfig: async () => ({ hosts: { clouddev: { hostname: 'clouddev', enabled: true } } }),
}));
vi.mock('../../../src/core/session-channel/revoked-hosts.js', () => ({ revokedWhy: () => null }));
vi.mock('../../../src/core/hosts/named-paths.js', () => ({
  pathsOnHost: async (_host: string, paths: string[]) => ({ present: paths.filter((p) => p !== '/nowhere'), missing: paths.filter((p) => p === '/nowhere') }),
}));
vi.mock('../../../src/core/hosts/host-profile.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/hosts/host-profile.js')>()),
  readHostProfile: async (host: string) => (host === 'clouddev' ? { probed: { home: '/home/dev' } } : null),
}));
vi.mock('../../../src/core/sessions/delegated-mode.js', () => ({
  capStartMode: async () => { if (E.capRefuses) throw new Error('A session cannot start one in bypass'); },
}));
vi.mock('../../../src/core/sessions/engine-switch.js', () => {
  class EngineSwitchError extends Error {
    constructor(message: string, readonly status: number, readonly code: string) { super(message); }
  }
  return {
    EngineSwitchError,
    requestEngineSwitch: async (req: Record<string, unknown>) => {
      E.switches.push(req);
      if (E.switchError) throw E.switchError;
      return { state: 'done', taskId: req.taskId, switchId: 'es-1', sessionId: 'sid-2', engine: req.engine, host: req.host ?? '__local__', transcriptPath: '/t.md', moved: req.host ? ['repo -> /there'] : undefined };
    },
  };
});
vi.mock('../../../src/core/sessions/session-controls.js', () => {
  class SessionControlError extends Error { constructor(message: string, public statusCode: number) { super(message); } }
  return {
    SessionControlError,
    applySessionModelChange: async (sid: string, model: unknown, opts: { choice?: unknown }) => { E.models.push({ sid, model, choice: opts.choice }); return {}; },
    applySessionEffortChange: async (sid: string, effort: unknown) => {
      if (effort === 'max') throw new SessionControlError('This model has no max effort', 400);
      E.efforts.push({ sid, effort }); return {};
    },
  };
});
vi.mock('../../../src/core/sessions/session-send-core.js', () => ({
  performSessionSend: async (input: Record<string, unknown>) => { E.sends.push(input); return {}; },
}));
vi.mock('../../../src/core/sessions/session-lifecycle.js', () => ({
  changeSessionModeOf: async (sid: string, mode: unknown) => { E.modes.push({ sid, mode }); return { mode }; },
}));

import { transferInTask } from '../../../src/core/transfer/in-task.js';
import { TransferError } from '../../../src/core/transfer/planner.js';

beforeEach(() => {
  E.switches.length = 0; E.sends.length = 0; E.models.length = 0; E.efforts.length = 0; E.modes.length = 0;
  E.switchError = null; E.capRefuses = false;
});

describe('transferInTask: every transfer keeps the task', () => {
  it('another host is a move of the same task, with task_move\'s words when none were typed', async () => {
    const r = await transferInTask({ taskId: 't-1', host: 'clouddev', cwd: 'auto' });
    expect(r).toMatchObject({ taskId: 't-1', sourceTaskId: 't-1', sameTask: true, sourceCompleted: false, switchState: 'done', sessionId: 'sid-2', history: 'carried', moved: ['repo -> /there'] });
    expect(E.switches).toEqual([expect.objectContaining({ taskId: 't-1', engine: 'claude', host: 'clouddev', message: 'Continue the work from where it stood.', source: 'task-move' })]);
    // "auto" leaves the folder to the move.
    expect(E.switches[0]).not.toHaveProperty('cwd');
  });

  it('a named folder on another host goes with the move', async () => {
    await transferInTask({ taskId: 't-1', host: 'clouddev', cwd: '/srv/code/marina', message: 'Run the tests there.', source: 'api-v1' });
    // The typed words keep the writer the route judged.
    expect(E.switches[0]).toMatchObject({ host: 'clouddev', cwd: '/srv/code/marina', message: 'Run the tests there.', source: 'api-v1' });
  });

  it('a named folder the target host lacks is refused before anything moves; "~/" is that host\'s home', async () => {
    await expect(transferInTask({ taskId: 't-1', host: 'clouddev', cwd: '/nowhere' })).rejects.toMatchObject({ status: 400, code: 'bad_cwd' });
    expect(E.switches).toEqual([]);
    await transferInTask({ taskId: 't-1', host: 'clouddev', cwd: '~/marina' });
    expect(E.switches[0]).toMatchObject({ host: 'clouddev', cwd: '/home/dev/marina' });
  });

  it('a person\'s click keeps the person as the asker; only the default move words are Walnut\'s', async () => {
    await transferInTask({ taskId: 't-1', engine: 'codex', source: 'api-v1' });
    await transferInTask({ taskId: 't-1', host: 'clouddev', source: 'api-v1' });
    expect(E.switches.map((s) => s.source)).toEqual(['api-v1', 'task-move']);
  });

  it('a live change that fails half way says what already changed', async () => {
    const err = await transferInTask({ taskId: 't-1', model: 'sonnet', effort: 'max' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'control_refused', message: 'This model has no max effort (already changed: the model to sonnet)' });
  });

  it('another engine is a switch on the same host, its model, effort and mode with it', async () => {
    const r = await transferInTask({ taskId: 't-1', engine: 'codex', model: 'gpt-6', permissionMode: 'accept' });
    expect(r.taskId).toBe('t-1');
    expect(E.switches).toEqual([expect.objectContaining({ engine: 'codex', model: 'gpt-6', permissionMode: 'accept' })]);
    expect(E.switches[0]).not.toHaveProperty('host');
    expect(E.switches[0]).not.toHaveProperty('message');
  });

  it('another folder on the same host and engine is a new session in the same task', async () => {
    const r = await transferInTask({ taskId: 't-1', cwd: '/work/marina-b' });
    expect(r).toMatchObject({ taskId: 't-1', sameTask: true });
    expect(E.switches).toEqual([expect.objectContaining({ engine: 'claude', cwd: '/work/marina-b' })]);
  });

  it('a brief in place starts a new session from a brief, in the same task', async () => {
    const r = await transferInTask({ taskId: 't-1', mode: 'brief' });
    expect(r).toMatchObject({ taskId: 't-1', history: 'brief' });
    expect(E.switches).toEqual([expect.objectContaining({ engine: 'claude', brief: true })]);
  });

  it('only the model, effort and mode: the running session takes them, no new session', async () => {
    const r = await transferInTask({ taskId: 't-1', model: 'sonnet', effort: 'low', permissionMode: 'plan' });
    expect(r).toMatchObject({ taskId: 't-1', sessionId: 'sid-1', history: 'live', switchState: 'done', sameTask: true });
    expect(E.switches).toEqual([]);
    expect(E.models).toEqual([{ sid: 'sid-1', model: 'sonnet', choice: 'person' }]);
    expect(E.efforts).toEqual([{ sid: 'sid-1', effort: 'low' }]);
    expect(E.modes).toEqual([{ sid: 'sid-1', mode: 'plan' }]);
  });

  it('words typed with a settings change reach the session, never dropped', async () => {
    await transferInTask({ taskId: 't-1', model: 'sonnet', message: 'Run the tests now.', source: 'api-v1' });
    expect(E.sends).toEqual([expect.objectContaining({ to: 'sid-1', text: 'Run the tests now.', source: 'api-v1', expectReply: false })]);
  });

  it('"Let Walnut choose" on the same host is no change: refused, nothing sent', async () => {
    await expect(transferInTask({ taskId: 't-1', cwd: 'auto' })).rejects.toMatchObject({ status: 400, code: 'nothing_to_transfer' });
    expect(E.switches).toEqual([]);
  });

  it('the route runs every transfer in the task (a source ratchet: never the new-task transferTask again)', async () => {
    const { readFileSync } = await import('node:fs');
    const route = readFileSync(new URL('../../../src/web/routes/transfer-v1.ts', import.meta.url), 'utf8');
    expect(route).toContain('startTransferJob(');
    expect(route).toMatch(/\}, transferInTask\)/);
    expect(route).not.toMatch(/\btransferTask\b/);
  });

  it('an agent\'s model pick holds for one turn, as everywhere else', async () => {
    await transferInTask({ taskId: 't-1', model: 'sonnet', callerSid: 'lead-sid' });
    expect(E.models[0]).toMatchObject({ choice: 'agent' });
  });

  it('a control that refuses is a transfer refusal with its words', async () => {
    const err = await transferInTask({ taskId: 't-1', effort: 'max' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransferError);
    expect(err).toMatchObject({ status: 400, code: 'control_refused', message: 'This model has no max effort' });
  });

  it('nothing different is refused, with nothing started', async () => {
    const err = await transferInTask({ taskId: 't-1', cwd: '/work/marina/' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 400, code: 'nothing_to_transfer' });
    expect(E.switches).toEqual([]);
  });

  it('a switch refusal keeps its status and code', async () => {
    const { EngineSwitchError } = await import('../../../src/core/sessions/engine-switch.js');
    E.switchError = new EngineSwitchError('Claude Code on clouddev is not signed in', 409, 'sign_in_required');
    const err = await transferInTask({ taskId: 't-1', host: 'clouddev' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransferError);
    expect(err).toMatchObject({ status: 409, code: 'sign_in_required' });
  });

  it('a session cannot loosen the mode through a transfer', async () => {
    E.capRefuses = true;
    const err = await transferInTask({ taskId: 't-1', host: 'clouddev', permissionMode: 'bypass', callerSid: 'lead-sid' }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 403, code: 'mode_above_caller' });
    expect(E.switches).toEqual([]);
  });

  it('class guard: every pick that is not refused answers with the same task id', async () => {
    const picks: Array<Parameters<typeof transferInTask>[0]> = [
      { taskId: 't-1', host: 'clouddev' }, { taskId: 't-1', host: '__local__', engine: 'codex' }, { taskId: 't-1', cwd: '/elsewhere' },
      { taskId: 't-1', mode: 'brief' }, { taskId: 't-1', model: 'haiku' }, { taskId: 't-1', effort: 'medium' },
      { taskId: 't-1', permissionMode: 'accept' }, { taskId: 't-1', host: 'clouddev', engine: 'codex', cwd: '/x', mode: 'brief', keepSource: true },
    ];
    for (const p of picks) {
      const r = await transferInTask(p);
      expect(r, JSON.stringify(p)).toMatchObject({ taskId: 't-1', sourceTaskId: 't-1', sameTask: true, sourceCompleted: false });
    }
  });
});
