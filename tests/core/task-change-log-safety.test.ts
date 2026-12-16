/**
 * The task rows' change log (task-db.ts taskChangeLogStatements) is in the user's own task file, so
 * it must never cost a task write or a row, whoever writes the file and whatever happened to the log:
 *  - an older build (no code for the log) and a CLI process write the file while a server runs;
 *  - a rollback to an older build: the file opens and writes as before, and the log stays bounded;
 *  - the triggers or the table dropped, changed or failing: every task write still lands, no row is
 *    lost, the server reads every write, and the next open mends the log;
 *  - a backup copy (db.backup: VACUUM INTO) opens with its triggers and goes on logging;
 *  - a host replica's open makes nothing.
 * An older build is a raw bun:sqlite connection: it runs plain SQL with none of sqlite.ts's fallback
 * (an older build's own sqlite.ts has none either). The CLI is a child process running this tree.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database as RawDatabase } from 'bun:sqlite';
import { createMockConstants } from '../helpers/mock-constants.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-change-log-safety'));

import Database from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';
import { _resetServerRoleForTesting } from '../../src/core/server-role.js';
import { log } from '../../src/logging/index.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** An older build's connection: plain bun:sqlite, no fallback, `fn` on it, then closed. */
function olderBuild<T>(fn: (db: RawDatabase) => T): T {
  const db = new RawDatabase(taskDb.TASK_DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000');
  try { return fn(db); } finally { db.close(); }
}
/** A hook's own connection through sqlite.ts (hooks/shared.ts opens one so). */
function hookConnection<T>(fn: (db: InstanceType<typeof Database>) => T): T {
  const db = new Database(taskDb.TASK_DB_PATH);
  try { return fn(db); } finally { db.close(); }
}
const schemaNames = (): string[] => olderBuild((db) => (db.query("SELECT type || ':' || name AS n FROM sqlite_master WHERE name LIKE 'task_row_changes%' ORDER BY n").all() as { n: string }[]).map((r) => r.n));
const HEALTHY = ['table:task_row_changes', 'trigger:task_row_changes_delete', 'trigger:task_row_changes_insert', 'trigger:task_row_changes_keep_newest', 'trigger:task_row_changes_update'];
const integrity = (): string => olderBuild((db) => (db.query('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check);
const rowCount = (): number => olderBuild((db) => (db.query('SELECT COUNT(*) AS n FROM tasks').get() as { n: number }).n);

async function seed(n: number): Promise<string[]> {
  const tasks = Array.from({ length: n }, (_, i) => ({
    title: `Task ${i}`, project: 'Acme', status: 'todo', phase: 'TODO', priority: 'none', source: 'local', category: '',
    note: '', description: '', summary: '', session_ids: [], tags: [],
  }));
  await tm.addTasksBulk(tasks as never);
  return (await tm.listTasks()).map((t) => t.id);
}

/** A server's start: a new connection and an empty cache, server mode, its boot load. */
async function serverStart(): Promise<void> {
  taskDb.closeDb();
  tm._resetForTesting();
  tm.enterTaskStoreServerMode();
  await tm.listTasks();
}

beforeEach(() => {
  taskDb.closeDb();
  tm._resetForTesting();
  taskDb.getDb()!.prepare('DELETE FROM tasks').run();
  taskDb.closeDb();
  tm._resetForTesting();
});

afterEach(() => {
  delete process.env.WALNUT_HOST_SERVER;
  _resetServerRoleForTesting();
  vi.restoreAllMocks();
});

describe('other writers of the file', () => {
  it('an older build and a CLI process write while the server runs: every write lands, the server reads each from the log, and a whole-store write keeps them', async () => {
    const ids = await seed(12);
    await serverStart();
    const before = tm._storeStatsForTesting();

    // The older build: an UPDATE, an INSERT, an INSERT OR REPLACE of an existing row, a DELETE.
    olderBuild((db) => {
      db.query('UPDATE tasks SET title = ? WHERE id = ?').run('older build', ids[1]!);
      db.query("INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) VALUES ('older-new', 'added by an older build', 'todo', 'TODO', 'none', 'Acme', 'local', '2026-12-15T00:00:00.000Z', '2026-12-15T00:00:00.000Z')").run();
      db.query('INSERT OR REPLACE INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) SELECT id, ?, status, phase, priority, project, source, created_at, updated_at FROM tasks WHERE id = ?').run('replaced by an older build', ids[2]!);
      db.query('DELETE FROM tasks WHERE id = ?').run(ids[3]!);
    });
    // The CLI: this tree's task manager in its own process, on the same home.
    const script = path.join(os.tmpdir(), `walnut-cli-write-${process.pid}.mjs`);
    fs.writeFileSync(script, `
      const tm = await import(process.argv[2]);
      await tm.updateTask(process.argv[3], { title: 'from the CLI' });
      const { task } = await tm.addTask({ title: 'made by the CLI', project: 'Acme' });
      console.log(JSON.stringify({ id: task.id }));
      process.exit(0);
    `);
    const home = path.dirname(path.dirname(taskDb.TASK_DB_PATH));
    const cli = spawnSync(process.execPath, [script, path.join(ROOT, 'src/core/task-manager.ts'), ids[4]!], {
      env: { ...process.env, OPEN_WALNUT_HOME: home, NODE_ENV: 'test' }, encoding: 'utf8', timeout: 60_000,
    });
    fs.rmSync(script, { force: true });
    expect(cli.status, cli.stderr).toBe(0);
    const cliTask = JSON.parse(cli.stdout.trim().split('\n').at(-1)!) as { id: string };

    const tasks = await tm.listTasks();
    const title = (id: string) => tasks.find((t) => t.id === id)?.title;
    expect(title(ids[1]!)).toBe('older build');
    expect(title('older-new')).toBe('added by an older build');
    expect(title(ids[2]!)).toBe('replaced by an older build');
    expect(tasks.some((t) => t.id === ids[3])).toBe(false);
    expect(title(ids[4]!)).toBe('from the CLI');
    expect(title(cliTask.id)).toBe('made by the CLI');
    expect(tasks).toHaveLength(13);
    // Read from the log: no read of every row.
    const now = tm._storeStatsForTesting();
    expect({ caughtUp: now.catchUps - before.catchUps, offThread: now.offThreadLoads - before.offThreadLoads, inPlace: now.inPlaceLoads - before.inPlaceLoads })
      .toEqual({ caughtUp: 1, offThread: 0, inPlace: 0 });

    // A whole-store write after them deletes none of their rows.
    await tm.togglePin(ids[5]!);
    expect(rowCount()).toBe(13);
    expect(integrity()).toBe('ok');
  });
});

describe('a rollback to an older build', () => {
  it('the file opens and writes as before, its integrity holds, and the log keeps at most TASK_CHANGE_LOG_CAP entries with no server pruning it', async () => {
    const ids = await seed(3);
    taskDb.closeDb();
    const writes = taskDb.TASK_CHANGE_LOG_CAP + 50;
    olderBuild((db) => {
      expect((db.query('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok');
      const update = db.query('UPDATE tasks SET title = ? WHERE id = ?');
      db.transaction(() => { for (let i = 0; i < writes; i++) update.run(`older ${i}`, ids[i % 3]!); })();
      const { n, low, high } = db.query('SELECT COUNT(*) AS n, MIN(seq) AS low, MAX(seq) AS high FROM task_row_changes').get() as { n: number; low: number; high: number };
      expect(n).toBe(taskDb.TASK_CHANGE_LOG_CAP);
      expect(high - low + 1).toBe(taskDb.TASK_CHANGE_LOG_CAP);
      expect((db.query('SELECT title FROM tasks WHERE id = ?').get(ids[(writes - 1) % 3]!) as { title: string }).title).toBe(`older ${writes - 1}`);
    });
    expect(integrity()).toBe('ok');
    // And back on this build: it opens, reads every task, writes.
    tm._resetForTesting();
    expect(await tm.listTasks()).toHaveLength(3);
    await tm.updateTask(ids[0]!, { title: 'this build again' });
    expect((await tm.getTask(ids[0]!)).title).toBe('this build again');
  }, 120_000);
});

describe('the log\'s numbers', () => {
  it('a DELETE of every entry (by hand, or another reader\'s prune) keeps the newest, so no number is ever given twice, and a server behind it reads every row', async () => {
    const ids = await seed(4);
    await serverStart();
    const high = olderBuild((db) => {
      db.query('UPDATE tasks SET title = ? WHERE id = ?').run('one', ids[0]!);
      db.query('UPDATE tasks SET title = ? WHERE id = ?').run('the newest', ids[2]!);
      const top = (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number }).seq;
      db.exec('DELETE FROM task_row_changes');
      expect(db.query('SELECT seq FROM task_row_changes').all()).toEqual([{ seq: top }]);
      db.query('UPDATE tasks SET title = ? WHERE id = ?').run('two', ids[1]!);
      return top;
    });
    expect(olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number }).seq)).toBe(high + 1);
    const before = tm._storeStatsForTesting();
    const tasks = await tm.listTasks();
    expect(tasks.find((t) => t.id === ids[0])?.title).toBe('one');
    expect(tasks.find((t) => t.id === ids[1])?.title).toBe('two');
    expect(tasks.find((t) => t.id === ids[2])?.title).toBe('the newest');
    // An entry it had not read is gone ('one'): every row, in place as before the log.
    expect(tm._storeStatsForTesting().inPlaceLoads - before.inPlaceLoads).toBe(1);
  });
});

/** The log broken in each way a hand, a tool or an older build could leave it. */
const BREAKS: [string, (db: RawDatabase) => void][] = [
  ['its triggers dropped', (db) => { for (const t of taskDb.TASK_CHANGE_LOG_TRIGGERS) db.exec(`DROP TRIGGER ${t}`); }],
  ['its table dropped, the triggers left', (db) => { db.exec('DROP TABLE task_row_changes'); }],
  ['its table made again with other columns', (db) => { db.exec('DROP TABLE task_row_changes; CREATE TABLE task_row_changes (seq INTEGER PRIMARY KEY, other TEXT NOT NULL)'); }],
  ['a view in its table\'s place', (db) => { db.exec('DROP TABLE task_row_changes; CREATE VIEW task_row_changes AS SELECT 1 AS seq, 2 AS id'); }],
  ['a trigger rewritten to name a column that is not there', (db) => {
    db.exec('DROP TRIGGER task_row_changes_update; CREATE TRIGGER task_row_changes_update AFTER UPDATE ON tasks BEGIN INSERT INTO task_row_changes (id, missing) VALUES (NEW.id, 1); END');
  }],
  ['its writes failing', (db) => { db.exec("CREATE TRIGGER task_row_changes_refuse BEFORE INSERT ON task_row_changes BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END"); }],
];

describe.each(BREAKS)('the change log with %s', (_name, breakIt) => {
  it('every task write lands (one row, a bulk add in a transaction, a delete, a whole-store write, a hook\'s raw UPDATE), no row is lost, the server reads each, and the next open mends the log', async () => {
    const ids = await seed(6);
    await serverStart();
    olderBuild(breakIt);
    const warn = vi.spyOn(log.task, 'warn');

    await tm.updateTask(ids[0]!, { title: 'one row' });
    await tm.addTasksBulk([
      { title: 'bulk a', project: 'Acme' }, { title: 'bulk b', project: 'Acme' },
    ] as never);
    await tm.deleteTask(ids[1]!);
    await tm.togglePin(ids[2]!);
    hookConnection((db) => { db.prepare('UPDATE tasks SET summary = ? WHERE id = ?').run('from a hook', ids[3]!); });
    // Another process's write too (the server reads it).
    olderBuild((db) => {
      // An older build has no fallback: with the log broken its write may fail; the file stays sound either way.
      try { db.query('UPDATE tasks SET description = ? WHERE id = ?').run('older build', ids[4]!); } catch { /* its own failure, never this build's */ }
    });

    const tasks = await tm.listTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(byId.get(ids[0]!)?.title).toBe('one row');
    expect(tasks.filter((t) => t.title.startsWith('bulk ')).map((t) => t.title).sort()).toEqual(['bulk a', 'bulk b']);
    expect(byId.has(ids[1]!)).toBe(false);
    expect(byId.get(ids[3]!)?.summary).toBe('from a hook');
    expect(tasks).toHaveLength(7);
    expect(rowCount()).toBe(7);
    expect(integrity()).toBe('ok');

    // The next open makes the log whole again, and it logs.
    taskDb.closeDb();
    tm._resetForTesting();
    taskDb.getDb();
    olderBuild((db) => { db.exec('DROP TRIGGER IF EXISTS task_row_changes_refuse'); });
    expect(schemaNames()).toEqual(HEALTHY);
    const seqBefore = olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number | null }).seq ?? 0);
    await tm.updateTask(ids[5]!, { title: 'logged again' });
    const seqAfter = olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number }).seq);
    expect(seqAfter).toBeGreaterThan(seqBefore);
    expect(warn.mock.calls.map((c) => c[0]).filter((m) => /task change log/.test(String(m))).length).toBeGreaterThan(0);
  });
});

describe('copies of the file', () => {
  it('a backup (db.backup, VACUUM INTO) keeps the triggers; opened as the store it reads every task and logs its writes', async () => {
    const ids = await seed(5);
    const copy = path.join(path.dirname(taskDb.TASK_DB_PATH), 'backup-copy.sqlite');
    await taskDb.getDb()!.backup(copy);
    taskDb.closeDb();
    tm._resetForTesting();
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(taskDb.TASK_DB_PATH + ext, { force: true });
    fs.renameSync(copy, taskDb.TASK_DB_PATH);

    expect(schemaNames()).toEqual(HEALTHY);
    expect(integrity()).toBe('ok');
    await serverStart();
    expect(await tm.listTasks()).toHaveLength(5);
    olderBuild((db) => { db.query('UPDATE tasks SET title = ? WHERE id = ?').run('after the restore', ids[2]!); });
    const before = tm._storeStatsForTesting();
    expect((await tm.getTask(ids[2]!)).title).toBe('after the restore');
    expect(tm._storeStatsForTesting().catchUps - before.catchUps).toBe(1);
  });

  it('a host replica\'s open makes nothing: no table, no trigger, the schema as it was', async () => {
    await seed(2);
    taskDb.closeDb();
    olderBuild((db) => { for (const t of taskDb.TASK_CHANGE_LOG_TRIGGERS) db.exec(`DROP TRIGGER ${t}`); db.exec('DROP TABLE task_row_changes'); });
    const schemaBefore = olderBuild((db) => (db.query('PRAGMA schema_version').get() as { schema_version: number }).schema_version);
    process.env.WALNUT_HOST_SERVER = '1';
    _resetServerRoleForTesting();
    tm._resetForTesting();

    taskDb.getDb();
    expect(await tm.listTasks()).toHaveLength(2);
    taskDb.closeDb();

    expect(schemaNames()).toEqual([]);
    expect(olderBuild((db) => (db.query('PRAGMA schema_version').get() as { schema_version: number }).schema_version)).toBe(schemaBefore);
  });
});
