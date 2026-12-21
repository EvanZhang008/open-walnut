/**
 * The browser's shared git glance store (web/src/stores/session-git-store.ts):
 * rows mounting together ask in one request, an id read lately is not asked
 * again, a pushed event updates every row of that session, a late answer
 * never puts back an older reading, and a reading made again that found nothing
 * new tells only what shows its time.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { SessionGitGlance } from '../../web/src/api/session-git-status';
import { SessionGitStore } from '../../web/src/stores/session-git-store';

function glance(id: string, checkedAt: string, files = 1, changedFiles: number | null = 2): SessionGitGlance {
  return {
    sessionId: id, changedFiles, checkedAt,
    repos: [{ repoRoot: '/r', branch: 'main', head: 'abc', upstream: 'origin/main', ahead: 0, behind: 0, files, untracked: 0, conflicted: 0, insertions: files, deletions: 0 }],
  };
}

let now = 0;
beforeEach(() => { vi.useFakeTimers(); now = 1_000_000; });
afterEach(() => { vi.useRealTimers(); });

describe('SessionGitStore', () => {
  it('rows mounting together are one request, and an id read lately is not asked again', async () => {
    const fetch = vi.fn(async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, glance(id, '2026-11-04T00:00:00Z')])));
    const store = new SessionGitStore({ fetch }, () => now);
    const l = vi.fn();
    store.subscribe('a', l);
    store.subscribe('b', l);
    store.subscribe('a', l);
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0].sort()).toEqual(['a', 'b']);
    expect(store.get('a')?.repos[0]?.branch).toBe('main');
    expect(l).toHaveBeenCalled();
    now += 5_000;
    store.subscribe('a', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 30_000;
    store.subscribe('a', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('an id the server has not read yet is not re-asked at once; its event fills it', async () => {
    const fetch = vi.fn(async () => ({ a: null }));
    const store = new SessionGitStore({ fetch }, () => now);
    const l = vi.fn();
    store.subscribe('a', l);
    await vi.advanceTimersByTimeAsync(100);
    store.subscribe('a', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(store.get('a')).toBeNull();
    store.apply(glance('a', '2026-11-04T00:00:05Z', 3));
    expect(store.get('a')?.repos[0]?.files).toBe(3);
    expect(l).toHaveBeenCalledTimes(1);
  });

  it('a late answer never puts back an older reading', () => {
    const store = new SessionGitStore({ fetch: vi.fn() }, () => now);
    store.apply(glance('a', '2026-11-04T00:00:10Z', 4));
    store.apply(glance('a', '2026-11-04T00:00:01Z', 1));
    expect(store.get('a')?.repos[0]?.files).toBe(4);
    expect(store.get('a')?.changedFiles).toBe(2);
    // A new Changed count is news at the same reading time.
    store.apply(glance('a', '2026-11-04T00:00:10Z', 4, 7));
    expect(store.get('a')?.changedFiles).toBe(7);
  });

  it('a failed batch is asked again on the next mount', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ a: glance('a', '2026-11-04T00:00:00Z') });
    const store = new SessionGitStore({ fetch }, () => now);
    store.subscribe('a', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    store.subscribe('a', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(store.get('a')).not.toBeNull();
  });

  it('placeholder column ids are never asked', async () => {
    const fetch = vi.fn(async () => ({}));
    const store = new SessionGitStore({ fetch }, () => now);
    store.subscribe('', vi.fn());
    await vi.advanceTimersByTimeAsync(100);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('while the Changed tab is open the chip counts what it lists; closed, the server count is back', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    const tab = {};
    store.setTabCount('a', tab, 3); // the tab listed before the first glance came
    expect(store.get('a')?.changedFiles).toBe(3);
    store.apply(glance('a', '2026-11-04T00:00:05Z', 1, 4)); // the server counted one more already
    expect(store.get('a')?.changedFiles).toBe(3);
    expect(store.get('a')?.repos[0]?.files).toBe(1);
    store.setTabCount('a', tab, 4); // the tab's re-read lands
    expect(store.get('a')?.changedFiles).toBe(4);
    store.setTabCount('a', tab, null);
    store.apply(glance('a', '2026-11-04T00:00:09Z', 1, 5));
    expect(store.get('a')?.changedFiles).toBe(5);
  });

  it('two open tabs of one session: closing one leaves the other\'s count', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    store.apply(glance('a', '2026-11-04T00:00:05Z', 1, 9));
    const side = {}, card = {};
    store.setTabCount('a', side, 4);
    store.setTabCount('a', card, 5);
    expect(store.get('a')?.changedFiles).toBe(5);
    store.setTabCount('a', card, null);
    expect(store.get('a')?.changedFiles).toBe(4);
    store.setTabCount('a', side, null);
    expect(store.get('a')?.changedFiles).toBe(9);
    // The snapshot is the same object until something changes (no render loop).
    expect(store.get('a')).toBe(store.get('a'));
  });

  it('the same reading again notifies no row (nothing re-renders)', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    const l = vi.fn();
    store.subscribe('a', l);
    store.apply(glance('a', '2026-11-04T00:00:05Z'));
    const first = store.get('a');
    store.apply(glance('a', '2026-11-04T00:00:05Z'));
    expect(l).toHaveBeenCalledTimes(1);
    expect(store.get('a')).toBe(first);
    store.apply(glance('a', '2026-11-04T00:00:06Z', 2));
    expect(l).toHaveBeenCalledTimes(2);
  });

  it('the same reading made again later tells no row, and the snapshot is the object it was', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    const l = vi.fn();
    store.subscribe('a', l);
    store.apply(glance('a', '2026-11-04T00:00:05Z', 3, 4));
    const first = store.get('a');
    // What the server answers a keepalive with once nothing moves: the reading as it was, read at a later time.
    store.apply(glance('a', '2026-11-04T00:00:35Z', 3, 4));
    store.apply(glance('a', '2026-11-04T00:01:05Z', 3, 4));
    expect(l, 'a row is told of a reading, not of the time it was made again').toHaveBeenCalledTimes(1);
    expect(store.get('a'), 'the snapshot a mounted row holds stays the same object, so React draws nothing').toBe(first);
    // Something new in a later reading still reaches the row, with that reading's time.
    store.apply(glance('a', '2026-11-04T00:01:35Z', 5, 4));
    expect(l).toHaveBeenCalledTimes(2);
    expect(store.get('a')).toMatchObject({ checkedAt: '2026-11-04T00:01:35Z', repos: [{ files: 5 }] });
  });

  it('what shows the time is told each time the reading is made again, and of nothing else', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    const row = vi.fn();
    const when = vi.fn();
    store.subscribe('a', row);
    const off = store.subscribeTime('a', when);
    expect(store.checkedAt('a')).toBeNull();
    store.apply(glance('a', '2026-11-04T00:00:05Z'));
    expect(store.checkedAt('a')).toBe('2026-11-04T00:00:05Z');
    store.apply(glance('a', '2026-11-04T00:00:35Z'));
    expect(store.checkedAt('a'), 'the time is the newest reading\'s, not the one that last found something new').toBe('2026-11-04T00:00:35Z');
    expect(store.get('a')?.checkedAt).toBe('2026-11-04T00:00:05Z');
    expect([row.mock.calls.length, when.mock.calls.length]).toEqual([1, 2]);
    // A new count at the same reading time is news for the row alone.
    store.apply(glance('a', '2026-11-04T00:00:35Z', 1, 9));
    expect([row.mock.calls.length, when.mock.calls.length]).toEqual([2, 2]);
    off();
    store.apply(glance('a', '2026-11-04T00:01:05Z', 1, 9));
    expect(when).toHaveBeenCalledTimes(2);
    expect(store.checkedAt('a')).toBe('2026-11-04T00:01:05Z');
    // What the hook hands React: the same two functions each render, which hear and read the same.
    const reader = store.timeReader('a');
    expect(store.timeReader('a')).toBe(reader);
    const heard = vi.fn();
    reader.subscribe(heard);
    store.apply(glance('a', '2026-11-04T00:01:35Z', 1, 9));
    expect([heard.mock.calls.length, reader.get()]).toEqual([1, '2026-11-04T00:01:35Z']);
    expect(store.timeReader('').get()).toBeNull();
  });

  it('a late answer is refused against the newest reading, also one that found nothing new', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    store.apply(glance('a', '2026-11-04T00:00:10Z', 4));
    store.apply(glance('a', '2026-11-04T00:00:40Z', 4));
    // Read before the second one, answered after it: older than what the store last took.
    store.apply(glance('a', '2026-11-04T00:00:25Z', 1));
    expect(store.get('a')?.repos[0]?.files).toBe(4);
    expect(store.checkedAt('a')).toBe('2026-11-04T00:00:40Z');
  });

  it('a keepalive round that finds nothing new tells no row on screen', async () => {
    // The store's own timer, as in the page: it runs once a window is there and the page is shown.
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { visibilityState: 'visible' });
    try {
      let reading = 0;
      const fetch = vi.fn(async (ids: string[]) => {
        reading++;
        return Object.fromEntries(ids.map((id) => [id, glance(id, new Date(Date.UTC(2026, 10, 4, 0, 0, 30 * reading)).toISOString(), 3, 4)]));
      });
      const store = new SessionGitStore({ fetch }, () => now);
      // Four chats on screen, each with its chip and its row in the task list.
      const rows = ['a', 'b', 'c', 'd'].flatMap((id) => [vi.fn(), vi.fn()].map((l) => { store.subscribe(id, l); return l; }));
      await vi.advanceTimersByTimeAsync(100);
      expect(fetch).toHaveBeenCalledTimes(1);
      const told = () => rows.reduce((n, l) => n + l.mock.calls.length, 0);
      const before = told();
      expect(before, 'the first reading reaches each of the eight').toBe(8);
      for (let round = 1; round <= 3; round++) {
        now += 30_000;
        await vi.advanceTimersByTimeAsync(30_000);
        expect(fetch, `keepalive ${round} asked`).toHaveBeenCalledTimes(1 + round);
        expect(fetch.mock.calls[round]![0].sort()).toEqual(['a', 'b', 'c', 'd']);
      }
      expect(told() - before, 'rows told over three keepalive rounds whose answers differ only in their time').toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it('a session first shown once the store holds a thousand is kept: its row and its time are told', () => {
    const store = new SessionGitStore({ fetch: vi.fn(async () => ({})) }, () => now);
    // A thousand sessions read and no longer on screen (a long day of rows scrolled past).
    for (let i = 0; i < 1000; i++) store.apply(glance(`gone-${i}`, '2026-11-04T00:00:00Z'));
    const row = vi.fn();
    const when = vi.fn();
    store.subscribe('new', row);
    store.subscribeTime('later', when);
    store.apply(glance('new', '2026-11-04T00:00:05Z', 3));
    store.apply(glance('later', '2026-11-04T00:00:05Z', 3));
    expect(row, 'the row that asked for it is the one the store tells').toHaveBeenCalledTimes(1);
    expect(when).toHaveBeenCalledTimes(1);
    expect(store.get('new')?.repos[0]?.files).toBe(3);
    // The readings no row shows are what goes, the oldest first, down to the five hundred kept.
    expect(store.get('gone-0')).toBeNull();
    expect(store.get('gone-999')).not.toBeNull();
  });
});

