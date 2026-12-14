/**
 * The session store's full load in a server (session-tracker.ts loadStoreRows): the rows of the
 * store cache's scan read on a worker thread, and decoded on the loop in slices.
 *
 * In place, the scan is one native call that holds the loop thread to its last row. At a host's
 * restart on 2026-12-13 it held clouddev's loop 3,729 ms (8,317 rows, 45 MB of payload, its file
 * cold; on a copy, cold, 4.6 to 5.6 s wall for 0.5 s of CPU, 76 MB fetched from storage), and the
 * Mac's 398 ms three seconds after its start. The rows come back in parts of SESSION_ROWS_PER_MESSAGE
 * and are decoded in slices of the loop budget, so no one step holds the loop long either. Which
 * read applies, and when one is read again, is session-tracker.ts's.
 */
import { LOOP_BUDGET_MS } from '../providers/loop-budget.js';
import { readOffThread } from '../lib/sqlite-read-worker.js';
import type { Database } from '../lib/sqlite.js';
import { decodeSessionRow, sessionCacheReadQueries } from './session-db.js';
import type { SessionRecord } from './types.js';

/** A load that has not applied its rows by then gives up, and its readers scan in place (session-tracker.ts loadOffThread). */
export const SESSION_LOAD_DEADLINE_MS = 30_000;

/** Rows per message from the worker: under 1 MB of a host's rows (the texts are left in SQLite), a few ms for the loop to take. */
export const SESSION_ROWS_PER_MESSAGE = 500;

/** The store cache's scan (session-db.ts sessionCacheRows), its rows read on a worker thread from one snapshot of `db`'s file. */
export async function readSessionRowsOffThread(db: Database, deadlineMs = SESSION_LOAD_DEADLINE_MS): Promise<Record<string, any>[]> {
  const { queries, rowsOf } = sessionCacheReadQueries(db);
  return rowsOf(await readOffThread(db, queries, { deadlineMs, chunkRows: SESSION_ROWS_PER_MESSAGE }));
}

/**
 * The loop's own setImmediate, taken when this module loads: a test's fake timers (installed later)
 * never hold back a server's load.
 */
const yieldTurn: () => Promise<void> = ((real) => () => new Promise<void>((resolve) => { real(resolve); }))(globalThis.setImmediate);

/** The cached records of the rows (decodeSessionRow), yielding the loop every `sliceMs` of decoding. No one's until applied. */
export async function decodeSessionRowsInSlices(rows: readonly Record<string, any>[], sliceMs = LOOP_BUDGET_MS): Promise<SessionRecord[]> {
  const out = new Array<SessionRecord>(rows.length);
  let sliceAt = performance.now();
  for (let i = 0; i < rows.length; i++) {
    if (performance.now() - sliceAt >= sliceMs) { await yieldTurn(); sliceAt = performance.now(); }
    out[i] = decodeSessionRow(rows[i]!);
  }
  return out;
}
