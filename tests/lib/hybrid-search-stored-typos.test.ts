/**
 * Stored typos: the right spellings of the words a person mistyped in text a caller stores
 * (2026-11-19: a task written "permisison" was missed by a search for "permission"). The query
 * side fixes only its own typos, so the index names the fix for the caller to store beside it.
 * Its vocabulary reads run on a worker thread (src/lib/hybrid-search/stored-typos.ts): on the loop
 * they held every route for up to 1.5 s a call on a large index (2026-12-12).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { _onSaveChunkForTesting, _resetSpellingFailuresForTesting, _vocabReadsForTesting, forgetSpellingCorrections } from '../../src/lib/hybrid-search/stored-typos.js';
import { setSqliteCallObserver } from '../../src/lib/sqlite.js';

const opened: SearchIndex[] = [];
const dirs: string[] = [];
afterEach(() => {
  setSqliteCallObserver(null);
  _onSaveChunkForTesting(null);
  for (const i of opened) { try { i.close(); } catch { /* closed */ } }
  opened.length = 0;
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});

function newIndex(dbPath = ':memory:', logger?: Parameters<typeof createSearchIndex>[0]['logger']): SearchIndex {
  const index = createSearchIndex({ dbPath, kinds: { task: { weight: 1 } }, logger });
  opened.push(index);
  for (let i = 0; i < 30; i++) {
    index.upsert({ kind: 'task', ref: `v-${i}`, title: `Quorvane permission ledger courier ${i}`, updatedAt: Date.parse('2026-01-01') });
  }
  return index;
}

function fileIndex(logger?: Parameters<typeof createSearchIndex>[0]['logger']): { index: SearchIndex; file: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stored-typos-'));
  dirs.push(dir);
  const file = path.join(dir, 'search.sqlite');
  return { index: newIndex(file, logger), file };
}

/** `n` docs holding `word`. */
function holding(index: SearchIndex, word: string, n: number): void {
  for (let i = 0; i < n; i++) index.upsert({ kind: 'task', ref: `${word}-${i}`, title: `${word} ${i}`, updatedAt: Date.parse('2026-01-01') });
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

  // A word's own count stops at one past the bound (a common word's whole posting list is never
  // walked): at the bound it is still rare and looked up, one past it it is spelled right.
  it('a word in exactly 100 docs is looked up, one in 101 is not', async () => {
    const rare = newIndex();
    holding(rare, 'ledger', 1010);
    holding(rare, 'ledgers', 100);
    expect((await rare.spellingCorrections('ledgers')).fixes).toEqual(['ledger']);
    const common = newIndex();
    holding(common, 'ledger', 1010);
    holding(common, 'ledgers', 101);
    expect((await common.spellingCorrections('ledgers')).fixes).toEqual([]);
  });

  // The review of 2026-12-12: a lookup that began while a rebuild wrote the index read a vocabulary
  // half built, and its save put the verdicts back after the rebuild had forgotten them.
  it('a lookup that began before a rebuild forgot the verdicts keeps none of what it read', async () => {
    const { index } = fileIndex();
    const text = 'the quorvade step and the permisson for ledger';
    const started = index.spellingCorrections(text);
    forgetSpellingCorrections(index.db);
    expect(await started).toEqual({ fixes: [], complete: false, learned: 0 });
    expect(index.db.prepare('SELECT COUNT(*) AS n FROM spelling_fix').get()).toEqual({ n: 0 });
    // The next call reads the vocabulary again, and finds the fixes.
    const reads = _vocabReadsForTesting();
    expect((await index.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
  });

  it('the rare words past the cap keep their counts: the next call counts no word it saw', async () => {
    const index = newIndex();
    // 60 words the index does not hold (each rare), more than the 48 one text has looked up.
    const words = Array.from({ length: 60 }, (_, i) => `zq${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}vex`);
    await index.spellingCorrections(words.join(' '));
    const reads = _vocabReadsForTesting();
    await index.spellingCorrections(words.join(' '));
    expect(_vocabReadsForTesting()).toBe(reads);
  });

  it('a failed vocabulary read is logged with its reason, at most once in ten minutes, names no fix, and is no progress', async () => {
    _resetSpellingFailuresForTesting();
    const warned: string[] = [];
    const logger = (level: string, msg: string, data?: Record<string, unknown>) => { if (level === 'warn' && /spelling/.test(msg)) warned.push(`${msg} ${JSON.stringify(data)}`); };
    const { index, file } = fileIndex(logger);
    // The worker opens the file by its name, which is gone; this connection keeps its own.
    fs.rmSync(file);
    const first = await index.spellingCorrections('the quorvade step');
    expect(first).toEqual({ fixes: [], complete: false, learned: 0 });
    // A second index failing within the ten minutes: counted, not logged again.
    const other = fileIndex(logger);
    fs.rmSync(other.file);
    expect((await other.index.spellingCorrections('the permisson for ledger')).complete).toBe(false);
    expect(warned).toHaveLength(1);
    expect(warned[0]).toMatch(/error/);
  });

  it('after a failed read of a text, that text reads nothing for a minute and is indexed without new fixes', async () => {
    _resetSpellingFailuresForTesting();
    const { index, file } = fileIndex();
    fs.rmSync(file);
    await index.spellingCorrections('the quorvade step');
    const reads = _vocabReadsForTesting();
    expect(await index.spellingCorrections('the quorvade step')).toEqual({ fixes: [], complete: false, learned: 0 });
    expect(_vocabReadsForTesting()).toBe(reads);
  });

  // Review of 2026-12-12: one text whose read ran past the deadline turned spelling fixes off for
  // every task of the index for the minute.
  it('a failed read cools only its own text: another text of the index still reads', async () => {
    _resetSpellingFailuresForTesting();
    const { index, file } = fileIndex();
    fs.rmSync(file);
    await index.spellingCorrections('the quorvade step');
    const reads = _vocabReadsForTesting();
    await index.spellingCorrections('the permisson for ledger');
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
  });

  it('a read that began before a rebuild and failed after it cools nothing of the rebuilt index', async () => {
    _resetSpellingFailuresForTesting();
    const { index, file } = fileIndex();
    fs.rmSync(file);
    const call = index.spellingCorrections('the quorvade step');
    forgetSpellingCorrections(index.db);
    expect((await call).complete).toBe(false);
    const reads = _vocabReadsForTesting();
    await index.spellingCorrections('the quorvade step');
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
  });

  it('the test reset forgets the cooldown', async () => {
    _resetSpellingFailuresForTesting();
    const { index, file } = fileIndex();
    fs.rmSync(file);
    await index.spellingCorrections('the quorvade step');
    _resetSpellingFailuresForTesting();
    const reads = _vocabReadsForTesting();
    await index.spellingCorrections('the quorvade step');
    expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
  });

  it('failures counted after the last line are said once a read works again, at the same rate', async () => {
    _resetSpellingFailuresForTesting();
    const lines: Array<[string, Record<string, unknown> | undefined]> = [];
    const logger = (level: string, msg: string, data?: Record<string, unknown>) => { if (/spelling/.test(msg)) lines.push([level, data]); };
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { index, file } = fileIndex(logger);
      fs.rmSync(file);
      await index.spellingCorrections('the quorvade step');
      // Within ten minutes of that line: counted, not said.
      vi.setSystemTime(Date.now() + 60_000);
      const other = fileIndex(logger);
      fs.rmSync(other.file);
      await other.index.spellingCorrections('the quorvade step');
      expect(lines.map(([level]) => level)).toEqual(['warn']);
      // Reads that work, still within the ten minutes: nothing said yet.
      const good = newIndex(':memory:', logger);
      await good.spellingCorrections('the permisson for ledger');
      expect(lines).toHaveLength(1);
      // Past them: the failure since the line is said, once.
      vi.setSystemTime(Date.now() + 10 * 60_000);
      await good.spellingCorrections('the courrier for ledger');
      await good.spellingCorrections('the ledgr for courier');
      expect(lines.slice(1)).toEqual([['info', { failures: 1 }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  // Review of 2026-12-12: a save of more than one chunk yields between them, and a rebuild that
  // ended in that yield left the call naming fixes read from the half-built vocabulary.
  it('a rebuild that ends while the save yields between its chunks leaves the call naming no fix', async () => {
    const index = newIndex();
    // 201 words in 101 docs each (spelled right: 201 verdicts, two chunks of the save), and a typo.
    const words = Array.from({ length: 201 }, (_, i) => `cmn${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}word`);
    for (let d = 0; d < 101; d++) index.upsert({ kind: 'task', ref: `w-${d}`, title: words.join(' '), updatedAt: Date.parse('2026-01-01') });
    _onSaveChunkForTesting(() => forgetSpellingCorrections(index.db));
    const text = `${words.join(' ')} the quorvade step`;
    expect(await index.spellingCorrections(text)).toEqual({ fixes: [], complete: false, learned: 0 });
    _onSaveChunkForTesting(null);
    // Nothing of it was kept: the next call reads again and names the fix.
    expect((await index.spellingCorrections(text)).fixes).toEqual(['quorvane']);
  });
  // 2026-12-19: every task he wrote in, updated past its verdicts' hour, wrote all its words' rows
  // back unchanged (74 rows, 124 KB of WAL a task). A verdict found the same is not written again.
  describe('a verdict looked at again past its hour', () => {
    const text = 'the quorvade step and the permisson for ledger';
    const rowsOf = (index: SearchIndex) => index.db.prepare('SELECT word, fix, rare, at FROM spelling_fix ORDER BY word').all() as Array<{ word: string; at: number }>;
    afterEach(() => { vi.useRealTimers(); });

    it('is judged again, names the same fixes and writes no row when it came out the same', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { index } = fileIndex();
      expect((await index.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
      const rows = rowsOf(index);
      const saved = index.writeCounts().spellingRows;
      expect(saved).toBe(rows.length);
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      const reads = _vocabReadsForTesting();
      const again = await index.spellingCorrections(text);
      expect(again.fixes.sort()).toEqual(['permission', 'quorvane']);
      // Looked at again (its hour passed), each judged word counted as progress...
      expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
      expect(again.learned).toBeGreaterThan(0);
      // ...and not one row written back.
      expect(index.writeCounts().spellingRows).toBe(saved);
      expect(rowsOf(index)).toEqual(rows);
    });

    it('writes the verdict that changed, and re-writes a same one once its row is half a day old', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { index } = fileIndex();
      await index.spellingCorrections('the blorvex step');
      expect((await index.spellingCorrections('the blorvex step')).fixes).toEqual([]);
      const saved = index.writeCounts().spellingRows;
      // The vocabulary learns its right spelling: past the hour, its new verdict is written.
      holding(index, 'blorvax', 12);
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      expect((await index.spellingCorrections('the blorvex step')).fixes).toEqual(['blorvax']);
      expect(index.writeCounts().spellingRows).toBe(saved + 1);
      const fixRow = () => (index.db.prepare("SELECT fix, at FROM spelling_fix WHERE word = 'blorvex'").get() as { fix: string; at: number });
      expect(fixRow().fix).toBe('blorvax');
      // Confirmed every hour after: its row is written again once it is 12 hours old, so a restart keeps it.
      const writtenAt = fixRow().at;
      const step = 61 * 60_000;
      for (let h = 1; h <= 12; h++) {
        vi.setSystemTime(writtenAt + h * step);
        expect((await index.spellingCorrections('the blorvex step')).fixes).toEqual(['blorvax']);
        expect(fixRow().at).toBe(h < 12 ? writtenAt : writtenAt + 12 * step);
      }
    });

    it('a restart past the hour judges its words again and writes back none that came out the same', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      const { index: first, file } = fileIndex();
      expect((await first.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
      const rows = rowsOf(first);
      first.close();
      vi.setSystemTime(Date.now() + 2 * 3_600_000);
      const again = createSearchIndex({ dbPath: file, kinds: { task: { weight: 1 } } });
      opened.push(again);
      const reads = _vocabReadsForTesting();
      expect((await again.spellingCorrections(text)).fixes.sort()).toEqual(['permission', 'quorvane']);
      expect(_vocabReadsForTesting()).toBeGreaterThan(reads);
      expect(again.writeCounts().spellingRows).toBe(0);
      expect(rowsOf(again)).toEqual(rows);
      // A day on, the rows no text looked at since are dropped at the next start.
      again.close();
      vi.setSystemTime(Date.now() + 24 * 3_600_000);
      const later = createSearchIndex({ dbPath: file, kinds: { task: { weight: 1 } } });
      opened.push(later);
      expect((await later.spellingCorrections('ledger')).fixes).toEqual([]);
      expect(rowsOf(later).map((r) => r.word)).toEqual(['ledger']);
    });
  });
});
