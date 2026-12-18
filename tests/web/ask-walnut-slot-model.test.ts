/**
 * The Ask Walnut slot's selection model.
 *
 * Three decisions, all invisible from the DOM until they regress:
 *  - WHICH tasks are an agent's asks: born one (`walnut_agent` + that agent's
 *    `agent_id` stamp, no stamp = Walnut, wherever it was filed since) OR filed
 *    under the agent's project now (user, 2026-09-07: "one list — the ones
 *    under the project, and the ones that were moved out"), one list PER agent;
 *  - WHICH agent a task belongs to (the stamp, then the project);
 *  - WHICH row survives a task-list change (the persisted pick while it exists,
 *    else the drawer's top row, else nothing).
 *
 * Membership and order are the SHARED asks-list rules (src/core/sessions/ask-list.ts,
 * the module GET /api/v1/asks serves the phone from); tests/core/sessions/ask-list.test.ts
 * pins them in full. The cases here pin that the slot really uses them.
 *
 * (WHICH session a task's panel mounts is `resolveTaskSessionId` in
 * web/src/utils/session-status.ts — one precedence for every surface. This module
 * used to carry a second copy of it plus a session-list fallback nobody fed.)
 *
 * The ordering assertions are the ones a browser spec cannot make: a streaming
 * ask must not climb (only a SENT message moves an ask), and two tasks stamped in
 * the same millisecond must not swap places between refetches.
 */

import { describe, it, expect } from 'vitest';
import type { Task } from '@open-walnut/core';
import {
  GENERAL_ASK_AGENT, agentOfTask, askProjectFor, recentAsks, resolveSelection, selectAgentTasks, toAskAgent,
} from '@/components/chat/ask-walnut-slot-model';

function task(over: Partial<Task> & { id: string }): Task {
  return {
    title: `task ${over.id}`,
    status: 'todo',
    priority: 'none',
    phase: 'TODO',
    session_ids: [],
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    source: 'local',
    note: '',
    summary: '',
    description: '',
    ...over,
  } as unknown as Task;
}

const walnut = (id: string, over: Partial<Task> = {}) =>
  task({ id, walnut_agent: true, ...over });

const MENTOR = toAskAgent({ id: 'mentor', name: 'Mentor', description: 'Reflection and planning.' });
const selectAskWalnutTasks = (tasks: Task[]) => selectAgentTasks(tasks, GENERAL_ASK_AGENT);

describe('askProjectFor / toAskAgent', () => {
  it("files the Personal AI under 'Ask Walnut' and any other agent under 'Ask <name>' (server twin: ask-agent.ts)", () => {
    expect(askProjectFor({ id: 'general', name: 'whatever the registry says' })).toBe('Ask Walnut');
    expect(askProjectFor({ id: 'mentor', name: 'Mentor' })).toBe('Ask Mentor');
    expect(askProjectFor({ id: 'note-agent', name: ' Note Assistant ' })).toBe('Ask Note Assistant');
    expect(askProjectFor({ id: 'x', name: '' })).toBe('Ask x');
  });

  it('folds a free-text agent name into a legal project name (no separators, no .., capped), same as the server', () => {
    expect(askProjectFor({ id: 'ops', name: 'Ops/SRE' })).toBe('Ask Ops-SRE');
    expect(askProjectFor({ id: 'ideas', name: 'Ideas.. drafts' })).toBe('Ask Ideas. drafts');
    expect(askProjectFor({ id: 'long', name: 'x'.repeat(200) })).toBe(`Ask ${'x'.repeat(60)}`);
    expect(askProjectFor({ id: 'slashes', name: '///' })).toBe('Ask ---');
  });

  it('names the general agent Walnut regardless of its registry name, and keeps a description only when there is one', () => {
    expect(toAskAgent({ id: 'general', name: 'General' })).toEqual({ id: 'general', name: 'Walnut', project: 'Ask Walnut' });
    expect(MENTOR).toEqual({ id: 'mentor', name: 'Mentor', description: 'Reflection and planning.', project: 'Ask Mentor' });
  });
});

describe('selectAgentTasks — another agent', () => {
  it("lists Mentor's asks: stamped agent_id OR filed under Ask Mentor, and NOT Walnut's", () => {
    const tasks = [
      walnut('w'),
      walnut('m', { agent_id: 'mentor' }),
      walnut('m-moved', { agent_id: 'mentor', project: 'Dev work' }),
      task({ id: 'm-filed', project: 'ask mentor' }),
      walnut('w-in-mentor-project', { project: 'Ask Mentor' }),
      task({ id: 'plain' }),
    ];
    expect(selectAgentTasks(tasks, MENTOR).map((t) => t.id).sort())
      .toEqual(['m', 'm-filed', 'm-moved', 'w-in-mentor-project']);
    // Walnut's list excludes the stamped Mentor asks — the stamp is what keeps
    // the two lists apart when both live under one project by hand.
    expect(selectAskWalnutTasks(tasks).map((t) => t.id).sort()).toEqual(['w', 'w-in-mentor-project']);
  });
});

describe('agentOfTask', () => {
  const agents = [GENERAL_ASK_AGENT, MENTOR];
  it('the stamp wins over the project; an unstamped ask is Walnut\'s', () => {
    expect(agentOfTask(walnut('a', { agent_id: 'mentor', project: 'Ask Walnut' }), agents)?.id).toBe('mentor');
    expect(agentOfTask(walnut('b', { project: 'Ask Mentor' }), agents)?.id).toBe('general');
  });
  it('falls back to the project for a plain task, and to null for nobody\'s task', () => {
    expect(agentOfTask(task({ id: 'c', project: ' ask mentor ' }), agents)?.id).toBe('mentor');
    expect(agentOfTask(task({ id: 'd', project: 'Dev work' }), agents)).toBeNull();
  });
  it('an ask stamped with an agent nobody knows any more falls back to its project, then null', () => {
    expect(agentOfTask(walnut('e', { agent_id: 'gone', project: 'Ask Mentor' }), agents)?.id).toBe('mentor');
    expect(agentOfTask(walnut('f', { agent_id: 'gone', project: 'Ask Gone' }), agents)).toBeNull();
  });
});

describe('selectAgentTasks — Walnut', () => {
  it('keeps tasks born as asks AND tasks filed under the Ask Walnut project', () => {
    const tasks = [
      walnut('a'),
      task({ id: 'b' }),
      task({ id: 'c', walnut_agent: false }),
      task({ id: 'd', project: 'Ask Walnut' }),
      task({ id: 'e', project: 'Other' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id).sort()).toEqual(['a', 'd']);
  });

  it('keeps an ask that was moved to another project (the conversation must not vanish)', () => {
    const tasks = [walnut('moved', { project: 'Dev work' }), task({ id: 'plain', project: 'Dev work' })];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id)).toEqual(['moved']);
  });

  it('matches the project name case-insensitively and ignores surrounding whitespace', () => {
    const tasks = [
      task({ id: 'lower', project: 'ask walnut' }),
      task({ id: 'padded', project: ' Ask Walnut ' }),
      task({ id: 'prefix', project: 'Ask Walnut 2' }),
      task({ id: 'inbox', project: '' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id).sort()).toEqual(['lower', 'padded']);
  });

  it('with no conversation yet, a newer birth sorts first', () => {
    const tasks = [
      walnut('old', { created_at: '2026-09-01T00:00:00.000Z' }),
      walnut('new', { created_at: '2026-09-03T00:00:00.000Z' }),
      walnut('mid', { created_at: '2026-09-02T00:00:00.000Z' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id)).toEqual(['new', 'mid', 'old']);
  });

  // `updated_at` moves on every streamed turn and on any field edit (a bulk
  // re-file, title drift), so ordering on it slid an answering ask toward the
  // front while the user was aiming at a row. Only a SENT message moves an ask.
  it('does NOT reorder when an older ask is updated (a streaming turn, an edit)', () => {
    const tasks = [
      walnut('born-first', { created_at: '2026-09-01T00:00:00.000Z', updated_at: '2026-09-09T00:00:00.000Z' }),
      walnut('born-second', { created_at: '2026-09-02T00:00:00.000Z', updated_at: '2026-09-02T00:00:00.000Z' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id)).toEqual(['born-second', 'born-first']);
  });

  // The reported row: an ask born long ago and continued yesterday. It used to
  // sit in birth order while printing its last touch ("1d ago" among "1w ago").
  it('an old ask that got a message climbs to where its activity puts it', () => {
    const tasks = [
      walnut('born-old-used-yesterday', { created_at: '2026-09-01T00:00:00.000Z', last_session_update: '2026-09-24T20:00:00.000Z' }),
      walnut('born-mid', { created_at: '2026-09-15T00:00:00.000Z', last_session_update: '2026-09-15T00:05:00.000Z' }),
      walnut('born-new', { created_at: '2026-09-25T00:00:00.000Z', last_session_update: '2026-09-25T00:05:00.000Z' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id)).toEqual(['born-new', 'born-old-used-yesterday', 'born-mid']);
  });

  it('breaks an activity tie on birth, then on the id, deterministically', () => {
    const same = '2026-09-02T00:00:00.000Z';
    const tasks = [
      walnut('zz', { created_at: same, updated_at: same }),
      walnut('aa', { created_at: same, updated_at: same }),
      // A later updated_at is NOT a tie-breaker any more (it is not activity).
      walnut('newer-touch', { created_at: same, updated_at: '2026-09-02T09:00:00.000Z' }),
      walnut('born-earlier', { created_at: '2026-09-01T00:00:00.000Z', last_session_update: same }),
    ];
    const first = selectAskWalnutTasks(tasks).map((t) => t.id);
    // Reversing the input must not change the answer — that is the whole point.
    const second = selectAskWalnutTasks([...tasks].reverse()).map((t) => t.id);
    expect(first).toEqual(['aa', 'newer-touch', 'zz', 'born-earlier']);
    expect(second).toEqual(first);
  });

  it('sorts a task with no usable stamps last instead of scrambling the list', () => {
    const tasks = [
      walnut('broken', { updated_at: '', created_at: '' } as Partial<Task>),
      walnut('good', { created_at: '2026-09-02T00:00:00.000Z' }),
    ];
    expect(selectAskWalnutTasks(tasks).map((t) => t.id)).toEqual(['good', 'broken']);
  });

  it('does not mutate the input array', () => {
    const tasks = [walnut('b', { created_at: '2026-09-01T00:00:00.000Z' }), walnut('a', { created_at: '2026-09-05T00:00:00.000Z' })];
    const order = tasks.map((t) => t.id);
    selectAskWalnutTasks(tasks);
    expect(tasks.map((t) => t.id)).toEqual(order);
  });
});

describe('resolveSelection', () => {
  const tasks = [
    walnut('new', { created_at: '2026-09-03T00:00:00.000Z' }),
    walnut('old', { created_at: '2026-09-01T00:00:00.000Z' }),
  ];

  it('keeps the persisted selection while its task exists', () => {
    expect(resolveSelection('old', tasks)).toBe('old');
  });

  it('falls back to the top row when the selection is gone', () => {
    expect(resolveSelection('deleted', tasks)).toBe('new');
    expect(resolveSelection(null, tasks)).toBe('new');
    expect(resolveSelection(undefined, tasks)).toBe('new');
  });

  it('finds the top row regardless of the input order', () => {
    expect(resolveSelection(null, [...tasks].reverse())).toBe('new');
  });

  it('the top row is the most recently USED ask, not the newest born', () => {
    const used = [
      ...tasks,
      walnut('oldest-but-used', { created_at: '2026-08-01T00:00:00.000Z', last_session_update: '2026-09-04T00:00:00.000Z' }),
    ];
    expect(resolveSelection(null, used)).toBe('oldest-but-used');
  });

  // The reload regression: the task store is EMPTY at first paint and fills a
  // tick later, so an empty list must not be read as "the task is gone". Clearing
  // the pick there erased the persisted id too, and the selected row never came
  // back after a reload (caught by tests/e2e/browser/ask-walnut-slot.spec.ts).
  it('keeps the persisted pick when there are no candidates yet', () => {
    expect(resolveSelection('anything', [])).toBe('anything');
  });

  it('resolves to null with no tasks and nothing persisted', () => {
    expect(resolveSelection(null, [])).toBeNull();
    expect(resolveSelection(undefined, [])).toBeNull();
  });

  // The project rule admits a plain todo dragged into "Ask Walnut". A fresh
  // window (no persisted pick) must still open on the last CONVERSATION, not on
  // that todo's "no session yet" card — while the todo stays pickable by hand.
  describe('the default pick prefers a task that has a session', () => {
    const withSession = new Set(['old-ask']);
    const has = (t: Task) => withSession.has(t.id);
    const mixed = [
      task({ id: 'newer-todo', project: 'Ask Walnut', created_at: '2026-09-05T00:00:00.000Z' }),
      walnut('old-ask', { created_at: '2026-09-01T00:00:00.000Z' }),
    ];

    it('skips a newer session-less task for the newest one with a session', () => {
      expect(resolveSelection(null, mixed, has)).toBe('old-ask');
    });

    it('still honours a persisted pick of the session-less task', () => {
      expect(resolveSelection('newer-todo', mixed, has)).toBe('newer-todo');
    });

    it('falls back to the newest bare task when nothing has a session', () => {
      expect(resolveSelection(null, mixed, () => false)).toBe('newer-todo');
    });
  });
});

describe('recentAsks: the new draft\'s Quick chat "Recent chats"', () => {
  it('the agent\'s newest asks with a conversation, in the drawer\'s order and titles, Main left out, at most `limit`', () => {
    const s = (id: string) => ({ session_id: `s-${id}` }) as Partial<Task>;
    const tasks = [
      walnut('old', { title: 'Plan my Friday', last_session_update: '2026-09-02T00:00:00.000Z', ...s('old') }),
      walnut('new', { title: 'Retry notes', last_session_update: '2026-09-05T00:00:00.000Z', session_ids: ['s-new'] }),
      walnut('main', { title: 'CEO', org_role: 'main', last_session_update: '2026-09-09T00:00:00.000Z', ...s('main') } as Partial<Task>),
      walnut('untitled', { title: 'Ask Walnut', last_session_update: '2026-09-03T00:00:00.000Z', ...s('untitled') }),
      // No session yet (a launch that never started): nothing to reopen.
      walnut('empty', { title: 'Never ran', last_session_update: '2026-09-06T00:00:00.000Z' }),
      task({ id: 'work', title: 'Not a chat', last_session_update: '2026-09-08T00:00:00.000Z', ...s('work') }),
      walnut('mentor', { agent_id: 'mentor', title: 'Reflect', last_session_update: '2026-09-07T00:00:00.000Z', ...s('mentor') } as Partial<Task>),
    ];
    expect(recentAsks(tasks, GENERAL_ASK_AGENT, 3)).toEqual([
      { id: 'new', title: 'Retry notes', at: '2026-09-05T00:00:00.000Z' },
      { id: 'untitled', title: 'Quick question', at: '2026-09-03T00:00:00.000Z' },
      { id: 'old', title: 'Plan my Friday', at: '2026-09-02T00:00:00.000Z' },
    ]);
    expect(recentAsks(tasks, GENERAL_ASK_AGENT, 1).map((r) => r.id)).toEqual(['new']);
    expect(recentAsks(tasks, MENTOR, 2).map((r) => r.id)).toEqual(['mentor']);
    expect(recentAsks([], GENERAL_ASK_AGENT, 2)).toEqual([]);
  });
});

// Review r1 of the typing hold: the list drawn waits while the person types, and a pick of a task
// made meanwhile was reset to Main as one nobody can resolve.
describe('pickNotShownYet', () => {
  it('keeps a pick the store holds and the list drawn does not show yet', async () => {
    const { pickNotShownYet } = await import('../../web/src/components/chat/ask-walnut-slot-model');
    const shown = [{ id: 'a' }, { id: 'b' }];
    expect(pickNotShownYet('made-meanwhile', shown, [...shown, { id: 'made-meanwhile' }])).toBe(true);
    expect(pickNotShownYet('a', shown, shown), 'a pick on the list is resolved as ever').toBe(false);
    expect(pickNotShownYet('gone', shown, shown), 'a pick the store does not hold either is gone').toBe(false);
    expect(pickNotShownYet('gone', shown, undefined), 'no store').toBe(false);
    expect(pickNotShownYet(null, shown, shown)).toBe(false);
  });

  // A registration, not a proof. It reads AskWalnutSlot.tsx as text: it says the pick effect has
  // the statement that returns on the answer, ahead of the reset, and it is red when that line is
  // reworded. It cannot say the effect behaves: no test here mounts the slot (the component draws
  // the whole chat). What the answer is, for each case, is the test above.
  it('the slot asks it before it resets a pick (the call site, as text)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const slot = fs.readFileSync(path.join(import.meta.dirname, '../../web/src/components/chat/AskWalnutSlot.tsx'), 'utf8');
    const effect = slot.slice(slot.indexOf('if (selectedTaskId === MAIN_PICK && !isGeneral)'), slot.indexOf('const next = resolveSelection(selectedTaskId, askTasks, hasSession);'));
    const asked = effect.indexOf('if (selectedTaskId !== MAIN_PICK && pickNotShownYet(selectedTaskId, tasks, taskStore?.storedTasks())) return;');
    expect(asked, 'AskWalnutSlot.tsx: the pick effect returns on what pickNotShownYet answers').toBeGreaterThan(0);
    expect(asked, 'and before the reset to Main').toBeLessThan(effect.indexOf('setSelectedTaskId(MAIN_PICK)', effect.indexOf('if (isGeneral)')));
  });
});
