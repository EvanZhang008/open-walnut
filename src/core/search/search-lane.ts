/**
 * The hybrid lane on one index, for Walnut callers: keyword lanes plus the deadline-bounded
 * semantic rescore (degrades to keyword order), with each hit's raw doc text for snippets.
 *
 * A leaf on purpose: the shared index (wiring.ts) and the thread index (thread-search-index.ts)
 * both run it, and wiring.ts imports the thread index, so the lane cannot live in wiring.ts
 * without a static import cycle (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import type { ScoredHit, SearchIndex } from '../../lib/hybrid-search/index.js';

export interface SearchV2Hit extends ScoredHit {
  /** Raw doc text (title+summary+note) for snippet extraction by the caller. */
  text: string;
  /** The doc's meta (a thread hit reads its status and times from it, thread-docs.ts threadHitOf). */
  meta?: string;
}

export interface SearchLaneOptions {
  kinds?: string[];
  /** Only docs whose ref starts with one of these (the thread index: one node's threads). */
  refPrefixes?: string[];
  limit?: number;
  semanticDeadlineMs?: number;
  onSemantic?: (state: string) => void;
  onRecallPartial?: () => void;
}

/** The hybrid lane on one index: the shared one, or the thread index (thread-search-index.ts). */
export async function searchLaneOn(index: SearchIndex, query: string, options: SearchLaneOptions = {}): Promise<SearchV2Hit[]> {
  const hits = await index.searchSemantic(query, {
    kinds: options.kinds,
    ...(options.refPrefixes ? { refPrefixes: options.refPrefixes } : {}),
    limit: options.limit,
    semanticDeadlineMs: options.semanticDeadlineMs,
    onSemantic: options.onSemantic,
    onRecallPartial: options.onRecallPartial,
  });
  return hits.map((hit) => {
    const doc = index.getDoc(hit.kind, hit.ref);
    const text = doc ? [doc.title, doc.summary, doc.note].filter(Boolean).join('\n') : hit.title;
    return { ...hit, text, ...(doc?.meta ? { meta: doc.meta } : {}) };
  });
}
