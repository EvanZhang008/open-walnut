/**
 * listTaskTitles (task-manager.ts), every title: the speech vocabulary's read (stt/user-terms.ts).
 * With the store loaded and current it answers from the store, never a scan of every row on the
 * loop thread (4 MB read at a leader's start, 8,853 rows, 2026-12-13), and it answers what the SQL
 * would: the same titles in the same order, after this process's own writes too. After another
 * process's commit the store is not current, and it reads the table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-titles'));

import Database, { setSqliteCallObserver } from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';

/** The titles as the SQL path reads them, on a connection of its own. */
function sqlTitles(): string[] {
  const raw = new Database(taskDb.TASK_DB_PATH, { readonly: true });
  try { return (raw.prepare('SELECT title FROM tasks').all() as { title: string | null }[]).map((r) => r.title ?? ''); } finally { raw.close(); }
}

/** listTaskTitles() and the statements this thread ran in it. */
async function titlesWithStatements(): Promise<{ titles: string[]; sql: string[] }> {
  const sql: string[] = [];
  setSqliteCallObserver({ begin: () => null, end: (source) => { sql.push(String(source)); } });
  try {
    return { titles: await tm.listTaskTitles(), sql };
  } finally {
    setSqliteCallObserver(null);
  }
}
const titleScans = (sql: string[]) => sql.filter((s) => /^SELECT title FROM tasks\s*$/.test(s));

beforeEach(async () => {
  taskDb.closeDb();
  tm._resetForTesting();
  const fs = await import('node:fs');
  for (const f of [taskDb.TASK_DB_PATH, `${taskDb.TASK_DB_PATH}-wal`, `${taskDb.TASK_DB_PATH}-shm`]) fs.rmSync(f, { force: true });
  await tm.addTasksBulk(Array.from({ length: 8 }, (_, i) => ({ title: `Title ${i}`, project: 'Words', source: 'local' })) as never);
});

afterEach(() => setSqliteCallObserver(null));

describe('listTaskTitles, every title', () => {
  it('answers from the loaded store, with no scan of the table on the loop', async () => {
    await tm.listTasks();
    const { titles, sql } = await titlesWithStatements();

    expect(titles).toEqual(sqlTitles());
    expect(titleScans(sql)).toEqual([]);
  });

  it('answers the same titles in the same order as the SQL, after this process\'s own writes', async () => {
    const tasks = await tm.listTasks();
    await tm.addTask({ title: 'Added after the load', project: 'Words' });
    await tm.updateTask(tasks[2]!.id, { title: 'Renamed after the load' });
    await tm.deleteTask(tasks[5]!.id);
    const { titles, sql } = await titlesWithStatements();

    expect(titles).toEqual(sqlTitles());
    expect(titles).toContain('Renamed after the load');
    expect(titles.at(-1)).toBe('Added after the load');
    expect(titleScans(sql)).toEqual([]);
  });

  it('after another process\'s commit it reads the table, and has that commit\'s title', async () => {
    await tm.listTasks();
    const raw = new Database(taskDb.TASK_DB_PATH);
    try {
      raw.prepare(`INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at)
        VALUES ('mntq37r9-dddd', 'From a hook', 'todo', 'TODO', 'none', 'Words', 'local', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`).run();
    } finally {
      raw.close();
    }
    const { titles, sql } = await titlesWithStatements();

    expect(titles).toEqual(sqlTitles());
    expect(titles).toContain('From a hook');
    expect(titleScans(sql)).toHaveLength(1);
  });
});
