/**
 * readRowDigestsOffThread (sqlite-read-worker.ts): a worker reads every row of a statement and sends
 * only each row's key and digest (rowDigest over the named columns), so a caller that holds the rows
 * already (the task store's full compare) learns which differ without the rows crossing to its
 * thread. The worker's digest of a row is the loop's digest of the same values: the two run one
 * function (its source goes into the worker), checked here on every kind of value SQLite returns.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// A worker that answers with these messages instead of reading, when set (the parts a real one sent, one lost).
const fake = vi.hoisted(() => ({ messages: null as null | unknown[] }));
vi.mock('../../src/lib/sqlite.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/sqlite.js')>();
  return {
    ...actual,
    sqliteWorker: (...args: Parameters<typeof actual.sqliteWorker>) => {
      if (!fake.messages) return actual.sqliteWorker(...args);
      const worker = Object.assign(new EventEmitter(), { terminate: async () => 0 });
      const messages = fake.messages;
      setImmediate(() => { for (const m of messages) worker.emit('message', m); });
      return worker as unknown as ReturnType<typeof actual.sqliteWorker>;
    },
  };
});

import Database from '../../src/lib/sqlite.js';
import { readRowDigestsOffThread, rowDigest } from '../../src/lib/sqlite-read-worker.js';

const COLUMNS = ['id', 'label', 'n', 'r', 'b', 'note', 'not_a_column'];
const ROWS: unknown[][] = [
  // Test data past ASCII: an accented letter, two CJK characters, an emoji (a surrogate pair).
  ['a', 'row \u00e9\u4e2d\u6587 \u{1F600}', 1, 1.5, new Uint8Array([0, 1, 2]), null],
  ['b', '', 0, -0.25, null, 'b'],
  ['c', null, -7, 0.1 + 0.2, new Uint8Array([]), ''],
  ['d', '1', 2 ** 40, 3, null, 'x'.repeat(10_000)],
  ['e', 'swap', 5, 5.5, null, 'other'],
];

let dir: string;
let db: Database;

function fill(handle: Database): void {
  handle.exec('CREATE TABLE t (id TEXT PRIMARY KEY, label TEXT, n INTEGER, r REAL, b BLOB, note TEXT)');
  const add = handle.prepare('INSERT INTO t (id, label, n, r, b, note) VALUES (?, ?, ?, ?, ?, ?)');
  for (const row of ROWS) add.run(...(row as never[]));
}
const loopDigests = (handle: Database) => (handle.prepare('SELECT * FROM t ORDER BY id').all() as Record<string, unknown>[])
  .map((row) => rowDigest(COLUMNS.map((c) => (row[c] === undefined ? null : row[c]))));
const query = { sql: 'SELECT * FROM t ORDER BY id', key: 'id', columns: COLUMNS };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-read-digests-'));
  db = new Database(path.join(dir, 'rows.sqlite'));
  fill(db);
});

afterEach(() => {
  fake.messages = null;
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('readRowDigestsOffThread', () => {
  it('sends each row\'s key and the digest the loop makes of the same values, in parts, and nothing else', async () => {
    const read = await readRowDigestsOffThread(db, query, { chunkRows: 2 });

    expect(read.keys).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect([...read.digests]).toEqual(loopDigests(db));
    // The keys' characters and 8 bytes a digest: not the 10,000-character note.
    expect(read.bytes).toBe(5 + 5 * 8);
  });

  it('a database with no file of its own is read in place, to the same digests', async () => {
    const memory = new Database(':memory:');
    try {
      fill(memory);
      const read = await readRowDigestsOffThread(memory, query);
      expect(read.keys).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect([...read.digests]).toEqual([...(await readRowDigestsOffThread(db, query)).digests]);
    } finally { memory.close(); }
  });

  it('one changed value changes that row\'s digest only; values that differ by kind or by column differ', async () => {
    const before = await readRowDigestsOffThread(db, query);
    db.prepare("UPDATE t SET note = note || '!' WHERE id = 'd'").run();
    const after = await readRowDigestsOffThread(db, query);
    expect([...after.digests].map((d, i) => d === before.digests[i])).toEqual([true, true, true, false, true]);

    const d = (values: unknown[]) => rowDigest(values);
    expect(d(['1'])).not.toBe(d([1]));
    expect(d([''])).not.toBe(d([null]));
    expect(d(['ab', 'c'])).not.toBe(d(['a', 'bc']));
    expect(d(['a', 'b'])).not.toBe(d(['b', 'a']));
    expect(d([new Uint8Array([1])])).not.toBe(d(['\u0001']));
    expect(d([1, null])).not.toBe(d([1]));
    // Equal values (as === has them) are one digest.
    expect(d([0, 'x'])).toBe(d([-0, 'x']));
  });

  it('an answer that lost a part on the way is an error, never fewer rows', async () => {
    fake.messages = [
      { part: true, keys: ['a', 'b'], digests: new BigUint64Array([1n, 2n]) },
      { ok: true, count: 3 },
    ];

    await expect(readRowDigestsOffThread(db, query, { chunkRows: 2 })).rejects.toThrow(/lost rows on the way: 3 rows sent, 2 keys and 2 digests arrived/);
  });

  it('a read that fails in the worker still fails', async () => {
    await expect(readRowDigestsOffThread(db, { ...query, sql: 'SELECT nope FROM t' })).rejects.toThrow();
  });
});
