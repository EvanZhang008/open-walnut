/** Every kind of watch: broken is told, paused or closed is not, and one fault is said once. */
import { describe, expect, it } from 'vitest';
import { HOUR, MIN, task, trigger, world, type World } from './fixtures.js';
import { watchSources, type WatchReads } from '../../../src/core/watch-guard/sources.js';
import type { WatchKind } from '../../../src/core/watch-guard/types.js';

const T0 = Date.parse('2026-12-22T00:00:00Z');
const bad = { atMs: T0 - HOUR, outcome: 'error', error: 'exit 2' } as never;
const stopped = (id: string, over: Parameters<typeof trigger>[1] = {}) => trigger(id, { enabled: false, ...over, state: { consecutiveErrors: 5, lastCheck: bad, ...over.state } });

const hourly = { schedule: { kind: 'every', everyMs: HOUR } } as const;

/** One broken world per kind: what the pass must tell someone about. */
const BROKEN: Record<WatchKind, (w: World) => void> = {
  'trigger-stopped': (w) => { w.jobs = [stopped('a')]; },
  'trigger-unreadable': (w) => { w.jobs = [trigger('a', { ...hourly, state: { unreadableSinceMs: T0 - 2 * HOUR, lastCheck: { atMs: T0, outcome: 'error', error: 'HTTP 500', unreadable: true } as never } })]; },
  'trigger-machine-fault': (w) => { w.jobs = [trigger('a', { ...hourly, state: { machineFaultSinceMs: T0 - 7 * HOUR, lastCheck: { atMs: T0, outcome: 'error', error: 'no space left', fault: 'machine' } as never } })]; },
  'trigger-stalled': (w) => { w.jobs = [trigger('a', { state: { lastCheck: { atMs: T0 - 6 * HOUR, outcome: 'quiet' } as never } })]; },
  'host-away': (w) => {
    w.jobs = [trigger('a', { state: { lastCheck: { atMs: T0 - 30 * HOUR, outcome: 'quiet' } as never } })];
    w.reads = { linkUp: () => false, awayClock: { downSince: () => T0 - 30 * HOUR, downIntervals: () => [{ start: T0 - 30 * HOUR, end: T0 + 30 * HOUR }], awakeBetween: (a, b) => b - a } as never };
  },
  'routine-missed': (w) => {
    const slot = Date.parse('2026-12-21T09:00:00Z');
    w.jobs = [trigger('a', { check: undefined, schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'UTC' } as never, createdAtMs: T0 - 30 * 24 * HOUR, state: { runLogSinceMs: T0 - 2 * 24 * HOUR, missedToldMs: [slot], runLog: [{ atMs: slot, slotMs: slot, status: 'error', error: 'no session' }] as never } })];
  },
  'routine-failing': (w) => { w.jobs = [trigger('a', { check: undefined, state: { consecutiveErrors: 6, lastRunAtMs: T0, lastError: 'boom' } })]; },
  'clock-late': (w) => { w.jobs = [trigger('a', { check: undefined, schedule: { kind: 'at', at: '2026-12-21T23:00:00Z' } as never })]; },
  'due-missed': (w) => { w.jobs = [trigger('a', { state: { due: [{ id: 'x', atMs: T0 - HOUR, what: 'the lease ends' }] } })]; },
  'task-watch-unheard': (w) => { w.tasks.push(task('watched', { watch: { by: 'owner', every_ms: HOUR, set_at: '', unheard_since: new Date(T0 - 7 * HOUR).toISOString() } })); },
  'health-monitor-down': (w) => { w.reads = { loops: () => [{ id: 'health-monitor', kind: 'hung', sinceMs: T0 - HOUR, words: 'one pass has been running since then' }] }; },
  'health-metric-blind': (w) => { w.reads = { blindMetrics: () => [{ id: 'q', title: 'Queue wait', taskId: 'owner', sinceMs: T0 - 2 * HOUR, error: 'exit 127' }] }; },
  'mail-waiting': (w) => { w.reads = { mail: async () => [{ areaId: 'home', taskId: 'owner', waiting: 3, oldestMs: T0 - 2 * HOUR }] }; },
};

describe('every kind of watch', () => {
  it.each(Object.keys(BROKEN) as WatchKind[])('%s: broken is told once to someone, and working again ends it', async (kind) => {
    const w = world(T0);
    BROKEN[kind](w);
    await w.runTo(T0 + 20 * MIN);
    expect(w.sent, kind).toHaveLength(1);
    expect(w.sent[0]!.to).toBe(kind === 'health-monitor-down' ? 'main' : 'owner');
    expect(Object.values(w.ledger).map((r) => r.kind)).toEqual([kind]);
    w.jobs = []; w.reads = {}; w.tasks = w.tasks.filter((t) => t.id !== 'watched');
    await w.runTo(T0 + 26 * HOUR);
    expect(w.sent).toHaveLength(1);
    expect(w.ledger).toEqual({});
  });

  it('each kind that never goes up says why', () => {
    for (const [kind, s] of Object.entries(watchSources({} as WatchReads))) if (s.upAfterMs === null) expect(s.whyNeverUp, kind).toBeTruthy();
  });
});

describe('what is never reported', () => {
  it('a watch a person paused, and one whose task is closed', async () => {
    const w = world(T0);
    w.tasks.push(task('closed', { phase: 'COMPLETE', status: 'done' }));
    w.jobs = [
      trigger('paused', { enabled: false, state: { lastCheck: { atMs: T0 - HOUR, outcome: 'quiet' } as never } }),
      stopped('over', { executor: { type: 'session', config: { target: 'closed' } } as never }),
    ];
    await w.runTo(T0 + 3 * HOUR);
    expect(w.sent).toEqual([]);
  });

  it('a source that cannot be read says nothing, and forgets nothing', async () => {
    const w = world(T0);
    w.jobs = [stopped('a')];
    await w.runTo(T0 + 15 * MIN);
    expect(w.sent).toHaveLength(1);
    w.reads = { jobs: async () => { throw new Error('store busy'); } };
    await w.runTo(T0 + 40 * MIN);
    w.reads = {};
    await w.runTo(T0 + 90 * MIN);
    expect(w.sent).toHaveLength(1);
  });
});

describe('no flood', () => {
  it('a dozen broken at once is one message per reader', async () => {
    const w = world(T0);
    w.jobs = Array.from({ length: 12 }, (_, i) => stopped(`t${i}`));
    await w.runTo(T0 + 6 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
    expect(w.sent[0]!.text).toContain('and 4 more');
  });

  it('one that stops, works and stops again within a day is the same fault', async () => {
    const w = world(T0);
    for (let i = 0; i < 6; i++) {
      w.jobs = [stopped('flaps')];
      await w.runTo(w.now + 15 * MIN);
      w.jobs = [trigger('flaps')];
      await w.runTo(w.now + 15 * MIN);
    }
    expect(w.sent.filter((s) => s.to === 'owner')).toHaveLength(1);
    expect(w.sent.length).toBeLessThanOrEqual(2);
  });

  it('nobody to tell: the user\'s notifications only when there is no org at all', async () => {
    const w = world(T0, { tasks: [] });
    w.jobs = [stopped('a', { executor: { type: 'main' } as never })];
    await w.runTo(T0 + 30 * MIN);
    expect(w.sent).toEqual([]);
    expect(w.bells).toEqual(['trigger-stopped:a']);
  });
});

describe('clocks of a task', () => {
  it('a wait that woke nobody and a Board reminder that reached nobody are told to that task', async () => {
    const w = world(T0);
    w.reads = {
      lateWaits: async () => [{ task: task('owner'), atMs: T0 - HOUR }],
      lateReminders: async () => [
        { taskId: 'owner', target: 'pick-a-date', atMs: T0 - HOUR, note: 'ask about the date' },
        { taskId: 'owner', target: 'long-ago', atMs: T0 - 30 * 24 * HOUR },
        { taskId: 'closed-long-ago', target: 'x', atMs: T0 - HOUR },
      ],
    };
    await w.pass();
    expect(w.sent.map((s) => s.to)).toEqual(['owner']);
    expect(w.sent[0]!.text).toContain('ask about the date');
    expect(w.sent[0]!.text).not.toContain('long-ago');
    expect(Object.keys(w.ledger)).toHaveLength(2);
  });
});
