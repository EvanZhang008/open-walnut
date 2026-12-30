/**
 * What a move or a switch stops, or leaves on the old host, is named one by one to the session that
 * takes over and to the user (src/core/sessions/left-running.ts). The guard: every kind of work that
 * outlives a turn (outliving-work.ts, the one list of them) has words here, so a new kind cannot stop
 * unsaid.
 */
import { describe, it, expect } from 'vitest';
import { armedWakeup, describeRunning, mappedPath } from '../../../src/core/sessions/left-running.js';
import { OUTLIVING_SOURCES, type OutlivingSource } from '../../../src/core/sessions/outliving-work.js';
import type { SessionHistoryMessage } from '../../../src/core/session-history.js';
import { turnEndVerdict } from '../../../src/core/sessions/turn-end-wait.js';

const AT = '2026-12-30T10:00:00.000Z';
const said = (name: string, input: Record<string, unknown>, id = `toolu_${name}`, timestamp = '2026-12-30T09:55:00.000Z'): SessionHistoryMessage =>
  ({ role: 'assistant', text: '', timestamp, tools: [{ name, input, toolUseId: id, result: 'ok' }] }) as unknown as SessionHistoryMessage;
const base = { from: 'devbox', messages: [] as SessionHistoryMessage[] };

describe('describeRunning', () => {
  it('guard: every kind of work that outlives a turn is named to the session that takes over', async () => {
    const cases: Record<OutlivingSource, { o: Parameters<typeof describeRunning>[0]; says: string }> = {
      background: { o: { ...base, live: { at: AT, tasks: [{ tool_use_id: 'toolu_Bash', type: 'local_bash', description: 'Start the dev server' }] }, messages: [said('Bash', { command: 'npm run dev -- --port 5199', run_in_background: true })] }, says: 'npm run dev -- --port 5199' },
      team: { o: { ...base, live: { at: AT, tasks: [{ type: 'in_process_teammate', description: 'reviewer' }] } }, says: 'reviewer' },
      wakeup: { o: { ...base, live: { at: AT, tasks: [] }, messages: [said('ScheduleWakeup', { delaySeconds: 1200, prompt: 'look at the queue again', reason: 'the queue moves slowly' })] }, says: 'look at the queue again' },
      loop: { o: { ...base, live: { at: AT, tasks: [] }, crons: ['`*/5 * * * *`: check the deploy'] }, says: 'check the deploy' },
    };
    expect(Object.keys(cases).sort()).toEqual(Object.keys(OUTLIVING_SOURCES).sort());
    for (const [source, c] of Object.entries(cases)) {
      const { brief, lines, items } = await describeRunning(c.o);
      expect(brief, source).toContain(c.says);
      expect(brief, source).toContain('Start again now what the task still needs');
      expect(lines, source).toHaveLength(1);
      expect(items, source).toHaveLength(1);
    }
  });

  it('a session on another machine never reads its old host as "this computer", and the user does', async () => {
    const { brief, lines } = await describeRunning({ ...base, from: 'this computer', fromThere: 'the main machine', toHost: 'cloud',
      live: { at: AT, tasks: [{ description: 'Start the dev server' }] }, watches: [{ id: 't1', name: 'CI watch', run: 'x' }] });
    expect(brief).toContain('running on the main machine');
    expect(brief).not.toContain('this computer');
    expect(brief).toContain('from an earlier move in the conversation is out of date');
    expect(lines.join()).toContain('Stopped on this computer');
  });

  it('nothing running and nothing watched says nothing', async () => {
    expect(await describeRunning({ ...base, live: { at: AT, tasks: [] } })).toEqual({ brief: '', lines: [], items: [] });
    expect(await describeRunning({ ...base, live: null })).toMatchObject({ brief: '', lines: [] });
  });

  it('a command a compaction dropped from the context is read from the whole transcript; one nowhere keeps its description', async () => {
    const asked: string[][] = [];
    const { brief } = await describeRunning({
      ...base, live: { at: AT, tasks: [{ tool_use_id: 'old', description: 'Start the dev server' }, { tool_use_id: 'gone', description: 'Tail the log' }] },
      commandsOf: async (ids) => { asked.push([...ids]); return new Map([['old', 'bun run dev']]); },
    });
    expect(asked).toEqual([['old', 'gone']]);
    expect(brief).toContain('bun run dev');
    expect(brief).toContain('(Tail the log); its text is in the full transcript');
  });

  it('a lost host: what ran there is never said to have stopped', async () => {
    const { brief, lines } = await describeRunning({ ...base, hostLost: true, live: { at: AT, tasks: [{ description: 'Start the dev server' }] } });
    expect(brief).toContain('whether it still runs there is not known');
    expect(brief + lines.join()).not.toMatch(/\bstopped\b/i);
  });

  it('a note on deleted repeating jobs is no job, and paused triggers are only counted', async () => {
    const { brief, items } = await describeRunning({
      ...base, live: null, toHost: 'cloud', crons: ['`*/5 * * * *`: check the deploy', '(1 CronDelete call may have ended one)'],
      watches: [{ id: 't1', name: 'Old watch', run: 'x', paused: true }],
    });
    expect(items.map((i) => i.kind)).toEqual(['timer']);
    expect(brief).toContain('1 paused trigger of this task');
    expect(brief).not.toContain('Old watch');
  });

  it('the old session, back after a failed move, reads that these ran in it', async () => {
    const { brief } = await describeRunning({ ...base, toOldSession: true, live: { at: AT, tasks: [{ description: 'Start the dev server' }] } });
    expect(brief).toContain('Running here until the move stopped it');
    expect(brief).not.toContain('earlier session');
  });

  it('a trigger whose check stays behind is named with the call that moves it, its folder as it is on the new host', async () => {
    const { brief, lines } = await describeRunning({
      ...base, live: null, toHost: 'cloud',
      watches: [{ id: 't1', name: 'CI watch', run: 'node check.mjs', cwd: '/old/tasks/x/repo/sub', toCwd: '/new/tasks/x/repo/sub' }, { id: 't2', name: 'Mail', run: 'mail --new', cwd: '/old/elsewhere' }],
    });
    expect(brief).toContain('trigger_update {"id":"t1","host":"cloud","cwd":"/new/tasks/x/repo/sub"}');
    expect(brief).toContain('"id":"t2","host":"cloud","cwd":"<its folder here');
    expect(lines[0]).toContain('Still on devbox: the check of 2 triggers (CI watch; Mail)');
  });
});

describe('armedWakeup', () => {
  const stopped = Date.parse(AT);
  it('is the newest one not due yet; a fired, failed or stopped one is none', () => {
    const m = (over: Record<string, unknown>) => [said('ScheduleWakeup', { delaySeconds: 1200, prompt: 'p', ...over })];
    expect(armedWakeup(m({}), stopped)?.dueMs).toBe(Date.parse('2026-12-30T10:15:00.000Z'));
    expect(armedWakeup(m({ delaySeconds: 60 }), stopped)).toBeNull();
    expect(armedWakeup([...m({}), said('ScheduleWakeup', { stop: true })], stopped)).toBeNull();
    expect(armedWakeup([], stopped)).toBeNull();
  });
});

describe('mappedPath', () => {
  it('follows the longest piece that was set up, whole folder names only', () => {
    const pieces = [{ source: '/a', dest: '/n', applied: true }, { source: '/a/repo', dest: '/n/repo-2', applied: true }, { source: '/b', dest: '/n/b', applied: false }];
    expect(mappedPath('/a/repo/x', pieces)).toBe('/n/repo-2/x');
    expect(mappedPath('/a/repository', pieces)).toBe('/n/repository');
    expect(mappedPath('/b/x', pieces)).toBeUndefined();
    expect(mappedPath('/ab', pieces)).toBeUndefined();
  });
});

describe('the wait of a move', () => {
  const limits = { backgroundGraceMs: 100, maxMs: 1_000, personGraceMs: 30 };
  const v = (o: Partial<Parameters<typeof turnEndVerdict>[0]>) => turnEndVerdict({ hold: 'turn', askedAt: 0, now: 0, limits, ...o });
  it('never fails for waiting: a turn past the limit is run over, an open prompt after its grace, a wakeup alone never holds it', () => {
    expect(v({ now: 999 })).toBe('wait');
    expect(v({ now: 1_000 })).toBe('run-over-turn');
    expect(v({ hold: 'queue', now: 1_000 })).toBe('run-over-turn');
    expect(v({ hold: 'person', personSince: 10, now: 39 })).toBe('wait');
    expect(v({ hold: 'person', personSince: 10, now: 40 })).toBe('run-over-turn');
    expect(v({ hold: 'wakeup' })).toBe('run');
    expect(v({ hold: 'background', backgroundSince: 0, now: 100 })).toBe('run-over-background');
  });
});
