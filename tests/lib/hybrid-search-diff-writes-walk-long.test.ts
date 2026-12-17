/**
 * The long walk of tests/lib/diff-writes-walk.ts (slow tier): more docs, many more steps, every doc
 * compared more often, over three seeds. The short walk is hybrid-search-diff-writes-walk.test.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDiffWritesWalk } from './diff-writes-walk.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('an upsert that writes only the rows that change leaves what a delete-all rewrite leaves (long)', () => {
  for (const seed of [1, 7, 4242]) {
    it(`seed ${seed}: 600 docs, 3000 steps, every doc compared every 25 steps`, async () => {
      vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
      const report = await runDiffWritesWalk({ seed, docs: 600, steps: 3000, fullEvery: 25 });
      expect(report.steps).toBe(3000);
      expect(report.fullCompares).toBeGreaterThan(100);
    }, 900_000);
  }
});
