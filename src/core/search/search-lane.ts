/**
 * The hybrid lane on one index, for Walnut callers: keyword lanes plus the deadline-bounded
 * semantic rescore (degrades to keyword order), with each hit's raw doc text for snippets.
 *
 * A leaf on purpose: the shared index (wiring.ts) and the thread index (thread-search-index.ts)
 * both run it, and wiring.ts imports the thread index, so the lane cannot live in wiring.ts
 * without a static import cycle (tests/core/dynamic-import-cycle-ratchet.test.ts).
 */
import type { ScoredHit, SearchIndex, StoredDoc } from '../../lib/hybrid-search/index.js';
import { SearchWorkerError } from '../../lib/hybrid-search/search-reader.js';

/** How long after an index opens its search worker starts (search-reader.ts): a first search then pays no start. */
export const SEARCH_WORKER_WARM_AFTER_MS = 3_000;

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
  /** Every kind this answer is merged with, its own included (query.ts KeywordSearchOptions.scaleKinds). */
  scaleKinds?: string[];
  limit?: number;
  semanticDeadlineMs?: number;
  onSemantic?: (state: string) => void;
  onRecallPartial?: () => void;
  /** The caller dropped the request: what still waits for the index's search worker leaves its queue. */
  signal?: AbortSignal;
}

/** The hybrid lane on one index: the shared one, or the thread index (thread-search-index.ts). */
export async function searchLaneOn(index: SearchIndex, query: string, options: SearchLaneOptions = {}): Promise<SearchV2Hit[]> {
  const hits = await index.searchSemantic(query, {
    kinds: options.kinds,
    ...(options.refPrefixes ? { refPrefixes: options.refPrefixes } : {}),
    ...(options.scaleKinds ? { scaleKinds: options.scaleKinds } : {}),
    limit: options.limit,
    semanticDeadlineMs: options.semanticDeadlineMs,
    onSemantic: options.onSemantic,
    onRecallPartial: options.onRecallPartial,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  // The hits' texts in one read on the index's search worker, never on the loop (up to 80 whole
  // notes). A worker that cannot answer leaves each hit its title, as a doc gone meanwhile does.
  let docs: Array<StoredDoc | null> = [];
  try {
    docs = await index.getDocs(hits, { signal: options.signal });
  } catch (err) {
    if (!(err instanceof SearchWorkerError)) throw err;
  }
  return hits.map((hit, i) => {
    const doc = docs[i];
    const text = doc ? [doc.title, doc.summary, doc.note].filter(Boolean).join('\n') : hit.title;
    return { ...hit, text, ...(doc?.meta ? { meta: doc.meta } : {}) };
  });
}
