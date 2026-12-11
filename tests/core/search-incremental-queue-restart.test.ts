/**
 * A restart does not open an ID's cooldown (src/core/search/incremental-queue.ts `lastSyncedAt`).
 *
 * 2026-12-11: the live server restarts dozens of times a day, and each start synced every working
 * session's document again within seconds of its first event, though the server before it had
 * written that document minutes earlier: about 18 MB of index writes a start.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIncrementalQueue } from '../../src/core/search/incremental-queue.js';

const INTERVAL = 60_000;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function queueWith(earlier: Record<string, number | undefined | Error>) {
  const dispatched: string[][] = [];
  const asked: string[] = [];
  const queue = createIncrementalQueue({
    debounceMs: 10,
    minIntervalMs: INTERVAL,
    lastSyncedAt: (id) => {
      asked.push(id);
      const at = earlier[id];
      if (at instanceof Error) throw at;
      return at;
    },
    dispatch: async (ids) => { dispatched.push([...ids].sort()); },
  });
  return { queue, dispatched, asked };
}

describe('search incremental queue: a sync an earlier process made', () => {
  it('an ID synced inside the interval before this start waits out the rest of it', async () => {
    const { queue, dispatched, asked } = queueWith({ fresh: Date.now() - 20_000, old: Date.now() - INTERVAL - 1, never: undefined });
    queue.enqueue('fresh', 'sync');
    queue.enqueue('old', 'sync');
    queue.enqueue('never', 'sync');
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatched).toEqual([['never', 'old']]);
    // The latest change of the held ID is kept, and goes when its interval is up.
    queue.enqueue('fresh', 'sync');
    await vi.advanceTimersByTimeAsync(INTERVAL - 20_000 - 20);
    expect(dispatched).toEqual([['never', 'old']]);
    await vi.advanceTimersByTimeAsync(20);
    expect(dispatched).toEqual([['never', 'old'], ['fresh']]);
    // Asked once per ID: after its first sync here, this process's own time decides.
    queue.enqueue('fresh', 'sync');
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(dispatched).toEqual([['never', 'old'], ['fresh'], ['fresh']]);
    expect(asked.sort()).toEqual(['fresh', 'never', 'old']);
    await queue.stop();
  });

  it('a delete never waits and is not asked about', async () => {
    const { queue, dispatched, asked } = queueWith({ gone: Date.now() - 1_000 });
    queue.enqueue('gone', 'delete');
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatched).toEqual([['gone']]);
    expect(asked).toEqual([]);
    await queue.stop();
  });

  it('a time that cannot be read holds nothing back', async () => {
    const { queue, dispatched } = queueWith({ broken: new Error('index closed'), odd: Number.NaN });
    queue.enqueue('broken', 'sync');
    queue.enqueue('odd', 'sync');
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatched).toEqual([['broken', 'odd']]);
    await queue.stop();
  });

  it('a time ahead of the clock waits one interval, never longer', async () => {
    const { queue, dispatched } = queueWith({ ahead: Date.now() + 10 * INTERVAL });
    queue.enqueue('ahead', 'sync');
    await vi.advanceTimersByTimeAsync(INTERVAL - 1);
    expect(dispatched).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(dispatched).toEqual([['ahead']]);
    await queue.stop();
  });

  it('flushNow sends what is ready and leaves a held ID waiting', async () => {
    const { queue, dispatched } = queueWith({ fresh: Date.now() - 1_000, never: undefined });
    queue.enqueue('fresh', 'sync');
    queue.enqueue('never', 'sync');
    await queue.flushNow();
    expect(dispatched).toEqual([['never']]);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(dispatched).toEqual([['never'], ['fresh']]);
    await queue.stop();
  });

  it('without an interval the earlier time is never asked for', async () => {
    const asked: string[] = [];
    const dispatched: string[][] = [];
    const queue = createIncrementalQueue({
      debounceMs: 10,
      lastSyncedAt: (id) => { asked.push(id); return Date.now(); },
      dispatch: async (ids) => { dispatched.push(ids); },
    });
    queue.enqueue('a', 'sync');
    await vi.advanceTimersByTimeAsync(10);
    expect(dispatched).toEqual([['a']]);
    expect(asked).toEqual([]);
    await queue.stop();
  });
});
