/**
 * When the Mac pushes a host its read copy (src/core/host-slice.ts ensureHostSliceSync).
 *
 * A host answers a session's `walnut` calls while the Mac is away only once its copy
 * names the session. The copy used to ride the 3 s debounce alone, so a lid closed
 * within 3 s of a start left the session unknown there and its writes answered
 * "hub unreachable" until the Mac came back (2026-10-23, tests/fleet). Now:
 *   - a session start pushes its host's copy at once (the start paths write the
 *     record first), and the rest of the burst still rides the debounce;
 *   - a status change of a session no pushed copy names (a record written at the
 *     CLI's init line, after the start event) pushes its host at once, once;
 *   - ordinary task churn coalesces into one round once it has been quiet for 1 s, rounds at
 *     least 3 s apart, and no change waits more than 3 s (a trailing debounce held to the old
 *     bounds: the old fixed 3 s timer split a burst that began just before it fired in two).
 * The pushes themselves are DaemonConnection's (mocked here): serialized per host there.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

const conn = vi.hoisted(() => ({
  pushHostSliceOnChangeToAllHosts: vi.fn(),
  pushHostSliceToHost: vi.fn(),
  hostSliceNamesSession: vi.fn((_sid: string) => false),
}));
vi.mock('../../src/providers/daemon-connection.js', () => conn);

const records = vi.hoisted(() => new Map<string, Record<string, unknown>>());
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: vi.fn(async (sid: string) => records.get(sid) ?? null),
}));

import { bus } from '../../src/core/event-bus.js';
import { ensureHostSliceSync } from '../../src/core/host-slice.js';

/** Let the subscriber's async work (its module loads, the record read) finish; no timer moves. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

const now = () => new Date().toISOString();
const record = (sid: string, extra: Record<string, unknown> = {}) =>
  records.set(sid, { claudeSessionId: sid, taskId: `task-${sid}`, host: 'devbox', provider: 'cli', startedAt: now(), lastActiveAt: now(), ...extra });

describe('host copy push timing', () => {
  beforeAll(async () => {
    ensureHostSliceSync();
    // The subscriber is attached once the bus module has loaded.
    await settle();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  });
  afterAll(() => { vi.useRealTimers(); });
  beforeEach(async () => {
    // Drain any round a previous case left armed, and the gap after it, then start clean.
    await vi.advanceTimersByTimeAsync(6_000);
    conn.pushHostSliceOnChangeToAllHosts.mockClear();
    conn.pushHostSliceToHost.mockClear();
    conn.hostSliceNamesSession.mockReset().mockImplementation(() => false);
  });

  it('a session start pushes its host at once; the rest of the burst still waits for the round', async () => {
    bus.emit('task:updated', { task: { id: 'task-a' } }, ['web-ui'], { source: 'task-start' });
    bus.emit('session:started', { taskId: 'task-a', project: 'Acme', host: 'devbox' }, ['main-ai'], { source: 'session-runner' });
    await settle();
    expect(conn.pushHostSliceToHost.mock.calls).toEqual([['devbox']]);
    expect(conn.pushHostSliceOnChangeToAllHosts).not.toHaveBeenCalled();
    bus.emit('task:updated', { task: { id: 'task-a', session_id: 'sid-a' } }, ['web-ui'], { source: 'session-link' });
    // A second of quiet after the burst's last event.
    await vi.advanceTimersByTimeAsync(999);
    expect(conn.pushHostSliceOnChangeToAllHosts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(conn.pushHostSliceOnChangeToAllHosts).toHaveBeenCalledTimes(1);
    expect(conn.pushHostSliceToHost).toHaveBeenCalledTimes(1);
  });

  it('a start on this machine (no host named) pushes the local copy', async () => {
    bus.emit('session:started', { taskId: 'task-b', project: '', host: undefined }, ['main-ai'], { source: 'session-runner' });
    await settle();
    expect(conn.pushHostSliceToHost.mock.calls).toEqual([['__local__']]);
  });

  it('a start that names only its session id pushes the host its record names', async () => {
    record('acp-c', { host: 'gpubox' });
    bus.emit('session:started', { sessionId: 'acp-c', claudeSessionId: 'acp-c', taskId: 'task-c', project: '', provider: 'cli' }, ['main-ai'], { source: 'session-runner' });
    await settle();
    expect(conn.pushHostSliceToHost.mock.calls).toEqual([['gpubox']]);
  });

  it('a burst of task events coalesces into one push for every host, once quiet and within 3 s of its start', async () => {
    for (let i = 0; i < 5; i++) {
      bus.emit('task:updated', { task: { id: 'task-d', title: `t${i}` } }, ['web-ui'], { source: 'api' });
      await vi.advanceTimersByTimeAsync(400);
    }
    await settle();
    expect(conn.pushHostSliceOnChangeToAllHosts).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(conn.pushHostSliceOnChangeToAllHosts).toHaveBeenCalledTimes(1);
    expect(conn.pushHostSliceToHost).not.toHaveBeenCalled();
    // Quiet afterwards: nothing more.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(conn.pushHostSliceOnChangeToAllHosts).toHaveBeenCalledTimes(1);
  });

  it('a status change of a session no copy names pushes its host at once, and only once', async () => {
    record('late-e');
    const status = (sid: string) => bus.emit('session:status-changed', { sessionId: sid, process_status: 'running' }, ['*'], { source: 'session-runner' });
    status('late-e');
    await settle();
    expect(conn.pushHostSliceToHost.mock.calls).toEqual([['devbox']]);
    expect(conn.hostSliceNamesSession).toHaveBeenCalledWith('late-e');
    status('late-e');
    await settle();
    expect(conn.pushHostSliceToHost).toHaveBeenCalledTimes(1);
  });

  it('a status change of a session a copy already names, or no copy lists, waits for the debounce', async () => {
    record('named-f');
    conn.hostSliceNamesSession.mockImplementation((sid) => sid === 'named-f');
    record('archived-g', { archived: true });
    record('stale-h', { lastActiveAt: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), startedAt: new Date(Date.now() - 9 * 24 * 3600 * 1000).toISOString() });
    for (const sid of ['named-f', 'archived-g', 'stale-h', 'no-record-i']) {
      bus.emit('session:status-changed', { sessionId: sid, process_status: 'idle' }, ['*'], { source: 'session-runner' });
    }
    await settle();
    expect(conn.pushHostSliceToHost).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(conn.pushHostSliceOnChangeToAllHosts).toHaveBeenCalledTimes(1);
  });
  // Task churn no longer builds a remote copy every round (host-slice-pace.ts changeRoundWaitMs),
  // so a session too old for a copy when first looked at, and resumed later, is brought in by this look.
  it('a session looked at too old for a copy is looked at again a minute later: resumed, it pushes its host', async () => {
    const old = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
    record('resumed-j', { lastActiveAt: old, startedAt: old });
    const status = () => bus.emit('session:status-changed', { sessionId: 'resumed-j', process_status: 'idle' }, ['*'], { source: 'session-runner' });
    status();
    await settle();
    expect(conn.pushHostSliceToHost).not.toHaveBeenCalled();
    record('resumed-j', { lastActiveAt: new Date().toISOString(), startedAt: old });
    status();
    await settle();
    expect(conn.pushHostSliceToHost).not.toHaveBeenCalled();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    try {
      status();
      await settle();
      expect(conn.pushHostSliceToHost.mock.calls).toEqual([['devbox']]);
    } finally { spy.mockRestore(); }
  });

  // 2026-12-14: the first change armed a fixed 3 s timer, so a burst that began just before it
  // fired was cut in two rounds (each one built every host's copy), its tail waiting a whole 3 s more.
  it('a burst of 50 events is one round, after its last event and within 3 s of its first, wherever the last change fell', async () => {
    const task = (title: string) => bus.emit('task:updated', { task: { id: 'task-m', title } }, ['web-ui'], { source: 'api' });
    // A change a little before the burst: its own round.
    task('before');
    await vi.advanceTimersByTimeAsync(2_900);
    const rounds = () => conn.pushHostSliceOnChangeToAllHosts.mock.calls.length;
    const atBurst = rounds();
    // 50 events in 200 ms (where the old timer from the change before fired, at 3 s).
    for (let i = 0; i < 50; i++) {
      task(`burst ${i}`);
      await vi.advanceTimersByTimeAsync(4);
    }
    expect(rounds() - atBurst, 'no round in the middle of the burst').toBe(0);
    // Within 3 s of the burst's first event: one round, which carries its last event too.
    await vi.advanceTimersByTimeAsync(3_000 - 200);
    expect(rounds() - atBurst).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(rounds() - atBurst, 'and no second round for it').toBe(1);
  });

  it('under steady churn a round still runs at least every 3 s, and no more often', async () => {
    const at: number[] = [];
    let clock = 0;
    conn.pushHostSliceOnChangeToAllHosts.mockImplementation(() => { at.push(clock); });
    try {
      // An event every 100 ms for 9 s: quiet never comes, the 3 s bound does.
      for (; clock < 9_000; clock += 100) {
        bus.emit('task:updated', { task: { id: 'task-n', title: `t${clock}` } }, ['web-ui'], { source: 'api' });
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(at.length).toBeGreaterThanOrEqual(2);
      expect(at.length).toBeLessThanOrEqual(3);
      // Every event before the last round went out within 3 s of it (a 100 ms step of slack in this clock).
      expect(at[0]!).toBeLessThanOrEqual(3_000);
      for (let i = 1; i < at.length; i++) {
        expect(at[i]! - at[i - 1]!).toBeGreaterThanOrEqual(2_900);
        expect(at[i]! - at[i - 1]!).toBeLessThanOrEqual(3_200);
      }
    } finally {
      conn.pushHostSliceOnChangeToAllHosts.mockReset();
    }
  });
});
