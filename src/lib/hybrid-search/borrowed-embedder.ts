/**
 * A second index embedding with another index's embedder (SearchIndexOptions.borrowEmbedder), so
 * a host that keeps two indexes (one per corpus, each with its own statistics) holds one model.
 *
 * The lender keeps everything that is its own: its workers, their lifecycle (suspend, resume,
 * release, dispose do nothing here) and its query cache. A borrower asks a query with the same
 * recall depth as the lender's own lane, so one inference and one cache entry serve both; the
 * recall list names the lender's docs, so the borrower drops it. The rescore's vector read runs in
 * the lender's query worker on a readonly connection to the BORROWER's file, so the host thread
 * never reads vectors.
 *
 * The borrower's own recall (docs no keyword lane reached: a paraphrase that shares no word) is that
 * same read over its newest docs with vectors, at most BORROWED_RECALL_MAX_DOCS, the best `recallK`
 * kept: the recall the lender's worker does over its cached matrix, without a matrix per file. A
 * borrower is meant for a small corpus (threads: a few thousand docs), where one read is cheap; the
 * index's search then treats the list exactly as the lender's (index.ts, the recall union).
 */
import { RESCORE_BUDGET_MS, type Embedder, type RecallHit } from './embedder.js';

/** Docs a borrower's recall reads at most, newest first. */
export const BORROWED_RECALL_MAX_DOCS = 5_000;

/** The borrower's docs a recall reads: its newest with vectors, at most `max` (index.ts). */
export type RecallIds = (max: number) => number[];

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

/** The lender's embedder as the borrower at `dbPath` sees it (no dbPath: in-thread rescore, no recall). */
export function borrowedEmbedder(loan: EmbedderLoan, dbPath: string | undefined, recallIds?: RecallIds): Embedder {
  const own = loan.embedder;
  let disposed = false;
  /** The borrower's best `k` docs by meaning; none when its worker cannot read them in time. */
  const ownRecall = async (vec: Int8Array, k: number): Promise<RecallHit[]> => {
    if (!own.rescore || !dbPath || !recallIds) return [];
    const ids = recallIds(BORROWED_RECALL_MAX_DOCS);
    if (ids.length === 0) return [];
    const best = await own.rescore(vec, ids, RESCORE_BUDGET_MS, dbPath);
    if (!best || disposed) return [];
    return [...best].sort((a, b) => b[1] - a[1]).slice(0, k).map(([docId, cos]) => ({ docId, cos }));
  };
  return {
    async embedQuery(text, deadlineMs, recallK) {
      if (disposed) return null;
      const reply = await own.embedQuery(text, deadlineMs, recallK);
      if (!reply || disposed) return null;
      const recall = recallK ? await ownRecall(reply.vec, recallK) : [];
      return { vec: reply.vec, recall, ...(reply.source ? { source: reply.source } : {}) };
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
