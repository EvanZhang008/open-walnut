/**
 * WALNUT_TASK_BOOT_LOAD_OFF_LOOP=0, the way back without a revert (docs/reference/production-server.md):
 * a server's first full load of the task store reads its rows on the loop thread, as before the
 * boot load moved to a worker (task-manager.ts armTaskStoreBootLoad, task-store-load.ts), the
 * open's row repairs run at the open (task-db.ts openOffLoop), and every title is read by the SQL
 * (listTaskTitles), as before.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.hoisted(() => { process.env.WALNUT_TASK_BOOT_LOAD_OFF_LOOP = '0'; });

import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-test-boot-load-off'));
const workerReads = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/core/task-store-load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/task-store-load.js')>();
  return {
    ...actual,
    readTaskRowsOffThread: async (...args: Parameters<typeof actual.readTaskRowsOffThread>) => {
      workerReads.n += 1;
      return actual.readTaskRowsOffThread(...args);
    },
  };
});

import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';

describe('with the boot load off the loop thread turned off', () => {
  let ids: string[] = [];
  beforeEach(async () => {
    taskDb.closeDb();
    tm._resetForTesting();
    if (ids.length === 0) {
      await tm.addTasksBulk(Array.from({ length: 6 }, (_, i) => ({ title: `off ${i}`, project: 'Off', source: 'local' })) as never);
      ids = (await tm.listTasks()).map((t) => t.id);
      taskDb.closeDb();
      tm._resetForTesting();
    }
    workerReads.n = 0;
  });

  it('a start armed as a server arms it loads in place, with no worker', async () => {
    tm.enterTaskStoreServerMode();

    expect((await tm.listTasks()).map((t) => t.id).sort()).toEqual([...ids].sort());

    expect(workerReads.n).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1, offThreadLoads: 0, inPlaceLoads: 1 });
  });

  it('the open repairs an older build\'s rows itself, as before', async () => {
    const Database = (await import('../../src/lib/sqlite.js')).default;
    const raw = new Database(taskDb.TASK_DB_PATH);
    try { raw.prepare('UPDATE tasks SET created_at = NULL WHERE id = ?').run(ids[0]!); } finally { raw.close(); }
    tm.enterTaskStoreServerMode();

    // The open alone, before any init.
    const created = taskDb.getDb()!.prepare('SELECT created_at FROM tasks WHERE id = ?').get(ids[0]!) as { created_at: string | null };

    expect(created.created_at).toBeTruthy();
  });

  it('every title is read by the SQL, as before, even with the store loaded', async () => {
    await tm.listTasks();
    const { setSqliteCallObserver } = await import('../../src/lib/sqlite.js');
    const sql: string[] = [];
    setSqliteCallObserver({ begin: () => null, end: (source) => { sql.push(String(source)); } });
    let titles: string[];
    try {
      titles = await tm.listTaskTitles();
    } finally {
      setSqliteCallObserver(null);
    }

    expect(titles.sort()).toEqual(Array.from({ length: 6 }, (_, i) => `off ${i}`));
    expect(sql.filter((s) => /^SELECT title FROM tasks\s*$/.test(s))).toHaveLength(1);
  });

  it('prewarm loads in place too, and still returns the count', async () => {
    expect(await tm.prewarmTaskStore()).toBe(6);

    expect(workerReads.n).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 1 });
  });

  it('a follower\'s start before listen (startTaskStoreLoad) loads in place there, as before: no load is left for a request', async () => {
    tm.enterTaskStoreServerMode();
    expect(await tm.startTaskStoreLoad()).toBe(false);

    expect(workerReads.n).toBe(0);
    expect(tm._storeStatsForTesting()).toMatchObject({ offThreadLoads: 0, inPlaceLoads: 1 });
    // The first request reads the loaded store: no load of its own.
    expect((await tm.listTasks()).length).toBe(6);
    expect(tm._storeStatsForTesting()).toMatchObject({ fullScans: 1 });
  });
});
