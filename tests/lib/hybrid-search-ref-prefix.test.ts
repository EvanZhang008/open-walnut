/**
 * `refPrefixes`: a search limited to the docs whose ref starts with one of the prefixes (the thread
 * index: one agent's threads, src/core/search.ts threadsWithin). A filter applied where `kinds` is
 * (the same ranking over the docs it keeps): a doc outside never comes back, by keyword or by the
 * keyword-only path a deadline of 0 takes. A ref's `_` and `%` are plain characters, not wildcards.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';

const opened: SearchIndex[] = [];
afterEach(() => {
  for (const i of opened) { try { i.close(); } catch { /* closed */ } }
  opened.length = 0;
});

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
    const all = index.search('compost', { limit: 20 });
    expect(refs(all)).toEqual(['gard_n/th-d/m4', 'garden/th-a/m1', 'garden/th-b/m2', 'orchard/th-c/m3']);
    const scoped = index.search('compost', { limit: 20, refPrefixes: ['garden/'] });
    expect(refs(scoped)).toEqual(['garden/th-a/m1', 'garden/th-b/m2']);
  });

  it('takes several prefixes, a one-thread prefix among them', () => {
    const index = seeded();
    expect(refs(index.search('compost', { limit: 20, refPrefixes: ['garden/th-b/', 'orchard/'] }))).toEqual(['garden/th-b/m2', 'orchard/th-c/m3']);
  });

  it('reads `_` in a prefix as itself, never as a wildcard', () => {
    const index = seeded();
    expect(refs(index.search('compost', { limit: 20, refPrefixes: ['gard_n/'] }))).toEqual(['gard_n/th-d/m4']);
  });

  it('an empty scope finds nothing; the semantic entry with no deadline keeps the scope too', async () => {
    const index = seeded();
    expect(index.search('compost', { limit: 20, refPrefixes: [] })).toEqual([]);
    expect(refs(await index.searchSemantic('compost', { limit: 20, semanticDeadlineMs: 0, refPrefixes: ['orchard/'] }))).toEqual(['orchard/th-c/m3']);
  });
});
