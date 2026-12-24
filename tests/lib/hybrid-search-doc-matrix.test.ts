/**
 * The recall's matrix (doc-matrix.ts): a search never waits for it to be read again.
 *
 * Read whole inside the first search after its time was up, it made that search wait for tens of
 * thousands of cold pages (seconds on a machine short of memory), so most of the agents' searches
 * ended at their 2.5 s and ranked by keyword alone (2026-12-24).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import Database from '../../src/lib/sqlite.js';
import { createDocMatrix, DUE_MATRIX_WAIT_MS, matrixWaitMs, MATRIX_SLICE_DOCS, MATRIX_TTL_MS } from '../../src/lib/hybrid-search/doc-matrix.js';
import type { VecReader } from '../../src/lib/hybrid-search/doc-vec-cosine.js';
import { EMBED_WORKER_CONFIG_ENV } from '../../src/lib/hybrid-search/embedder.js';
import { serveSearchWorker, type SearchWorkerReply } from '../../src/lib/hybrid-search/search-worker-core.js';
import { makeTempDir } from './text-embed-index.js';

const REAL_WORKER = path.resolve(import.meta.dirname, '..', '..', 'src', 'lib', 'hybrid-search', 'embed-worker.ts');
const QUERY = Int8Array.from([127, 0, 0, 0]);
const NEAR = [127, 1, 0, 0];
const FAR = [0, 127, 0, 0];

let dir = '';
const dirOf = (): string => (dir ||= makeTempDir('wn-doc-matrix-'));
let child: ChildProcess | null = null;
afterEach(() => {
  vi.useRealTimers();
  child?.kill('SIGKILL');
  child = null;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  dir = '';
});

/** An index file of `docs` docs whose vectors are far from QUERY, but `near`'s. */
function indexFile(docs: number, near: number, name = 'index.sqlite'): string {
  const file = path.join(dirOf(), name);
  const db = new Database(file);
  db.exec('CREATE TABLE doc_vec (doc_id INTEGER NOT NULL, seq INTEGER NOT NULL, vec BLOB NOT NULL, PRIMARY KEY (doc_id, seq)) WITHOUT ROWID');
  const put = db.prepare('INSERT INTO doc_vec VALUES (?, ?, ?)');
  db.exec('BEGIN');
  for (let id = 1; id <= docs; id++) {
    put.run(id, 0, Buffer.from(id === near ? NEAR : FAR));
    put.run(id, 1, Buffer.from(NEAR)); // a later passage, which the recall never reads
  }
  db.exec('COMMIT');
  db.close();
  return file;
}
const setVec = (file: string, id: number, vec: number[]): void => {
  const db = new Database(file);
  db.prepare('INSERT OR REPLACE INTO doc_vec VALUES (?, 0, ?)').run(id, Buffer.from(vec));
  db.close();
};

/** `db` counting the statements it runs. */
function counted(file: string): { db: VecReader; reads: () => number; close(): void } {
  const db = new Database(file, { readonly: true });
  let n = 0;
  return {
    db: { prepare: (sql) => { const s = db.prepare(sql); return { all: (...p) => { n++; return s.all(...(p as never[])); } }; } },
    reads: () => n,
    close: () => db.close(),
  };
}

describe('the matrix', () => {
  it('past its time still answers, and the caller runs between two slices of the next read', async () => {
    let now = 1_000_000;
    const file = indexFile(MATRIX_SLICE_DOCS * 3, 7);
    const c = counted(file);
    const m = createDocMatrix(4, () => now);
    expect(m.ready()).toBe(false);
    expect(m.nearest(QUERY, 1)).toBeNull();
    await m.refresh(c.db, async () => {});
    expect(m.nearest(QUERY, 1)![0].docId).toBe(7);
    expect(m.due()).toBe(false);

    now += MATRIX_TTL_MS;
    setVec(file, 7, FAR);
    setVec(file, 9, NEAR);
    expect(m.due()).toBe(true);
    const before = c.reads();
    const during: number[] = [];
    const mostReads: number[] = [];
    let last = before;
    const again = m.refresh(c.db, async () => {
      mostReads.push(c.reads() - last);
      last = c.reads();
      during.push(m.nearest(QUERY, 1)![0].docId);
    });
    expect(m.refresh(c.db, async () => {})).toBe(again); // one read at a time
    await again;
    // One statement a slice, and the old matrix answered at every pause.
    expect(during).toEqual([7, 7, 7]);
    expect(Math.max(...mostReads)).toBe(1);
    expect(m.nearest(QUERY, 1)![0].docId).toBe(9);
    c.close();
  });

  it('a read of a file that was replaced meanwhile is dropped, and a failed one leaves the matrix held', async () => {
    let now = 0;
    const c = counted(indexFile(MATRIX_SLICE_DOCS * 2, 3));
    const m = createDocMatrix(4, () => now);
    const replaced = counted(indexFile(MATRIX_SLICE_DOCS * 2, 5, 'replaced.sqlite'));
    // Its connection is closed with it, as the worker does: the read ends without touching it, and does not fail.
    await m.refresh(replaced.db, async () => { m.forget(); replaced.close(); });
    expect(m.ready()).toBe(false);
    await m.refresh(c.db, async () => {});
    now += MATRIX_TTL_MS;
    await expect(m.refresh(c.db, async () => { throw new Error('stopping'); })).rejects.toThrow('stopping');
    expect(m.nearest(QUERY, 1)![0].docId).toBe(3);
    expect(m.due()).toBe(true);
    c.close();
  });
});

it('an answer never waits past its own time, and only a moment for a matrix that is due', () => {
  // The search box gives its semantic half 150 ms: the old matrix answers it in time.
  expect(matrixWaitMs(true, 1_050, 1_000)).toBe(50);
  expect(matrixWaitMs(true, 9_000, 1_000)).toBe(DUE_MATRIX_WAIT_MS);
  expect(matrixWaitMs(false, 9_000, 1_000)).toBe(8_000);
  expect(matrixWaitMs(false, 500, 1_000)).toBe(0);
  expect(matrixWaitMs(false, Infinity, 1_000)).toBeLessThan(2 ** 31);
});

describe('who reads it', () => {
  it('the vector worker answers from the one it holds, then reads it again', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const file = indexFile(20, 7);
    let ask!: (m: unknown) => void;
    const replies: SearchWorkerReply[] = [];
    serveSearchWorker({ on: (_e, l) => { ask = l; }, postMessage: (r) => { replies.push(r as SearchWorkerReply); } }, file, new SharedArrayBuffer(4));
    const recall = (id: number): number => {
      ask({ id, req: { op: 'recall', vec: QUERY, k: 1 } });
      const r = replies.at(-1) as { ok: boolean; answer: Array<{ docId: number }> };
      expect(r.ok).toBe(true);
      return r.answer[0].docId;
    };
    expect(recall(1)).toBe(7);
    setVec(file, 7, FAR);
    setVec(file, 9, NEAR);
    vi.setSystemTime(1_000_000 + MATRIX_TTL_MS);
    expect(recall(2)).toBe(7);
    let id = 3;
    await vi.waitFor(() => expect(recall(id++)).toBe(9));
    ask({ close: true });
  });

  /** The real worker with a made-up model library: every text embeds to QUERY. */
  function startWorker(dbPath: string): (job: object) => Promise<Record<string, unknown>> {
    const lib = path.join(dirOf(), 'library.mjs');
    fs.writeFileSync(lib, 'export const env = {};\nexport const pipeline = async () => async (texts) => ({ data: Float32Array.from(texts.flatMap(() => [1, 0, 0, 0])), dims: [texts.length, 4] });\n');
    const w = fork(REAL_WORKER, [], {
      execArgv: [], serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
      env: { ...process.env, [EMBED_WORKER_CONFIG_ENV]: JSON.stringify({ modelId: 'none', dims: 4, dbPath, moduleUrl: `file://${lib}`, lane: 'query' }) },
    });
    child = w;
    let id = 0;
    return (job) => new Promise((resolve) => {
      const mine = ++id;
      const on = (m: { id: number }): void => { if (m.id === mine) { w.off('message', on); resolve(m as never); } };
      w.on('message', on);
      w.send({ ...job, id: mine });
    });
  }

  it('the embed worker gives the vector without a recall when the first read outlasts the wait, and says so', async () => {
    // Each vector costs a count to 1,000, so the whole read takes far longer than the made-up library's load.
    const file = indexFile(MATRIX_SLICE_DOCS * 40, 7);
    const db = new Database(file);
    db.exec(`ALTER TABLE doc_vec RENAME TO stored;
      CREATE VIEW doc_vec AS SELECT doc_id, seq, CASE WHEN (WITH RECURSIVE c(n) AS (SELECT stored.doc_id UNION ALL SELECT n + 1 FROM c WHERE n < stored.doc_id + 1000) SELECT max(n) FROM c) > 0 THEN vec END AS vec FROM stored`);
    db.close();
    const ask = startWorker(file);
    // Its wait is over already: the vector comes, the recall is named missing, never "no neighbours".
    const first = await ask({ texts: ['q'], recallK: 1, recallBy: 0 });
    expect(first.buf).toBeInstanceOf(ArrayBuffer);
    expect(first).toMatchObject({ recall: [], recallMissing: true });
    const next = await ask({ texts: ['q'], recallK: 1, recallBy: Date.now() + 20_000 });
    expect(next.recallMissing).toBeUndefined();
    expect(next.recall).toMatchObject([{ docId: 7 }]);
  }, 30_000);

  it('the embed worker forgets the matrix of an index file that was replaced', async () => {
    const file = indexFile(20, 7);
    const ask = startWorker(file);
    expect((await ask({ texts: ['q'], recallK: 1 })).recall).toMatchObject([{ docId: 7 }]);
    fs.renameSync(indexFile(20, 9, 'rebuilt.sqlite'), file);
    expect((await ask({ texts: ['q'], recallK: 1 })).recall).toMatchObject([{ docId: 9 }]);
  }, 30_000);
});
