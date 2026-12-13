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
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    await idle.read([{ sql: 'SELECT 1 AS n' }]);
    idle.close();
    expect(idle.state.running).toBe(false);
    await expect(idle.read([{ sql: 'SELECT 1 AS n' }])).rejects.toThrow(/closed/);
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
