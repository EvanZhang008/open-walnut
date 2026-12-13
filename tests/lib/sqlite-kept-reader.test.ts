/**
 * keptReader (src/lib/sqlite-read-worker.ts): reads of a database file on a worker its owner keeps
 * between reads, so a search index's every search does not start a worker and open the file again
 * (about 20 ms each, and a full search reads three or four times one after another).
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from '../../src/lib/sqlite.js';
import { keptReader, type KeptReader } from '../../src/lib/sqlite-read-worker.js';

let dir = '';
let file = '';
let db: InstanceType<typeof Database>;
const readers: KeptReader[] = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-kept-reader-'));
  file = path.join(dir, 'kept.sqlite');
  db = new Database(file);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('CREATE TABLE t (x INTEGER)');
  const put = db.prepare('INSERT INTO t (x) VALUES (?)');
  db.transaction(() => { for (let i = 1; i <= 1000; i++) put.run(i); })();
  db.exec('CREATE VIRTUAL TABLE f USING fts5(body)');
  db.prepare('INSERT INTO f (body) VALUES (?)').run('the crate rides the pallet');
});

afterEach(() => {
  for (const r of readers.splice(0)) r.close();
  try { db.close(); } catch { /* closed */ }
  fs.rmSync(dir, { recursive: true, force: true });
});

/** The readers' cooldown clock: a test moves it past a cooldown instead of waiting. */
let clock = 0;
const reader = (opts?: { cooldownMs?: number }): KeptReader => {
  const r = keptReader(db, { ...opts, now: () => clock });
  readers.push(r);
  return r;
};

/** A statement over a real table that keeps the worker busy a while, holding its read mark. */
const SLOW_TABLE = { sql: 'SELECT count(*) AS n FROM t a, t b, (SELECT x FROM t LIMIT 10) c' };
/** A full checkpoint of the file's WAL, waiting for nobody: busy 0 when no connection holds a read mark. */
const checkpoint = (): number => {
  db.exec('PRAGMA busy_timeout = 0');
  try {
    return (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all() as Array<{ busy: number }>)[0]!.busy;
  } finally {
    db.exec('PRAGMA busy_timeout = 5000');
  }
};
/** Linux: the descriptors this process holds on the database's files (the file, its -wal and -shm). */
const fdsOnFile = (): number | null => process.platform !== 'linux' ? null : fs.readdirSync('/proc/self/fd')
  .filter((fd) => { try { return fs.readlinkSync(`/proc/self/fd/${fd}`).startsWith(file); } catch { return false; } }).length;
/** Until the worker's read holds its mark: a write puts a frame in the WAL, which a full checkpoint then cannot take. */
const whileReading = () => vi.waitFor(() => {
  db.prepare('INSERT INTO t (x) VALUES (?)').run(0);
  expect(checkpoint()).toBe(1);
}, { timeout: 5_000, interval: 5 });
/** A statement that keeps the worker busy a while (a few hundred ms). */
const SLOW = { sql: 'WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 5000000) SELECT count(*) AS n FROM c' };
const n = (rows: Record<string, unknown>[][], i = 0) => Number(rows[i]?.[0]?.n);

describe('keptReader', () => {
  it('answers each request with its own rows, one worker for all of them', async () => {
    const r = reader();
    const [a, b, c] = await Promise.all([
      r.read([{ sql: 'SELECT count(*) AS n FROM t' }]),
      r.read([{ sql: 'SELECT sum(x) AS n FROM t' }, { sql: 'SELECT max(x) AS n FROM t WHERE x < ?', args: [10] }]),
      r.read([{ sql: 'SELECT x AS n FROM t WHERE x = ?', args: [7] }]),
    ]);
    expect(n(a!)).toBe(1000);
    expect(n(b!)).toBe(500500);
    expect(n(b!, 1)).toBe(9);
    expect(n(c!)).toBe(7);
    expect(r.state).toMatchObject({ running: true, pending: 0, started: 1 });
  });

  it('a request waiting behind a slow one runs out of its deadline there: every waiting request rejects and the worker ends', async () => {
    const r = reader();
    const slow = r.read([SLOW], { deadlineMs: 30_000 });
    const fast = r.read([{ sql: 'SELECT 1 AS n' }], { deadlineMs: 50 });
    await expect(fast).rejects.toThrow(/did not finish in 50 ms/);
    await expect(slow).rejects.toThrow(/did not finish in 50 ms/);
    expect(r.state).toMatchObject({ running: false, pending: 0 });
  });

  it('each request is its own snapshot, and between requests the connection holds no read mark', async () => {
    const r = reader();
    expect(n(await r.read([{ sql: 'SELECT count(*) AS n FROM t' }]))).toBe(1000);
    db.prepare('INSERT INTO t (x) VALUES (?)').run(1001);
    // A write committed before the read is seen by it.
    expect(n(await r.read([{ sql: 'SELECT count(*) AS n FROM t' }]))).toBe(1001);
    // The kept connection is open, but no read transaction: a full checkpoint is not held back.
    const [cp] = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all() as Array<{ busy: number }>;
    expect(cp!.busy).toBe(0);
    expect(fs.statSync(`${file}-wal`).size).toBe(0);
    expect(r.state.running).toBe(true);
  });

  it('a failed read rejects every waiting request, ends the worker, refuses reads for the cooldown, then starts a new one', async () => {
    const r = reader({ cooldownMs: 200 });
    const bad = r.read([{ sql: 'SELECT nope FROM missing' }]);
    const queued = r.read([{ sql: 'SELECT 1 AS n' }]);
    await expect(bad).rejects.toThrow(/missing/);
    await expect(queued).rejects.toThrow(/missing/);
    expect(r.state).toMatchObject({ running: false, pending: 0, started: 1 });
    clock += 199;
    await expect(r.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow(/failed a moment ago/);
    clock += 1;
    expect(n(await r.read([{ sql: 'SELECT 1 AS n' }]))).toBe(1);
    expect(r.state).toMatchObject({ running: true, started: 2 });
  });

  it('a statement that asks for no rows on an error answers none, and the worker keeps serving', async () => {
    const r = reader();
    const [none, one] = await r.read([{ sql: 'SELECT nope FROM missing', emptyOnError: true }, { sql: 'SELECT 1 AS n' }]);
    expect(none).toEqual([]);
    expect(Number(one?.[0]?.n)).toBe(1);
    expect(r.state).toMatchObject({ running: true, started: 1 });
  });

  it('an FTS expression the parser rejects as the statement steps answers no rows, and the read still ends its transaction', async () => {
    const r = reader();
    const [bad, good, rows] = await r.read([
      { sql: 'SELECT rowid FROM f WHERE f MATCH ?', args: ['"unclosed'], emptyOnError: true },
      { sql: 'SELECT rowid FROM f WHERE f MATCH ?', args: ['crate'], emptyOnError: true },
      { sql: 'SELECT count(*) AS n FROM t' },
    ]);
    expect(bad).toEqual([]);
    expect(good).toHaveLength(1);
    expect(Number(rows?.[0]?.n)).toBe(1000);
    expect(checkpoint()).toBe(0);
    expect(r.state).toMatchObject({ running: true, started: 1 });
  });

  it('arguments that cannot cross to the worker fail that read alone: no deadline left armed, the worker keeps serving', async () => {
    const r = reader();
    await expect(r.read([{ sql: 'SELECT ? AS n', args: [() => 1] }], { deadlineMs: 100 })).rejects.toThrow();
    expect(r.state).toMatchObject({ running: true, pending: 0, started: 1 });
    expect(n(await r.read([{ sql: 'SELECT count(*) AS n FROM t' }]))).toBe(1000);
    expect(r.state).toMatchObject({ running: true, pending: 0, started: 1, coolingUntil: 0 });
  });

  it('a close during a read over a table lets the worker end that read and close its connection: no read mark is left', async () => {
    const r = reader();
    const slow = r.read([SLOW_TABLE]);
    await whileReading();
    r.close();
    await expect(slow).rejects.toThrow(/closed/);
    await r.ended();
    expect(checkpoint()).toBe(0);
    // Its connection is closed: once the file's own connection closes too, the process holds no
    // descriptor of it (SQLite keeps a closed connection's descriptor while another connection of the
    // process holds the file's locks), so nothing would keep a removed file's space.
    db.close();
    if (process.platform === 'linux') expect(fdsOnFile()).toBe(0);
  });

  it('a worker that cannot open the file rejects, and a new one starts after the cooldown', async () => {
    const r = reader({ cooldownMs: 100 });
    fs.renameSync(file, `${file}.moved`);
    try {
      await expect(r.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow();
      expect(r.state.running).toBe(false);
    } finally {
      fs.renameSync(`${file}.moved`, file);
    }
    await expect(r.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow(/failed a moment ago/);
    clock += 100;
    expect(n(await r.read([{ sql: 'SELECT count(*) AS n FROM t' }]))).toBe(1000);
    expect(r.state.started).toBe(2);
  });

  it('close rejects what waits and later reads; an idle worker is ended too', async () => {
    const r = reader();
    const slow = r.read([SLOW]);
    r.close();
    await expect(slow).rejects.toThrow(/closed/);
    await expect(r.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow(/closed/);
    expect(r.state.running).toBe(false);

    const idle = reader();
    await idle.read([{ sql: 'SELECT count(*) AS n FROM t' }]);
    idle.close();
    expect(idle.state.running).toBe(false);
    await expect(idle.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow(/closed/);
    // The worker closed its connection, said so, and exited.
    await idle.ended();
    expect(checkpoint()).toBe(0);
  });

  it('a worker ended at a deadline in the middle of a read over a table leaves no read mark once it has exited', async () => {
    // terminate() does not stop a statement in flight: the thread exits, and lets its read mark go,
    // only when the statement returns (a 2 s deadline over a 36 s statement: exited after 37.8 s).
    const r = reader();
    const slow = r.read([{ sql: 'SELECT count(*) AS n FROM t a, t b, (SELECT x FROM t LIMIT 60) c' }], { deadlineMs: 300 });
    await whileReading();
    await expect(slow).rejects.toThrow(/did not finish/);
    await r.ended();
    expect(checkpoint()).toBe(0);
  });

  it('an in-memory database is read in place', async () => {
    const mem = new Database(':memory:');
    try {
      const r = keptReader(mem);
      expect(Number((await r.read([{ sql: 'SELECT 41 + 1 AS n' }]))[0]?.[0]?.n)).toBe(42);
      expect(r.state.started).toBe(0);
      r.close();
    } finally {
      mem.close();
    }
  });

  it('a kept worker never keeps the process alive', async () => {
    const script = path.join(dir, 'unref.ts');
    const mod = path.resolve('src/lib/sqlite-read-worker.ts');
    const sqlite = path.resolve('src/lib/sqlite.ts');
    fs.writeFileSync(script, [
      `import Database from ${JSON.stringify(sqlite)};`,
      `import { keptReader } from ${JSON.stringify(mod)};`,
      `const db = new Database(${JSON.stringify(file)});`,
      'const r = keptReader(db);',
      "const rows = await r.read([{ sql: 'SELECT count(*) AS n FROM t' }]);",
      "console.log('read ' + rows[0][0].n);",
      '// Never closed: the process must still end.',
    ].join('\n'));
    // A process the worker kept alive would never end: execFile kills it at its timeout and rejects.
    const { stdout } = await promisify(execFile)(process.execPath, [script], { timeout: 20_000 });
    expect(stdout.trim()).toBe('read 1000');
  }, 30_000);
});
