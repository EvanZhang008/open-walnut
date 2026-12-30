/** Every kind of watch: broken is told, paused or closed is not, and one fault is said once. */
import { describe, expect, it } from 'vitest';
import { HOUR, MIN, task, trigger, world, type World } from './fixtures.js';
import { noteTold } from '../../../src/core/watch-guard/ledger.js';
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
  'due-missed': (w) => { w.jobs = [trigger('a', { state: { due: [{ id: 'x', atMs: T0 - HOUR, what: 'the seed list closes' }] } })]; },
  'task-watch-unheard': (w) => { w.tasks.push(task('watched', { watch: { by: 'owner', every_ms: HOUR, set_at: '2026-12-20T00:00:00Z', unheard_since: new Date(T0 - 7 * HOUR).toISOString() } })); },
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
    expect(Object.values(w.ledger!).map((r) => r.kind)).toEqual([kind]);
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

describe('the task above always hears of what stays broken', () => {
  const TOLD = (w: World, id: string) => noteTold(w.ledger!, { to: 'owner', key: `trigger-stopped:${id}`, kind: 'trigger-stopped', sinceMs: w.now }, { to: 'owner', taskId: 'owner', atMs: w.now }, w.now);

  it('its owner told again and again does not put it off', async () => {
    const w = world(T0);
    w.jobs = [stopped('a')];
    for (let h = 0; h < 6; h++) { TOLD(w, 'a'); await w.runTo(w.now + 55 * MIN); }
    expect(w.sent.map((s) => s.to)).toEqual(['lead']);
    expect(w.sent[0]!.at).toBe(new Date(T0 + 2 * HOUR).toISOString());
  });

  it('one that breaks again and stays broken is told again, once the last telling is a day old', async () => {
    const w = world(T0);
    w.jobs = [stopped('a')];
    TOLD(w, 'a');
    await w.runTo(T0 + 3 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['lead']);
    w.jobs = [trigger('a')];
    await w.runTo(T0 + 13 * HOUR);
    w.jobs = [stopped('a')];
    TOLD(w, 'a');
    await w.runTo(T0 + 77 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['lead', 'lead']);
    expect(Date.parse(w.sent[1]!.at)).toBeLessThanOrEqual(T0 + 27 * HOUR);
  });

  it('the first break told only to the owner does not send the second straight up', async () => {
    const w = world(T0);
    w.jobs = [stopped('a')];
    TOLD(w, 'a');
    await w.runTo(T0 + HOUR);
    w.jobs = [trigger('a')];
    await w.runTo(T0 + 13 * HOUR);
    w.jobs = [stopped('a')];
    TOLD(w, 'a');
    await w.runTo(T0 + 14 * HOUR);
    expect(w.sent).toEqual([]);
    await w.runTo(T0 + 15.5 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['lead']);
  });

  it('a wake that cannot judge yet is not a repair', async () => {
    const w = world(T0);
    BROKEN['clock-late'](w);
    await w.runTo(T0 + HOUR);
    w.reads = { settled: () => false };
    await w.runTo(T0 + 1.5 * HOUR);
    w.reads = {};
    await w.runTo(T0 + 2.5 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
  });

  it('a pass that could not see it is not a repair, however often that happens', async () => {
    const w = world(T0);
    const blind = { atMs: T0 + 1000 * HOUR, outcome: 'error', error: 'HTTP 500', unreadable: true } as never;
    const fault = { atMs: T0 + 1000 * HOUR, outcome: 'error', error: 'no space left', fault: 'host_woke' } as never;
    const job = trigger('a', { ...hourly, state: { unreadableSinceMs: T0 - HOUR, lastCheck: blind } });
    w.jobs = [job];
    for (let day = 0; day < 7; day++) {
      job.state.lastCheck = fault;
      await w.pass();
      job.state.lastCheck = blind;
      await w.runTo(w.now + 24 * HOUR);
    }
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
  });

  it.each(['*/10 9-17 * * *', '0,30 8,20 * * *', '*/30 * * * *'])('a routine on %s that fails every run: its owner once, the task above once', async (expr) => {
    const w = world(T0);
    const job = trigger('a', { check: undefined, schedule: { kind: 'cron', expr, tz: 'UTC' } as never, createdAtMs: T0 - 30 * 24 * HOUR, state: { consecutiveErrors: 6, lastError: 'boom' } });
    w.jobs = [job];
    for (; w.now < T0 + 5 * 24 * HOUR; w.now += 5 * MIN) { job.state.lastRunAtMs = w.now - (w.now % (10 * MIN)); await w.pass(); }
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
  });

  it('a one-time routine held by a host goes up though a restart forgot the link of before', async () => {
    const w = world(T0);
    BROKEN['clock-late'](w);
    w.jobs[0]!.state.clockHost = 'devbox';
    w.reads = { linkUp: (_h, from) => w.now < T0 + 30 * MIN || from >= T0 + 30 * MIN };
    await w.runTo(T0 + 6 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
  });

  it('health metrics that cannot be judged hold nothing back on the first pass', async () => {
    const w = world(T0);
    w.ledger = null;
    w.reads = { blindMetrics: () => null };
    w.jobs = [stopped('old')];
    await w.runTo(T0 + 2 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['lead']);
  });

  it('a stalled trigger goes up though a restart forgot the link of before', async () => {
    const w = world(T0);
    BROKEN['trigger-stalled'](w);
    const restart = T0 + HOUR;
    w.reads = { linkUp: (_h, from) => w.now < restart || from >= restart };
    await w.runTo(T0 + 8 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
  });

  // 2026-12-23: production restarted every 12 minutes for hours; a kind that waits longer than that is never judged.
  it.each((Object.keys(BROKEN) as WatchKind[]).filter((k) => k !== 'host-away'))('%s is found while the server restarts every ten minutes', async (kind) => {
    const w = world(T0);
    BROKEN[kind](w);
    const from = w.now;
    w.reads = { ...w.reads, settled: (now, forMs = 10 * MIN) => (now - from) % (10 * MIN) >= forMs };
    await w.runTo(from + 15 * HOUR);
    expect(w.sent.length).toBeGreaterThan(0);
  });

  it('the first record waits until hosts settled', async () => {
    const w = world(T0);
    w.ledger = null;
    BROKEN['host-away'](w);
    const away = w.reads;
    w.reads = { ...away, settled: () => false };
    await w.runTo(T0 + 10 * MIN);
    expect(w.ledger).toBeNull();
    w.reads = away;
    await w.runTo(T0 + 2 * HOUR);
    expect(w.sent).toEqual([]);
  });

  it('the first pass ever repeats nothing to owners: what is long broken goes up, once', async () => {
    const w = world(T0);
    w.ledger = null;
    w.jobs = [stopped('old', { state: { lastCheck: { atMs: T0 - 50 * HOUR, outcome: 'error', error: 'exit 2' } as never } }), stopped('new', { state: { lastCheck: { atMs: T0 - 10 * MIN, outcome: 'error', error: 'exit 2' } as never } })];
    await w.runTo(T0 + HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['lead']);
    expect(w.sent[0]!.text).toContain('was told when it broke');
    expect(w.sent[0]!.text).not.toContain('(new)');
  });

  it('a watch of Main itself ends with Main: nobody above, nothing tried again', async () => {
    const w = world(T0);
    w.jobs = [stopped('m', { executor: { type: 'main' } as never })];
    await w.runTo(T0 + 6 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['main']);
    expect(w.ledger!['trigger-stopped:m']!.nobodyLogMs).toBeUndefined();
  });
});

describe('no flood', () => {
  it.each([
    ['unreadable', HOUR, (at: number) => ({ unreadableSinceMs: at, lastCheck: { atMs: at, outcome: 'error', error: 'throttled', unreadable: true } })],
    ['machine fault', 12 * HOUR, (at: number) => ({ machineFaultSinceMs: at, lastCheck: { atMs: at, outcome: 'error', error: 'no space left', fault: 'machine' } })],
  ])('one %s check between two good ones is not a broken watch, however long its period', async (_what, everyMs, state) => {
    const w = world(T0);
    w.jobs = [trigger('a', { schedule: { kind: 'every', everyMs }, state: state(T0) as never })];
    await w.runTo(T0 + everyMs);
    expect(w.sent).toEqual([]);
    // The next check fails the same way: now it is.
    w.jobs = [trigger('a', { schedule: { kind: 'every', everyMs }, state: { ...state(T0), lastCheck: { ...state(T0).lastCheck, atMs: T0 + everyMs } } as never })];
    await w.runTo(T0 + everyMs + HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner']);
  });

  it('a dozen broken at once is one message per reader', async () => {
    const w = world(T0);
    w.jobs = Array.from({ length: 12 }, (_, i) => stopped(`t${i}`));
    await w.runTo(T0 + 6 * HOUR);
    expect(w.sent.map((s) => s.to)).toEqual(['owner', 'lead']);
    expect(w.sent[0]!.text).toContain('And 4 more, by id: trigger-stopped:t8, ');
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
  it('a one-time routine that ran and failed is told, for a day', async () => {
    const at = { check: undefined, enabled: false, schedule: { kind: 'at', at: '2026-12-21T23:00:00Z' } as never };
    const w = world(T0);
    w.jobs = [trigger('once', { ...at, state: { lastRunAtMs: T0 - HOUR, lastStatus: 'error', lastError: 'no session' } }), trigger('older', { ...at, state: { lastRunAtMs: T0 - 40 * HOUR, lastStatus: 'error' } })];
    await w.pass();
    expect(w.sent.map((s) => s.to)).toEqual(['owner']);
    expect(w.sent[0]!.text).toContain('no session');
    expect(w.sent[0]!.text).not.toContain('older');
  });

  it('a task watch whose task gave a status since is heard, not unheard', async () => {
    const w = world(T0);
    BROKEN['task-watch-unheard'](w);
    w.tasks.at(-1)!.status_report = { at: new Date(T0 - HOUR).toISOString() } as never;
    await w.pass();
    expect(w.sent).toEqual([]);
  });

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
    expect(Object.keys(w.ledger!)).toHaveLength(2);
  });
});
