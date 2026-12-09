/**
 * Recall by meaning inside a scope (SearchOptions.refPrefixes: one owner's docs inside a kind, as one
 * agent's Threads view asks). The index-wide recall (the worker's nearest docs over its matrix, or a
 * borrower's read of its newest docs, borrowed-embedder.ts) keeps the best `recallK` of EVERY doc, and
 * a scope filtered after that: a small scope's paraphrase match was almost never among them. A scope
 * is small, so its own docs are read instead: the max cosine of each allowed doc's passages (the
 * rescore's read, in the query worker when the index is a file it can open, in-thread for an index no
 * other process can see), the best `recallK` of them kept as the recall. The same read answers the
 * rescore of the pool, whose docs are all in the scope, so a scoped search reads vectors once.
 *
 * Used only when a search names `refPrefixes`; a search without them never comes here.
 */
import type { SearchDb } from './db.js';
import { readMaxCosines } from './doc-vec-cosine.js';
import { RESCORE_BUDGET_MS, type Embedder, type RecallHit } from './embedder.js';

/** A scope of more docs than this keeps the index-wide recall, filtered (a scope is meant to be one owner's docs). */
export const SCOPED_RECALL_MAX_DOCS = 2_000;

export interface ScopedRecall {
  /** The scope's best docs by meaning, best first, at most `k`. */
  hits: RecallHit[];
  /** Max cosine of every scope doc that has vectors (the pool's rescore reads it). */
  cos: Map<number, number>;
}

/** The scope's own recall; null when the worker could not read it in time (the caller keeps keyword order). */
export async function scopedRecall(embedder: Embedder, db: SearchDb, vec: Int8Array, ids: number[], k: number): Promise<ScopedRecall | null> {
  let cos: Map<number, number> | null;
  if (ids.length === 0) cos = new Map();
  else if (embedder.rescore) cos = await embedder.rescore(vec, ids, RESCORE_BUDGET_MS);
  else cos = readMaxCosines(db, vec, ids);
  if (!cos) return null;
  const hits = [...cos].sort((a, b) => b[1] - a[1]).slice(0, k).map(([docId, c]) => ({ docId, cos: c }));
  return { hits, cos };
}
