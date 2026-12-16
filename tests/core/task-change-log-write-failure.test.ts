/**
 * A task store write that fails, with the change log's triggers in the file (task-db.ts
 * taskChangeLogStatements), fails as it would without them and leaves everything as it found it:
 * no write runs a second time, no schema statement runs, the connection is in no transaction it was
 * not in before, and a later write lands in the file for every connection.
 *
 * 2026-12-16 (a data safety review of the change log): a
 * wrapper in src/lib/sqlite.ts ran a failed write once more without the triggers, in a savepoint.
 * When the disk was full, that savepoint's release (the commit) failed too and was left open: every
 * later write of the server reported success, stayed in that open transaction, and was gone when
 * the server stopped. The triggers now cannot fail on a sound file, and no write is retried.
 *
 * In a child process: an I/O error at the commit (the reviewer's failure: the WAL's write at the
 * commit refused) with the process's file size limit (RLIMIT_FSIZE, its SIGXFSZ ignored; bun:ffi into
 * libc, so Linux only); a full database (SQLITE_FULL) with max_page_count, as SQLite reports a full
 * disk. A real ENOSPC needs a filesystem that fills, which this test's container cannot mount.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database as RawDatabase } from 'bun:sqlite';
import { createMockConstants } from '../helpers/mock-constants.js';
import { loadScaled } from '../helpers/load-timeout-scale.js';

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-change-log-write-failure'));

import Database from '../../src/lib/sqlite.js';
import * as tm from '../../src/core/task-manager.js';
import * as taskDb from '../../src/core/task-db.js';

const ROOT = path.resolve(import.meta.dirname, '../..');

/** The child: opens the store as any process does (task-db.ts getDb), fills its WAL to the limit, then writes on. */
const CHILD = `
  import fs from 'node:fs';
  import { dlopen, FFIType, ptr } from 'bun:ffi';
  import { Database as Raw } from 'bun:sqlite';
  const [taskDbModule, mode] = process.argv.slice(2);
  const libc = dlopen('libc.so.6', {
    getrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    setrlimit: { args: [FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    signal: { args: [FFIType.i32, FFIType.u64], returns: FFIType.u64 },
  });
  const RLIMIT_FSIZE = 1, SIGXFSZ = 25, SIG_IGN = 1n;
  libc.symbols.signal(SIGXFSZ, SIG_IGN);
  const got = new BigUint64Array(2);
  if (libc.symbols.getrlimit(RLIMIT_FSIZE, ptr(got)) !== 0) throw new Error('getrlimit');
  const hard = got[1];
  const limit = (bytes) => { const v = new BigUint64Array([bytes, hard]); if (libc.symbols.setrlimit(RLIMIT_FSIZE, ptr(v)) !== 0) throw new Error('setrlimit'); };
  const taskDb = await import(taskDbModule);
  const db = taskDb.getDb();
  const row = "INSERT INTO tasks (id, title, status, phase, priority, project, source, created_at, updated_at) VALUES (?, ?, 'todo', 'TODO', 'none', 'Acme', 'local', '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')";
  db.prepare(row).run('A', 'a0');
  db.prepare("INSERT INTO task_projects (name, source) VALUES ('P', 'local') ON CONFLICT(name) DO NOTHING").run();
  const frame = 24 + db.pragma('page_size', { simple: true });
  const walAt = fs.statSync(taskDb.TASK_DB_PATH + '-wal').size;
  if (mode === 'io') limit(BigInt(walAt + frame * 2));
  else db.pragma('max_page_count = ' + (db.pragma('page_count', { simple: true }) + 3));
  // A project's settings (setProjectMetadata's statement), or new projects, outside any transaction, until one fails.
  const write = mode === 'io'
    ? ((n) => db.prepare('UPDATE task_projects SET metadata = ? WHERE name = ?').run('x'.repeat(3000) + n, 'P'))
    : ((n) => db.prepare("INSERT INTO task_projects (name, source, metadata) VALUES (?, 'local', ?)").run('Q' + n, 'x'.repeat(3000)));
  let failure = null, writes = 0;
  for (; writes < 50; writes++) { try { write(writes); } catch (e) { failure = e; break; } }
  const out = { writes, code: failure ? String(failure.code) : null, inTransactionAfter: db.inTransaction };
  // The space freed.
  if (mode === 'io') limit(hard);
  else db.pragma('max_page_count = 1073741823');
  db.transaction(() => { db.prepare("UPDATE tasks SET title = 'written after' WHERE id = 'A'").run(); })();
  db.prepare(row).run('B', 'new task');
  out.inTransactionAtEnd = db.inTransaction;
  const other = new Raw(taskDb.TASK_DB_PATH);
  other.exec('PRAGMA busy_timeout = 2000');
  out.otherReads = other.query('SELECT id, title FROM tasks ORDER BY id').all();
  try { other.query("UPDATE tasks SET description = 'hook' WHERE id = 'A'").run(); out.otherWrite = 'landed'; } catch (e) { out.otherWrite = String(e.code ?? e.message); }
  other.close();
  taskDb.closeDb();
  const after = new Raw(taskDb.TASK_DB_PATH, { readonly: true });
  out.fileHolds = after.query('SELECT id, title, description FROM tasks ORDER BY id').all();
  out.logged = after.query('SELECT id FROM task_row_changes ORDER BY seq').all().map((r) => r.id);
  after.close();
  console.log(JSON.stringify(out));
  process.exit(0);
`;

function childOnAFullDisk(mode: 'full' | 'io'): Record<string, unknown> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-log-write-failure-'));
  const script = path.join(home, 'child.mjs');
  fs.writeFileSync(script, CHILD);
  try {
    const child = spawnSync(process.execPath, [script, path.join(ROOT, 'src/core/task-db.ts'), mode], {
      env: { ...process.env, OPEN_WALNUT_HOME: home, NODE_ENV: 'test' }, encoding: 'utf8', timeout: loadScaled(60_000),
    });
    expect(child.status, child.stderr).toBe(0);
    return JSON.parse(child.stdout.trim().split('\n').at(-1)!) as Record<string, unknown>;
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform !== 'linux')('a write that fails for the disk', () => {
  it.each([
    ['full (SQLITE_FULL)', 'full' as const, /^SQLITE_FULL$/],
    ['refusing the commit\'s write (SQLITE_IOERR)', 'io' as const, /^SQLITE_IOERR/],
  ])('the disk %s: the connection is in no transaction after it, and a write once space is freed is read by another connection and is in the file after the close', (_name, mode, code) => {
    const out = childOnAFullDisk(mode);
    expect(out.code).toMatch(code);
    expect(out.writes).toBeGreaterThan(0);
    expect(out.inTransactionAfter).toBe(false);
    expect(out.inTransactionAtEnd).toBe(false);
    expect(out.otherReads).toEqual([{ id: 'A', title: 'written after' }, { id: 'B', title: 'new task' }]);
    expect(out.otherWrite).toBe('landed');
    expect(out.fileHolds).toEqual([{ id: 'A', title: 'written after', description: 'hook' }, { id: 'B', title: 'new task', description: null }]);
    // Each task write is in the log, the other connection's too.
    expect(out.logged).toEqual(['A', 'A', 'B', 'A']);
  });
});

/** The raw SQL every connection of this process runs from now on (bun:sqlite's own exec, prepare, query). */
function rawStatements(): string[] {
  const seen: string[] = [];
  for (const method of ['exec', 'prepare', 'query', 'run'] as const) {
    const original = RawDatabase.prototype[method] as (this: RawDatabase, sql: string, ...rest: unknown[]) => unknown;
    vi.spyOn(RawDatabase.prototype, method).mockImplementation(function (this: RawDatabase, sql: string, ...rest: unknown[]) {
      seen.push(String(sql));
      return original.call(this, sql, ...rest);
    } as never);
  }
  return seen;
}
const SCHEMA_OR_SAVEPOINT = /\b(?:SAVEPOINT|RELEASE|ROLLBACK\s+TO|DROP\s+TRIGGER|CREATE\s+TRIGGER)\b/i;

beforeEach(() => {
  taskDb.closeDb();
  tm._resetForTesting();
  for (const ext of ['', '-wal', '-shm']) fs.rmSync(taskDb.TASK_DB_PATH + ext, { force: true });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('a write that fails for its own reason', () => {
  it('a bulk add whose rows clash on UNIQUE: each clash skips its row, and no savepoint, trigger drop or schema change runs', async () => {
    const [kept] = await tm.addTasksBulk([{ title: 'kept', project: 'Acme' }] as never);
    const db = taskDb.getDb()!;
    const schema = db.pragma('schema_version', { simple: true });
    const TRIGGERS = "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name";
    const triggers = db.prepare(TRIGGERS).all();
    const seen = rawStatements();

    const added = await tm.addTasksBulk([
      { id: kept!.id, title: 'clash one', project: 'Acme' }, { title: 'fresh', project: 'Acme' }, { id: kept!.id, title: 'clash two', project: 'Acme' },
    ] as never);

    expect(added.map((t) => t.title)).toEqual(['fresh']);
    expect(seen.filter((sql) => SCHEMA_OR_SAVEPOINT.test(sql))).toEqual([]);
    expect(db.pragma('schema_version', { simple: true })).toBe(schema);
    expect(db.prepare(TRIGGERS).all()).toEqual(triggers);
    expect(db.inTransaction).toBe(false);
    expect((await tm.getTask(kept!.id)).title).toBe('kept');
  });

  /** Two files from the same rows: one with the change log, one without. */
  function twins(): { logged: InstanceType<typeof Database>; plain: InstanceType<typeof Database>; close: () => void } {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-log-twins-'));
    const open = (name: string, log: boolean) => {
      const db = new Database(path.join(dir, name), { immediateTransactions: true });
      db.pragma('journal_mode = WAL');
      db.exec('CREATE TABLE tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, project TEXT, ext TEXT)');
      db.exec('CREATE UNIQUE INDEX tasks_ext ON tasks (ext)');
      if (log) db.exec(taskDb.taskChangeLogSql());
      const insert = db.prepare('INSERT INTO tasks (id, title, project, ext) VALUES (?, ?, ?, ?)');
      for (const id of ['a', 'b', 'c', 'd']) insert.run(id, `title ${id}`, 'Acme', `ext-${id}`);
      return db;
    };
    const logged = open('logged.sqlite', true);
    const plain = open('plain.sqlite', false);
    return { logged, plain, close: () => { logged.close(); plain.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
  }

  /** Each shape of write the task store runs (task-manager.ts writeStore, addTasksBulk, the bulk updates), made to fail part way. */
  const SHAPES: [string, (db: InstanceType<typeof Database>) => void][] = [
    ['an UPDATE of one row (NOT NULL)', (db) => { db.prepare('UPDATE tasks SET title = NULL WHERE id = ?').run('b'); }],
    ['an UPDATE of every row that fails at its third', (db) => { db.prepare("UPDATE tasks SET title = CASE id WHEN 'c' THEN NULL ELSE title || '!' END").run(); }],
    ['an UPDATE OR FAIL of every row that fails at its third (the rows before it stay changed)', (db) => { db.prepare("UPDATE OR FAIL tasks SET title = CASE id WHEN 'c' THEN NULL ELSE title || '!' END").run(); }],
    ['an INSERT of an id there is (UNIQUE)', (db) => { db.prepare("INSERT INTO tasks (id, title) VALUES ('a', 'again')").run(); }],
    ['an INSERT OR FAIL of two rows, the second on a unique key there is', (db) => { db.prepare("INSERT OR FAIL INTO tasks (id, title, ext) VALUES ('e', 'first', 'ext-e'), ('f', 'second', 'ext-a')").run(); }],
    ['an INSERT OR REPLACE of a row with no title (NOT NULL)', (db) => { db.prepare("INSERT OR REPLACE INTO tasks (id, title) VALUES ('a', NULL)").run(); }],
    ['an upsert (ON CONFLICT DO UPDATE) that sets no title', (db) => { db.prepare("INSERT INTO tasks (id, title) VALUES ('a', 'x') ON CONFLICT(id) DO UPDATE SET title = NULL").run(); }],
    ['a DELETE then an INSERT that clashes, in one transaction (a bulk write)', (db) => {
      db.transaction(() => { db.prepare("DELETE FROM tasks WHERE id = 'd'").run(); db.prepare("INSERT INTO tasks (id, title, ext) VALUES ('g', 'g', 'ext-b')").run(); })();
    }],
    ['a bulk add in a transaction whose clash is caught, then more rows (addTasksBulk)', (db) => {
      db.transaction(() => {
        const insert = db.prepare('INSERT INTO tasks (id, title, ext) VALUES (?, ?, ?)');
        insert.run('h', 'h', 'ext-h');
        try { insert.run('i', 'i', 'ext-a'); } catch { /* skipped, as addTasksBulk does */ }
        insert.run('j', 'j', 'ext-j');
        throw new Error('the caller gives up');
      })();
    }],
  ];

  it.each(SHAPES)('%s: the same error, the same rows as with no log, the log names each row that changed, no schema change, no transaction left open', (_name, write) => {
    const { logged, plain, close } = twins();
    try {
      const rows = (db: InstanceType<typeof Database>) => db.prepare('SELECT id, title, project, ext FROM tasks ORDER BY id').all();
      const schema = logged.pragma('schema_version', { simple: true });
      const seqBefore = (logged.prepare('SELECT MAX(seq) AS seq FROM task_row_changes').get() as { seq: number }).seq;
      const before = new Map((rows(logged) as { id: string }[]).map((r) => [r.id, JSON.stringify(r)]));
      const failure = (db: InstanceType<typeof Database>) => { try { write(db); return null; } catch (e) { return e instanceof Error ? e.message : String(e); } };

      const withLog = failure(logged);
      const without = failure(plain);

      expect(withLog).not.toBeNull();
      expect(withLog).toBe(without);
      expect(rows(logged)).toEqual(rows(plain));
      expect(logged.inTransaction).toBe(false);
      expect(logged.pragma('schema_version', { simple: true })).toBe(schema);
      const after = rows(logged) as { id: string }[];
      const changed = new Set([...after.filter((r) => before.get(r.id) !== JSON.stringify(r)).map((r) => r.id), ...[...before.keys()].filter((id) => !after.some((r) => r.id === id))]);
      const named = new Set(logged.prepare('SELECT id FROM task_row_changes WHERE seq > ?').pluck().all(seqBefore) as string[]);
      expect(named).toEqual(changed);
    } finally {
      close();
    }
  });
});
