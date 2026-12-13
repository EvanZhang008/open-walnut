/**
 * A copy's stamps (src/lib/hybrid-search/replica.ts, read through index.ts stampsOffLoop): read on the
 * index's kept reader, never on the loop, with each stamp's kind and ref from the doc_head index
 * rather than the doc's row (a long body a page). A host server reads them all after each start, on
 * cold pages: on the loop that held its loop seconds in every 5 s (2026-12-13).
 *
 * Pinned: the same rows as the read here, through doc_head; an empty copy; a handle closed while a
 * read waits (the read rejects as closed, it is not read here); a worker that cannot open the file
 * (the read is done here, the same rows).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { replicaTags, replicaTagsOf, replicaTagsQuery } from '../../src/lib/hybrid-search/replica.js';
import { DOC_HEAD } from '../../src/lib/hybrid-search/db.js';
import { buildLateIndexesNow, hasIndex } from '../../src/lib/sqlite-late-index.js';
import { _keptWorkersStartedForTesting, ReaderClosedError } from '../../src/lib/sqlite-read-worker.js';

let dir = '';
let index: SearchIndex | null = null;

afterEach(() => {
  try { index?.close(); } catch { /* closed */ }
  index = null;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

/** A copy on a file: `docs` docs, every third one unstamped (written here), the late indexes built. */
async function openCopy(docs: number): Promise<SearchIndex> {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-replica-stamps-'));
  index = createSearchIndex({ dbPath: path.join(dir, 'search-replica.sqlite') });
  for (let i = 1; i <= docs; i++) {
    index.upsert({ kind: i % 2 ? 'task' : 'session', ref: `ref-${i}`, title: `Doc ${i}`, note: 'a long body '.repeat(400), updatedAt: i });
  }
  const ids = (index.db.prepare('SELECT id FROM doc ORDER BY id').all() as Array<{ id: number }>).map((r) => r.id);
  const stamp = index.db.prepare('INSERT INTO replica_tag (doc_id, tag) VALUES (?, ?)');
  for (const id of ids) if (id % 3 !== 0) stamp.run(id, `h${id}v`);
  await buildLateIndexesNow();
  return index;
}

describe('a copy\'s stamps, read off the loop', () => {
  it('the same rows as a read here, from the doc_head index, on the kept reader', async () => {
    const idx = await openCopy(120);
    expect(hasIndex(idx.db, DOC_HEAD)).toBe(true);
    const q = replicaTagsQuery(idx.db, 0, 50);
    const plan = (idx.db.prepare(`EXPLAIN QUERY PLAN ${q.sql}`).all(...q.args) as Array<{ detail: string }>).map((r) => r.detail).join('; ');
    expect(plan).toMatch(/COVERING INDEX doc_head/);
    const started = _keptWorkersStartedForTesting();
    // The full pass as the store reads it: slices in id order.
    const all = [];
    for (let after = 0; ;) {
      const rows = await idx.replica.tags(after, 50);
      if (rows.length === 0) break;
      all.push(...rows);
      after = rows[rows.length - 1]!.id;
    }
    expect(all).toEqual(replicaTags(idx.db, 0, 1_000));
    expect(all).toHaveLength(80);
    const some = [1, 2, 3, 50, 99, 999_999];
    expect((await idx.replica.tagsOf(some)).sort((a, b) => a.id - b.id)).toEqual(replicaTagsOf(idx.db, some).sort((a, b) => a.id - b.id));
    // Read on a worker (the handle's one kept reader).
    expect(_keptWorkersStartedForTesting() - started).toBe(1);
  });

  it('an empty copy: no stamps, none of any id', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-replica-stamps-'));
    index = createSearchIndex({ dbPath: path.join(dir, 'search-replica.sqlite') });
    expect(await index.replica.tags(0, 50)).toEqual([]);
    expect(await index.replica.tagsOf([])).toEqual([]);
    expect(await index.replica.tagsOf([1, 2])).toEqual([]);
  });

  it('a handle closed while a read waits: the read rejects as closed, and nothing is read here', async () => {
    const idx = await openCopy(30);
    const read = idx.replica.tags(0, 50);
    idx.close();
    index = null;
    await expect(read).rejects.toBeInstanceOf(ReaderClosedError);
    await expect(idx.replica.tagsOf([1])).rejects.toBeInstanceOf(ReaderClosedError);
  });

  it('a worker that cannot open the file: the stamps are read here, the same rows', async () => {
    const idx = await openCopy(30);
    const expected = replicaTags(idx.db, 0, 50);
    // The handle keeps its open file; a new connection (the worker's) finds none at the path.
    const file = path.join(dir, 'search-replica.sqlite');
    fs.renameSync(file, `${file}.moved`);
    try {
      expect(await idx.replica.tags(0, 50)).toEqual(expected);
    } finally {
      fs.renameSync(`${file}.moved`, file);
    }
  });
});
