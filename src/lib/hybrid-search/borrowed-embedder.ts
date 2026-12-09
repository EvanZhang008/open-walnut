/**
 * A second index embedding with another index's embedder (SearchIndexOptions.borrowEmbedder), so
 * a host that keeps two indexes (one per corpus, each with its own statistics) holds one model.
 *
 * The lender keeps everything that is its own: its workers, their lifecycle (suspend, resume,
 * release, dispose do nothing here) and its query cache. A borrower asks a query with the same
 * recall depth as the lender's own lane, so one inference and one cache entry serve both; the
 * recall list names the lender's docs, so the borrower drops it (no recall lane of its own). The
 * rescore's vector read runs in the lender's query worker on a readonly connection to the
 * BORROWER's file, so the host thread never reads vectors.
 */
import type { Embedder } from './embedder.js';

/** What an index with its own embedder lends: the embedder and the model its vectors are in. */
export interface EmbedderLoan {
  embedder: Embedder;
  modelId: string;
  dims: number;
}

const loans = new WeakMap<object, EmbedderLoan>();

/** Called once by an index that owns an embedder. */
export function registerEmbedderLoan(index: object, loan: EmbedderLoan): void {
  loans.set(index, loan);
}

/** The loan an index offers; undefined when it has no embedder of its own. */
export function embedderLoanOf(index: object): EmbedderLoan | undefined {
  return loans.get(index);
}

/** The lender's embedder as the borrower at `dbPath` sees it (no dbPath: in-thread rescore). */
export function borrowedEmbedder(loan: EmbedderLoan, dbPath: string | undefined): Embedder {
  const own = loan.embedder;
  let disposed = false;
  return {
    async embedQuery(text, deadlineMs, recallK) {
      if (disposed) return null;
      const reply = await own.embedQuery(text, deadlineMs, recallK);
      return reply ? { vec: reply.vec, recall: [], ...(reply.source ? { source: reply.source } : {}) } : null;
    },
    embedPassages(texts) {
      if (disposed) return Promise.reject(new Error('borrowed embedder released'));
      return own.embedPassages(texts);
    },
    ...(own.rescore && dbPath
      ? { rescore: async (vec: Int8Array, ids: number[], budgetMs: number) => (disposed ? null : own.rescore!(vec, ids, budgetMs, dbPath)) }
      : {}),
    async suspend() { /* the lender's workers */ },
    resume() { /* the lender's workers */ },
    isSuspended: () => disposed || own.isSuspended(),
    available: () => own.available(),
    running: () => (disposed ? { query: false, passage: false } : own.running()),
    releasePassageWorker: async () => false,
    async dispose() { disposed = true; },
  };
}
