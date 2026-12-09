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
 *   - every sweep removes any thread document the SHARED index holds (none is ever written there)
 *
 * Keyword search finds a document as soon as it is written; this index's own vector backfill embeds
 * it later with the shared index's model (README: a doc without vectors ranks by keyword alone).
 */
import { docStampsOfKind, MISSING_VEC_SCAN_LIMIT, type Doc, type MissingVecCursor, type SearchIndex } from '../../lib/hybrid-search/index.js';
import { readThreads, threadTaskIds } from '../org/threads-store.js';
import { taskStoreSnapshot } from '../task-manager.js';
import { onThreadsWritten } from '../org/threads-written.js';
import { EventNames, type EventBus } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { createIncrementalQueue } from './incremental-queue.js';
import { THREAD_DOC_KIND, threadNodePrefix, threadToDocs } from './thread-docs.js';
import { threadsSearchOn } from './threads-search-switch.js';
import { getThreadSearchIndex, onThreadIndexEmptied, removeThreadSearchIndex } from './thread-search-index.js';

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
  for (const node of nodes) {
    const keep = new Set<string>();
    if (on) {
      const file = await readThreads(node);
      if (opts.skipUnchanged && lastSynced.get(node) === file) continue;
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
  }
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

/**
 * The shared index never holds a thread document; one that does (written by a build before threads
 * had an index of their own) has them removed, a hundred at a time with a yield between.
 */
export async function purgeSharedThreadDocs(shared: SearchIndex): Promise<number> {
  let removed = 0;
  for (const ref of docStampsOfKind(shared.db, THREAD_DOC_KIND).keys()) {
    shared.remove(THREAD_DOC_KIND, ref);
    if (++removed % 100 === 0) await new Promise<void>((resolve) => setImmediate(resolve));
  }
  return removed;
}

/** Wall-clock budget of one vector batch, and the pause between two (wiring.ts paces the same way). */
const THREAD_VEC_BATCH_BUDGET_MS = 15_000;
const THREAD_VEC_PAUSE_MS = 250;

/**
 * Embed the thread index's documents that have no vectors yet, batch by batch until drained, with
 * the shared index's model (a borrowed embedder: no second model). A held walk (memory pressure, no
 * model library) or a stalled worker stops; the next sync or sweep starts it again.
 */
export async function backfillThreadVectors(index: SearchIndex, stopped: () => boolean): Promise<number> {
  let cursor: MissingVecCursor | null = null;
  let embedded = 0;
  for (;;) {
    if (stopped()) return embedded;
    const r = await index.backfillVectors({ batchDocs: 16, cursor, scanLimit: MISSING_VEC_SCAN_LIMIT, budgetMs: THREAD_VEC_BATCH_BUDGET_MS });
    embedded += r.embedded;
    if (r.drained || r.stalled || (r.scanned === undefined && r.embedded === 0)) return embedded;
    cursor = r.cursor;
    await new Promise<void>((resolve) => setTimeout(resolve, THREAD_VEC_PAUSE_MS).unref?.());
  }
}

export interface ThreadIndexing {
  /** Sweep every node (force: also the nodes that did not change since their last sync). */
  sweep(force?: boolean): Promise<ThreadSyncCounts>;
  /** Run the queued node syncs now (tests). */
  flushNow(): Promise<void>;
  stop(): Promise<void>;
}

/** Debounce of a node's sync: a burst of writes to one node (a turn's end) is one sync. */
const THREAD_SYNC_DEBOUNCE_MS = 500;

/**
 * The live half (search/wiring.ts startSearchV2Wiring, given the SHARED index only to clear it): a
 * node's sync after each write of its threads, and a forced sweep when the switch flips. The switch
 * is read at each sync, so a sync queued before it went off writes nothing (the sweep after the
 * flip deletes the file).
 */
export function startThreadIndexing(shared: SearchIndex, bus: EventBus): ThreadIndexing {
  let stopped = false;
  let embedding: Promise<unknown> | null = null;
  const embedLater = (index: SearchIndex) => {
    if (embedding || stopped) return;
    embedding = backfillThreadVectors(index, () => stopped)
      .catch((err) => log.memory.warn('search-v2 thread vector backfill failed', { error: err instanceof Error ? err.message : String(err) }))
      .finally(() => { embedding = null; });
  };
  const write = (index: SearchIndex): DocWriter => (doc) => { index.upsert(doc); };
  // A fresh (or gate-wiped) file holds nothing: the next sweep writes every node again.
  const offEmptied = onThreadIndexEmptied(() => lastSynced.clear());
  const queue = createIncrementalQueue({
    debounceMs: THREAD_SYNC_DEBOUNCE_MS,
    dispatch: async (nodes) => {
      if (!(await threadsSearchOn())) return;
      const index = getThreadSearchIndex();
      const c = await syncThreadNodes(index, nodes, write(index), true);
      if (c.written) embedLater(index);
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
      const purged = await purgeSharedThreadDocs(shared);
      if (purged) log.memory.info('search-v2 removed thread documents from the shared index', { purged });
      if (!(await threadsSearchOn())) {
        lastSynced.clear();
        await removeThreadSearchIndex();
        return { written: 0, removed: 0 };
      }
      const index = getThreadSearchIndex();
      const c = await sweepThreadDocs(index, write(index), true, { force });
      embedLater(index);
      return c;
    })();
    try { return await sweeping; } finally { sweeping = null; }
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
    flushNow: () => queue.flushNow(),
    async stop() {
      stopped = true;
      off();
      offEmptied();
      bus.unsubscribe('search-v2-thread-switch');
      await queue.stop();
      await embedding;
    },
  };
}

/** Test hook: forget what each node held at its last sync. */
export function forgetThreadSyncsForTests(): void {
  lastSynced.clear();
}
