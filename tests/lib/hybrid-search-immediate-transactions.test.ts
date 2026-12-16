/**
 * A write transaction on the search index's connection begins IMMEDIATE and does not wait for
 * the lock at BEGIN (src/lib/hybrid-search/db.ts openSearchDb, SEARCH_BEGIN_WAIT_MS; the
 * connection option beginBusyTimeoutMs in src/lib/sqlite.ts): while another connection holds the
 * write lock, it fails at once, having read and written nothing, and its caller takes it again.
 *
 * Why not halfway: a deferred transaction takes the write lock at its first write, where SQLite
 * does not wait, so it was refused there with "database is locked" (the Mac's server log of
 * 2026-12-14: two vector backfill batches and three session syncs). Why not wait at BEGIN, as the
 * task store does (tests/core/task-store-immediate-transactions.test.ts): these writes run on the
 * server's event loop, and a wait there is up to the 5 s busy timeout of the loop, where a write
 * put off costs only a few seconds of staleness of a rebuildable index. An earlier version of this
 * file pinned the wait ("waits for the lock and commits"); the case below pins the opposite.
 *
 * A worker thread holds the write lock until this thread lets it go, and for HOLD_MS more (the lock
 * holder of the task store's test), so a write that waited at BEGIN would wait out the whole busy
 * timeout. A refusal is judged twice: its wall time against the same writes timed with no lock on
 * this machine (timeBase; a wait would be the 5 s busy timeout), and the loop thread's CPU against
 * the loop budget. The class guard: a transaction any later change writes on the connection fails
 * at BEGIN too.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { createWriter } from '../../src/lib/hybrid-search/writer.js';
import { LOOP_SQLITE_BUDGET_MS } from '../../src/core/sqlite-loop-budget.js';
import { eventually, loopHoldMs, timeBase, workClockMs } from '../helpers/wall-clock-cures.js';
import { drainBackfill, expectedRows, makeTempDir, openTextIndex, paragraphs, passagesOfDoc, vecRows, type TextIndexHandle } from './text-embed-index.js';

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

/** The holder lets go HOLD_MS from now. */
function aboutToWrite(holder: Holder): void {
  Atomics.store(holder.go, 0, 1);
  Atomics.notify(holder.go, 0);
}

/** Let the holder go and wait until it has. */
async function release(h: Holder): Promise<void> {
  aboutToWrite(h);
  await h.released;
  await h.worker.terminate();
}

/**
 * `call` runs on this thread and throws "database is locked" without waiting: its wall time is of
 * the order of `base` (writes timed with no lock), where a wait at BEGIN is the busy timeout, and it
 * holds the loop thread's CPU for less than the loop budget.
 */
function refusedAtOnce(call: () => unknown, base: number): void {
  const cpu0 = workClockMs();
  const t0 = performance.now();
  expect(call).toThrow(/database is locked/);
  const took = performance.now() - t0;
  const cpu = workClockMs() - cpu0;
  expect(took).toBeLessThan(40 * base);
  expect(cpu).toBeLessThan(LOOP_SQLITE_BUDGET_MS); // wall-clock-ok: the loop thread's own CPU clock (workClockMs), not wall time
}

/** Every write of writeAll, timed on a third index that never meets the lock. */
function timedWrites(): () => void {
  const timing = open();
  return () => writeAll(timing.index, timing.docId);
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

/** Every write a sync, a sweep, a copy and the backfill make, on `index`. */
function writeAll(index: SearchIndex, docId: number): void {
  const writer = createWriter(index.db);
  index.upsert({ kind: 'note', ref: 'n1', title: 'after', note: 'the second body', updatedAt: 2 });
  writer.writeVectors(docId, [Int8Array.from([1, 2, 3, 4])], hashOf(index, docId));
  index.upsert({ kind: 'note', ref: 'n2', title: 'two', note: 'another body', updatedAt: 3 });
  const two = (index.db.prepare(`SELECT id FROM doc WHERE ref = 'n2'`).get() as { id: number }).id;
  writer.writeVectorsResumable(two, new Map([[0, Int8Array.from([4, 3, 2, 1])]]), 1, hashOf(index, two));
  index.replica.importDocs([{
    kind: 'note', ref: 'copied', title: 'copied', summary: '', note: 'from the source', meta: '', updatedAt: 3,
    hash: 'source-hash', idents: [], vectors: [], tag: 't1',
  }]);
  index.remove('note', 'n2');
}

const state = (index: SearchIndex) => ({
  docs: index.db.prepare('SELECT kind, ref, title, note, updated_at FROM doc ORDER BY ref').all(),
  vecs: index.db.prepare('SELECT d.ref, v.seq, v.vec FROM doc_vec v JOIN doc d ON d.id = v.doc_id ORDER BY d.ref, v.seq').all(),
});

describe('a search index write while another connection holds the write lock', () => {
  it('each write fails at BEGIN within the loop budget, changes nothing, is counted; the same writes then succeed as if none had failed', async () => {
    const { index, file, docId } = open();
    const writer = createWriter(index.db);
    const before = state(index);
    const base = await timeBase(timedWrites());
    holder = await holdWriteLock(file);
    refusedAtOnce(() => index.upsert({ kind: 'note', ref: 'n1', title: 'after', note: 'the second body', updatedAt: 2 }), base);
    refusedAtOnce(() => writer.writeVectors(docId, [Int8Array.from([1, 2, 3, 4])], hashOf(index, docId)), base);
    refusedAtOnce(() => writer.writeVectorsResumable(docId, new Map([[0, Int8Array.from([4, 3, 2, 1])]]), 1, hashOf(index, docId)), base);
    refusedAtOnce(() => index.remove('note', 'n1'), base);
    refusedAtOnce(() => index.replica.importDocs([{
      kind: 'note', ref: 'copied', title: 'copied', summary: '', note: 'from the source', meta: '', updatedAt: 3,
      hash: 'source-hash', idents: [], vectors: [], tag: 't1',
    }]), base);
    expect(index.beginBusyRefusals()).toBe(5);
    expect(state(index)).toEqual(before);
    // The connection's own busy timeout is back after each refusal (reads and the statements inside
    // a transaction wait by it; a single write outside one is capped too: search-index-lock-window).
    expect(Number(index.db.pragma('busy_timeout', { simple: true }))).toBe(5000);
    await release(holder);
    holder = null;

    // The next round: the same writes succeed, and the index is what one that never met the lock holds.
    writeAll(index, docId);
    const control = open();
    writeAll(control.index, control.docId);
    expect(state(index)).toEqual(state(control.index));
  });

  it('any transaction a later change writes on the connection fails at BEGIN too (the class guard)', async () => {
    const { index, file } = open();
    const base = await timeBase(timedWrites());
    holder = await holdWriteLock(file);
    const run = index.db.transaction(() => {
      index.db.prepare('SELECT COUNT(*) AS n FROM doc').get();
      index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
    });
    refusedAtOnce(run, base);
    expect(title(index)).toBe('before');
    await release(holder);
    holder = null;
    run();
    expect(title(index)).toBe('after');
  });

  it('the vector backfill waits for the lock off the loop and writes every vector it computed', async () => {
    const dir = makeTempDir('wn-search-immediate-backfill-');
    dirs.push(dir);
    const h: TextIndexHandle = openTextIndex(dir, { holdMs: 100 });
    try {
      const doc = { kind: 'task', ref: 'locked', title: 'written under a lock', note: paragraphs('w', 6), updatedAt: 1 };
      const { docId } = h.index.upsert(doc);
      expect(passagesOfDoc(doc).length).toBeGreaterThan(3);
      const run = drainBackfill(h.index);
      // The lock is taken once the worker is at work on the doc (its vectors are written after
      // its last passage), waited on by the work, not a clock.
      for (let i = 0; i < 800 && h.embedded().length < 1; i++) await new Promise((r) => setTimeout(r, 25));
      const lock = await holdWriteLock(h.dbPath);
      const hold = loopHoldMs();
      // Held until the batch's write was refused at BEGIN more than 30 times (seen from this loop,
      // which turns while the write waits), then HOLD_MS more: past the 30 tries (3 s) after which the
      // batch used to fail and the vectors it had computed were thrown away, and never past the
      // window on a slow machine.
      await eventually('a vector write refused at BEGIN 31 times', () => h.index.beginBusyRefusals() > 30);
      aboutToWrite(lock);
      await lock.released;
      await run;
      const heldMost = hold.stop();
      await lock.worker.terminate();
      // No turn of the loop held it for the loop budget: the wait for the lock was between turns.
      expect(heldMost).toBeLessThan(LOOP_SQLITE_BUDGET_MS); // wall-clock-ok: loopHoldMs reads the loop thread's CPU clock
      expect(vecRows(h.index, docId)).toEqual(expectedRows(passagesOfDoc(doc)));
      // Each passage was embedded once: nothing computed was thrown away for the lock.
      expect(h.embedded()).toHaveLength(passagesOfDoc(doc).length);
    } finally {
      await h.close();
    }
  });

  it('a busy error inside the body, after the BEGIN went through, is the body\'s: not counted as refused at BEGIN', async () => {
    const { index } = open();
    // Another file, locked by a worker: the body's write to it fails with "database is locked".
    const other = open();
    holder = await holdWriteLock(other.file);
    other.index.db.pragma('busy_timeout = 0');
    const run = index.db.transaction(() => {
      index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
      other.index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
    });
    expect(run).toThrow(/database is locked/);
    expect(index.beginBusyRefusals()).toBe(0);
    expect(title(index)).toBe('before');
    // The body ran with the connection's own busy timeout, and it is still that.
    expect(Number(index.db.pragma('busy_timeout', { simple: true }))).toBe(5000);
  });

  it('self-check: a deferred transaction is refused halfway there (after its read), the failure this change moves to BEGIN', async () => {
    const { index, file } = open();
    holder = await holdWriteLock(file);
    let read = false;
    const run = index.db.transaction(() => {
      index.db.prepare('SELECT COUNT(*) AS n FROM doc').get();
      read = true;
      index.db.prepare(`UPDATE doc SET title = 'after' WHERE ref = 'n1'`).run();
    });
    aboutToWrite(holder);
    expect(() => run.deferred()).toThrow(/database is locked/);
    expect(read).toBe(true);
    expect(title(index)).toBe('before');
  });
});
