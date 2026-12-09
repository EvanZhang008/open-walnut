/**
 * The thread scope of a search (`within=` on /api/search, one agent's Threads view): read from its
 * text (core/search/thread-docs.ts parseThreadScope), turned into document key prefixes, and kept
 * apart in the result memo's key so a scoped answer never serves an unscoped one.
 */
import { describe, expect, it } from 'vitest';
import { parseThreadScope, threadScopePrefixes, THREAD_SCOPE_MAX } from '../../../src/core/search/thread-docs.js';
import { cacheKeyHasThreads, searchResultCacheKey } from '../../../src/core/search.js';

describe('thread scope', () => {
  it('absent is no scope; a node and a node/thread are items, deduplicated', () => {
    expect(parseThreadScope(undefined)).toBeNull();
    expect(parseThreadScope('garden, garden,orchard/th-0a1b2c')).toEqual({ items: ['garden', 'orchard/th-0a1b2c'] });
  });

  it('refuses an empty list, a deeper path, a strange character and too many items', () => {
    expect(parseThreadScope('')).toHaveProperty('error');
    expect(parseThreadScope(['a', 'b'])).toHaveProperty('error');
    expect(parseThreadScope('a/b/c')).toHaveProperty('error');
    expect(parseThreadScope('garden%')).toHaveProperty('error');
    expect(parseThreadScope(Array.from({ length: THREAD_SCOPE_MAX + 1 }, (_, i) => `n${i}`).join(','))).toHaveProperty('error');
  });

  it('a node covers its every thread, a node/thread that thread alone', () => {
    expect(threadScopePrefixes(['garden', 'orchard/th-1'])).toEqual(['garden/', 'orchard/th-1/']);
  });

  it('the memo key keeps a scoped answer apart and reads unscoped keys as before', () => {
    const plain = searchResultCacheKey('compost', ['thread'], 61);
    expect(plain).toBe('61\u0000thread\u0000compost');
    const scoped = searchResultCacheKey('compost', ['thread'], 61, ['orchard', 'garden']);
    expect(scoped).not.toBe(plain);
    expect(scoped).toBe(searchResultCacheKey('compost', ['thread'], 61, ['garden', 'orchard']));
    expect(cacheKeyHasThreads(scoped)).toBe(true);
  });
});
