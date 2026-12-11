/**
 * The exporters' own projection files are written at most once every PROJECTION_FILE_GAP_MS
 * (src/core/projection-cache.ts writeProjectionCache `spaced`).
 *
 * 2026-12-10: the live server wrote its task list (1.2 MB) 15 to 29 times in ten minutes and its
 * session list 18 times, the whole file for each small change, though only this process reads
 * them while it runs. Pinned here: a burst of exports with new rows is one write, a reader in
 * this process gets the newest export all along, the stop's flush leaves the newest on disk, and
 * a frame the companion receives is still written at once.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME } from '../../src/constants.js';
import {
  PROJECTION_FILE_GAP_MS, flushProjectionFiles, projectionCachePath, readProjectionCache, writeProjectionCache, _resetProjectionCacheForTesting,
} from '../../src/core/projection-cache.js';
import { readTaskProjection } from '../../src/core/task-projection.js';
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js';

const tasks = (title: string, n: number) => ({
  version: 2, exportedAt: new Date(Date.parse('2026-12-10T10:00:00.000Z') + n * 3_000).toISOString(),
  tasks: [{ id: 't1', title, status: 'todo', phase: 'TODO', priority: 'none', project: '', created_at: 'x', updated_at: 'x' }],
});
const file = (which: 'tasks' | 'sessions' = 'tasks') => projectionCachePath(which);
const onDisk = () => JSON.parse(fs.readFileSync(file(), 'utf-8')) as { tasks: Array<{ title: string }> };
const titleRead = async () => (await readProjectionCache('tasks') as { tasks: Array<{ title: string }> }).tasks[0].title;
const fileWrites = () => diskWritesSince().reduce((n, r) => n + r.writes, 0);
const spaced = (title: string, n: number) => writeProjectionCache('tasks', tasks(title, n), Date.now(), { spaced: true });

async function wipe(): Promise<void> {
  // No write of the last test lands after the wipe: a file left behind would hold back the next
  // test's first export (its own time counts).
  await flushProjectionFiles();
  _resetProjectionCacheForTesting();
  _resetDiskWritesForTesting();
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true });
}
beforeEach(wipe);
afterEach(wipe);

describe('the exporters\' projection file', () => {
  it('a burst of exports with new rows is one write, and the stop\'s flush leaves the newest on disk', async () => {
    expect(PROJECTION_FILE_GAP_MS).toBeGreaterThanOrEqual(60_000);
    await spaced('change 0', 0);
    // The first export after a quiet stretch goes to the file at once.
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('change 0'));
    for (let n = 1; n <= 30; n++) {
      await spaced(`change ${n}`, n);
      // A reader in this process gets the newest export, not the file.
      expect(await titleRead()).toBe(`change ${n}`);
    }
    expect((await readTaskProjection())?.tasks[0].title).toBe('change 30');
    expect(fileWrites()).toBe(1);
    expect(onDisk().tasks[0].title).toBe('change 0');
    await flushProjectionFiles();
    expect(fileWrites()).toBe(2);
    expect(onDisk().tasks[0].title).toBe('change 30');
    expect(await titleRead()).toBe('change 30');
    // Nothing waits now.
    await flushProjectionFiles();
    expect(fileWrites()).toBe(2);
  });

  it('the two lists wait apart: one kind\'s burst does not hold back the other\'s first write', async () => {
    await spaced('a', 0);
    await vi.waitFor(() => expect(fs.existsSync(file())).toBe(true));
    await spaced('b', 1);
    await writeProjectionCache('sessions', { version: 1, exportedAt: 'x', sessions: [{ id: 's1' }] }, Date.now(), { spaced: true });
    await vi.waitFor(() => expect(fs.existsSync(file('sessions'))).toBe(true));
    expect(onDisk().tasks[0].title).toBe('a');
  });

  it('an export of the rows the file holds, asked while newer rows wait, never puts the older rows in front of a reader', async () => {
    await spaced('old', 0);
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('old'));
    await spaced('new', 1);
    await spaced('newer', 2);
    expect(await titleRead()).toBe('newer');
    await flushProjectionFiles();
    expect(onDisk().tasks[0].title).toBe('newer');
  });

  it('a frame the companion receives (not spaced) is in the file when its write returns, also behind exports that wait', async () => {
    await spaced('exported', 0);
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('exported'));
    await spaced('exported again', 1);
    await writeProjectionCache('tasks', tasks('pushed', 2));
    expect(onDisk().tasks[0].title).toBe('pushed');
    expect(await titleRead()).toBe('pushed');
    // The export that waited is gone with it: nothing older lands later.
    await flushProjectionFiles();
    expect(onDisk().tasks[0].title).toBe('pushed');
  });

  it('a write that fails is not thrown at the exporter, the reader keeps the newest, and the next flush writes it', async () => {
    // A directory where the file belongs: the write's rename is refused.
    await fsp.mkdir(file(), { recursive: true });
    await fsp.writeFile(`${file()}/in-the-way`, 'x');
    await spaced('kept', 0);
    await flushProjectionFiles();
    expect(await titleRead()).toBe('kept');
    await fsp.rm(file(), { recursive: true });
    await spaced('kept', 1);
    await flushProjectionFiles();
    expect(onDisk().tasks[0].title).toBe('kept');
  });
});

/**
 * A restart does not start the gap anew (2026-12-11): each start of the live server wrote the
 * task list and the session list again seconds after the stop's flush. The gap counts from the
 * file's own time, and this process's readers get the new export all along.
 */
describe('a projection file an earlier process wrote', () => {
  /** The restart: what this process held and when it wrote are gone, the file stays. */
  const restart = () => { _resetProjectionCacheForTesting(); _resetDiskWritesForTesting(); };

  it('the first export after a restart waits out the gap of the file the stop wrote', async () => {
    await spaced('before the stop', 0);
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('before the stop'));
    restart();
    await spaced('after the start', 1);
    expect(await titleRead()).toBe('after the start');
    expect((await readTaskProjection())?.tasks[0].title).toBe('after the start');
    expect(fileWrites()).toBe(0);
    expect(onDisk().tasks[0].title).toBe('before the stop');
    // The next stop writes it.
    await flushProjectionFiles();
    expect(onDisk().tasks[0].title).toBe('after the start');
    expect(fileWrites()).toBe(1);
  });

  it('a file older than the gap is written at once, as a first export is', async () => {
    await spaced('before the stop', 0);
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('before the stop'));
    restart();
    const old = new Date(Date.now() - PROJECTION_FILE_GAP_MS - 60_000);
    await fsp.utimes(file(), old, old);
    await spaced('after the start', 1);
    expect(onDisk().tasks[0].title).toBe('after the start');
    expect(fileWrites()).toBe(1);
  });

  it('the stop writes an export whose file\'s time is still being read', async () => {
    await spaced('before the stop', 0);
    await vi.waitFor(() => expect(onDisk().tasks[0].title).toBe('before the stop'));
    restart();
    // The read of the file's time is held until the stop's flush has run.
    let answer: (() => void) | undefined;
    const real = fsp.stat.bind(fsp) as (p: string) => Promise<unknown>;
    const stat = vi.spyOn(fsp, 'stat').mockImplementation((async (p: string) => {
      if (p === file()) await new Promise<void>((resolve) => { answer = resolve; });
      return real(p);
    }) as never);
    try {
      const exported = spaced('after the start', 1);
      await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
      await flushProjectionFiles();
      expect(onDisk().tasks[0].title).toBe('after the start');
      answer?.();
      await exported;
    } finally {
      stat.mockRestore();
    }
    expect(fileWrites()).toBe(1);
  });
});

