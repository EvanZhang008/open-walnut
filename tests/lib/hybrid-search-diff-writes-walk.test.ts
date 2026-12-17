/**
 * The diff writer against a delete-all rewrite, on a seeded random walk of real-use writes
 * (tests/lib/diff-writes-walk.ts says what is compared and what is not). The short walk: a few
 * hundred docs, run on every change (quick tier). The long walk is
 * hybrid-search-diff-writes-walk-long.test.ts (slow tier).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runDiffWritesWalk } from './diff-writes-walk.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('an upsert that writes only the rows that change leaves what a delete-all rewrite leaves', () => {
  it('a seeded walk over 300 docs: edits, bursts, embeds, removes and moves, compared after each step', async () => {
    // One clock for both indexes: the keyword score's recency reads Date.now().
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const report = await runDiffWritesWalk({ seed: 20261217, docs: 300, steps: 400, fullEvery: 50 });
    expect(report.steps).toBe(400);
    // Every kind of write happened, more than once.
    for (const op of ['title', 'note: turns added', 'identifiers', 'names', 'written again unchanged', 'removed', 'moved', 'embedded again with other bytes', 'written back after its remove']) {
      expect(report.ops[op] ?? 0, op).toBeGreaterThan(2);
    }
  }, 120_000);
});
