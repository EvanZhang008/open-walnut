/**
 * Stored typos: the right spellings of the words a person mistyped in text a caller stores
 * (2026-11-19: a task written "permisison" was missed by a search for "permission"). The query
 * side fixes only its own typos, so the index names the fix for the caller to store beside it.
 * Its vocabulary reads run on a worker thread (src/lib/hybrid-search/stored-typos.ts): on the loop
 * they held every route for up to 1.5 s a call on a large index (2026-12-12).
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { _vocabReadsForTesting } from '../../src/lib/hybrid-search/stored-typos.js';
import { setSqliteCallObserver } from '../../src/lib/sqlite.js';

const opened: SearchIndex[] = [];
const dirs: string[] = [];
afterEach(() => {
  setSqliteCallObserver(null);
  for (const i of opened) { try { i.close(); } catch { /* closed */ } }
  opened.length = 0;
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});

function newIndex(dbPath = ':memory:'): SearchIndex {
  const index = createSearchIndex({ dbPath, kinds: { task: { weight: 1 } } });
  opened.push(index);
  for (let i = 0; i < 30; i++) {
    index.upsert({ kind: 'task', ref: `v-${i}`, title: `Quorvane permission ledger courier ${i}`, updatedAt: Date.parse('2026-01-01') });
  }
  return index;
}

function fileIndex(): { index: SearchIndex; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-typos-'));
  dirs.push(dir);
  const file = path.join(dir, 'search.sqlite');
  return { index: newIndex(file), file };
}

describe('stored typos', () => {
  it('names the common spelling one edit away, and nothing for words spelled right', async () => {
    const index = newIndex();
    const { fixes, complete } = await index.spellingCorrections('the quorvade step and the permisson for ledger');
    expect(complete).toBe(true);
    expect(fixes.sort()).toEqual(['permission', 'quorvane']);
    expect((await index.spellingCorrections('ledger courier permission')).fixes).toEqual([]);
  });

  it('reads the vocabulary of an index with a file on a worker thread, never on the caller\'s', async () => {
    const { index } = fileIndex();
    const here: string[] = [];
    setSqliteCallObserver({ begin: () => null, end: (source) => { here.push(source); } });
    const reads = _vocabReadsForTesting();
    const { fixes, complete } = await index.spellingCorrections('the quorvade step, the permisson, the ledgre and the couirer');
    setSqliteCallObserver(null);
    expect(complete).toBe(true);
    expect(fixes.sort()).toEqual(['courier', 'ledger', 'permission', 'quorvane']);
    // The counts and the neighbours were read (on the worker)...
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
    // ...and nothing of the vocabulary on this thread: only the kept verdicts' small reads and writes.
    expect(here.filter((sql) => /hybrid_search_vocab|MATCH/i.test(sql))).toEqual([]);
  });

  // 2026-11-25: the server restarted every few minutes and looked every word up again (about 600
  // vocabulary lookups a rare word): 55 s of held loop in 3.5 hours of stall profiles.
  it('a restart keeps what it learned within the hour: no word is looked up again', async () => {
    const { index: first, file } = fileIndex();
    const text = 'the quorvade step and the permisson for ledger';
    expect((await first.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
    first.close();
    const again = createSearchIndex({ dbPath: file, kinds: { task: { weight: 1 } } });
    opened.push(again);
    const reads = _vocabReadsForTesting();
    expect((await again.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
    expect(_vocabReadsForTesting()).toBe(reads);
    // A rebuild changes the vocabulary: the kept verdicts go with it.
    await again.rebuildAll([]);
    expect(again.db.prepare('SELECT COUNT(*) AS n FROM spelling_fix').get()).toEqual({ n: 0 });
  });

  it('a word in more docs than the rule\'s bound is spelled right, whatever its neighbours', async () => {
    // "ledgers" is one edit from "ledger" (30 docs), but it is itself in 120: a word, not a typo.
    const index = newIndex();
    for (let i = 0; i < 120; i++) index.upsert({ kind: 'task', ref: `l-${i}`, title: `ledgers ${i}`, updatedAt: Date.parse('2026-01-01') });
    expect((await index.spellingCorrections('ledgers')).fixes).toEqual([]);
  });
});
