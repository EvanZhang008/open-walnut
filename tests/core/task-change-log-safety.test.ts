/**
 * The task rows' change log (task-db.ts taskChangeLogStatements) is in the user's own task file, so
 * it must never cost a task write or a row, whoever writes the file and whatever happened to the log:
 *  - an older build (no code for the log) and a CLI process write the file while a server runs;
 *  - a rollback to an older build: the file opens and writes as before, and the log stays bounded;
 *  - the triggers dropped: every task write lands and the server reads each (every row, the log
 *    not whole), and the next open makes them again;
 *  - the table broken from outside (dropped, a view, other columns or a constraint in its place):
 *    every task write of every process fails, loudly, with an error naming task_row_changes (or the
 *    constraint), and changes nothing; the next open of this build mends it, and the writes land and
 *    log again;
 *  - two builds of other versions on one file never change each other's triggers, and a build reads
 *    only its own version's log (with a later build's in the file, every row);
 *  - WALNUT_TASK_CHANGE_LOG=0: an open drops this build's and lower versions' triggers and makes none;
 *  - a backup copy (db.backup: VACUUM INTO) opens with its triggers and goes on logging;
 *  - a host replica's open makes nothing.
 * An older build is a raw bun:sqlite connection. The CLI is a child process running this tree. Each
 * test starts from a file of its own (the files are removed before it).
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
import { loadScaled } from '../helpers/load-timeout-scale.js';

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
const HEALTHY = ['table:task_row_changes', 'trigger:task_row_changes_v1_delete', 'trigger:task_row_changes_v1_insert', 'trigger:task_row_changes_v1_keep_newest', 'trigger:task_row_changes_v1_update'];
const schemaVersion = (): number => olderBuild((db) => (db.query('PRAGMA schema_version').get() as { schema_version: number }).schema_version);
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
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(taskDb.TASK_DB_PATH + ext, { force: true });
});

afterEach(() => {
  delete process.env.WALNUT_HOST_SERVER;
  delete process.env.WALNUT_TASK_CHANGE_LOG;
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
      env: { ...process.env, OPEN_WALNUT_HOME: home, NODE_ENV: 'test' }, encoding: 'utf8', timeout: loadScaled(60_000),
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
  it('a DELETE of every entry (by hand) keeps the newest, so no number is ever given twice, and a server behind it reads every row', async () => {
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

describe('the change log\'s triggers dropped (an older build rebuilding the table drops them)', () => {
  it('every task write lands (one row, a bulk add in a transaction, a delete, a whole-store write, a hook\'s raw UPDATE, an older build\'s), the server reads each, and the next open makes them again', async () => {
    const ids = await seed(6);
    await serverStart();
    olderBuild((db) => { for (const t of taskDb.TASK_CHANGE_LOG_TRIGGERS) db.exec(`DROP TRIGGER ${t}`); });
    const warn = vi.spyOn(log.task, 'warn');

    await tm.updateTask(ids[0]!, { title: 'one row' });
    await tm.addTasksBulk([{ title: 'bulk a', project: 'Acme' }, { title: 'bulk b', project: 'Acme' }] as never);
    await tm.deleteTask(ids[1]!);
    await tm.togglePin(ids[2]!);
    hookConnection((db) => { db.prepare('UPDATE tasks SET summary = ? WHERE id = ?').run('from a hook', ids[3]!); });
    olderBuild((db) => { db.query('UPDATE tasks SET description = ? WHERE id = ?').run('older build', ids[4]!); });

    const tasks = await tm.listTasks();
    const byId = new Map(tasks.map((t) => [t.id, t]));
    expect(byId.get(ids[0]!)?.title).toBe('one row');
    expect(tasks.filter((t) => t.title.startsWith('bulk ')).map((t) => t.title).sort()).toEqual(['bulk a', 'bulk b']);
    expect(byId.has(ids[1]!)).toBe(false);
    expect(byId.get(ids[3]!)?.summary).toBe('from a hook');
    expect(byId.get(ids[4]!)?.description).toBe('older build');
    expect(tasks).toHaveLength(7);
    expect(rowCount()).toBe(7);
    expect(integrity()).toBe('ok');

    // The next open makes them again, and they log.
    taskDb.closeDb();
    tm._resetForTesting();
    taskDb.getDb();
    expect(schemaNames()).toEqual(HEALTHY);
    const seqBefore = olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number | null }).seq ?? 0);
    await tm.updateTask(ids[5]!, { title: 'logged again' });
    expect(olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number }).seq)).toBeGreaterThan(seqBefore);
    expect(warn.mock.calls.filter((c) => c[0] === 'task change log mended at open')).toHaveLength(1);
  });
});

/** The log's table broken from outside Walnut (a hand, a tool): an insert of an id into it fails. */
const BREAKS: [string, (db: RawDatabase) => void, RegExp][] = [
  ['its table dropped, the triggers left', (db) => { db.exec('DROP TABLE task_row_changes'); }, /no such table: main\.task_row_changes/],
  ['its table made again with other columns', (db) => { db.exec('DROP TABLE task_row_changes; CREATE TABLE task_row_changes (seq INTEGER PRIMARY KEY, other TEXT NOT NULL)'); }, /table task_row_changes has no column named id/],
  ['a view in its table\'s place', (db) => { db.exec('DROP TABLE task_row_changes; CREATE VIEW task_row_changes AS SELECT 1 AS seq, 2 AS id'); }, /cannot modify task_row_changes because it is a view/],
];

describe.each(BREAKS)('the change log with %s', (_name, breakIt, error) => {
  it('every task write of every process fails with an error naming the log and changes nothing (no retry, no schema change, no transaction left open); the next open of this build mends it, and the writes land and log', async () => {
    const ids = await seed(4);
    await serverStart();
    olderBuild(breakIt);
    const schema = schemaVersion();
    const rowsBefore = olderBuild((db) => db.query('SELECT id, title, summary FROM tasks ORDER BY id').all());

    await expect(tm.updateTask(ids[0]!, { title: 'one row' })).rejects.toThrow(error);
    // addTasksBulk skips a row on UNIQUE only: this failure is thrown.
    await expect(tm.addTasksBulk([{ title: 'bulk a', project: 'Acme' }] as never)).rejects.toThrow(error);
    await expect(tm.deleteTask(ids[1]!)).rejects.toThrow(error);
    expect(() => hookConnection((db) => { db.prepare('UPDATE tasks SET summary = ? WHERE id = ?').run('from a hook', ids[2]!); })).toThrow(error);
    expect(() => olderBuild((db) => { db.query('UPDATE tasks SET summary = ? WHERE id = ?').run('older build', ids[3]!); })).toThrow(error);

    expect(taskDb.getDb()!.inTransaction).toBe(false);
    expect(schemaVersion()).toBe(schema);
    expect(olderBuild((db) => db.query('SELECT id, title, summary FROM tasks ORDER BY id').all())).toEqual(rowsBefore);
    expect(integrity()).toBe('ok');
    // The server serves the rows as stored.
    expect((await tm.getTask(ids[0]!)).title).toBe('Task 0');

    // The next open mends it: every write lands, and logs.
    taskDb.closeDb();
    tm._resetForTesting();
    const warn = vi.spyOn(log.task, 'warn');
    taskDb.getDb();
    expect(schemaNames()).toEqual(HEALTHY);
    expect(warn.mock.calls.filter((c) => c[0] === 'task change log mended at open')).toHaveLength(1);
    const seqBefore = olderBuild((db) => (db.query('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number | null }).seq ?? 0);
    await tm.updateTask(ids[0]!, { title: 'one row' });
    await tm.deleteTask(ids[1]!);
    hookConnection((db) => { db.prepare('UPDATE tasks SET summary = ? WHERE id = ?').run('from a hook', ids[2]!); });
    expect((await tm.getTask(ids[0]!)).title).toBe('one row');
    expect(rowCount()).toBe(3);
    expect(olderBuild((db) => db.query('SELECT id FROM task_row_changes WHERE seq > ? ORDER BY seq').all(seqBefore).map((r) => (r as { id: string }).id)))
      .toEqual([ids[0], ids[1], ids[2]]);
  });
});

/** A constraint put on the log from outside, which an insert of an id may fail on: its columns are sound. */
const CONSTRAINTS: [string, (db: RawDatabase) => void, RegExp][] = [
  ['a unique index on its ids', (db) => { db.exec('CREATE UNIQUE INDEX task_row_changes_unique_id ON task_row_changes(id)'); }, /UNIQUE constraint failed: task_row_changes\.id/],
  ['a CHECK on its ids', (db) => { db.exec('DROP TABLE task_row_changes; CREATE TABLE task_row_changes (seq INTEGER PRIMARY KEY, id TEXT CHECK (length(id) < 3))'); }, /CHECK constraint failed/],
];

describe.each(CONSTRAINTS)('the change log with %s', (_name, constrain, error) => {
  it('a task write fails with the constraint\'s error and changes nothing; the next open of this build makes the table again, and the writes land and log', async () => {
    const ids = await seed(3);
    await serverStart();
    olderBuild(constrain);
    // A hook's raw UPDATE (an upsert or a REPLACE passes its conflict rule into the trigger's insert).
    expect(() => hookConnection((db) => { db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('from a hook', ids[0]!); })).toThrow(error);
    expect(olderBuild((db) => (db.query('SELECT title FROM tasks WHERE id = ?').get(ids[0]!) as { title: string }).title)).toBe('Task 0');

    taskDb.closeDb();
    tm._resetForTesting();
    const warn = vi.spyOn(log.task, 'warn');
    taskDb.getDb();
    expect(schemaNames()).toEqual(HEALTHY);
    expect(warn.mock.calls.filter((c) => c[0] === 'task change log mended at open').map((c) => (c[1] as { table: string }).table)).toEqual(['other constraints']);
    hookConnection((db) => { db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('from a hook', ids[0]!); });
    hookConnection((db) => { db.prepare('UPDATE tasks SET title = ? WHERE id = ?').run('the same row again', ids[0]!); });
    expect((await tm.getTask(ids[0]!)).title).toBe('the same row again');
    expect(olderBuild((db) => db.query('SELECT id FROM task_row_changes ORDER BY seq').all().map((r) => (r as { id: string }).id))).toEqual([ids[0], ids[0]]);
  });
});

describe('a trigger on the log that is not the log\'s', () => {
  it('a failure it raises is thrown as it is, with nothing retried and nothing dropped (an open leaves a trigger of another name alone)', async () => {
    const ids = await seed(2);
    await serverStart();
    olderBuild((db) => { db.exec("CREATE TRIGGER task_row_changes_refuse BEFORE INSERT ON task_row_changes BEGIN SELECT RAISE(ABORT, 'refused by a trigger of its own'); END"); });
    const schema = schemaVersion();

    await expect(tm.updateTask(ids[0]!, { title: 'one row' })).rejects.toThrow(/refused by a trigger of its own/);
    expect(schemaVersion()).toBe(schema);
    expect(schemaNames()).toEqual([...HEALTHY, 'trigger:task_row_changes_refuse'].sort());
    taskDb.closeDb();
    tm._resetForTesting();
    taskDb.getDb();
    expect(schemaNames()).toEqual([...HEALTHY, 'trigger:task_row_changes_refuse'].sort());
  });
});

describe('two builds of other versions on one file', () => {
  /** A later build's triggers (version 2): the same table, the same ids, its own names. */
  const laterBuild = (db: RawDatabase) => {
    for (const kind of ['insert', 'update', 'delete', 'keep_newest']) {
      const mine = (db.query("SELECT sql FROM sqlite_master WHERE name = ?").get(`task_row_changes_v1_${kind}`) as { sql: string }).sql;
      db.exec(mine.replace(`task_row_changes_v1_${kind}`, `task_row_changes_v2_${kind}`));
    }
    for (const kind of ['insert', 'update', 'delete', 'keep_newest']) db.exec(`DROP TRIGGER task_row_changes_v1_${kind}`);
  };
  const V2 = ['table:task_row_changes', 'trigger:task_row_changes_v2_delete', 'trigger:task_row_changes_v2_insert', 'trigger:task_row_changes_v2_keep_newest', 'trigger:task_row_changes_v2_update'];

  it('this build\'s open with a later build\'s triggers in the file changes no schema and makes none of its own; its server trusts only its own version\'s log and reads every row through the worker', async () => {
    const ids = await seed(3);
    taskDb.closeDb();
    // The later build logs its own way: an update's entry is not the row's id (a name says nothing of what a trigger does).
    olderBuild((db) => {
      laterBuild(db);
      db.exec('DROP TRIGGER task_row_changes_v2_update');
      db.exec("CREATE TRIGGER task_row_changes_v2_update AFTER UPDATE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES ('v2:' || NEW.id); END");
    });
    const schema = schemaVersion();

    const warn = vi.spyOn(log.task, 'warn');
    await serverStart();
    expect(schemaNames()).toEqual(V2);
    expect(schemaVersion()).toBe(schema);
    // The open says so, once, naming them.
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task change log of a newer build')).map((c) => (c[1] as { newer: string[] }).newer.slice().sort()))
      .toEqual([V2.filter((n) => n.startsWith('trigger:')).map((n) => n.slice('trigger:'.length)).sort()]);
    const info = vi.spyOn(log.task, 'info');
    olderBuild((db) => { db.query('UPDATE tasks SET title = ? WHERE id = ?').run('by the later build', ids[1]!); });
    const before = tm._storeStatsForTesting();
    expect((await tm.getTask(ids[1]!)).title).toBe('by the later build');
    const after = tm._storeStatsForTesting();
    expect({ catchUps: after.catchUps - before.catchUps, offThread: after.offThreadLoads - before.offThreadLoads, inPlace: after.inPlaceLoads - before.inPlaceLoads })
      .toEqual({ catchUps: 0, offThread: 1, inPlace: 0 });
    expect(info.mock.calls.filter((c) => c[0] === 'task store reloaded').map((c) => c[1]))
      .toEqual([expect.objectContaining({ path: 'worker', why: 'a newer build\'s change log is in the file (this build trusts only its own)' })]);
  });

  it('version 1\'s statements are as they shipped: a change of what they log needs a higher TASK_CHANGE_LOG_VERSION (another build reads them by their names)', () => {
    const trim = 'DELETE FROM task_row_changes WHERE seq <= last_insert_rowid() - 20000;';
    expect(taskDb.TASK_CHANGE_LOG_VERSION).toBe(1);
    expect(taskDb.taskChangeLogStatements(), 'the triggers changed: raise TASK_CHANGE_LOG_VERSION').toEqual({
      table: 'CREATE TABLE IF NOT EXISTS task_row_changes (seq INTEGER PRIMARY KEY, id TEXT)',
      triggers: {
        task_row_changes_v1_keep_newest: 'CREATE TRIGGER IF NOT EXISTS task_row_changes_v1_keep_newest BEFORE DELETE ON task_row_changes WHEN OLD.seq >= (SELECT MAX(seq) FROM task_row_changes) BEGIN SELECT RAISE(IGNORE); END',
        task_row_changes_v1_insert: `CREATE TRIGGER IF NOT EXISTS task_row_changes_v1_insert AFTER INSERT ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); ${trim} END`,
        task_row_changes_v1_update: `CREATE TRIGGER IF NOT EXISTS task_row_changes_v1_update AFTER UPDATE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); INSERT INTO task_row_changes (id) SELECT OLD.id WHERE OLD.id IS NOT NEW.id; ${trim} END`,
        task_row_changes_v1_delete: `CREATE TRIGGER IF NOT EXISTS task_row_changes_v1_delete AFTER DELETE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (OLD.id); ${trim} END`,
      },
    });
  });

  it('this build\'s open drops a lower version\'s triggers (the unversioned ones made before versions) and makes its own', async () => {
    await seed(1);
    taskDb.closeDb();
    olderBuild((db) => {
      for (const t of taskDb.TASK_CHANGE_LOG_TRIGGERS) db.exec(`DROP TRIGGER ${t}`);
      db.exec('CREATE TRIGGER task_row_changes_insert AFTER INSERT ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); END');
      db.exec('CREATE TRIGGER task_row_changes_update AFTER UPDATE ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); END');
    });
    taskDb.getDb();
    expect(schemaNames()).toEqual(HEALTHY);
  });

  it('an open that meets a busy file changes nothing: no trigger another process just made is dropped', async () => {
    await seed(1);
    taskDb.closeDb();
    olderBuild((db) => { db.exec(`DROP TRIGGER ${taskDb.TASK_CHANGE_LOG_TRIGGERS[0]}`); });
    const other = new RawDatabase(taskDb.TASK_DB_PATH);
    const warn = vi.spyOn(log.task, 'warn');
    try {
      // Another process's open is making the log: it holds the write lock.
      other.exec('BEGIN IMMEDIATE');
      other.exec(Object.values(taskDb.taskChangeLogStatements().triggers).join(';\n'));
      const handle = new Database(taskDb.TASK_DB_PATH, { immediateTransactions: true });
      try {
        handle.pragma('busy_timeout = 0');
        taskDb.ensureTaskChangeLog(handle);
      } finally { handle.close(); }
      other.exec('COMMIT');
    } finally { other.close(); }
    expect(warn.mock.calls.map((c) => c[0])).toEqual(['task change log could not be made at open; left as it was (readers read every row while it is not whole)']);
    expect(schemaNames()).toEqual(HEALTHY);
  });
});

describe('WALNUT_TASK_CHANGE_LOG=0', () => {
  it('an open drops this build\'s triggers and a lower version\'s, makes none, and says so; task writes land, and the server reads every row; a process without the setting makes them again', async () => {
    const ids = await seed(3);
    taskDb.closeDb();
    // A lower version's trigger left beside this build's (the unversioned set made before versions).
    olderBuild((db) => { db.exec('CREATE TRIGGER task_row_changes_insert AFTER INSERT ON tasks BEGIN INSERT INTO task_row_changes (id) VALUES (NEW.id); END'); });
    process.env.WALNUT_TASK_CHANGE_LOG = '0';
    const warn = vi.spyOn(log.task, 'warn');
    await serverStart();
    expect(schemaNames()).toEqual(['table:task_row_changes']);
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('task change log')).map((c) => [c[0], (c[1] as { dropped: string[] }).dropped.slice().sort()]))
      .toEqual([['task change log triggers dropped at open (WALNUT_TASK_CHANGE_LOG=0); a process without the setting makes them again at its open', ['task_row_changes_insert', ...taskDb.TASK_CHANGE_LOG_TRIGGERS].sort()]]);
    await tm.updateTask(ids[0]!, { title: 'with the log off' });
    olderBuild((db) => { db.query('UPDATE tasks SET title = ? WHERE id = ?').run('another process', ids[1]!); });
    expect((await tm.getTask(ids[1]!)).title).toBe('another process');
    expect((await tm.getTask(ids[0]!)).title).toBe('with the log off');
    expect(tm._storeStatsForTesting().catchUps).toBe(0);

    delete process.env.WALNUT_TASK_CHANGE_LOG;
    taskDb.closeDb();
    tm._resetForTesting();
    taskDb.getDb();
    expect(schemaNames()).toEqual(HEALTHY);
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
