/**
 * Every transaction on the search index's connection begins IMMEDIATE (src/lib/hybrid-search/db.ts
 * openSearchDb): one that reads and then writes is never refused because another connection holds
 * the write lock for a moment.
 *
 * A deferred transaction takes the write lock at its first write, and SQLite does not wait there
 * (busy_timeout is not asked once a transaction is open): "database is locked", at once. The Mac's
 * server log of 2026-12-14 has two vector backfill batches and three session syncs refused that
 * way. The same class was fixed for the task store (tests/core/task-store-immediate-transactions.test.ts),
 * whose lock holder this test copies: a worker thread holds the write lock until this thread has
 * said it is about to write, and for a moment more.
 *
 * The last case is the class guard: a transaction written anywhere on the connection (here a new
 * one, as a later change would add) waits too, so a new writer cannot bring the refusal back.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { createWriter } from '../../src/lib/hybrid-search/writer.js';

const HOLD_MS = 1_500;
const LOCK_HOLDER = String.raw`
const { parentPort, workerData } = require('node:worker_threads')
const { Database } = require('bun:sqlite')
const db = new Database(workerData.file, { readwrite: true, create: false })
db.exec('PRAGMA busy_timeout = 5000')
db.exec('BEGIN IMMEDIATE')
parentPort.postMessage('locked')
const go = new Int32Array(workerData.go)
Atomics.wait(go, 0, 0)
Atomics.wait(go, 1, 0, workerData.holdMs)
db.exec('COMMIT')
db.close()
parentPort.postMessage('released')
`;

interface Holder { go: Int32Array; released: Promise<void>; worker: Worker }

async function holdWriteLock(file: string): Promise<Holder> {
  const shared = new SharedArrayBuffer(8);
  const worker = new Worker(LOCK_HOLDER, { eval: true, workerData: { file, go: shared, holdMs: HOLD_MS } });
  let locked!: () => void;
  let released!: () => void;
  const isLocked = new Promise<void>((resolve) => { locked = resolve; });
  const isReleased = new Promise<void>((resolve) => { released = resolve; });
  const failed = new Promise<never>((_, reject) => { worker.once('error', reject); });
  worker.on('message', (m) => { if (m === 'locked') locked(); if (m === 'released') released(); });
  await Promise.race([isLocked, failed]);
  return { go: new Int32Array(shared), released: Promise.race([isReleased, failed]), worker };
}

/** This thread is about to write: the holder lets go HOLD_MS from now. */
function aboutToWrite(holder: Holder): void {
  Atomics.store(holder.go, 0, 1);
  Atomics.notify(holder.go, 0);
}

const dirs: string[] = [];
const indexes: SearchIndex[] = [];
let holder: Holder | null = null;

afterEach(async () => {
  if (holder) {
    aboutToWrite(holder);
    await holder.released;
    await holder.worker.terminate();
    holder = null;
  }
  for (const index of indexes.splice(0)) index.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function open(): { index: SearchIndex; file: string; docId: number } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-immediate-'));
  dirs.push(dir);
  const file = path.join(dir, 'search.sqlite');
  const index = createSearchIndex({ dbPath: file, kinds: { note: { weight: 1 } } });
  indexes.push(index);
  const { docId } = index.upsert({ kind: 'note', ref: 'n1', title: 'before', note: 'the first body', updatedAt: 1 });
  return { index, file, docId };
}

const title = (index: SearchIndex): string =>
  (index.db.prepare(`SELECT title FROM doc WHERE ref = 'n1'`).get() as { title: string }).title;
const hashOf = (index: SearchIndex, docId: number): string =>
  (index.db.prepare('SELECT hash FROM doc WHERE id = ?').get(docId) as { hash: string }).hash;

describe('a search index transaction that reads then writes while another connection holds the write lock', () => {
  it('an upsert that changes a doc waits for the lock and commits (the session sync\'s write)', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    aboutToWrite(holder);
    expect(index.upsert({ kind: 'note', ref: 'n1', title: 'after', note: 'the second body', updatedAt: 2 }).changed).toBe(true);
    expect(title(index)).toBe('after');
  });

  it('a vector write (the backfill\'s, both kinds) waits for the lock and commits', async () => {
    const { index, file, docId } = open();
    const writer = createWriter(index.db);
    holder = await holdWriteLock(file);
    aboutToWrite(holder);
    expect(writer.writeVectors(docId, [Int8Array.from([1, 2, 3, 4])], hashOf(index, docId))).toBe(true);
    expect(writer.writeVectorsResumable(docId, new Map([[0, Int8Array.from([4, 3, 2, 1])]]), 1, hashOf(index, docId)))
      .toEqual({ complete: true });
    expect((index.db.prepare('SELECT COUNT(*) AS n FROM doc_vec WHERE doc_id = ?').get(docId) as { n: number }).n).toBe(1);
  });

  it('a remove and a copy\'s import wait for the lock and commit', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    aboutToWrite(holder);
    index.replica.importDocs([{
      kind: 'note', ref: 'copied', title: 'copied', summary: '', note: 'from the source', meta: '', updatedAt: 3,
      hash: 'source-hash', idents: [], vectors: [], tag: 't1',
    }]);
    expect(index.remove('note', 'n1')).toBe(true);
    expect(index.db.prepare(`SELECT ref FROM doc ORDER BY ref`).all()).toEqual([{ ref: 'copied' }]);
  });

  it('any transaction a later change writes on the connection waits too (the class guard)', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    const run = index.db.transaction(() => {
      index.db.prepare('SELECT COUNT(*) AS n FROM doc').get();
      index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
    });
    aboutToWrite(holder);
    run();
    expect(title(index)).toBe('after');
  });

  it('self-check: a deferred transaction is refused at once there, so the cases above do test the kind of BEGIN', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    const run = index.db.transaction(() => {
      index.db.prepare('SELECT COUNT(*) AS n FROM doc').get();
      index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
    });
    aboutToWrite(holder);
    expect(() => run.deferred()).toThrow(/database is locked/);
    expect(title(index)).toBe('before');
  });
});
