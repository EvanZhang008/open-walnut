/**
 * A session's view file is written at most once every VIEW_WRITE_GAP_MS (src/core/history-view-snapshot.ts).
 *
 * 2026-12-10: a session at work got its whole view (about 1 MB) written again for each of its
 * turns: 28 to 71 writes and 33 to 71 MB in ten minutes on the live server, for about ten sessions.
 * Pinned here: the saves of a gap are one write, an open in this process reads the newest all
 * along, the newest reaches the file when the gap is up, when memory lets the view go and when
 * the server stops, and a rewind's delete is not undone by a write that waited.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME, HISTORY_CACHE_DIR } from '../../src/constants.js';
import {
  VIEW_WRITE_GAP_MS, _resetHistoryViewsForTesting, deleteHistoryView, flushHistoryViews, readHistoryView, readHistoryViewMeta, saveHistoryView,
} from '../../src/core/history-view-snapshot.js';
import type { SessionHistoryMessage } from '../../src/core/session-history.js';
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js';

const viewsDir = path.join(HISTORY_CACHE_DIR as string, 'views');
const row = (text: string): SessionHistoryMessage => ({ role: 'assistant', text, timestamp: '', msgId: text }) as SessionHistoryMessage;
const file = (sid: string) => path.join(viewsDir, `${sid}.json`);
const lastOnDisk = (sid: string): string | undefined => {
  try { return (JSON.parse(fs.readFileSync(file(sid), 'utf-8')) as { messages: Array<{ text: string }> }).messages.at(-1)?.text; } catch { return undefined; }
};
const lastRead = async (sid: string) => (await readHistoryView(sid))?.messages.at(-1)?.text;
const viewWrites = () => diskWritesSince().filter((r) => /^views\/.*\.json$/.test(r.kind)).reduce((n, r) => n + r.writes, 0);
/** How long a first save waits before its write (WRITE_COALESCE_MS). */
const SETTLE_MS = 2_000;

let turn = 0;
const save = (sid: string, texts: string[]) => saveHistoryView(sid, { messages: texts.map(row), total: texts.length }, { generation: 0, at: ++turn });

beforeEach(async () => {
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true });
  _resetHistoryViewsForTesting();
  _resetDiskWritesForTesting();
  turn = 0;
  // Only the timers: the file writes are real.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(async () => {
  vi.useRealTimers();
  // No write of this test lands after the wipe: a file left behind would hold back the next
  // test's first write (its own time counts).
  await flushHistoryViews();
  _resetHistoryViewsForTesting();
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true });
});

/** The session's first save, written after its settle time. */
async function firstWrite(sid: string, text: string): Promise<void> {
  save(sid, [text]);
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  await vi.waitFor(() => expect(lastOnDisk(sid)).toBe(text));
}

describe('a session\'s view file between its writes', () => {
  it('the saves of one gap are one write: the newest is read at once and written when the gap is up', async () => {
    expect(VIEW_WRITE_GAP_MS).toBeGreaterThanOrEqual(5 * 60_000);
    await firstWrite('s1', 'turn 0');
    expect(viewWrites()).toBe(1);
    for (let n = 1; n <= 20; n++) {
      save('s1', ['turn 0', `turn ${n}`]);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(await lastRead('s1')).toBe(`turn ${n}`);
    }
    // 40 s of turns: the file is still the first write's.
    expect(viewWrites()).toBe(1);
    expect(lastOnDisk('s1')).toBe('turn 0');
    await vi.advanceTimersByTimeAsync(VIEW_WRITE_GAP_MS);
    await vi.waitFor(() => expect(lastOnDisk('s1')).toBe('turn 20'));
    expect(viewWrites()).toBe(2);
    // The meta beside it is the newest save's.
    expect((await readHistoryViewMeta('s1'))?.contentAt).toBe(turn);
  });

  it('the stop\'s flush leaves the newest view on disk, where the next start reads it', async () => {
    await firstWrite('s1', 'turn 0');
    for (let n = 1; n <= 5; n++) save('s1', ['turn 0', `turn ${n}`]);
    await flushHistoryViews();
    expect(lastOnDisk('s1')).toBe('turn 5');
    expect(viewWrites()).toBe(2);
    // A restart: memory is empty, the file answers.
    _resetHistoryViewsForTesting();
    expect(await lastRead('s1')).toBe('turn 5');
    // Nothing waits now.
    await flushHistoryViews();
    expect(viewWrites()).toBe(2);
  });

  it('a view memory lets go while its write waits is written then, and an open meanwhile still reads it', async () => {
    await firstWrite('s0', 'turn 0');
    save('s0', ['turn 0', 'turn 1']);
    // More sessions than memory keeps: s0 is the oldest and goes first.
    for (let n = 1; n <= 45; n++) save(`other-${n}`, ['x']);
    expect(await lastRead('s0')).toBe('turn 1');
    await vi.waitFor(() => expect(lastOnDisk('s0')).toBe('turn 1'));
    // Every other session's first save is on disk too once its turn came, let go by memory or not.
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    await vi.waitFor(() => { for (let n = 1; n <= 45; n++) expect(lastOnDisk(`other-${n}`)).toBe('x'); });
  });

  it('a view on its way out of memory still is the kept one: an older read does not replace it', async () => {
    await firstWrite('s0', 'turn 0');
    const older = { generation: 0, at: ++turn };
    save('s0', ['turn 0', 'turn 1']);
    for (let n = 1; n <= 45; n++) save(`other-${n}`, ['x']);
    // The read that began before 'turn 1' was saved comes back now, while s0 is out of memory.
    expect(saveHistoryView('s0', { messages: [row('turn 0')], total: 1 }, older)).toBe(false);
    expect(await lastRead('s0')).toBe('turn 1');
    await vi.waitFor(() => expect(lastOnDisk('s0')).toBe('turn 1'));
  });

  it('a rewind\'s delete drops the write that waited: no view comes back when the gap is up', async () => {
    await firstWrite('s1', 'turn 0');
    save('s1', ['turn 0', 'turn 1']);
    await deleteHistoryView('s1');
    await vi.advanceTimersByTimeAsync(VIEW_WRITE_GAP_MS + SETTLE_MS);
    await flushHistoryViews();
    expect(fs.existsSync(file('s1'))).toBe(false);
    expect(await readHistoryView('s1')).toBeNull();
  });

  it('sessions do not hold each other back: each one\'s first save is written after its settle time', async () => {
    await firstWrite('s1', 'a');
    save('s1', ['a', 'b']);
    await firstWrite('s2', 'c');
    expect(lastOnDisk('s1')).toBe('a');
  });
});

/**
 * A restart does not start a view's gap anew (2026-12-11): the live server restarts dozens of
 * times a day, and each start wrote every working session's view again seconds after the stop's
 * flush had written it (21 MB a start). The gap counts from the file's own time.
 */
describe('a view file an earlier process wrote', () => {
  /** The restart: this process's memory and write times are gone, the files stay. */
  const restart = () => { _resetHistoryViewsForTesting(); _resetDiskWritesForTesting(); };
  /** The save's settle time is up and the file's own time was read: its write is armed again, or done. */
  const settled = async (sid = 's1') => {
    const stat = vi.spyOn(fsp, 'stat');
    try {
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const read = () => stat.mock.calls.findIndex((call) => call[0] === file(sid));
      await vi.waitFor(() => expect(read()).toBeGreaterThanOrEqual(0));
      await (stat.mock.results[read()].value as Promise<unknown>).catch(() => undefined);
      // The read's answer arms the wait again (held back) or begins the write.
      await vi.advanceTimersByTimeAsync(0);
    } finally {
      stat.mockRestore();
    }
  };

  it('a save right after a restart waits out the gap of the file the stop wrote', async () => {
    await firstWrite('s1', 'turn 0');
    restart();
    save('s1', ['turn 0', 'turn 1']);
    await settled();
    // An open in this process reads the newest; the file is the earlier process's until the gap is up.
    expect(await lastRead('s1')).toBe('turn 1');
    expect(viewWrites()).toBe(0);
    expect(lastOnDisk('s1')).toBe('turn 0');
    await vi.advanceTimersByTimeAsync(VIEW_WRITE_GAP_MS);
    await vi.waitFor(() => expect(lastOnDisk('s1')).toBe('turn 1'));
    expect(viewWrites()).toBe(1);
  });

  it('a file older than the gap is written after the settle time, as a first save is', async () => {
    await firstWrite('s1', 'turn 0');
    restart();
    const old = new Date(Date.now() - VIEW_WRITE_GAP_MS - 60_000);
    await fsp.utimes(file('s1'), old, old);
    save('s1', ['turn 0', 'turn 1']);
    await settled();
    await vi.waitFor(() => expect(lastOnDisk('s1')).toBe('turn 1'));
    expect(viewWrites()).toBe(1);
  });

  it('the stop writes a view the file\'s time held back', async () => {
    await firstWrite('s1', 'turn 0');
    restart();
    save('s1', ['turn 0', 'turn 1']);
    await settled();
    expect(lastOnDisk('s1')).toBe('turn 0');
    await flushHistoryViews();
    expect(lastOnDisk('s1')).toBe('turn 1');
    expect(viewWrites()).toBe(1);
  });
});

