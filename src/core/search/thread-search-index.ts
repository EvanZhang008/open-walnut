/**
 * The thread index (experiment threads_search): thread documents live in an index of their own,
 * `<WALNUT_HOME>/cache/thread-search.sqlite`, never in the shared one (search.sqlite).
 *
 * Why its own file: every document of an index counts in its corpus statistics (the full-text
 * table's term rarity, the df gate, the vocabulary the spelling and word-form lanes read), so a
 * thread document in the shared index moved the ranking of every task, memory and session search,
 * and would keep moving it as threads grow. Here a search that does not ask for `thread` reads
 * exactly the index it read before threads were searchable.
 *
 * The same library, the same kind weight, the same embedding model: the index borrows the shared
 * index's embedder (hybrid-search borrowed-embedder.ts), so no second model is loaded, a query is
 * embedded once for both, and the rescore reads this file in the shared index's query worker.
 * Derived and rebuilt from the thread files (thread-index.ts), machine-local in `cache/` (never
 * synced, never backed up). Opened only while the switch is on; switched off, the file is deleted.
 * A follower keeps none: its search copy is of the shared index alone.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createSearchIndex, type SearchIndex } from '../../lib/hybrid-search/index.js';
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import { reopenIfWiped } from '../../lib/sqlite-wiped.js';
import { SEARCH_WORKER_WARM_AFTER_MS, searchLaneOn, type SearchLaneOptions, type SearchV2Hit } from './search-lane.js';
import { THREAD_DOC_KIND } from './thread-docs.js';
import { noteThreadIndexWritten } from './thread-index-written.js';

/** The kinds this index holds: threads alone, weighed as they were in the shared index. */
const THREAD_INDEX_KINDS = { [THREAD_DOC_KIND]: { weight: 0.9 } } as const;

export function threadSearchIndexPath(home = WALNUT_HOME): string {
  return path.join(home, 'cache', 'thread-search.sqlite');
}

/**
 * The shared index (search.sqlite) as wiring.ts lends it: its handle, whose embedder this index
 * borrows, and whether search is on. Lent rather than imported, because wiring.ts imports this
 * module (through thread-index.ts) and a static cycle hands a module to its importers half-loaded.
 */
export interface SharedSearchIndex { index: () => SearchIndex; enabled: () => boolean }
let lent: SharedSearchIndex | null = null;

/** wiring.ts lends the shared index once, as it loads. */
export function lendSharedSearchIndex(source: SharedSearchIndex): void {
  lent = source;
}

function sharedIndex(): SharedSearchIndex {
  if (!lent) throw new Error('thread search index: the shared search index is not loaded (search/wiring.ts lends it)');
  return lent;
}

let handle: SearchIndex | null = null;
/** The shared index whose embedder `handle` borrows: a reopened shared index means a reopen here. */
let lender: SearchIndex | null = null;
let handlePath = '';
const reopenListeners = new Set<() => void>();

/** Told when the index was opened fresh with no documents (a version gate wiped it, or a new file). */
export function onThreadIndexEmptied(listener: () => void): () => void {
  reopenListeners.add(listener);
  return () => { reopenListeners.delete(listener); };
}

function open(): SearchIndex {
  const dbPath = threadSearchIndexPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const shared = sharedIndex().index();
  const opened = createSearchIndex({
    dbPath,
    kinds: THREAD_INDEX_KINDS,
    borrowEmbedder: shared,
    logger: (level, msg, data) => log.memory[level](msg, { ...data, index: 'threads' }),
    // Opened by a sync before any thread search: its search worker is ready by then.
    warmSearchWorkerAfterMs: SEARCH_WORKER_WARM_AFTER_MS,
  });
  lender = shared;
  handlePath = dbPath;
  if (!opened.hasDocs()) {
    for (const listener of reopenListeners) listener();
    noteThreadIndexWritten();
  }
  return opened;
}

function closeHandle(h: SearchIndex): void {
  try { h.close(); } catch { /* already closed */ }
}

/** The thread index, opened on first use (the shared index's handle is opened the same way). */
export function getThreadSearchIndex(): SearchIndex {
  if (handle && lender !== sharedIndex().index()) {
    // The shared index was reopened: its old embedder is gone, so borrow the new one.
    closeHandle(handle);
    handle = null;
  }
  if (handle) {
    handle = reopenIfWiped(handlePath, handle, open, closeHandle);
    return handle;
  }
  handle = open();
  return handle;
}

export function threadSearchIndexOpen(): boolean {
  return handle !== null;
}

/** The switch went off: close the index and delete its file (and SQLite's side files). */
export async function removeThreadSearchIndex(home = WALNUT_HOME): Promise<boolean> {
  if (handle) closeHandle(handle);
  handle = null;
  lender = null;
  const file = threadSearchIndexPath(home);
  let removed = false;
  for (const p of [file, `${file}-wal`, `${file}-shm`]) {
    try { await fsp.rm(p); removed = true; } catch { /* not there */ }
  }
  noteThreadIndexWritten();
  return removed;
}

/** The thread lane of a search: the same hybrid lane as the shared index's, on this file. */
export async function threadSearchLane(
  query: string,
  options: Omit<SearchLaneOptions, 'kinds'> = {},
): Promise<SearchV2Hit[]> {
  if (!sharedIndex().enabled()) return [];
  return searchLaneOn(getThreadSearchIndex(), query, { ...options, kinds: [THREAD_DOC_KIND] });
}

/** Test hook: drop the handle so a fresh WALNUT_HOME gets a fresh index. */
export function resetThreadSearchIndexForTests(): void {
  if (handle) closeHandle(handle);
  handle = null;
  lender = null;
}
