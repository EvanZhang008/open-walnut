/**
 * Threads in the search index (experiment threads_search): the node is the unit of every write.
 *
 *   - every write of a node's threads (org/threads-written.ts, told by the one threads write) queues
 *     that node; its sync serializes the node's threads (thread-docs.ts), upserts each document (an
 *     unchanged one costs a hash compare) and removes every other document of the node: a merge, a
 *     move, a split, a delete and a re-keying by numbers all come out right with no case of their own
 *   - a sweep over every node with threads and every node the index still holds: at start, when the
 *     switch turns on or off, after a rebuild, and with the periodic file sweep (a node whose shared
 *     parsed threads did not change since its last sync costs nothing there)
 *   - switch off: the sync and the sweep remove the thread documents and write none
 *
 * Keyword search finds a document as soon as it is written; the vector backfill embeds it later like
 * every other kind (README: a doc without vectors ranks by keyword alone).
 */
import type { Doc, SearchIndex } from '../../lib/hybrid-search/index.js';
import { readThreads, threadTaskIds } from '../org/threads-store.js';
import { taskStoreSnapshot } from '../task-manager.js';
import { onThreadsWritten } from '../org/threads-written.js';
import { EventNames, type EventBus } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { createIncrementalQueue } from './incremental-queue.js';
import { THREAD_DOC_KIND, threadNodePrefix, threadToDocs } from './thread-docs.js';
import { threadsSearchOn } from './threads-search-switch.js';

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

/** Every thread document, for a full build (search/build.ts iterateAllDocs). */
export async function* iterateThreadDocs(): AsyncGenerator<Doc> {
  const nodes = await threadTaskIds();
  const titles = await nodeTitles(nodes);
  for (const node of nodes) {
    const file = await readThreads(node);
    for (const t of file.threads) yield* threadToDocs(t, { taskId: node, title: titles.get(node) });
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
 * The live half (search/wiring.ts startSearchV2Wiring): a node's sync after each write of its
 * threads, and a forced sweep when the switch flips. The switch is read at each sync, so a sync
 * queued before it went off removes instead of writing.
 */
export function startThreadIndexing(index: SearchIndex, write: DocWriter, bus: EventBus): ThreadIndexing {
  const queue = createIncrementalQueue({
    debounceMs: THREAD_SYNC_DEBOUNCE_MS,
    dispatch: async (nodes) => { await syncThreadNodes(index, nodes, write, await threadsSearchOn()); },
    onError: (err, retryInMs) => log.memory.warn('search-v2 thread sync failed; retry scheduled', {
      error: err instanceof Error ? err.message : String(err), retryInMs,
    }),
  });
  const off = onThreadsWritten((node) => queue.enqueue(node, 'sync'));
  let sweeping: Promise<ThreadSyncCounts> | null = null;
  const sweep = async (force = false): Promise<ThreadSyncCounts> => {
    // One sweep at a time; a forced one asked during another runs after it.
    while (sweeping) await sweeping.catch(() => undefined);
    sweeping = (async () => sweepThreadDocs(index, write, await threadsSearchOn(), { force }))();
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
      off();
      bus.unsubscribe('search-v2-thread-switch');
      await queue.stop();
    },
  };
}

/** Test hook: forget what each node held at its last sync. */
export function forgetThreadSyncsForTests(): void {
  lastSynced.clear();
}
