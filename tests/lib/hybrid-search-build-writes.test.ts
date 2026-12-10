/**
 * A search index built from empty writes a small multiple of what it ends up holding: rebuildAll
 * puts its documents in transactions of hundreds, and a caller that writes many documents of its
 * own (a sweep of every thread) puts them in one transaction a batch (index.db.transaction).
 *
 * 2026-12-10 on the maintainer's Mac: a server started on a copy of the data, which builds its
 * indexes from empty, wrote a 214 MB WAL for the thread index and a 327 MB one for the notes index,
 * each document a transaction of its own: a full-text segment a document, which the next few
 * merge and write again.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type Doc, type SearchIndex } from '../../src/lib/hybrid-search/index.js';

const DOCS = 1_500;
const WORDS_PER_DOC = 450;

/** A small deterministic generator: the same documents on every run. */
function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 0x1_0000_0000; };
}

function documents(): Doc[] {
  const next = generator(20261210);
  const vocabulary = Array.from({ length: 6_000 }, (_, i) => {
    let word = '';
    for (let n = 3 + (i % 6); n > 0; n--) word += 'abcdefghijklmnopqrstuvwxyz'[Math.floor(next() * 26)];
    return word;
  });
  // Common words come up far more often than rare ones, as in real text.
  const word = () => vocabulary[Math.floor(next() ** 3 * vocabulary.length)];
  return Array.from({ length: DOCS }, (_, i) => {
    const words: string[] = [];
    for (let n = 0; n < WORDS_PER_DOC; n++) words.push(word());
    return { kind: 'note', ref: `note-${i}`, title: `${word()} ${word()} ${i}`, note: words.join(' '), identifiers: [`id-${i}`], updatedAt: 1_700_000_000_000 + i };
  });
}

let dir = '';
let index: SearchIndex | null = null;

function open(name: string): SearchIndex {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-search-build-'));
  index = createSearchIndex({ dbPath: path.join(dir, name) });
  // No checkpoint moves the WAL's start back: its length is every byte written to it.
  index.db.pragma('wal_autocheckpoint = 0');
  index.db.pragma('wal_checkpoint(TRUNCATE)');
  return index;
}

/** The WAL bytes written since open(), and the index file's size once they are all in it. */
function written(i: SearchIndex, name: string): { walBytes: number; indexBytes: number } {
  const walBytes = fs.statSync(path.join(dir, `${name}-wal`)).size;
  i.db.pragma('wal_checkpoint(TRUNCATE)');
  return { walBytes, indexBytes: fs.statSync(path.join(dir, name)).size };
}

afterEach(() => {
  try { index?.close(); } catch { /* already closed */ }
  index = null;
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

describe('a search index built from empty', () => {
  const docs = documents();

  it('rebuildAll writes a small multiple of the index it ends with', async () => {
    const i = open('rebuild.sqlite');
    await i.rebuildAll(docs);
    const { walBytes, indexBytes } = written(i, 'rebuild.sqlite');
    // eslint-disable-next-line no-console
    console.log(`search index rebuildAll: ${DOCS} docs, index ${(indexBytes / 1e6).toFixed(1)} MB, WAL written ${(walBytes / 1e6).toFixed(1)} MB (${(walBytes / indexBytes).toFixed(1)}x)`);
    expect(i.stats().docs).toBe(DOCS);
    expect(walBytes).toBeLessThan(4 * indexBytes);
  }, 240_000);

  it('documents written 50 to a transaction write a fraction of what one transaction a document writes', () => {
    const each = open('each.sqlite');
    for (const doc of docs) each.upsert(doc);
    const one = written(each, 'each.sqlite');
    each.close();
    fs.rmSync(dir, { recursive: true, force: true });

    const batched = open('batched.sqlite');
    for (let at = 0; at < docs.length; at += 50) {
      batched.db.transaction(() => { for (const doc of docs.slice(at, at + 50)) batched.upsert(doc); })();
    }
    const many = written(batched, 'batched.sqlite');
    // eslint-disable-next-line no-console
    console.log(`search index upserts: one a transaction ${(one.walBytes / 1e6).toFixed(1)} MB (${(one.walBytes / one.indexBytes).toFixed(1)}x), 50 a transaction ${(many.walBytes / 1e6).toFixed(1)} MB (${(many.walBytes / many.indexBytes).toFixed(1)}x)`);
    expect(batched.stats().docs).toBe(DOCS);
    expect(many.walBytes).toBeLessThan(one.walBytes / 2);
    expect(many.walBytes).toBeLessThan(7 * many.indexBytes);
  }, 240_000);
});
