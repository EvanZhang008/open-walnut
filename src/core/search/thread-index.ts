/**
 * Threads in the thread index (experiment threads_search, thread-search-index.ts: a file of its own,
 * so the shared index's corpus never holds them): the node is the unit of every write.
 *
 *   - every write of a node's threads (org/threads-written.ts, told by the one threads write) queues
 *     that node; its sync serializes the node's threads (thread-docs.ts), upserts each document (an
 *     unchanged one costs a hash compare) and removes every other document of the node: a merge, a
 *     move, a split, a delete and a re-keying by numbers all come out right with no case of their own
 *   - a sweep over every node with threads and every node the index still holds: at start, when the
 *     switch turns on or off, after a rebuild, and with the periodic file sweep (a node whose shared
 *     parsed threads did not change since its last sync costs nothing there)
 *   - switch off: the sync writes nothing and the sweep deletes the thread index's file
 *
 * Keyword search finds a document as soon as it is written; its vectors come later, from the shared
 * index's vector walk (wiring.ts: at the end of each pass, paced by its pause, before it releases the
 * passage worker) with the shared index's model. Until then it ranks by keyword alone (README), and
 * a thread search says by-meaning is not ready (threadsByMeaningReady).
 */
import { MISSING_VEC_SCAN_LIMIT, type Doc, type MissingVecCursor, type SearchIndex } from '../../lib/hybrid-search/index.js';
import { readThreads, threadTaskIds } from '../org/threads-store.js';
import { taskStoreSnapshot } from '../task-manager.js';
import { onThreadsWritten } from '../org/threads-written.js';
import { EventNames, type EventBus } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { createIncrementalQueue } from './incremental-queue.js';
import { THREAD_DOC_KIND, threadNodePrefix, threadToDocs } from './thread-docs.js';
import { threadsSearchOn } from './threads-search-switch.js';
import { noteThreadIndexWritten } from './thread-index-written.js';
import { getThreadSearchIndex, onThreadIndexEmptied, removeThreadSearchIndex, threadSearchIndexOpen } from './thread-search-index.js';

export type DocWriter = (doc: Doc) => void;

/** The refs of one node's thread documents (a range read on the unique (kind, ref) index). */
function nodeRefs(index: SearchIndex, node: string): string[] {
  const prefix = threadNodePrefix(node);
  // '/' + 1 is '0': every ref that starts with `<node>/` sorts below `<node>0`.
  const rows = index.db.prepare('SELECT ref FROM doc WHERE kind = ? AND ref >= ? AND ref < ?')
    .all(THREAD_DOC_KIND, prefix, `${node}0`) as Array<{ ref: string }>;
  return rows.map((r) => r.ref);
}

/** The nodes the index holds thread documents of. */
function indexedNodes(index: SearchIndex): Set<string> {
  const rows = index.db.prepare('SELECT ref FROM doc WHERE kind = ?').all(THREAD_DOC_KIND) as Array<{ ref: string }>;
  return new Set(rows.map((r) => r.ref.slice(0, r.ref.indexOf('/'))).filter(Boolean));
}

async function nodeTitles(nodes: readonly string[]): Promise<Map<string, string>> {
  const wanted = new Set(nodes);
  try {
    return new Map((await taskStoreSnapshot()).filter((t) => wanted.has(t.id)).map((t) => [t.id, t.title ?? '']));
  } catch {
    return new Map();
  }
}

/** The threads each node had at its last sync, so a sweep skips a node that did not change. */
const lastSynced = new Map<string, unknown>();

export interface ThreadSyncCounts { written: number; removed: number }

/**
 * Documents written or removed between two yields of a node's sync. A node can hold thousands of
 * requests (a first build, a gate wipe, the switch turned on), and each changed document is a
 * transaction with its full-text and substring columns: the event loop answers in between.
 */
export const THREAD_SYNC_YIELD_EVERY = 50;

const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

/**
 * One sync of a node at a time, whoever asks (a queued sync after a write, a sweep): each pauses
 * inside the node, so two at once could interleave, and a sweep that read the threads before a write
 * would then rewrite the old documents over the new ones and record the old threads as synced. The
 * second waits its turn and reads the threads only then, so the last to run writes what is on disk.
 */
const nodeTurns = new Map<string, Promise<unknown>>();

async function onNodeTurn<T>(node: string, run: () => Promise<T>): Promise<T> {
  const turn = (nodeTurns.get(node) ?? Promise.resolve()).catch(() => undefined).then(run);
  const tail = turn.catch(() => undefined);
  nodeTurns.set(node, tail);
  try {
    return await turn;
  } finally {
    if (nodeTurns.get(node) === tail) nodeTurns.delete(node);
  }
}

/** Write the documents of `nodes` as their threads read now (none with the switch off). */
export async function syncThreadNodes(
  index: SearchIndex,
  nodes: readonly string[],
  write: DocWriter,
  on: boolean,
  opts: { skipUnchanged?: boolean } = {},
): Promise<ThreadSyncCounts> {
  const counts: ThreadSyncCounts = { written: 0, removed: 0 };
  const titles = on ? await nodeTitles(nodes) : new Map<string, string>();
  let sinceYield = 0;
  const step = async () => {
    if (++sinceYield < THREAD_SYNC_YIELD_EVERY) return;
    sinceYield = 0;
    await yieldToLoop();
  };
  const syncNode = async (node: string) => {
    const keep = new Set<string>();
    if (on) {
      const file = await readThreads(node);
      if (opts.skipUnchanged && lastSynced.get(node) === file) return;
      for (const t of file.threads) {
        for (const doc of threadToDocs(t, { taskId: node, title: titles.get(node) })) {
          write(doc);
          keep.add(doc.ref);
          counts.written++;
          await step();
        }
      }
      lastSynced.set(node, file);
    } else {
      lastSynced.delete(node);
    }
    for (const ref of nodeRefs(index, node)) {
      if (keep.has(ref)) continue;
      index.remove(THREAD_DOC_KIND, ref);
      counts.removed++;
      await step();
    }
  };
  for (const node of nodes) await onNodeTurn(node, () => syncNode(node));
  // After the writes, so a search that runs next reads them: the memo drops its thread answers.
  if (counts.written > 0 || counts.removed > 0) noteThreadIndexWritten();
  return counts;
}

/**
 * Every node with threads, and every node the index still holds documents of (its threads are
 * gone), one node at a time with a yield between: the event loop answers in between.
 */
export async function sweepThreadDocs(index: SearchIndex, write: DocWriter, on: boolean, opts: { force?: boolean } = {}): Promise<ThreadSyncCounts> {
  const nodes = new Set(on ? await threadTaskIds() : []);
  for (const node of indexedNodes(index)) nodes.add(node);
  const total: ThreadSyncCounts = { written: 0, removed: 0 };
  for (const node of nodes) {
    const c = await syncThreadNodes(index, [node], write, on, { skipUnchanged: !opts.force });
    total.written += c.written;
    total.removed += c.removed;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return total;
}

/** Wall-clock budget of one vector batch (wiring.ts VEC_BATCH_BUDGET_MS does the same for the shared walk). */
const THREAD_VEC_BATCH_BUDGET_MS = 15_000;

/** How a thread backfill ended: drained means no thread document still waits for its vectors. */
export interface ThreadBackfill { embedded: number; drained: boolean }

/**
 * Embed the thread index's documents that have no vectors yet, batch by batch until drained, with
 * the shared index's model (a borrowed embedder: no second model). The pause between two batches is
 * the shared walk's own (`pauseMs`, wiring.ts vecBatchPauseMs: memory, free memory and CPU). A held
 * walk (memory pressure, no model library) or a stalled worker stops; the next pass starts it again.
 */
export async function backfillThreadVectors(index: SearchIndex, stopped: () => boolean, pauseMs: () => number): Promise<ThreadBackfill> {
  let cursor: MissingVecCursor | null = null;
  let embedded = 0;
  for (;;) {
    if (stopped()) return { embedded, drained: false };
    const r = await index.backfillVectors({ batchDocs: 16, cursor, scanLimit: MISSING_VEC_SCAN_LIMIT, budgetMs: THREAD_VEC_BATCH_BUDGET_MS });
    embedded += r.embedded;
    // A drained answer that scanned nothing comes from an index with no embedder (no model): no
    // document will have vectors, so finding by meaning is not ready, whatever the walk says.
    if (r.drained) return { embedded, drained: r.scanned !== undefined };
    if (r.stalled || (r.scanned === undefined && r.embedded === 0)) return { embedded, drained: false };
    cursor = r.cursor;
    const pause = pauseMs();
    await new Promise<void>((resolve) => setTimeout(resolve, pause).unref?.());
  }
}

/**
 * Whether every thread document had its vectors at the last thread backfill, and nothing was
 * written since: a thread search tells its caller when finding by meaning still lags
 * (web/routes/search.ts). False until the first pass drains, and while the index embeds nothing.
 */
let threadVectorsCurrent = false;
export function threadsByMeaningReady(): boolean {
  return threadVectorsCurrent;
}

export interface ThreadIndexing {
  /** Sweep every node (force: also the nodes that did not change since their last sync). */
  sweep(force?: boolean): Promise<ThreadSyncCounts>;
  /**
   * Embed the thread documents that wait for vectors. Called by the shared index's vector walk at
   * the end of its pass (wiring.ts), before it releases the passage worker, and paced by its pause:
   * threads follow the same pacing and model release as every other document, never a write.
   */
  backfill(pauseMs: () => number): Promise<ThreadBackfill>;
  /** Run the queued node syncs now (tests). */
  flushNow(): Promise<void>;
  stop(): Promise<void>;
}

/** Debounce of a node's sync: a burst of writes to one node (a turn's end) is one sync. */
const THREAD_SYNC_DEBOUNCE_MS = 500;

/**
 * The live half (search/wiring.ts startSearchV2Wiring): a node's sync after each write of its
 * threads, and a forced sweep when the switch flips. The switch is read at each sync, so a sync
 * queued before it went off writes nothing (the sweep after the flip deletes the file). Vectors are
 * not embedded here: the shared index's vector walk asks `backfill` at the end of each pass.
 */
export function startThreadIndexing(bus: EventBus): ThreadIndexing {
  let stopped = false;
  let embedding: Promise<ThreadBackfill> | null = null;
  /** Thread documents written with new content: a backfill that drained is current only when none came during it. */
  let changes = 0;
  const changed = () => { changes++; threadVectorsCurrent = false; };
  const write = (index: SearchIndex): DocWriter => (doc) => {
    if (index.upsert(doc).changed) changed();
  };
  // A fresh (or gate-wiped) file holds nothing: the next sweep writes every node again.
  const offEmptied = onThreadIndexEmptied(() => { lastSynced.clear(); changed(); });
  const queue = createIncrementalQueue({
    debounceMs: THREAD_SYNC_DEBOUNCE_MS,
    dispatch: async (nodes) => {
      if (!(await threadsSearchOn())) return;
      const index = getThreadSearchIndex();
      await syncThreadNodes(index, nodes, write(index), true);
    },
    onError: (err, retryInMs) => log.memory.warn('search-v2 thread sync failed; retry scheduled', {
      error: err instanceof Error ? err.message : String(err), retryInMs,
    }),
  });
  const off = onThreadsWritten((node) => queue.enqueue(node, 'sync'));
  let sweeping: Promise<ThreadSyncCounts> | null = null;
  const sweep = async (force = false): Promise<ThreadSyncCounts> => {
    // One sweep at a time; a forced one asked during another runs after it.
    while (sweeping) await sweeping.catch(() => undefined);
    sweeping = (async () => {
      if (!(await threadsSearchOn())) {
        lastSynced.clear();
        changed();
        await removeThreadSearchIndex();
        return { written: 0, removed: 0 };
      }
      const index = getThreadSearchIndex();
      return await sweepThreadDocs(index, write(index), true, { force });
    })();
    try { return await sweeping; } finally { sweeping = null; }
  };
  const backfill = async (pauseMs: () => number): Promise<ThreadBackfill> => {
    if (embedding) return embedding;
    if (stopped || !threadSearchIndexOpen() || !(await threadsSearchOn())) return { embedded: 0, drained: false };
    const before = changes;
    const run = backfillThreadVectors(getThreadSearchIndex(), () => stopped, pauseMs).then((r) => {
      if (r.drained && changes === before) threadVectorsCurrent = true;
      return r;
    });
    embedding = run;
    try { return await run; } finally { embedding = null; }
  };
  let lastOn: boolean | null = null;
  bus.subscribe('search-v2-thread-switch', () => {
    void threadsSearchOn().then((on) => {
      if (lastOn === on) return;
      const first = lastOn === null;
      lastOn = on;
      // The first reading is the boot's: the start's sweep (wiring.ts) covers it.
      if (first) return;
      void sweep(true).then((c) => log.memory.info('search-v2 thread sweep after the switch', { on, ...c }))
        .catch((err) => log.memory.warn('search-v2 thread sweep failed', { error: err instanceof Error ? err.message : String(err) }));
    });
  }, { global: true, interest: [EventNames.CONFIG_CHANGED] });
  void threadsSearchOn().then((on) => { lastOn ??= on; });
  return {
    sweep,
    backfill,
    flushNow: () => queue.flushNow(),
    async stop() {
      stopped = true;
      off();
      offEmptied();
      bus.unsubscribe('search-v2-thread-switch');
      await queue.stop();
      await embedding?.catch(() => undefined);
    },
  };
}

/** Test hook: forget what each node held at its last sync. */
export function forgetThreadSyncsForTests(): void {
  lastSynced.clear();
}
