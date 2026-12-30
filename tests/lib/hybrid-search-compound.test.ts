/**
 * Compound spellings: one name written as one word or as two.
 *
 * A task titled "... Seed Box list sync" must be reachable from "seedbox sync",
 * although the index holds `seed`, `box` and the query asks for `seedbox`.
 * The AI search judges only rows this engine hands it, so a miss here is a
 * miss there too. These cases pin both directions of the query-side expansion
 * and the adjacency that keeps a split from matching two unrelated words.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createSearchIndex, type SearchIndex } from '../../src/lib/hybrid-search/index.js';

/** The clock every search here reads. The rows carry fixed dates and ranking adds a recency term
 *  computed from `now`, so an order or score asserted below must not move as the calendar does
 *  (tests/lib/hybrid-search-fixed-date-now-guard.test.ts). */
const NOW = Date.parse('2026-12-15T00:00:00Z');

const opened: SearchIndex[] = [];
afterEach(() => {
  for (const i of opened) { try { i.close(); } catch { /* closed */ } }
  opened.length = 0;
});

const FILLER = 'The basket stays in the garden and the seed tray gets water before the noon. ';

function newIndex(): SearchIndex {
  const index = createSearchIndex({ dbPath: ':memory:', kinds: { task: { weight: 1 } } });
  opened.push(index);
  // Enough unrelated rows that the df gate sees real terms as discriminative.
  for (let i = 0; i < 20; i++) {
    index.upsert({
      kind: 'task', ref: `pad-${i}`, title: `unrelated row ${i}`,
      note: `${FILLER}${i}`, updatedAt: Date.parse('2026-01-01'),
    });
  }
  return index;
}

function hit(index: SearchIndex, query: string, ref: string) {
  return index.search(query, { now: NOW, limit: 30 }).find((h) => h.ref === ref);
}

describe('compound spellings', () => {
  it('finds a two-word title from the one-word query', () => {
    const index = newIndex();
    index.upsert({
      kind: 'task', ref: 'target', title: 'Garden Notes · WEEKLY - Seed Box list sync',
      updatedAt: Date.parse('2026-09-20'),
    });
    const found = hit(index, 'seedbox sync', 'target');
    expect(found).toBeDefined();
    // Both terms count: the strict AND lane matched, not a one-term OR scrap.
    expect(found!.components.coverage).toBe(1);
    expect(found!.components.bm25Strict).toBeGreaterThan(0);
  });

  it('finds a one-word spelling from two typed words, crediting both terms', () => {
    const index = newIndex();
    index.upsert({
      kind: 'task', ref: 'joined', title: 'seedbox sync job',
      updatedAt: Date.parse('2026-09-20'),
    });
    const found = hit(index, 'seed box sync', 'joined');
    expect(found).toBeDefined();
    expect(found!.components.coverage).toBe(1);
    expect(found!.components.bm25Strict).toBeGreaterThan(0);
  });

  it('treats camelCase, kebab and snake spellings as the same name', () => {
    const index = newIndex();
    index.upsert({ kind: 'task', ref: 'spaced', title: 'Seed Box list sync', updatedAt: 1 });
    for (const query of ['SeedBox sync', 'seed-box sync', 'seed_box sync']) {
      expect(hit(index, query, 'spaced')?.components.coverage, query).toBe(1);
    }
  });

  it('matches a split only as ADJACENT words, never two words anywhere', () => {
    const index = newIndex();
    index.upsert({
      kind: 'task', ref: 'apart', title: 'Seed inspection sync',
      note: 'The box was repainted.', updatedAt: 1,
    });
    const found = hit(index, 'seedbox sync', 'apart');
    // "sync" alone may still pull it into the relaxed lane; "seedbox" must not count.
    expect(found?.components.coverage ?? 0).toBeLessThan(1);
    expect(found?.components.bm25Strict ?? 0).toBe(0);
  });

  it('ranks the compound hit above a row that only shares the common word', () => {
    const index = newIndex();
    index.upsert({ kind: 'task', ref: 'target', title: 'Seed Box list sync', updatedAt: 1 });
    index.upsert({ kind: 'task', ref: 'other', title: 'Calendar sync cleanup', updatedAt: 1 });
    const order = index.search('seedbox sync', { now: NOW, limit: 10 }).map((h) => h.ref);
    expect(order[0]).toBe('target');
  });

  it('leaves a plain one-word match alone', () => {
    const index = newIndex();
    index.upsert({ kind: 'task', ref: 'plain', title: 'seedbox rollout', updatedAt: 1 });
    expect(hit(index, 'seedbox', 'plain')?.components.bm25Strict).toBeGreaterThan(0);
  });

  it('still answers a long pasted query (compound expansion is skipped there)', () => {
    const index = newIndex();
    index.upsert({
      kind: 'task', ref: 'long', title: 'Seed Box list sync',
      note: 'weekly copy of the garden planner to the library returns shelf', updatedAt: 1,
    });
    const found = hit(index, 'weekly copy garden planner library returns shelf sync list', 'long');
    expect(found).toBeDefined();
  });
});
