/**
 * The production shape of an untrusted shadow: the store cache is on, a helper read its
 * snapshot from the cache, and another connection commits before the helper's write begins.
 * The write must still touch only the rows that changed.
 *
 * Why (2026-12-10): the rows read from the table are the shadow then, and the table's rowid
 * order has to match the snapshot's order for the rows to be skipped. Edited rows used to be
 * REPLACEd, which moved each one to the highest rowid, so after the first edit of a middle row
 * the orders differed and every such write still rewrote all ~8.9k rows. Rows are now written
 * in place; only a reorder rewrites them in order.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';
import Database from '../../src/lib/sqlite.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-untrusted-shadow-race'));

/** A commit by another connection, run once just before the next write transaction begins. */
const race: { sql: string | null } = { sql: null };

vi.mock('../../src/core/task-db.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/task-db.js')>();
  return {
    ...real,
    transaction: <T>(fn: (db: never) => T): T => {
      if (race.sql) {
        const sql = race.sql;
        race.sql = null;
        const foreign = new Database(real.TASK_DB_PATH);
        foreign.pragma('journal_mode = WAL');
        foreign.prepare(sql).run();
        foreign.close();
      }
      return real.transaction(fn as never);
    },
  };
});

import {
  addTask,
  getTask,
  listTasks,
  reorderTasks,
  updateTask,
  _readStoreForTesting,
  _resetForTesting,
  _setSourceForTesting,
  _storeStatsForTesting,
  _writeStoreForTesting,
} from '../../src/core/task-manager.js';
import { TASK_DB_PATH } from '../../src/core/task-db.js';

const stats = () => _storeStatsForTesting();

function tableOrder(project: string): string[] {
  const db = new Database(TASK_DB_PATH);
  try {
    return (db.prepare('SELECT id FROM tasks WHERE project = ? ORDER BY rowid').all(project) as { id: string }[]).map((r) => r.id);
  } finally {
    db.close();
  }
}

/** As a plugin's own index: one outside id, one row. */
function uniqueOutsideId(): void {
  const db = new Database(TASK_DB_PATH);
  db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS test_ext_acme_id ON tasks(json_extract(ext, '$.acme.id')) WHERE source = 'acme'").run();
  db.close();
}

describe('a foreign commit between a cached read and the write', () => {
  beforeAll(() => { _resetForTesting(); });

  it('writes only the changed row, also after middle rows were edited', async () => {
    const proj = 'RaceProj';
    const ids: string[] = [];
    for (let i = 0; i < 40; i++) ids.push((await addTask({ title: `row ${i}`, project: proj, source: 'local' })).task.id);
    // Edits of middle rows on the trusted path: they stay where they are in the table.
    await updateTask(ids[5], { title: 'middle edited' });
    await updateTask(ids[20], { title: 'middle edited too' });
    expect(tableOrder(proj)).toEqual(ids);

    race.sql = "INSERT OR IGNORE INTO task_projects (name, source) VALUES ('RaceForeign', 'local')";
    const before = stats();
    await updateTask(ids[30], { title: 'edited in the race' });
    const after = stats();

    expect(race.sql).toBeNull();
    expect(after.storedShadows - before.storedShadows).toBe(1);
    expect(after.rowsWritten - before.rowsWritten).toBe(1);
    expect((await getTask(ids[30])).title).toBe('edited in the race');
    expect((await getTask(ids[5])).title).toBe('middle edited');
    expect(tableOrder(proj)).toEqual(ids);
  });

  it('a reorder in the race still rewrites the rows in their new order', async () => {
    const proj = 'RaceOrder';
    const a = (await addTask({ title: 'a', project: proj, source: 'local' })).task;
    const b = (await addTask({ title: 'b', project: proj, source: 'local' })).task;
    const c = (await addTask({ title: 'c', project: proj, source: 'local' })).task;
    race.sql = "INSERT OR IGNORE INTO task_projects (name, source) VALUES ('RaceForeign2', 'local')";
    const before = stats();

    await reorderTasks(proj, [c.id, a.id, b.id]);

    expect(stats().storedShadows - before.storedShadows).toBe(1);
    expect((await listTasks()).filter((t) => t.project === proj).map((t) => t.id)).toEqual([c.id, a.id, b.id]);
    expect(tableOrder(proj)).toEqual([c.id, a.id, b.id]);
  });

  it('one write that hands a unique key from a later row to an earlier one keeps both rows', async () => {
    uniqueOutsideId();
    const earlier = (await addTask({ title: 'takes the id', project: 'RaceHandOver', source: 'local' })).task;
    const later = (await addTask({ title: 'gives the id', project: 'RaceHandOver', source: 'local' })).task;
    await _setSourceForTesting(earlier.id, 'acme' as never, { acme: { id: 'H-1' } });
    await _setSourceForTesting(later.id, 'acme' as never, { acme: { id: 'H-2' } });

    const store = await _readStoreForTesting();
    const row = (id: string) => store.tasks.find((t) => t.id === id)!;
    row(earlier.id).ext = { acme: { id: 'H-2' } };
    row(later.id).ext = { acme: { id: 'H-3' } };
    // The rows are read before the write then: the clash takes `later` out of the table after that read.
    race.sql = "INSERT OR IGNORE INTO task_projects (name, source) VALUES ('RaceForeign3', 'local')";
    const before = stats();
    await _writeStoreForTesting(store);
    expect(race.sql).toBeNull();
    // In place: a rewrite of every row in order would put `later` back by itself.
    expect(stats().rowsWritten - before.rowsWritten).toBe(2);

    const db = new Database(TASK_DB_PATH);
    try {
      const outside = (id: string) => (db.prepare("SELECT json_extract(ext, '$.acme.id') x FROM tasks WHERE id = ?").get(id) as { x: string } | undefined)?.x;
      expect([outside(earlier.id), outside(later.id)]).toEqual(['H-2', 'H-3']);
    } finally {
      db.close();
    }
  });

  it('a row written in place that clashes on another unique key is resolved as REPLACE was', async () => {
    uniqueOutsideId();
    const one = (await addTask({ title: 'acme one', project: 'RaceClash', source: 'local' })).task;
    const two = (await addTask({ title: 'acme two', project: 'RaceClash', source: 'local' })).task;
    await _setSourceForTesting(one.id, 'acme' as never, { acme: { id: 'X-1' } });

    // The same outside id on a second row: the write must not throw.
    await _setSourceForTesting(two.id, 'acme' as never, { acme: { id: 'X-1' } });

    const ids = (await listTasks()).map((t) => t.id);
    expect(ids).toContain(two.id);
  });
});
