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
 * The borrower's own recall (docs no keyword lane reached: a paraphrase that shares no word) reads
 * its newest docs with vectors, at most BORROWED_RECALL_MAX_DOCS, the best `recallK` kept: the
 * recall the lender's worker does over its cached matrix, without a matrix per file. Like the
 * lender's, it reads one vector per doc (seq 0), never every passage, and the worker reads for at
 * most BORROWED_RECALL_WORK_MS, then answers what it has (`recallPartial`: the search says its
 * by-meaning half is partial). It yields between statements, so a search of the lender's index
 * that arrives meanwhile is answered first: a thread search never holds up the task search.
 *
 * Measured 2026-12-09 on a loaded Linux dev host (tests/lib/hybrid-search-borrowed-recall.test.ts:
 * a temp file of 5,000 invented docs, three 1,024-byte passages each, warm page cache): the read of
 * every passage (the recall before this bound, 15,000 vectors, one uninterrupted job) took 319 ms;
 * the first-passage read (5,000 vectors) 179 ms, in statements of 500 docs (about 18 ms each) with
 * a yield between them. Cold or under memory pressure the read is several times slower
 * (embedder.ts RESCORE_BUDGET_MS); the work budget bounds it, and no other search waits more than
 * one statement behind it.
 */
import { RESCORE_BUDGET_MS, type Embedder, type RecallHit } from './embedder.js';
import type { VectorReads } from './vector-reads.js';

/** Docs a borrower's recall reads at most, newest first. */
export const BORROWED_RECALL_MAX_DOCS = 5_000;

/** How long the worker reads a borrower's recall at most before answering what it has. */
export const BORROWED_RECALL_WORK_MS = 250;

/** The borrower's docs a recall reads: its newest with vectors, at most `max` (index.ts, read off the loop). Null when they could not be read in time. */
export type RecallIds = (max: number) => Promise<number[] | null>;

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

/** The lender's embedder as the borrower at `dbPath` sees it (no dbPath: in-thread rescore, no recall).
 *  `reads`: the borrower's own file read without an embed worker (vector-reads.ts). */
export function borrowedEmbedder(loan: EmbedderLoan, dbPath: string | undefined, recallIds?: RecallIds, reads?: VectorReads): Embedder {
  const own = loan.embedder;
  let disposed = false;
  /** The borrower's best `k` docs by meaning; none when its worker cannot read them in time. */
  const ownRecall = async (vec: Int8Array, k: number): Promise<{ hits: RecallHit[]; partial: boolean; missing?: boolean }> => {
    const none = { hits: [], partial: false };
    if (!own.recallRead || !dbPath || !recallIds) return none;
    const ids = await recallIds(BORROWED_RECALL_MAX_DOCS);
    if (!ids || disposed) return { ...none, missing: true };
    if (ids.length === 0) return none;
    const read = await own.recallRead(vec, ids, RESCORE_BUDGET_MS, BORROWED_RECALL_WORK_MS, dbPath, reads);
    if (!read || disposed) return { ...none, missing: true };
    const hits = [...read.best].sort((a, b) => b[1] - a[1]).slice(0, k).map(([docId, cos]) => ({ docId, cos }));
    return { hits, partial: read.partial };
  };
  return {
    async embedQuery(text, deadlineMs, recallK) {
      if (disposed) return null;
      const reply = await own.embedQuery(text, deadlineMs, recallK);
      if (!reply || disposed) return null;
      const recall: Awaited<ReturnType<typeof ownRecall>> = recallK ? await ownRecall(reply.vec, recallK) : { hits: [], partial: false };
      return {
        vec: reply.vec,
        recall: recall.hits,
        ...(reply.source ? { source: reply.source } : {}),
        ...(reply.by ? { by: reply.by } : {}),
        ...(recall.partial ? { recallPartial: true } : {}),
        ...(recall.missing ? { recallMissing: true } : {}),
      };
    },
    // The doc is not passed on: another machine keeps a copy of the LENDER's docs, never of these,
    // so who may read them there is not known, and these texts stay here (embedder.ts embedPassages).
    async embedPassages(texts, doc) {
      if (disposed) throw new Error('borrowed embedder released');
      const since = Date.now();
      const rows = await own.embedPassages(doc ? texts.slice(0, 1) : texts);
      doc?.embedded?.('local', rows.length, Date.now() - since);
      return rows;
    },
    ...(own.rescore && dbPath
      ? { rescore: async (vec: Int8Array, ids: number[], budgetMs: number) => (disposed ? null : own.rescore!(vec, ids, budgetMs, dbPath, reads)) }
      : {}),
    async suspend() { /* the lender's workers */ },
    resume() { /* the lender's workers */ },
    isSuspended: () => disposed || own.isSuspended(),
    elsewhere: () => ({ query: !disposed && own.elsewhere().query, passages: false }),
    embedCounts: () => own.embedCounts(),
    space: own.space,
    available: () => own.available(),
    running: () => (disposed ? { query: false, passage: false } : own.running()),
    // The lender's worker: its cold load is the one a borrowed query waits on.
    coldLoadMs: () => own.coldLoadMs(),
    releasePassageWorker: async () => false,
    async dispose() { disposed = true; },
  };
}
