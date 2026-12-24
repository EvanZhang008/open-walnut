/**
 * The semantic rescore's vector read and cosine math, in one place for both
 * sides that run it: the query-lane embed worker (embed-worker.ts, the normal
 * path, off the host's event loop) and searchSemantic's in-thread fallback for
 * an index the worker cannot open (index.ts, a :memory: db). Imports nothing,
 * so the worker bundle stays the worker alone.
 */

/** Cosine of two int8 vectors of the same length; 0 when either is all zeros. */
export function cosineInt8(a: Int8Array, b: Int8Array): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

/** The one statement shape the rescore reads (better-sqlite3 API, src/lib/sqlite.ts). */
export interface VecReader {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}

/** Ids per statement: well under SQLite's bound-parameter limit. A recall read stops, and yields,
 *  only between statements. */
export const IDS_PER_STATEMENT = 500;

/** Max cosine per doc of one statement's ids into `best`; `firstOnly` reads each doc's seq 0 alone. */
function readChunkInto(db: VecReader, query: Int8Array, chunk: readonly number[], best: Map<number, number>, firstOnly: boolean): void {
  const rows = db.prepare(
    `SELECT doc_id, vec FROM doc_vec WHERE doc_id IN (${chunk.map(() => '?').join(',')})${firstOnly ? ' AND seq = 0' : ''}`,
  ).all(...chunk) as Array<{ doc_id: number; vec: Uint8Array }>;
  for (const row of rows) {
    if (row.vec.byteLength !== query.length) continue;
    const cos = cosineInt8(query, new Int8Array(row.vec.buffer, row.vec.byteOffset, row.vec.byteLength));
    const prev = best.get(row.doc_id);
    if (prev === undefined || cos > prev) best.set(row.doc_id, cos);
  }
}

/**
 * Max cosine of `query` over each doc's chunk vectors (the best-matching
 * passage speaks for the doc). A vector whose length differs from the query's
 * is skipped (the model changed mid-flight); a doc with no usable vector is
 * absent from the result.
 */
export function readMaxCosines(db: VecReader, query: Int8Array, ids: readonly number[]): Map<number, number> {
  const best = new Map<number, number>();
  for (let from = 0; from < ids.length; from += IDS_PER_STATEMENT) {
    readChunkInto(db, query, ids.slice(from, from + IDS_PER_STATEMENT), best, false);
  }
  return best;
}

/** A recall read's answer: the cosines it read, and whether it stopped at its time before the last doc. */
export interface RecallRead {
  best: Map<number, number>;
  partial: boolean;
}

/** The recall read below, statement by statement: a `yield` before every one after the first. */
function* firstPassageRead(db: VecReader, query: Int8Array, ids: readonly number[], stopAt: number): Generator<void, RecallRead> {
  const best = new Map<number, number>();
  for (let from = 0; from < ids.length; from += IDS_PER_STATEMENT) {
    if (from > 0) yield;
    if (Date.now() >= stopAt) return { best, partial: true };
    readChunkInto(db, query, ids.slice(from, from + IDS_PER_STATEMENT), best, true);
  }
  return { best, partial: false };
}

/**
 * The recall read of an index whose worker keeps no matrix of it (a borrower's, borrowed-embedder.ts):
 * cosine of `query` against each doc's FIRST passage only (seq 0, one vector per doc, the vector the
 * lender's own recall reads), statement by statement, stopping at `stopAt` (epoch ms) with what it has.
 * `between` runs before every statement after the first: the worker yields there, so a job that
 * arrived meanwhile (a search of the main index) is answered before the read goes on.
 */
export async function readRecallCosines(
  db: VecReader,
  query: Int8Array,
  ids: readonly number[],
  stopAt: number,
  between: () => Promise<void> = async () => {},
): Promise<RecallRead> {
  const read = firstPassageRead(db, query, ids, stopAt);
  for (;;) {
    const step = read.next();
    if (step.done) return step.value;
    await between();
  }
}

/** The same read in one go, for a thread that serves nothing else meanwhile (vector-reads.ts). */
export function readRecallCosinesNow(db: VecReader, query: Int8Array, ids: readonly number[], stopAt: number): RecallRead {
  const read = firstPassageRead(db, query, ids, stopAt);
  for (;;) {
    const step = read.next();
    if (step.done) return step.value;
  }
}
