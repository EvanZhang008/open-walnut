/**
 * The frozen task store's write path (src/core/task-row-shadow.ts, task-cache-rows.ts) beyond its
 * judgement, on a small store, by the work it does (rows sampled, visited, encoded, written), never
 * by time:
 *  - each write re-encodes a few of the rows it judged unchanged, walking through the store; one
 *    that differs is logged by id, counted and rewritten in the same write;
 *  - a write that adds or deletes a task stays in place: it visits the new row only;
 *  - a write the freeze refused inside the write lock is named once and drops the cache like any
 *    other error (the cache holds parts that are not frozen).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Database from '../../src/lib/sqlite.js';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-write-sample'));

import { log } from '../../src/logging/index.js';
import {
  addTask, getTask, listTasks,
  _dropTaskStoreCacheForTesting, _plantShadowMismatchForTesting, _readStoreForTesting, _resetForTesting, _storeStatsForTesting, _writeStoreForTesting,
} from '../../src/core/task-manager.js';
import { SAMPLED_ROWS_PER_WRITE } from '../../src/core/task-row-shadow.js';
import { takeRowsJudgedUnchangedDiffered } from '../../src/core/blocking-calls.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';
import type { Task } from '../../src/core/types.js';

const stats = () => _storeStatsForTesting();
function storedTitle(id: string): string | undefined {
  const db = new Database(TASK_DB_PATH, { readonly: true });
  try { return (db.prepare('SELECT title FROM tasks WHERE id = ?').get(id) as { title: string } | undefined)?.title; } finally { db.close(); }
}

let ids: string[] = [];
beforeEach(async () => {
  _resetForTesting();
  ids = [];
  const have = await _readStoreForTesting();
  // Each test starts from these rows only (earlier tests' rows are dropped).
  if (have.tasks.length) await _writeStoreForTesting({ ...have, tasks: [] });
  for (let i = 0; i < 5; i++) ids.push((await addTask({ title: `row ${i}`, project: 'Sample', source: 'local', tags: ['label:one'] })).task.id);
  _dropTaskStoreCacheForTesting();
  await listTasks({});
});

describe('the sample a write takes of the rows it judged unchanged', () => {
  it('stays within its few rows a write', async () => {
    const before = stats();
    await _writeStoreForTesting(await _readStoreForTesting());
    const sampled = stats().sampledRows - before.sampledRows;
    expect(sampled).toBeGreaterThan(0);
    expect(sampled).toBeLessThanOrEqual(SAMPLED_ROWS_PER_WRITE);
  });

  it('finds a row that differs, logs it by id alone, counts it and rewrites it in the same write', async () => {
    const warn = vi.spyOn(log.task, 'warn');
    expect(_plantShadowMismatchForTesting(ids[2], 'title', 'what the shadow wrongly holds')).toBe(true);
    const before = stats();
    // A write that changes nothing: every row is judged unchanged, the planted one too.
    await _writeStoreForTesting(await _readStoreForTesting());
    const after = stats();
    expect(after.sampleDiffered - before.sampleDiffered).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    const line = warn.mock.calls.find((c) => c[0] === 'task store: a row judged unchanged differs');
    // The id and the columns that differ, never their values.
    expect(line?.[1]).toEqual({ taskId: ids[2], columns: ['title'] });
    expect(takeRowsJudgedUnchangedDiffered()).toBe(1);
    expect(storedTitle(ids[2])).toBe('row 2');
    // The shadow holds the row as written again: the next write finds nothing.
    await _writeStoreForTesting(await _readStoreForTesting());
    expect(stats().sampleDiffered - after.sampleDiffered).toBe(0);
    expect(stats().rowsWritten - after.rowsWritten).toBe(0);
    warn.mockRestore();
  });
});

describe('a write that adds or deletes a task', () => {
  it('adding one visits and writes only the new row', async () => {
    const store = await _readStoreForTesting();
    const added = { ...store.tasks[0], id: 'added-row', title: 'added', created_at: new Date().toISOString() } as Task;
    const before = stats();
    await _writeStoreForTesting({ ...store, tasks: [...store.tasks, added] });
    const after = stats();
    expect(after.visitedRows - before.visitedRows).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    expect(after.storedShadows - before.storedShadows).toBe(0);
    expect(storedTitle('added-row')).toBe('added');
    expect((await getTask('added-row')).title).toBe('added');
    // The shadow knows it: the next write visits nothing.
    await _writeStoreForTesting(await _readStoreForTesting());
    expect(stats().visitedRows - after.visitedRows).toBe(0);
  });

  it('deleting one visits no row and deletes it', async () => {
    const store = await _readStoreForTesting();
    const before = stats();
    await _writeStoreForTesting({ ...store, tasks: store.tasks.filter((t) => t.id !== ids[1]) });
    const after = stats();
    expect(after.visitedRows - before.visitedRows).toBe(0);
    expect(after.rowsWritten - before.rowsWritten).toBe(0);
    expect(storedTitle(ids[1])).toBeUndefined();
    expect((await listTasks({})).map((t) => t.id)).toEqual(ids.filter((id) => id !== ids[1]));
    // Deleted and added in one write, the rest in order: still in place.
    const next = await _readStoreForTesting();
    const added = { ...next.tasks[0], id: 'added-after-delete', title: 'added' } as Task;
    await _writeStoreForTesting({ ...next, tasks: [...next.tasks.filter((t) => t.id !== ids[3]), added] });
    expect(stats().visitedRows - after.visitedRows).toBe(1);
    expect((await listTasks({})).map((t) => t.id)).toEqual([ids[0], ids[2], ids[4], 'added-after-delete']);
  });

  it('a reorder still rewrites every row in its new order', async () => {
    const store = await _readStoreForTesting();
    const before = stats();
    await _writeStoreForTesting({ ...store, tasks: [...store.tasks].reverse() });
    expect(stats().rowsWritten - before.rowsWritten).toBe(5);
    _dropTaskStoreCacheForTesting();
    expect((await listTasks({})).map((t) => t.id)).toEqual([...ids].reverse());
  });
});

describe('a write the freeze refused inside the write lock', () => {
  it('is logged once as the named line, and drops the cache as any other error does', async () => {
    const named = vi.spyOn(log.task, 'error').mockImplementation(() => {});
    const store = await _readStoreForTesting();
    const before = stats();
    // A nested value of a clone is the cache's, frozen: the push throws inside the lock.
    await expect(_writeStoreForTesting(store, () => { (store.tasks[0].tags as string[]).push('label:two'); })).rejects.toThrow(TypeError);
    expect(named.mock.calls.filter((c) => String(c[0]).startsWith('frozen task store:'))).toHaveLength(1);
    await listTasks({});
    expect(stats().fullScans - before.fullScans).toBe(1);
    await expect(_writeStoreForTesting(await _readStoreForTesting(), () => { throw new Error('something else'); })).rejects.toThrow('something else');
    await listTasks({});
    expect(stats().fullScans - before.fullScans).toBe(2);
    named.mockRestore();
  });
});
