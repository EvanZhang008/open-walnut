/**
 * WALNUT_STORE_FREEZE=0, the way back without a revert (docs/reference/production-server.md): the
 * cached task rows are not frozen and every whole-store write encodes and compares every task, as
 * before the frozen store (src/core/task-cache-rows.ts).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

vi.hoisted(() => { process.env.WALNUT_STORE_FREEZE = '0'; });

import Database from '../../src/lib/sqlite.js';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-freeze-off'));

import {
  addNote, addTask, appendConversationLog, listTasks, listTasksSlim, taskStoreForReplica, _dropTaskStoreCacheForTesting, _resetForTesting, _storeStatsForTesting,
} from '../../src/core/task-manager.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';

describe('with the frozen task store off', () => {
  const ids: string[] = [];
  beforeAll(async () => {
    _resetForTesting();
    for (let i = 0; i < 12; i++) ids.push((await addTask({ title: `off ${i}`, project: 'Off', source: 'local', tags: ['label:one'] })).task.id);
    _dropTaskStoreCacheForTesting();
    await listTasks({});
  });

  it('every whole-store write encodes every task, and writes only the changed one', async () => {
    const n = (await listTasks({})).length;
    const before = _storeStatsForTesting();
    await appendConversationLog(ids[1], '**User:** hi');
    const after = _storeStatsForTesting();
    expect(after.fingerprintedRows - before.fingerprintedRows).toBe(n);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
  });

  it('the slim list reads the table, as before', async () => {
    await listTasks({});
    const before = _storeStatsForTesting().viewReads;
    expect((await listTasksSlim({ minimal: true })).length).toBeGreaterThanOrEqual(12);
    expect(_storeStatsForTesting().viewReads).toBe(before);
  });

  it('a cached row is not frozen, and a row changed in place under the snapshot is written', async () => {
    await addNote(ids[2], 'seed');
    const cached = (await taskStoreForReplica()).tasks.find((t) => t.id === ids[3])!;
    expect(Object.isFrozen(cached)).toBe(false);
    (cached.tags as string[]).push('label:two');
    const before = _storeStatsForTesting().rowsWritten;
    await addNote(ids[2], 'again');
    expect(_storeStatsForTesting().rowsWritten - before).toBe(2);
    const db = new Database(TASK_DB_PATH, { readonly: true });
    try {
      const stored = db.prepare('SELECT tags FROM tasks WHERE id = ?').get(ids[3]) as { tags: string };
      expect(JSON.parse(stored.tags)).toEqual(['label:one', 'label:two']);
    } finally { db.close(); }
  });
});
