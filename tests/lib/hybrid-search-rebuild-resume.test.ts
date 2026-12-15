/**
 * A full rebuild or a re-tokenize that stops halfway is done again by the next start, never left
 * half done for good (src/lib/hybrid-search/writer.ts rebuildAll, db.ts openSearchDb).
 *
 * Why (2026-12-15): a write refused at BEGIN for another connection's lock (db.ts
 * SEARCH_BEGIN_WAIT_MS) can stop either one partway. A rebuild had already emptied the index, and
 * the next start found it "not empty" (some docs) and only swept the files, so the tasks and
 * sessions it had not reached yet stayed out. A re-tokenize had its version stamped before it ran,
 * so the next open saw the stamp and the full-text layer stayed short.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { getMeta, openSearchDb, setMeta } from '../../src/lib/hybrid-search/db.js';
import { TOKENIZER_VERSION } from '../../src/lib/hybrid-search/tokenizer.js';
import type { Doc } from '../../src/lib/hybrid-search/writer.js';

const dirs: string[] = [];
const indexes: SearchIndex[] = [];

afterEach(() => {
  for (const index of indexes.splice(0)) index.close();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function file(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wn-search-rebuild-resume-'));
  dirs.push(dir);
  return path.join(dir, 'search.sqlite');
}

function open(dbPath: string): SearchIndex {
  const index = createSearchIndex({ dbPath, kinds: { note: { weight: 1 } } });
  indexes.push(index);
  return index;
}

const notes = (n: number): Doc[] => Array.from({ length: n }, (_, i) => ({
  kind: 'note', ref: `n${i}`, title: `lantern ${i}`, note: `the harbour lantern number ${i}`, updatedAt: i + 1,
}));

describe('a rebuild that stops halfway', () => {
  it('reads as no index until a rebuild finishes, so the next start builds it again', async () => {
    const index = open(file());
    await index.rebuildAll(notes(3));
    expect(index.hasDocs()).toBe(true);

    // A source that fails after the first batch of 500: those are written, the rest never are.
    async function* failing(): AsyncIterable<Doc> {
      yield* notes(600).slice(0, 501);
      throw new Error('the source failed');
    }
    await expect(index.rebuildAll(failing())).rejects.toThrow('the source failed');
    expect(index.docCounts().docs).toBe(500);
    expect(index.hasDocs()).toBe(false);

    await index.rebuildAll(notes(600));
    expect(index.hasDocs()).toBe(true);
    expect(index.docCounts().docs).toBe(600);
  });
});

describe('a re-tokenize at the open', () => {
  it('stamps its versions only once it is done: an open that did not re-tokenize leaves it to the next', () => {
    const dbPath = file();
    const first = open(dbPath);
    first.upsert(notes(1)[0]!);
    first.close();
    indexes.splice(0);

    // A tokenizer bump since the file was written.
    const raw = openSearchDb({ dbPath, tokenizerVersion: TOKENIZER_VERSION });
    setMeta(raw.db, 'tokenizer_version', 'old');
    raw.db.close();

    // An open that drops the full-text layer but does not re-tokenize (openSearchDb alone, as a
    // second process does) leaves the old stamp: the next open re-tokenizes.
    const bare = openSearchDb({ dbPath, tokenizerVersion: TOKENIZER_VERSION });
    expect(bare.needsReindex).toBe(true);
    expect(getMeta(bare.db, 'tokenizer_version')).toBe('old');
    bare.db.close();

    const index = open(dbPath);
    expect(index.search('lantern').map((h) => h.ref)).toEqual(['n0']);
    expect(getMeta(index.db, 'tokenizer_version')).toBe(String(TOKENIZER_VERSION));
  });
});
