/**
 * `refPrefixes`: a search limited to the docs whose ref starts with one of the prefixes (the thread
 * index: one agent's threads, src/core/search.ts threadsWithin). A doc outside never comes back, by
 * keyword or by the keyword-only path a deadline of 0 takes. A ref's `_` and `%` are plain
 * characters, not wildcards.
 *
 * Recall is over the scope itself: a doc of the scope that ranks below the index's global over-fetch
 * (a keyword lane's 1,000 rows, the recall by meaning's 150 nearest docs) is still found. Before, the
 * scope filtered the index's best after the fact, and one agent's paraphrase match was almost never
 * among them.
 */
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';
import { createWriter } from '../../src/lib/hybrid-search/writer.js';

/** The clock every search here reads. The rows carry fixed dates and ranking adds a recency term
 *  computed from `now`, so an order or score asserted below must not move as the calendar does
 *  (tests/lib/hybrid-search-fixed-date-now-guard.test.ts). */
const NOW = Date.parse('2026-12-15T00:00:00Z');

const opened: SearchIndex[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const i of opened) { try { i.close(); } catch { /* closed */ } }
  opened.length = 0;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** The lib tests' fake worker: every query embeds to [127, 0, 0, 0], so a doc's vector sets its cosine. */
const FAKE_EMBEDDER = {
  modelId: 'fake/unit-x',
  dims: 4,
  workerPath: new URL('./fixtures/fake-embed-worker.cjs', import.meta.url).pathname,
};

function seeded(): SearchIndex {
  const index = createSearchIndex({ dbPath: ':memory:', kinds: { thread: { weight: 0.9 } } });
  opened.push(index);
  for (let i = 0; i < 12; i++) {
    index.upsert({ kind: 'thread', ref: `pad/${i}/opener`, title: `seed packets ${i}`, summary: 'Sorting the seed tin by month.', updatedAt: Date.parse('2026-01-01') });
  }
  index.upsert({ kind: 'thread', ref: 'garden/th-a/m1', title: 'Compost heap', summary: 'Turn the compost before the frost.', updatedAt: Date.parse('2026-02-01') });
  index.upsert({ kind: 'thread', ref: 'garden/th-b/m2', title: 'Compost bin', summary: 'Mend the compost bin lid.', updatedAt: Date.parse('2026-02-02') });
  index.upsert({ kind: 'thread', ref: 'orchard/th-c/m3', title: 'Compost pile', summary: 'Apple prunings on the compost pile.', updatedAt: Date.parse('2026-02-03') });
  index.upsert({ kind: 'thread', ref: 'gard_n/th-d/m4', title: 'Compost tea', summary: 'Brew compost tea for the beans.', updatedAt: Date.parse('2026-02-04') });
  return index;
}

const refs = (hits: Array<{ ref: string }>) => hits.map((h) => h.ref).sort();

describe('hybrid search refPrefixes', () => {
  it('keeps only the docs under the prefixes', () => {
    const index = seeded();
    const all = index.search('compost', { now: NOW, limit: 20 });
    expect(refs(all)).toEqual(['gard_n/th-d/m4', 'garden/th-a/m1', 'garden/th-b/m2', 'orchard/th-c/m3']);
    const scoped = index.search('compost', { now: NOW, limit: 20, refPrefixes: ['garden/'] });
    expect(refs(scoped)).toEqual(['garden/th-a/m1', 'garden/th-b/m2']);
  });

  it('takes several prefixes, a one-thread prefix among them', () => {
    const index = seeded();
    expect(refs(index.search('compost', { now: NOW, limit: 20, refPrefixes: ['garden/th-b/', 'orchard/'] }))).toEqual(['garden/th-b/m2', 'orchard/th-c/m3']);
  });

  it('reads `_` in a prefix as itself, never as a wildcard', () => {
    const index = seeded();
    expect(refs(index.search('compost', { now: NOW, limit: 20, refPrefixes: ['gard_n/'] }))).toEqual(['gard_n/th-d/m4']);
  });

  it('an empty scope finds nothing; the semantic entry with no deadline keeps the scope too', async () => {
    const index = seeded();
    expect(index.search('compost', { now: NOW, limit: 20, refPrefixes: [] })).toEqual([]);
    expect(refs(await index.searchSemantic('compost', { now: NOW, limit: 20, semanticDeadlineMs: 0, refPrefixes: ['orchard/'] }))).toEqual(['orchard/th-c/m3']);
  });

  it('a scope doc below the global keyword fetch is still found', () => {
    // 1,100 other agents' docs say "compost" louder (twice, in the title) than the one doc of the
    // scope (once, in a long note): a global lane fetch of 1,000 rows held none of the scope.
    const index = createSearchIndex({ dbPath: ':memory:', kinds: { thread: { weight: 0.9 } } });
    opened.push(index);
    const at = Date.parse('2026-03-01');
    for (let i = 0; i < 1_100; i++) {
      index.upsert({ kind: 'thread', ref: `orchard/th-${i}/m`, title: 'Compost compost', summary: 'Compost for the orchard rows.', updatedAt: at });
    }
    index.upsert({
      kind: 'thread', ref: 'garden/th-a/m1', title: 'Garden diary',
      note: `${'Watered the beans and tied the peas to the trellis. '.repeat(40)}The compost can wait.`, updatedAt: at,
    });
    const scoped = index.search('compost', { now: NOW, limit: 20, kinds: ['thread'], refPrefixes: ['garden/'] });
    expect(refs(scoped)).toEqual(['garden/th-a/m1']);
  });

  it('a scope doc found only by meaning is recalled even when 160 docs elsewhere are nearer', async () => {
    // The fake query vector is [127, 0, 0, 0]: 160 other agents' docs point the same way (cosine 1),
    // the scope's one doc half way (cosine 0.71). No doc holds the query's words. The index-wide
    // recall keeps the 150 nearest docs, none of the scope's; the scope's own recall reads its docs.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hs-ref-prefix-recall-'));
    dirs.push(dir);
    const index = createSearchIndex({ dbPath: path.join(dir, 'search.sqlite'), kinds: { thread: { weight: 0.9 } }, embedder: FAKE_EMBEDDER });
    opened.push(index);
    const w = createWriter(index.db);
    const at = Date.now();
    for (let i = 0; i < 160; i++) {
      const { docId } = index.upsert({ kind: 'thread', ref: `orchard/th-${i}/m`, title: `Apple prunings ${i}`, summary: 'Stack them by the wall.', updatedAt: at });
      w.writeVectors(docId, [new Int8Array([127, 0, 0, 0])]);
    }
    const { docId } = index.upsert({ kind: 'thread', ref: 'garden/th-a/m1', title: 'Compost heap', summary: 'Turn the heap before the frost.', updatedAt: at });
    w.writeVectors(docId, [new Int8Array([90, 90, 0, 0])]);

    const everywhere = await index.searchSemantic('quince jelly', { now: NOW, kinds: ['thread'], limit: 20, semanticDeadlineMs: 5000 });
    expect(everywhere.map((h) => h.ref)).not.toContain('garden/th-a/m1');
    const scoped = await index.searchSemantic('quince jelly', { now: NOW, kinds: ['thread'], refPrefixes: ['garden/'], limit: 20, semanticDeadlineMs: 5000 });
    expect(refs(scoped)).toEqual(['garden/th-a/m1']);
    expect(scoped[0].semantic).toBe('ok');
    expect(scoped[0].components.cosine).toBeCloseTo(Math.SQRT1_2, 2);
  });

  it('an index with no worker of its own (in memory) recalls the scope in-thread', async () => {
    // A :memory: index has no index-wide recall at all (no worker can open it): the scope's own read
    // is the only way a paraphrase inside it is found.
    const index = createSearchIndex({ dbPath: ':memory:', kinds: { thread: { weight: 0.9 } }, embedder: FAKE_EMBEDDER });
    opened.push(index);
    const w = createWriter(index.db);
    const { docId } = index.upsert({ kind: 'thread', ref: 'garden/th-a/m1', title: 'Compost heap', summary: 'Turn the heap before the frost.', updatedAt: Date.now() });
    w.writeVectors(docId, [new Int8Array([90, 90, 0, 0])]);
    const other = index.upsert({ kind: 'thread', ref: 'orchard/th-b/m2', title: 'Apple prunings', updatedAt: Date.now() });
    w.writeVectors(other.docId, [new Int8Array([127, 0, 0, 0])]);
    const scoped = await index.searchSemantic('quince jelly', { now: NOW, kinds: ['thread'], refPrefixes: ['garden/'], limit: 20, semanticDeadlineMs: 5000 });
    expect(refs(scoped)).toEqual(['garden/th-a/m1']);
  });
});
