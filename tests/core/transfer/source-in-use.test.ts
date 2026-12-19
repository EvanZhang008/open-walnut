/**
 * sourceInUse: the facts that keep a task open when another session would close it
 * (sessions/complete-in-use.ts). 2026-10-28: a lead took a task whose session the user
 * had open in a terminal for broken, moved its work and closed it while the user was
 * working in it. The stores it reads are stubbed; each case sets the one fact it is about.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { SessionRecord, Task } from '../../../src/core/types.js';

const st = vi.hoisted(() => ({
  sessions: [] as Array<Partial<SessionRecord>>,
  subtasks: 0,
  triggers: [] as Array<{ id: string; state: string; fires: number }>,
}));

vi.mock('../../../src/core/session-tracker.js', () => ({ getSessionsForTask: async () => st.sessions }));
vi.mock('../../../src/core/sessions/open-items.js', () => ({
  listOpenSubtasks: async () => ({ subtasks: Array.from({ length: st.subtasks }, (_, i) => ({ id: `sub-${i}` })), more: 0 }),
}));
vi.mock('../../../src/core/task-wait-until.js', () => ({ triggersWatching: async () => st.triggers }));

import { sourceInUse } from '../../../src/core/transfer/source-in-use.js';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const task = (over: Partial<Task> = {}) => ({ id: 'src', title: 'Fix the parser', phase: 'IN_PROGRESS', ...over }) as Task;
const codes = async (t: Task, callerSid?: string) => (await sourceInUse(t, callerSid, NOW)).map((r) => r.code);

beforeEach(() => {
  st.sessions = [{ claudeSessionId: 'src-sid' }];
  st.subtasks = 0;
  st.triggers = [];
});

describe('a task still in use', () => {
  it('the user wrote in its session this week', async () => {
    st.sessions = [{ claudeSessionId: 'src-sid', humanInputAt: ago(2) }];
    const reasons = await sourceInUse(task(), 'lead-sid', NOW);
    expect(reasons.map((r) => r.code)).toEqual(['user_wrote']);
    expect(reasons[0]!.text).toMatch(/the user wrote in it at /);
  });

  it('its session was open in the user\'s terminal this week', async () => {
    st.sessions = [{ claudeSessionId: 'src-sid', heldElsewhere: { at: ago(1), host: 'devbox', pid: 4087, holder: 'terminal' } } as Partial<SessionRecord>];
    const reasons = await sourceInUse(task(), 'lead-sid', NOW);
    expect(reasons.map((r) => r.code)).toEqual(['open_in_terminal']);
    expect(reasons[0]!.text).toMatch(/open in a terminal at .*\(pid 4087\)/);
  });

  it('it leads work: open subtasks, an org role, an armed trigger', async () => {
    st.subtasks = 1;
    expect((await sourceInUse(task(), 'lead-sid', NOW)).map((r) => r.text).join('; ')).toMatch(/1 open subtask/);
    st.subtasks = 0;
    expect(await codes(task({ org_role: 'lead' } as Partial<Task>), 'lead-sid')).toEqual(['org_role']);
    st.triggers = [{ id: 'job-1', state: 'armed', fires: 0 }];
    expect((await sourceInUse(task(), 'lead-sid', NOW)).map((r) => r.text).join('; ')).toMatch(/1 armed trigger/);
  });

  it('nothing recent and nothing it leads: not in use', async () => {
    st.sessions = [{ claudeSessionId: 'src-sid', humanInputAt: ago(8), heldElsewhere: { at: ago(9), host: 'devbox', holder: 'terminal' } } as Partial<SessionRecord>];
    st.triggers = [{ id: 'job-2', state: 'paused', fires: 3 }];
    expect(await codes(task(), 'lead-sid')).toEqual([]);
  });

  it('its own session asking: the user\'s activity there is the ask, only the work it leads counts', async () => {
    st.sessions = [{ claudeSessionId: 'src-sid', humanInputAt: ago(0) }];
    expect(await codes(task(), 'src-sid')).toEqual([]);
    st.subtasks = 2;
    expect(await codes(task(), 'src-sid')).toEqual(['open_subtasks']);
  });

  it('a store it cannot read counts as no fact, never an error', async () => {
    st.sessions = null as never;
    expect(await codes(task(), 'lead-sid')).toEqual([]);
  });
});
