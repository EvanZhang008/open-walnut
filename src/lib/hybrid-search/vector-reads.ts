/**
 * Vector reads of one index file with no embed worker: the rescore and the recall of a query whose
 * vector came from elsewhere (embed-elsewhere.ts), while this machine's own query worker is stopped.
 *
 * They run on a search worker thread of their own (search-reader.ts: a read-only connection, no
 * model library), never on the caller's event loop and never on the thread the keyword searches
 * use: a cold read of the vectors is seconds of disk. The thread starts with the first such read and
 * gives back its page cache and the matrix after a minute without one.
 *
 * A read outlives the wait of its caller: ending the thread at each missed wait would throw away the
 * pages it just read, and the next search would be as cold.
 */
import type { SearchDb } from './db.js';
import type { RecallRead } from './doc-vec-cosine.js';
import type { RecallHit } from './embedder.js';
import { searchReader } from './search-reader.js';

const IDLE_MS = 60_000;
/** A read not answered by then is stuck, and its thread is ended. */
const STUCK_MS = 30_000;

export interface VectorReads {
  /** Max cosine per doc of `ids`; with `firstOnlyMs`, of each doc's first passage, read for at most that long. Null past `budgetMs` or on a failure. */
  cosines(vec: Int8Array, ids: number[], budgetMs: number, firstOnlyMs?: number): Promise<RecallRead | null>;
  /** The index's nearest docs. Null past `budgetMs` or on a failure. */
  recall(vec: Int8Array, k: number, budgetMs: number): Promise<RecallHit[] | null>;
}

/** `promise`'s value, or null once `ms` passed or it failed. */
export async function withinMs<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  promise.catch(() => {}); // settled after the wait ended ≠ unhandled
  try {
    // REF'd: it bounds the wait, and it is cleared below.
    return await Promise.race([promise, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function createVectorReads(db: SearchDb): VectorReads & { close(): void; readonly started: number } {
  const reader = searchReader(db, { maxWorkers: 1, idleMs: IDLE_MS, name: 'vector worker' });
  return {
    // `slice`: the vector may be a view into a larger buffer.
    cosines: (vec, ids, budgetMs, firstOnlyMs) => withinMs(reader.read({
      op: 'cosines', vec: vec.slice(), ids, ...(firstOnlyMs !== undefined ? { firstOnlyUntil: Date.now() + firstOnlyMs } : {}),
    }, { deadlineMs: STUCK_MS }), budgetMs),
    recall: (vec, k, budgetMs) => withinMs(reader.read({ op: 'recall', vec: vec.slice(), k }, { deadlineMs: STUCK_MS }), budgetMs),
    close: () => reader.close(),
    get started() { return reader.state.started; },
  };
}
