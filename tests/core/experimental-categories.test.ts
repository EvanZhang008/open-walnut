import { describe, expect, it } from 'vitest';
import { EXPERIMENTAL_FEATURES, EXPERIMENT_CATEGORIES, experimentCategory, needsThreads } from '../../src/core/experimental.js';

const shown = EXPERIMENTAL_FEATURES.filter((f) => !needsThreads(f.id));

describe('Settings, Experimental groups its switches', () => {
  it('every switch the page draws is in a group; give the new entry in src/core/experimental.ts a category', () => {
    expect(shown.filter((f) => !experimentCategory(f.id)).map((f) => f.id)).toEqual([]);
  });

  it('a category is one of the listed groups, and no part of Threads carries one', () => {
    const titles = new Set<string>(EXPERIMENT_CATEGORIES.map((c) => c.id));
    const all = EXPERIMENTAL_FEATURES as readonly { id: string; category?: string }[];
    expect(all.filter((f) => f.category !== undefined && !titles.has(f.category)).map((f) => f.id)).toEqual([]);
    expect(all.filter((f) => needsThreads(f.id) && f.category !== undefined).map((f) => f.id)).toEqual([]);
  });

  it('no group is empty and none is long enough to be the wall again', () => {
    for (const category of EXPERIMENT_CATEGORIES) {
      const n = shown.filter((f) => experimentCategory(f.id) === category.id).length;
      expect(n, category.title).toBeGreaterThan(0);
      expect(n, category.title).toBeLessThanOrEqual(25);
    }
  });
});
