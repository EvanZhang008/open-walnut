/**
 * The backup's kept database copies (src/core/backup/sqlite-mirror.ts).
 *
 * Guard (2026-12-16, one backup minute wrote 1,430 MB): the backup wrote every database
 * again with VACUUM INTO each run. Two runs in a row over unchanged databases must write
 * (nearly) nothing the second time, a changed database only about its changed rows, and
 * every database must still restore as it was, from the newest backup and an older one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import Database, { inspectSqliteOffThread } from '../../../src/lib/sqlite.js';
import { runRepoBackup } from '../../../src/core/backup/repo/backup-run.js';
import { restoreRepoSnapshot } from '../../../src/core/backup/repo/restore.js';
import { Repository } from '../../../src/core/backup/repo/repository.js';
import { StoreNotFoundError, type BackupStore, type StoredObject } from '../../../src/core/backup/stores/types.js';
import { MIRROR_DIR, _setMirrorRacyMsForTesting, refreshMirror, syncMirrorOffThread } from '../../../src/core/backup/sqlite-mirror.js';
import { mirrorSqliteDbs } from '../../../src/core/backup/sqlite-snapshot.js';

const W = { id: 'd'.repeat(32), name: 'mac-test' };

class MemoryStore implements BackupStore {
  readonly kind = 'local' as const;
  readonly objects = new Map<string, Buffer>();
  describe(): string { return 'memory'; }
  async put(key: string, body: Buffer): Promise<void> { this.objects.set(key, Buffer.from(body)); }
  async get(key: string): Promise<Buffer> {
    const b = this.objects.get(key);
    if (!b) throw new StoreNotFoundError(key);
    return b;
  }
  async list(prefix: string): Promise<StoredObject[]> {
    return [...this.objects].filter(([k]) => k.startsWith(prefix)).map(([key, b]) => ({ key, size: b.length }));
  }
  async delete(key: string): Promise<void> { this.objects.delete(key); }
}

/** Bytes this process handed to write calls (Linux); null elsewhere. Counts every thread, so the copy's worker too. */
async function bytesWritten(): Promise<number | null> {
  try {
    const m = /^wchar:\s*(\d+)/m.exec(await fsp.readFile('/proc/self/io', 'utf8'));
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** Every row of every table, each value with its type and bytes, plus the header counters. */
function dump(file: string): string {
  const db = new Database(file, { readonly: true });
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    const rows = tables.map((t) => {
      const cols = (db.prepare('SELECT name FROM pragma_table_xinfo(?)').all(t) as { name: string }[]).map((r) => r.name);
      const wr = (db.prepare('SELECT wr FROM pragma_table_list WHERE name = ?').get(t) as { wr: number }).wr;
      const expr = (wr ? [] : ['rowid']).concat(cols).map((c) => `typeof("${c}") || ':' || hex("${c}")`).join(" || '|' || ");
      return `${t}=${(db.prepare(`SELECT ${expr} AS r FROM "${t}" ORDER BY 1`).all() as { r: string }[]).map((r) => r.r).join(';')}`;
    });
    return `${rows.join('\n')}\nuser_version=${db.pragma('user_version', { simple: true })}`;
  } finally {
    db.close();
  }
}

let root: string;
let home: string;
const open: Database[] = [];

/** Kept open, as the server keeps its databases: WAL, with its -wal beside it. */
function wal(rel: string, schema: string): Database {
  const db = new Database(path.join(home, rel));
  db.pragma('journal_mode = WAL');
  db.exec(schema);
  open.push(db);
  return db;
}

const hexId = (i: number): string => (Math.imul(i + 1, 2654435761) >>> 0).toString(16).padStart(8, '0') + String(i);

beforeEach(async () => {
  _setMirrorRacyMsForTesting(-1);
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'walnut-mirror-'));
  home = path.join(root, 'home');
  await fsp.mkdir(path.join(home, 'plugin-data', 'demo'), { recursive: true });
  await fsp.writeFile(path.join(home, 'config.yaml'), 'backup:\n  enabled: true\n');
});

afterEach(async () => {
  _setMirrorRacyMsForTesting(null);
  for (const db of open.splice(0)) db.close();
  await fsp.rm(root, { recursive: true, force: true });
});

/** A usage-like store (random text ids, an index), a plugin store, and a rollback-journal file nobody writes. */
function seed(): { usage: Database; plugin: Database } {
  const usage = wal('usage.sqlite', `CREATE TABLE r (id TEXT PRIMARY KEY, session TEXT NOT NULL, n INTEGER, cost REAL, note TEXT);
    CREATE INDEX r_session ON r(session);`);
  const ins = usage.prepare('INSERT INTO r VALUES (?, ?, ?, ?, ?)');
  usage.transaction(() => {
    for (let i = 0; i < 20_000; i++) ins.run(hexId(i), `s${i % 300}`, i, i / 7, `made-up note ${i} ${'x'.repeat(60)}`);
  })();
  const plugin = wal('plugin-data/demo/plugin.sqlite', `CREATE TABLE kv (k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID;
    CREATE TABLE seq (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT);`);
  plugin.exec("INSERT INTO kv VALUES ('a', x'0102'), ('b', 'two'); INSERT INTO seq (at) VALUES ('t1'), ('t2');");
  const legacy = new Database(path.join(home, 'legacy.sqlite'));
  legacy.exec("CREATE TABLE old (id INTEGER PRIMARY KEY, v TEXT); INSERT INTO old (v) VALUES ('kept');");
  legacy.close();
  return { usage, plugin };
}

const DBS = ['legacy.sqlite', 'plugin-data/demo/plugin.sqlite', 'usage.sqlite'];

async function dbBytes(rels: string[]): Promise<number> {
  let n = 0;
  for (const rel of rels) n += (await fsp.stat(path.join(home, rel))).size;
  return n;
}

async function mirrorStamps(): Promise<string> {
  const out: string[] = [];
  for (const rel of DBS) {
    const st = await fsp.stat(path.join(home, MIRROR_DIR, rel));
    out.push(`${rel}:${st.ino}:${st.mtimeMs}:${st.size}`);
  }
  return out.join(' ');
}

describe('backup database copies', () => {
  it('a second run over unchanged databases writes nearly nothing; a changed one only its rows, and every one restores', async () => {
    const { usage, plugin } = seed();
    const store = new MemoryStore();

    const w0 = await bytesWritten();
    const first = await runRepoBackup(store, null, { dataDir: home, writer: W });
    const w1 = await bytesWritten();
    expect(first.skipped).toEqual([]);
    const stamps = await mirrorStamps();
    // The databases' size as whole copies (a database file alone may hold little, the rest in its -wal).
    const total = await dbBytes(DBS.map((rel) => `${MIRROR_DIR}/${rel}`));

    const second = await runRepoBackup(store, null, { dataDir: home, writer: W });
    const w2 = await bytesWritten();
    // Nothing was read again: every database kept its copy and the copy kept its chunks.
    expect(second.changedFiles).toBe(0);
    expect(second.newBlobs).toBe(0);
    expect(second.uploadedBytes).toBe(0);
    expect(await mirrorStamps()).toBe(stamps);
    if (w0 !== null && w1 !== null && w2 !== null) {
      // The first run copies each database whole (that is the measure's scale); the second writes a few KB of state.
      expect(w1 - w0).toBeGreaterThan(total);
      expect(w2 - w1, `the second run wrote ${w2 - w1} bytes over ${total} bytes of databases`).toBeLessThan(total * 0.02);
    }
    expect(await fsp.stat(path.join(home, 'tmp', 'backup-staging-repo')).catch(() => null)).toBeNull();

    // A change: rows of the large store and one key of the plugin's.
    const ins = usage.prepare('INSERT INTO r VALUES (?, ?, ?, ?, ?)');
    usage.transaction(() => {
      for (let i = 20_000; i < 20_050; i++) ins.run(hexId(i), `s${i % 300}`, i, i / 7, `made-up note ${i}`);
    })();
    usage.exec(`UPDATE r SET cost = 1.5, note = 'changed' WHERE id = '${hexId(7)}'; DELETE FROM r WHERE id = '${hexId(8)}';`);
    plugin.exec("UPDATE kv SET v = x'0103' WHERE k = 'a'; DELETE FROM kv WHERE k = 'b'; INSERT INTO seq (at) VALUES ('t3');");

    // Counted from here: the writes above are the databases' own (their WAL frames and checkpoint).
    const w2b = await bytesWritten();
    const third = await runRepoBackup(store, null, { dataDir: home, writer: W });
    const w3 = await bytesWritten();
    expect(third.changedFiles).toBe(2);
    // A whole copy's size: the database file alone may be a few pages with the rest in its -wal.
    const usageBytes = (await fsp.stat(path.join(home, MIRROR_DIR, 'usage.sqlite'))).size;
    if (w2b !== null && w3 !== null) {
      expect(w3 - w2b, `the changed run wrote ${w3 - w2b} bytes; a whole copy of the large store is ${usageBytes}`).toBeLessThan(usageBytes / 2);
    }

    // The newest backup holds every database as it is now, the unchanged one included.
    const now = path.join(root, 'restored-now');
    await restoreRepoSnapshot(store, null, now, { snapshotId: 'latest' });
    for (const rel of DBS) {
      expect((await inspectSqliteOffThread(path.join(now, rel))).ok, rel).toBe(true);
      expect(dump(path.join(now, rel)), rel).toBe(dump(path.join(home, rel)));
    }
    // The first backup still holds what was there then.
    const { snapshots } = await (await Repository.open(store, null)).listSnapshots();
    expect(snapshots).toHaveLength(3);
    const then = path.join(root, 'restored-then');
    await restoreRepoSnapshot(store, null, then, { snapshotId: snapshots[2].id });
    const old = new Database(path.join(then, 'usage.sqlite'), { readonly: true });
    expect((old.prepare('SELECT count(*) AS n FROM r').get() as { n: number }).n).toBe(20_000);
    expect((old.prepare('SELECT note FROM r WHERE id = ?').get(hexId(7)) as { note: string }).note).toContain('made-up note 7');
    old.close();
  });

  it('a database that cannot be read keeps its previous backup and loses its copy', async () => {
    seed();
    const store = new MemoryStore();
    await runRepoBackup(store, null, { dataDir: home, writer: W });
    const before = dump(path.join(home, 'plugin-data/demo/plugin.sqlite'));
    for (const db of open.splice(0)) db.close();
    await fsp.writeFile(path.join(home, 'plugin-data/demo/plugin.sqlite'), 'not a database at all, made up for the test');
    await fsp.rm(path.join(home, 'plugin-data/demo/plugin.sqlite-wal'), { force: true });
    await fsp.rm(path.join(home, 'plugin-data/demo/plugin.sqlite-shm'), { force: true });

    const r = await mirrorSqliteDbs(home);
    expect(r.failed).toEqual(['plugin-data/demo/plugin.sqlite']);
    expect(await fsp.stat(path.join(home, MIRROR_DIR, 'plugin-data/demo/plugin.sqlite')).catch(() => null)).toBeNull();

    const next = await runRepoBackup(store, null, { dataDir: home, writer: W });
    expect(next.skipped).toEqual([]);
    const target = path.join(root, 'restored');
    await restoreRepoSnapshot(store, null, target, { snapshotId: 'latest' });
    expect(dump(path.join(target, 'plugin-data/demo/plugin.sqlite'))).toBe(before);
  });
});

describe('refreshMirror', () => {
  const mroot = (): string => path.join(root, 'copies');
  const same = (rel: string): void => expect(dump(path.join(mroot(), rel))).toBe(dump(path.join(home, rel)));

  it('makes the copy equal row for row: types, bytes, case, unique swaps, keys without rowid, sequences, user_version', async () => {
    const db = wal('a.sqlite', `CREATE TABLE a (id INTEGER PRIMARY KEY, v TEXT COLLATE NOCASE UNIQUE, n);
      CREATE TABLE b (k TEXT PRIMARY KEY, n) WITHOUT ROWID;
      CREATE TABLE c (x, y);
      CREATE TABLE d (id INTEGER PRIMARY KEY AUTOINCREMENT, z);`);
    const ins = db.prepare('INSERT INTO a (v, n) VALUES (?, ?)');
    db.transaction(() => { for (let i = 0; i < 2000; i++) ins.run(`v${i}`, i); })();
    db.exec("INSERT INTO b VALUES ('p', 1), ('q', 2); INSERT INTO c VALUES (1, 'one'), (2, x'00ff'); INSERT INTO d (z) VALUES (1), (2);");
    expect((await refreshMirror(home, 'a.sqlite', mroot())).mode).toBe('copy');
    expect((await refreshMirror(home, 'a.sqlite', mroot())).mode).toBe('unchanged');

    db.exec(`UPDATE a SET v = 'V5' WHERE id = 6;
      UPDATE a SET v = 'tmp' WHERE id = 1; UPDATE a SET v = 'v0' WHERE id = 2; UPDATE a SET v = 'v1' WHERE id = 1;
      UPDATE a SET n = 3.0 WHERE id = 4; DELETE FROM a WHERE id = 10; INSERT INTO a (v, n) VALUES ('new', 1);
      UPDATE b SET n = 'two' WHERE k = 'q'; DELETE FROM b WHERE k = 'p'; INSERT INTO b VALUES ('r', 3);
      UPDATE c SET y = x'00fe' WHERE x = 2; DELETE FROM d WHERE z = 2; INSERT INTO d (z) VALUES (3);
      PRAGMA user_version = 7;`);
    const r = await refreshMirror(home, 'a.sqlite', mroot());
    expect(r.mode).toBe('incremental');
    expect(r.rowsWritten).toBeGreaterThan(0);
    same('a.sqlite');
    expect((await inspectSqliteOffThread(path.join(mroot(), 'a.sqlite'))).ok).toBe(true);
  });

  it('syncs a database with triggers, and the copy\'s triggers still fire', async () => {
    const db = wal('a.sqlite', `CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT);
      CREATE TABLE changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id INTEGER);
      CREATE TRIGGER t_ins AFTER INSERT ON t BEGIN INSERT INTO changes (id) VALUES (new.id); END;
      CREATE TRIGGER keep_newest BEFORE DELETE ON changes WHEN old.seq >= (SELECT max(seq) FROM changes) BEGIN SELECT RAISE(IGNORE); END;`);
    db.exec("INSERT INTO t (v) VALUES ('one'), ('two'), ('three')");
    await refreshMirror(home, 'a.sqlite', mroot());
    // Row 3 of changes is the copy's newest, which its keep_newest trigger would refuse to delete,
    // and its t_ins trigger would add a row of its own for 'four'.
    db.exec("INSERT INTO t (v) VALUES ('four'); DROP TRIGGER keep_newest; DELETE FROM changes WHERE seq = 3;");
    db.exec('CREATE TRIGGER keep_newest BEFORE DELETE ON changes WHEN old.seq >= (SELECT max(seq) FROM changes) BEGIN SELECT RAISE(IGNORE); END;');
    // The trigger was made again: the schema text is the same, the sync goes row by row.
    expect((await refreshMirror(home, 'a.sqlite', mroot())).mode).toBe('incremental');
    same('a.sqlite');
    const copy = new Database(path.join(mroot(), 'a.sqlite'));
    copy.exec("INSERT INTO t (v) VALUES ('five')");
    expect((copy.prepare('SELECT seq FROM changes ORDER BY seq').all() as { seq: number }[]).map((r) => r.seq)).toEqual([1, 2, 4, 5]);
    copy.close();
  });

  it('copies whole what it cannot sync row by row: a schema change, a rollback-journal file, a lost state or copy', async () => {
    const db = wal('a.sqlite', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    db.exec("INSERT INTO t (v) VALUES ('one')");
    await refreshMirror(home, 'a.sqlite', mroot());

    db.exec('CREATE INDEX t_v ON t(v)');
    expect(await refreshMirror(home, 'a.sqlite', mroot())).toMatchObject({ mode: 'copy', copyReason: 'schema changed' });
    same('a.sqlite');

    db.exec("CREATE VIRTUAL TABLE IF NOT EXISTS memo USING rtree(id, x0, x1)");
    await refreshMirror(home, 'a.sqlite', mroot());
    db.exec('INSERT INTO memo VALUES (1, 0, 1)');
    expect(await refreshMirror(home, 'a.sqlite', mroot())).toMatchObject({ mode: 'copy', copyReason: 'has virtual tables' });
    same('a.sqlite');

    await fsp.rm(path.join(mroot(), 'a.sqlite.mirror.json'));
    db.exec("INSERT INTO t (v) VALUES ('three')");
    expect(await refreshMirror(home, 'a.sqlite', mroot())).toMatchObject({ mode: 'copy', copyReason: 'no kept copy' });
    await fsp.appendFile(path.join(mroot(), 'a.sqlite'), Buffer.alloc(4096));
    expect(await refreshMirror(home, 'a.sqlite', mroot())).toMatchObject({ mode: 'copy', copyReason: 'kept copy changed or missing' });
    same('a.sqlite');

    const legacy = new Database(path.join(home, 'r.sqlite'));
    legacy.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('a')");
    await refreshMirror(home, 'r.sqlite', mroot());
    legacy.exec("INSERT INTO t VALUES ('b')");
    legacy.close();
    expect(await refreshMirror(home, 'r.sqlite', mroot())).toMatchObject({ mode: 'copy', copyReason: 'not a WAL database' });
    same('r.sqlite');
  });

  it('never writes the database: one no other connection has open keeps its -wal and its bytes', async () => {
    const db = wal('a.sqlite', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)');
    db.exec("INSERT INTO t (v) VALUES ('one'), ('two'), ('three')");
    // b.sqlite: a WAL database with frames in its -wal and no connection, as a crash leaves one.
    await fsp.copyFile(path.join(home, 'a.sqlite'), path.join(home, 'b.sqlite'));
    await fsp.copyFile(path.join(home, 'a.sqlite-wal'), path.join(home, 'b.sqlite-wal'));
    const file = path.join(home, 'b.sqlite');
    await refreshMirror(home, 'b.sqlite', mroot());
    // A new stamp, the same bytes: the next refresh syncs.
    const t = new Date(Date.now() - 60_000);
    await fsp.utimes(`${file}-wal`, t, t);
    const before = await Promise.all([fsp.readFile(file), fsp.readFile(`${file}-wal`)]);
    expect(before[1].length, 'the -wal holds frames').toBeGreaterThan(0);
    const r = await refreshMirror(home, 'b.sqlite', mroot());
    expect(r.mode).toBe('incremental');
    const after = await Promise.all([fsp.readFile(file), fsp.readFile(`${file}-wal`).catch(() => null)]);
    expect(after[0].equals(before[0]), 'the database file is unchanged').toBe(true);
    expect(after[1]?.equals(before[1]), 'the -wal is still there, unchanged').toBe(true);
    same('b.sqlite');
    expect(await fsp.stat(path.join(mroot(), 'b.sqlite-journal')).catch(() => null)).toBeNull();
  });

  it('never trusts a stamp taken within the racy window', async () => {
    _setMirrorRacyMsForTesting(60_000);
    const db = wal('a.sqlite', 'CREATE TABLE t (v TEXT)');
    db.exec("INSERT INTO t VALUES ('a')");
    await refreshMirror(home, 'a.sqlite', mroot());
    expect((await refreshMirror(home, 'a.sqlite', mroot())).mode).toBe('incremental');
  });
});

describe('the sync never writes the database, on any way out', () => {
  const mroot = (): string => path.join(root, 'copies');

  /** A WAL database with frames in its -wal and no connection open on it, as a crash leaves one, and its kept copy. */
  async function leftOpenNowhere(rel: string, schema: string): Promise<{ file: string; mirror: string }> {
    const live = wal(`live-${rel}`, schema);
    live.exec("INSERT INTO t (v) VALUES ('one'), ('two'), ('three')");
    const file = path.join(home, rel);
    await fsp.copyFile(path.join(home, `live-${rel}`), file);
    await fsp.copyFile(path.join(home, `live-${rel}-wal`), `${file}-wal`);
    await refreshMirror(home, rel, mroot());
    return { file, mirror: path.join(mroot(), rel) };
  }

  const bytes = async (file: string): Promise<string[]> => Promise.all(['', '-wal'].map(async (s) => {
    const b = await fsp.readFile(`${file}${s}`).catch(() => null);
    return b ? b.toString('hex') : 'gone';
  }));

  const cases: Array<[string, string, (mirror: string) => void, Parameters<typeof syncMirrorOffThread>[2], RegExp]> = [
    ['the schema changed', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)',
      (m) => { const c = new Database(m); c.exec('CREATE INDEX t_v ON t(v)'); c.close(); }, {}, /^schema changed$/],
    ['a virtual table', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT); CREATE VIRTUAL TABLE box USING rtree(id, x0, x1)',
      () => {}, {}, /^has virtual tables$/],
    ['generated columns', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT, w TEXT GENERATED ALWAYS AS (v || v))',
      () => {}, {}, /^generated or hidden columns in t$/],
    ['too many changed rows', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)',
      (m) => { const c = new Database(m); c.exec("UPDATE t SET v = 'other' WHERE id = 1"); c.close(); }, { maxChanged: 0 }, /^too many changed rows in t$/],
    ['a throw after the attach (another writer holds the copy)', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)',
      (m) => { const c = new Database(m); c.exec("UPDATE t SET v = 'other' WHERE id = 1"); c.close(); }, { busyTimeout: 0 }, /^sync failed: /],
    ['a worker ended mid-statement at its deadline', 'CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)',
      () => {}, { stallForTesting: true, timeoutMs: 1_000 }, /^the sync took over 1 s$/],
  ];

  it.each(cases)('%s: the database and its -wal stay byte for byte', async (_name, schema, alter, opts, reason) => {
    const { file, mirror } = await leftOpenNowhere('b.sqlite', schema);
    alter(mirror);
    let lock: Database | null = null;
    if (opts?.busyTimeout === 0) {
      lock = new Database(mirror);
      lock.exec('BEGIN IMMEDIATE');
    }
    const before = await bytes(file);
    expect(before[1], 'the -wal holds frames').not.toBe('gone');
    try {
      const r = await syncMirrorOffThread(file, mirror, opts);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toMatch(reason);
    } finally {
      if (lock) { lock.exec('ROLLBACK'); lock.close(); }
    }
    expect(await bytes(file)).toEqual(before);
  }, 60_000);
});

