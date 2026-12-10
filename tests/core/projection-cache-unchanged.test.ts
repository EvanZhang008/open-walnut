/**
 * An export whose rows did not move leaves the projection file alone (src/core/projection-cache.ts).
 *
 * 2026-12-09: the live server wrote 89 GiB to disk in a day. cache/projections/tasks.json (1.4 MB)
 * was written 53 times in 10 minutes and sessions.json (0.8 MB) 43 times, most of them the same
 * rows under a fresh `exportedAt`. Pinned here: the same rows write nothing, a reader in this
 * process still gets the newest stamp (the phone's "Synced X ago"), the file is refreshed once it
 * is PROJECTION_FILE_REFRESH_MS old, and the file is compact JSON.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME } from '../../src/constants.js';
import {
  PROJECTION_FILE_REFRESH_MS, projectionCachePath, readProjectionCache, writeProjectionCache, _resetProjectionCacheForTesting,
} from '../../src/core/projection-cache.js';
import { readTaskProjection } from '../../src/core/task-projection.js';
import { _resetDiskWritesForTesting, diskWritesSince } from '../../src/core/observability/disk-writes.js';

const tasks = (title: string, exportedAt: string) => ({
  version: 2, exportedAt,
  tasks: [{ id: 't1', title, status: 'todo', phase: 'TODO', priority: 'none', project: '', created_at: 'x', updated_at: 'x' }],
});
const file = () => projectionCachePath('tasks');
/** A rewrite is a rename: a new inode. */
const inode = () => fs.statSync(file()).ino;
const T0 = Date.parse('2026-12-09T10:00:00.000Z');
const at = (ms: number) => new Date(T0 + ms).toISOString();

async function wipe(): Promise<void> {
  _resetProjectionCacheForTesting();
  await fsp.rm(WALNUT_HOME as string, { recursive: true, force: true });
}
beforeEach(wipe);
afterEach(wipe);

describe('a projection whose rows the file already holds', () => {
  it('is not written again, and a reader in this process still gets the newest exportedAt', async () => {
    await writeProjectionCache('tasks', tasks('T', at(0)), T0);
    const first = inode();
    await writeProjectionCache('tasks', tasks('T', at(3_000)), T0 + 3_000);
    await writeProjectionCache('tasks', tasks('T', at(6_000)), T0 + 6_000);
    expect(inode()).toBe(first);
    // The file keeps its own stamp; the read hands out the newest export's.
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8')).exportedAt).toBe(at(0));
    expect(await readProjectionCache('tasks')).toEqual(tasks('T', at(6_000)));
    // What GET /api/v1/tasks serves as syncedAt comes through this seam.
    expect((await readTaskProjection())?.exportedAt).toBe(at(6_000));
  });

  it('two exports of the same rows at once write the file once, and a reader gets the later stamp', async () => {
    // A route's read beside the debounced export of one change, before either knows the file.
    _resetDiskWritesForTesting();
    await Promise.all([writeProjectionCache('tasks', tasks('Buy milk', at(0)), T0), writeProjectionCache('tasks', tasks('Buy milk', at(50)), T0 + 50)]);
    expect(diskWritesSince().reduce((n, r) => n + r.writes, 0)).toBe(1);
    expect((await readProjectionCache('tasks') as { exportedAt: string }).exportedAt).toBe(at(50));
  });

  it('an export of the same rows asked behind one of newer rows does not put the older rows back', async () => {
    // A (old rows) is being written, B (the same old rows) and C (new rows) are asked in that order.
    const a = writeProjectionCache('tasks', tasks('Buy milk', at(0)), T0);
    const b = writeProjectionCache('tasks', tasks('Buy milk', at(10)), T0 + 10);
    const c = writeProjectionCache('tasks', tasks('Buy oat milk', at(20)), T0 + 20);
    await Promise.all([a, b, c]);
    expect((await readProjectionCache('tasks') as { tasks: Array<{ title: string }> }).tasks[0].title).toBe('Buy oat milk');
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8')).tasks[0].title).toBe('Buy oat milk');
  });

  it('changed rows are written', async () => {
    await writeProjectionCache('tasks', tasks('T', at(0)), T0);
    const first = inode();
    await writeProjectionCache('tasks', tasks('renamed', at(3_000)), T0 + 3_000);
    expect(inode()).not.toBe(first);
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8'))).toEqual(tasks('renamed', at(3_000)));
    // Back to the first rows: another change, written.
    const second = inode();
    await writeProjectionCache('tasks', tasks('T', at(6_000)), T0 + 6_000);
    expect(inode()).not.toBe(second);
  });

  it('the file is refreshed once it is PROJECTION_FILE_REFRESH_MS old', async () => {
    await writeProjectionCache('tasks', tasks('T', at(0)), T0);
    const first = inode();
    await writeProjectionCache('tasks', tasks('T', at(PROJECTION_FILE_REFRESH_MS - 1_000)), T0 + PROJECTION_FILE_REFRESH_MS - 1_000);
    expect(inode()).toBe(first);
    await writeProjectionCache('tasks', tasks('T', at(PROJECTION_FILE_REFRESH_MS)), T0 + PROJECTION_FILE_REFRESH_MS);
    expect(inode()).not.toBe(first);
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8')).exportedAt).toBe(at(PROJECTION_FILE_REFRESH_MS));
    // The window starts again from the refresh.
    const second = inode();
    await writeProjectionCache('tasks', tasks('T', at(PROJECTION_FILE_REFRESH_MS + 5_000)), T0 + PROJECTION_FILE_REFRESH_MS + 5_000);
    expect(inode()).toBe(second);
  });

  it('a file someone else wrote, or removed, is written again', async () => {
    await writeProjectionCache('tasks', tasks('T', at(0)), T0);
    await fsp.writeFile(file(), JSON.stringify(tasks('theirs', at(1_000))));
    // Their stamp is theirs: the read does not put ours on their rows.
    expect(await readProjectionCache('tasks')).toEqual(tasks('theirs', at(1_000)));
    await writeProjectionCache('tasks', tasks('T', at(3_000)), T0 + 3_000);
    expect(await readProjectionCache('tasks')).toEqual(tasks('T', at(3_000)));
    await fsp.rm(file());
    await writeProjectionCache('tasks', tasks('T', at(6_000)), T0 + 6_000);
    expect(JSON.parse(fs.readFileSync(file(), 'utf-8'))).toEqual(tasks('T', at(6_000)));
  });

  it('each kind is compared on its own', async () => {
    const sessions = (exportedAt: string) => ({ version: 1, exportedAt, sessions: [{ id: 's1' }] });
    await writeProjectionCache('tasks', tasks('T', at(0)), T0);
    await writeProjectionCache('sessions', sessions(at(0)), T0);
    const first = fs.statSync(projectionCachePath('sessions')).ino;
    await writeProjectionCache('tasks', tasks('other', at(3_000)), T0 + 3_000);
    await writeProjectionCache('sessions', sessions(at(3_000)), T0 + 3_000);
    expect(fs.statSync(projectionCachePath('sessions')).ino).toBe(first);
    expect(await readProjectionCache('sessions')).toEqual(sessions(at(3_000)));
  });

  it('the file is compact JSON that parses back to the envelope', async () => {
    const envelope = tasks('T "quoted" 中文', at(0));
    await writeProjectionCache('tasks', envelope, T0);
    const text = fs.readFileSync(file(), 'utf-8');
    expect(JSON.parse(text)).toEqual(envelope);
    expect(text.trimEnd()).toBe(JSON.stringify(JSON.parse(text)));
    expect(text).not.toMatch(/\n {2}"/);
  });

  it('an envelope with no exportedAt still round-trips, and a removed file is made again', async () => {
    await writeProjectionCache('tasks', { version: 2, tasks: [] }, T0);
    expect(await readProjectionCache('tasks')).toEqual({ version: 2, tasks: [] });
    await fsp.rm(file());
    await writeProjectionCache('tasks', { version: 2, tasks: [] }, T0 + 1_000);
    expect(await readProjectionCache('tasks')).toEqual({ version: 2, tasks: [] });
  });
});
