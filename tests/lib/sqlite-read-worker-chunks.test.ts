/**
 * readOffThread's `chunkRows` (sqlite-read-worker.ts): the worker sends the rows of one read
 * transaction in messages of at most that many rows, so the loop never takes one large message in a
 * single step (the task store's boot load, 2026-12-13: 35 MB as one message held the loop 81 to
 * 132 ms). The answer is the same as the one-message read: every query's rows, in order.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from '../../src/lib/sqlite.js';
import { readOffThread } from '../../src/lib/sqlite-read-worker.js';

let dir: string;
let db: Database;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-read-chunks-'));
  db = new Database(path.join(dir, 'rows.sqlite'));
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, label TEXT)');
  const add = db.prepare('INSERT INTO t (id, label) VALUES (?, ?)');
  // Test data past ASCII: an accented letter and two CJK characters.
  for (let i = 1; i <= 7; i++) add.run(i, `row ${i} \u00e9\u4e2d\u6587`);
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('readOffThread in parts', () => {
  const queries = [
    { sql: 'SELECT id, label FROM t ORDER BY id' },
    { sql: 'SELECT id FROM t WHERE id > ? ORDER BY id', args: [5] },
    { sql: 'SELECT id FROM t WHERE id > 99' },
  ];

  it('gives every query its rows in order, as the one-message read does', async () => {
    const whole = await readOffThread(db, queries);
    const parts = await readOffThread(db, queries, { chunkRows: 3 });

    expect(parts).toEqual(whole);
    expect(parts[0]).toHaveLength(7);
    expect(parts[0]![6]).toEqual({ id: 7, label: 'row 7 \u00e9\u4e2d\u6587' });
    expect(parts[1]).toEqual([{ id: 6 }, { id: 7 }]);
    expect(parts[2]).toEqual([]);
  });

  it('a read that fails in the worker still fails', async () => {
    await expect(readOffThread(db, [{ sql: 'SELECT nope FROM t' }], { chunkRows: 3 })).rejects.toThrow();
  });
});
