/**
 * Team stop (src/core/sessions/team-stop.ts): one step stops every open task under a task, its
 * own too unless left out: their live sessions (never the caller's), their armed triggers, their
 * wake clocks; a running turn may finish first; resume turns exactly those triggers and clocks
 * back on, and leaves a closed task alone.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import type { SessionRecord, Task } from '../../src/core/types.js';

const tasks = new Map<string, Task>();
let sessions: SessionRecord[] = [];
let triggers: { id: string; target: string; state: string }[] = [];
const terminated: string[] = [];
const patched: { id: string; enabled: boolean }[] = [];
/** How many ids each setRoutinesEnabled call carried. */
const setCalls: number[] = [];
let cronOwner = new Set<string>();

vi.mock('../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = tasks.get(id); if (!t) throw new Error(`No task found matching "${id}"`); return t; },
  listTasks: async () => [...tasks.values()],
  listTasksByIds: async (ids: string[]) => ids.map((id) => tasks.get(id)).filter(Boolean),
  updateTaskRaw: async (id: string, upd: Partial<Task> | ((cur: Task) => Partial<Task> | null)) => {
    const t = tasks.get(id);
    if (!t) return { changed: false };
    const patch = typeof upd === 'function' ? upd(t) : upd;
    if (!patch) return { changed: false };
    // null clears a payload field, as the store does.
    const next = Object.fromEntries(Object.entries({ ...t, ...patch }).filter(([k, v]) => v !== null || k === 'team_stop' || k === 'promise_alarm')) as Task;
    tasks.set(id, next);
    return { changed: true, task: next };
  },
}));
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (id: string) => sessions.filter((s) => s.taskId === id),
  getSessionByClaudeId: async (sid: string) => sessions.find((s) => s.claudeSessionId === sid) ?? null,
}));
let asks: { id: string; fromSessionId: string; toTaskId: string; status: string }[] = [];
vi.mock('../../src/core/session-requests.js', () => ({
  pendingRequestsFromSession: async (sid: string) => asks.filter((a) => a.fromSessionId === sid && a.status === 'pending'),
  withdrawRequest: async (id: string) => { const a = asks.find((x) => x.id === id); if (!a) return null; a.status = 'withdrawn'; return a; },
  restoreRequest: async (id: string) => { const a = asks.find((x) => x.id === id && x.status === 'withdrawn'); if (!a) return null; a.status = 'pending'; return a; },
}));
vi.mock('../../src/core/session-message-queue.js', () => ({
  getQueue: async () => [],
  deleteMessage: async () => true,
}));
vi.mock('../../src/core/routines/routines-core.js', () => ({
  // Triggers and plain clocks alike: any routine whose session executor targets the task.
  listRoutines: async () => ({ jobs: triggers.map((t) => ({ id: t.id, enabled: t.state === 'armed', executor: { type: 'session', config: { target: t.target } } })) }),
  // The one change of many routines (a write of the cron files for all of them, not one each).
  setRoutinesEnabled: async (ids: string[], enabled: boolean) => {
    setCalls.push(ids.length);
    return ids.map((id) => {
      const t = triggers.find((x) => x.id === id);
      if (!t) return { id, error: new Error(`unknown cron job id: ${id}`) };
      patched.push({ id, enabled });
      t.state = enabled ? 'armed' : 'paused';
      return { id, job: {} };
    });
  },
}));
vi.mock('../../src/core/sessions/session-lifecycle.js', () => ({
  terminateSession: async (sid: string) => {
    if (cronOwner.has(sid)) throw Object.assign(new Error('owns crons'), { extra: { code: 'cron_owner' } });
    terminated.push(sid);
    const s = sessions.find((x) => x.claudeSessionId === sid);
    if (s) s.process_status = 'stopped';
    return { status: 'terminated' };
  },
}));

const outlives = new Set<string>();
/** Sessions whose model turn is still running (no result yet). */
const inTurn = new Set<string>();
vi.mock('../../src/providers/claude-code-session.js', () => ({
  sessionRunner: {
    hasWorkOutlivingTurn: (sid: string) => outlives.has(sid),
    isInTurn: (sid: string) => (inTurn.has(sid) ? true : outlives.has(sid) ? false : null),
  },
}));

import {
  _resetTeamStopForTest, _setTeamTurnEndClockForTest, _turnEndStopsForTest, resumeTeam, resumeTeamStopWaits, stopTeam, stoppedByTeam, teamOf,
  TEAM_BACKGROUND_GRACE_MS, TEAM_TURN_END_MAX_MS,
} from '../../src/core/sessions/team-stop.js';
import { bus, EventNames } from '../../src/core/event-bus.js';

const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({ id, title: `T ${id}`, phase: 'IN_PROGRESS', status: 'in_progress', ...extra }) as Task;
const sess = (sid: string, taskId: string, status = 'idle'): SessionRecord =>
  ({ claudeSessionId: sid, taskId, process_status: status }) as SessionRecord;

// Concurrent first imports of one module can resolve to the real one under bun's runner: load the mocked ones first.
beforeAll(async () => {
  await import('../../src/core/task-manager.js');
  await import('../../src/core/session-tracker.js');
  await import('../../src/core/sessions/session-lifecycle.js');
  await import('../../src/providers/claude-code-session.js');
});

beforeEach(() => {
  tasks.clear();
  sessions = [];
  triggers = [];
  terminated.length = 0;
  patched.length = 0;
  setCalls.length = 0;
  cronOwner = new Set();
  asks = [];
  outlives.clear();
  inTurn.clear();
  _resetTeamStopForTest();
  // lead → a, b; a → a1 (two levels); done is closed; other is not in the team.
  for (const t of [
    task('lead'), task('a', { parent_task_id: 'lead' }), task('b', { parent_task_id: 'lead', phase: 'WAITING', wait_until: '2026-11-01T00:00:00.000Z' }),
    task('a1', { parent_task_id: 'a' }), task('done', { parent_task_id: 'lead', phase: 'COMPLETE', status: 'done' }), task('other'),
  ]) tasks.set(t.id, t);
});

describe('teamOf', () => {
  it('every open task under it, every level, root first; closed ones and strangers left out', () => {
    expect(teamOf(tasks.get('lead')!, [...tasks.values()]).map((t) => t.id)).toEqual(['lead', 'a', 'a1', 'b']);
    expect(teamOf(tasks.get('lead')!, [...tasks.values()], false).map((t) => t.id)).toEqual(['a', 'a1', 'b']);
  });
});

describe('stopTeam / resumeTeam', () => {
  it('stops every live session but the caller\'s, pauses armed triggers, takes clocks off; resume restores exactly those', async () => {
    sessions = [sess('s-lead', 'lead', 'running'), sess('s-a', 'a', 'running'), sess('s-a1', 'a1'), sess('s-b-old', 'b', 'stopped'), sess('s-other', 'other')];
    triggers = [{ id: 'tr-b', target: 'b', state: 'armed' }, { id: 'tr-a1', target: 'a1', state: 'paused' }, { id: 'tr-o', target: 'other', state: 'armed' }];
    tasks.set('lead', { ...tasks.get('lead')!, promise_alarm: { at: '2026-10-29T00:00:00.000Z', words: 'the review', set_at: '2026-10-28T00:00:00.000Z' } });
    asks = [{ id: 'rq-lead-a', fromSessionId: 's-lead', toTaskId: 'a', status: 'pending' }, { id: 'rq-lead-x', fromSessionId: 's-lead', toTaskId: 'other', status: 'pending' }];

    const out = await stopTeam('lead', { by: 'task:lead', callerSid: 's-lead' });
    expect(out.tasks).toBe(4);
    expect(terminated.sort()).toEqual(['s-a', 's-a1']);
    expect(out.kept).toEqual([expect.objectContaining({ sessionId: 's-lead', why: expect.stringContaining('asked for the stop') })]);
    expect(patched).toEqual([{ id: 'tr-b', enabled: false }]);
    expect(out.pausedTriggers).toBe(1);
    expect(tasks.get('b')!.wait_until).toBeUndefined();
    expect(tasks.get('lead')!.promise_alarm).toBeNull();
    expect(out.clocksOff).toBe(2);
    expect(tasks.get('lead')!.team_stop?.members.map((m) => m.id).sort()).toEqual(['b', 'lead']);
    // An ask between members is withdrawn (its fallback would resume the stopped asker); one outside stays.
    expect(asks.map((a) => a.status)).toEqual(['withdrawn', 'pending']);
    // Their parent hears no "stopped" for a while; others are not quieted.
    expect(stoppedByTeam('a')).toBe(true);
    expect(stoppedByTeam('other')).toBe(false);
    expect(terminated).not.toContain('s-other');

    const back = await resumeTeam('lead', { by: 'human' });
    expect(back).toMatchObject({ resumedTriggers: 1, clocksOn: 2, skipped: 0 });
    expect(patched.at(-1)).toEqual({ id: 'tr-b', enabled: true });
    expect(triggers.find((t) => t.id === 'tr-a1')!.state).toBe('paused'); // it was paused before: left as it was
    expect(tasks.get('b')!.wait_until).toBe('2026-11-01T00:00:00.000Z');
    expect(tasks.get('lead')!.promise_alarm?.words).toBe('the review');
    expect(tasks.get('lead')!.team_stop).toBeNull();
    expect(asks.map((a) => a.status)).toEqual(['pending', 'pending']);
  });

  it('pauses and resumes every trigger of the team in ONE call each way, never one write per trigger', async () => {
    // 2026-11-30: a boot's team resume changed 107 triggers one call at a time: 123 rewrites of both cron files.
    triggers = [];
    for (let i = 0; i < 30; i++) triggers.push({ id: `tr-a-${i}`, target: 'a', state: 'armed' }, { id: `tr-b-${i}`, target: 'b', state: 'armed' });
    triggers.push({ id: 'tr-o', target: 'other', state: 'armed' });

    const out = await stopTeam('lead', { by: 'human' });
    expect(out.pausedTriggers).toBe(60);
    expect(setCalls).toEqual([60]);
    expect(triggers.find((t) => t.id === 'tr-o')!.state).toBe('armed');

    const back = await resumeTeam('lead', { by: 'human' });
    expect(back.resumedTriggers).toBe(60);
    expect(setCalls).toEqual([60, 60]);
    expect(triggers.filter((t) => t.state === 'armed')).toHaveLength(61);
  });

  it('a trigger that is gone is skipped with the others still resumed', async () => {
    triggers = [{ id: 'tr-a', target: 'a', state: 'armed' }, { id: 'tr-b', target: 'b', state: 'armed' }];
    await stopTeam('lead', { by: 'human' });
    triggers = triggers.filter((t) => t.id !== 'tr-a');
    const back = await resumeTeam('lead', { by: 'human' });
    expect(back.resumedTriggers).toBe(1);
    expect(triggers.find((t) => t.id === 'tr-b')!.state).toBe('armed');
  });

  it('a second stop before a resume keeps what the first one turned off', async () => {
    triggers = [{ id: 'tr-b', target: 'b', state: 'armed' }];
    await stopTeam('lead', { by: 'human' });
    tasks.set('a1', { ...tasks.get('a1')!, phase: 'WAITING', wait_until: '2026-11-02T00:00:00.000Z' });
    await stopTeam('lead', { by: 'human' });
    const members = tasks.get('lead')!.team_stop!.members;
    expect(members.find((m) => m.id === 'b')).toMatchObject({ triggers: ['tr-b'], wait_until: '2026-11-01T00:00:00.000Z' });
    expect(members.find((m) => m.id === 'a1')?.wait_until).toBe('2026-11-02T00:00:00.000Z');
    const back = await resumeTeam('lead', { by: 'human' });
    expect(back.resumedTriggers).toBe(1);
    expect(tasks.get('a1')!.wait_until).toBe('2026-11-02T00:00:00.000Z');
  });

  it('a session owning scheduled jobs is kept and said so; a member closed by resume time is left alone', async () => {
    sessions = [sess('s-a', 'a')];
    cronOwner.add('s-a');
    triggers = [{ id: 'tr-a1', target: 'a1', state: 'armed' }];
    const out = await stopTeam('lead', { by: 'human' });
    expect(out.kept).toEqual([expect.objectContaining({ sessionId: 's-a', why: expect.stringContaining('scheduled jobs') })]);
    tasks.set('a1', { ...tasks.get('a1')!, phase: 'COMPLETE', status: 'done' });
    const back = await resumeTeam('lead', { by: 'human' });
    // a1 closed since: its trigger stays off. b still waits: its clock comes back.
    expect(back).toMatchObject({ skipped: 1, resumedTriggers: 0, clocksOn: 1 });
  });

  it('when turn_end: a running turn finishes first, then that session stops; a resume before then cancels it', async () => {
    // A module first imported under fake timers never resolves: load the stop's imports first.
    await import('../../src/core/sessions/session-lifecycle.js');
    await import('../../src/core/session-tracker.js');
    await import('../../src/core/task-manager.js');
    await import('../../src/providers/claude-code-session.js');
    // turnHold asks the session's turn (sessions/turn-run.ts), which loads every retry kind's module.
    await (await import('../../src/core/sessions/turn-run.js')).loadTurnRetriers();
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      sessions = [sess('s-a', 'a', 'running'), sess('s-a1', 'a1', 'running')];
      const out = await stopTeam('lead', { by: 'human', when: 'turn_end', includeRoot: false });
      expect(out.atTurnEnd.map((r) => r.sessionId).sort()).toEqual(['s-a', 's-a1']);
      expect(terminated).toEqual([]);
      await vi.waitFor(() => expect(_turnEndStopsForTest().length).toBe(2));
      sessions[0].process_status = 'idle';
      bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: 's-a', process_status: 'idle' }, ['*']);
      await vi.advanceTimersByTimeAsync(3_100);
      await vi.waitFor(() => expect(terminated).toEqual(['s-a']));
      await resumeTeam('lead', { by: 'human' });
      sessions[1].process_status = 'idle';
      bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: 's-a1', process_status: 'idle' }, ['*']);
      await vi.advanceTimersByTimeAsync(3_100);
      expect(terminated).toEqual(['s-a']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a turn-end stop always ends', () => {


  it('a turn still running at the limit is stopped anyway; background work its turn left, after the grace', async () => {
    // Real time, shortened: background holds 150 ms, anything else 600 ms; a look every 20 ms.
    _setTeamTurnEndClockForTest({ limits: { backgroundGraceMs: 150, maxMs: 600 }, pollMs: 20 });
    // s-a's turn never ends; s-a1's turn ended but left a background command running (it reads running).
    sessions = [sess('s-a', 'a', 'running'), sess('s-a1', 'a1', 'running')];
    outlives.add('s-a1');
    await stopTeam('lead', { by: 'human', when: 'turn_end', includeRoot: false });
    expect(tasks.get('lead')!.team_stop?.at_turn_end?.map((w) => w.sessionId).sort()).toEqual(['s-a', 's-a1']);
    await vi.waitFor(() => expect(terminated).toEqual(['s-a1']), { timeout: 500, interval: 10 });
    await vi.waitFor(() => expect(terminated).toEqual(['s-a1', 's-a']), { timeout: 2_000, interval: 20 });
    expect(_turnEndStopsForTest()).toEqual([]);
    await vi.waitFor(() => expect(tasks.get('lead')!.team_stop?.at_turn_end).toBeUndefined());
    // The real limits a production wait uses.
    expect(TEAM_BACKGROUND_GRACE_MS).toBe(10 * 60_000);
    expect(TEAM_TURN_END_MAX_MS).toBe(2 * 60 * 60_000);
  });

  it('a turn that started a background command and keeps working is a turn: not cut at the background grace', async () => {
    _setTeamTurnEndClockForTest({ limits: { backgroundGraceMs: 100, maxMs: 700 }, pollMs: 20 })
    sessions = [sess('s-a', 'a', 'running')];
    outlives.add('s-a');
    inTurn.add('s-a');
    await stopTeam('lead', { by: 'human', when: 'turn_end', includeRoot: false });
    await new Promise((r) => setTimeout(r, 400));
    expect(terminated).toEqual([]);
    // Its model turn ends with the command still running: from then on the grace counts.
    inTurn.delete('s-a');
    await vi.waitFor(() => expect(terminated).toEqual(['s-a']), { timeout: 600, interval: 10 });
  });

  it('a resume while a look is reading stops nothing', async () => {
    _setTeamTurnEndClockForTest({ limits: { backgroundGraceMs: 100, maxMs: 200 }, pollMs: 20 })
    sessions = [sess('s-a', 'a', 'running')];
    await stopTeam('lead', { by: 'human', when: 'turn_end', includeRoot: false });
    await new Promise((r) => setTimeout(r, 150));
    await resumeTeam('lead', { by: 'human' });
    await new Promise((r) => setTimeout(r, 300));
    expect(terminated).toEqual([]);
  });

  it('a restart before the turn ends still stops the session: the wait is on the record', async () => {
    sessions = [sess('s-a', 'a', 'running')];
    await stopTeam('lead', { by: 'human', when: 'turn_end', includeRoot: false });
    _resetTeamStopForTest(); // the restart: the in-memory wait is gone
    expect(await resumeTeamStopWaits()).toBe(1);
    sessions[0].process_status = 'idle';
    bus.emit(EventNames.SESSION_STATUS_CHANGED, { sessionId: 's-a', process_status: 'idle' }, ['*']);
    await vi.waitFor(() => expect(terminated).toEqual(['s-a']), { timeout: 8_000 });
  }, 15_000);
});

describe('wake sources only (sessions:"keep") and wakeSourcesOf', () => {
  it('lists what would wake the team, paused or not, without changing anything', async () => {
    triggers = [{ id: 'tr-b', target: 'b', state: 'armed' }, { id: 'tr-a1', target: 'a1', state: 'paused' }, { id: 'tr-o', target: 'other', state: 'armed' }];
    tasks.set('lead', { ...tasks.get('lead')!, promise_alarm: { at: '2026-10-29T00:00:00.000Z', words: 'the review', set_at: '2026-10-28T00:00:00.000Z' } });
    const { wakeSourcesOf } = await import('../../src/core/sessions/team-stop.js');
    const team = await wakeSourcesOf('lead');
    expect(team.members.map((m) => m.id)).toEqual(['lead', 'a', 'a1', 'b']);
    expect(team.routines.map((r) => [r.id, r.target, r.enabled]).sort()).toEqual([['tr-a1', 'a1', false], ['tr-b', 'b', true]]);
    expect(team.clocks).toEqual(expect.arrayContaining([
      { taskId: 'b', kind: 'wait_until', at: '2026-11-01T00:00:00.000Z' },
      { taskId: 'lead', kind: 'promise_alarm', at: '2026-10-29T00:00:00.000Z' },
    ]));
    // The task alone: only what aims at it.
    const alone = await wakeSourcesOf('b', { team: false });
    expect(alone.members.map((m) => m.id)).toEqual(['b']);
    expect(alone.routines.map((r) => r.id)).toEqual(['tr-b']);
    expect(patched).toEqual([]);
  });

  it('pauses the routines and clocks, stops no session, keeps the asks; resume restores them', async () => {
    sessions = [sess('s-a', 'a', 'running'), sess('s-a1', 'a1')];
    triggers = [{ id: 'tr-b', target: 'b', state: 'armed' }];
    asks = [{ id: 'rq-a-a1', fromSessionId: 's-a', toTaskId: 'a1', status: 'pending' }];
    const out = await stopTeam('lead', { by: 'task:main', keepSessions: true });
    expect(terminated).toEqual([]);
    expect(out.stopped).toEqual([]);
    expect(out.pausedTriggers).toBe(1);
    expect(out.clocksOff).toBe(1);
    expect(asks[0].status).toBe('pending');
    expect(stoppedByTeam('a')).toBe(false);
    expect(tasks.get('lead')!.team_stop).toMatchObject({ keptSessions: true });
    const { wakeSourcesOf } = await import('../../src/core/sessions/team-stop.js');
    expect((await wakeSourcesOf('lead')).stopped).toMatchObject({ keptSessions: true, by: 'task:main' });
    // A full stop on top of it is a full stop.
    await stopTeam('lead', { by: 'human' });
    expect(tasks.get('lead')!.team_stop!.keptSessions).toBeUndefined();
    const back = await resumeTeam('lead', { by: 'human' });
    expect(back.resumedTriggers).toBe(1);
    expect(tasks.get('b')!.wait_until).toBe('2026-11-01T00:00:00.000Z');
  });
});
