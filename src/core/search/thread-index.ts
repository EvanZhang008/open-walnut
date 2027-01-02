/**
 * Threads in the thread index (experiment threads_search, thread-search-index.ts: a file of its own,
 * so the shared index's corpus never holds them): the node is the unit of every write.
 *
 *   - every write of a node's threads (org/threads-written.ts, told by the one threads write) queues
 *     that node; its sync serializes the node's threads (thread-docs.ts), upserts each document (an
 *     unchanged one costs a hash compare) and removes every other document of the node: a merge, a
 *     move, a split, a delete and a re-keying by numbers all come out right with no case of their own.
 *     A closed card past its week stays found: its documents are kept though no list shows it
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
import { MISSING_VEC_SCAN_LIMIT, type BackfillVectorsResult, type Doc, type MissingVecCursor, type SearchIndex } from '../../lib/hybrid-search/index.js';
import { prefetchThreadReads, readThreads, threadTaskIds, threadsPastWeek } from '../org/threads-store.js';
import { withReadScope } from '../read-scope.js';
import { taskStoreSnapshot } from '../task-manager.js';
import { noteUnseenWritten, onThreadsWritten, takeUnseenWritten } from '../org/threads-written.js';
import type { OrgThread } from '../org/threads-model.js';
import { EventNames, type EventBus } from '../event-bus.js';
import { log } from '../../logging/index.js';
import { createIncrementalQueue } from './incremental-queue.js';
import { THREAD_DOC_KIND, threadNodePrefix, threadToDocs, threadWorkToken } from './thread-docs.js';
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

const threadOfRef = (ref: string): string => ref.split('/')[1] ?? '';
/** Of each node, the closed cards past their week that say nothing to index (a merge's record): none of them is read again at each sync. */
const wordless = new Map<string, ReadonlySet<string>>();

/** The nodes the index holds thread documents of. */
function indexedNodes(index: SearchIndex): Set<string> {
  const rows = index.db.prepare('SELECT ref FROM doc WHERE kind = ?').all(THREAD_DOC_KIND) as Array<{ ref: string }>;
  return new Set(rows.map((r) => r.ref.slice(0, r.ref.indexOf('/'))).filter(Boolean));
}

interface ThreadPlace { node: string; thread: string }
const placesOf = (rows: ReadonlyArray<{ ref: string }>): ThreadPlace[] => {
  const at = new Map(rows.map((r) => r.ref.split('/')).map(([node, thread]) => [`${node}/${thread}`, { node: node!, thread: thread! }]));
  return [...at.values()];
};
const IDENT_OF = 'SELECT d.ref AS ref FROM ident i JOIN doc d ON d.id = i.doc_id WHERE';

/** The threads that hold a link of their own naming `needle` (lowercase): where to look, never the
 *  answer, as the store may have moved on. The links are few, a range of the identifier table. */
export function threadsHoldingLink(needle: string): ThreadPlace[] {
  if (!threadsSearchOn()) return [];
  return placesOf(getThreadSearchIndex().db.prepare(`${IDENT_OF} i.token >= 'http' AND i.token < 'httq' AND instr(i.token, ?) > 0 LIMIT 500`).all(needle) as Array<{ ref: string }>);
}

/** The threads whose work the task does, on any task's list: where to look, as above. */
export function threadsWorkedBy(taskId: string): ThreadPlace[] {
  if (!threadsSearchOn()) return [];
  return placesOf(getThreadSearchIndex().db.prepare(`${IDENT_OF} i.token = ? LIMIT 50`).all(threadWorkToken(taskId).toLowerCase()) as Array<{ ref: string }>);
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
 * Documents written or removed in one transaction, with a yield after it. A node can hold thousands
 * of requests (a first build, a gate wipe, the switch turned on): the event loop answers in between.
 *
 * One transaction for the batch, not one a document (2026-12-10): each transaction is a full-text
 * segment of its own, which the next few merge and write again, and a server that built this index
 * from empty wrote a 214 MB WAL. Measured on 1,500 documents of 3 KB
 * (tests/lib/hybrid-search-build-writes.test.ts), as WAL bytes over the finished index's size: one
 * a transaction 14.1, 50 a transaction 2.6.
 */
export const THREAD_SYNC_YIELD_EVERY = 50;
/** Cards read and worded between two turns of the loop. */
const CARDS_AT_ONCE = 20;

/** How many nodes a sweep reads and writes together, so that nodes of a few threads each share transactions. */
const SWEEP_NODES_TOGETHER = 25;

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

/**
 * The turns of several nodes at once, taken one after another in the order given. Only a sweep
 * holds more than one, and one sweep runs at a time (startThreadIndexing), so two holders never
 * wait for each other: every other sync holds one node's turn and asks for no second.
 */
function onNodesTurn<T>(nodes: readonly string[], run: () => Promise<T>): Promise<T> {
  return nodes.reduceRight<() => Promise<T>>((inner, node) => () => onNodeTurn(node, inner), run)();
}

/**
 * Write the documents of `nodes` as their threads read now (none with the switch off).
 * `together`: the nodes are read and written as one group, their documents sharing transactions
 * (a sweep's nodes mostly hold a few threads each); else one node after another.
 */
export async function syncThreadNodes(
  index: SearchIndex,
  nodes: readonly string[],
  write: DocWriter,
  on: boolean,
  opts: { skipUnchanged?: boolean; together?: boolean } = {},
): Promise<ThreadSyncCounts> {
  const counts: ThreadSyncCounts = { written: 0, removed: 0 };
  const titles = on ? await nodeTitles(nodes) : new Map<string, string>();
  // Cards written on since the last pass, per node: a pass that fails leaves them to the next.
  const took: Array<[node: string, ids: ReadonlySet<string>]> = [];
  const syncGroup = async (group: readonly string[]): Promise<void> => {
    took.length = 0;
    try { await syncIn(group); } catch (err) { for (const [node, ids] of took) noteUnseenWritten(node, ids); throw err; }
  };
  const syncIn = async (group: readonly string[]) => {
    // What the group's nodes need: a document to write, or the ref of one to remove.
    const changes: Array<Doc | string> = [];
    const read: Array<[node: string, file: unknown]> = [], looked: Array<[node: string, past: ReadonlySet<string>]> = [];
    for (const node of group) {
      const keep = new Set<string>(), refs = nodeRefs(index, node);
      let past: ReadonlySet<string> = new Set();
      if (on) {
        const file = await readThreads(node);
        if (opts.skipUnchanged && lastSynced.get(node) === file) continue;
        // A closed card past its week, which no list shows (org/threads-week.ts), is found here: what it says changes no more but by a write on
        // it (org/threads-written.ts), so its documents stay as they are, and only one that has none yet or was written on is read.
        const wrote = takeUnseenWritten(node);
        took.push([node, wrote]);
        const closed = await threadsPastWeek(node), all = new Set(closed.ids), held = new Set(refs.map(threadOfRef)), bare = new Set(wordless.get(node));
        past = new Set(closed.ids.filter((id) => !wrote.has(id)));
        const docsOf = (t: OrgThread): number => { const docs = threadToDocs(t, { taskId: node, title: titles.get(node) }); for (const doc of docs) { changes.push(doc); keep.add(doc.ref); } return docs.length; };
        // A task may hold many hundred of them: read and worded a few at a time, and the loop is let go in between.
        const older = closed.ids.filter((id) => wrote.has(id) || (!held.has(id) && !bare.has(id)));
        for (let at = 0; at < older.length; at += CARDS_AT_ONCE) {
          for (const t of await closed.read(older.slice(at, at + CARDS_AT_ONCE))) { if (docsOf(t)) bare.delete(t.id); else bare.add(t.id); }
          await yieldToLoop();
        }
        for (const [i, t] of file.threads.entries()) { docsOf(t); if (i % CARDS_AT_ONCE === CARDS_AT_ONCE - 1) await yieldToLoop(); }
        looked.push([node, new Set([...bare].filter((id) => all.has(id)))]);
        read.push([node, file]);
      } else {
        lastSynced.delete(node);
        wordless.delete(node);
      }
      for (const ref of refs) if (!keep.has(ref) && !past.has(threadOfRef(ref))) changes.push(ref);
    }
    for (let at = 0; at < changes.length; at += THREAD_SYNC_YIELD_EVERY) {
      const batch = changes.slice(at, at + THREAD_SYNC_YIELD_EVERY);
      const apply = (change: Doc | string): void => {
        if (typeof change === 'string') index.remove(THREAD_DOC_KIND, change);
        else write(change);
      };
      try {
        index.db.transaction(() => { for (const change of batch) apply(change); })();
      } catch {
        // One of them is refused, and the transaction took the others back with it: each on its
        // own, so those before it are kept (as when every document was its own write) and the
        // refused one throws as it did.
        for (const change of batch) index.db.transaction(() => apply(change))();
      }
      for (const change of batch) {
        if (typeof change === 'string') counts.removed++;
        else counts.written++;
      }
      if (batch.length === THREAD_SYNC_YIELD_EVERY) await yieldToLoop();
    }
    for (const [node, file] of read) lastSynced.set(node, file);
    for (const [node, ids] of looked) wordless.set(node, ids);
  };
  // One read a group (core/read-scope.ts): its nodes' files stat'd once, all at once, once it is their turn.
  if (opts.together) await withReadScope(() => onNodesTurn(nodes, async () => { if (on) await prefetchThreadReads(nodes); await syncGroup(nodes); }));
  else for (const node of nodes) await onNodeTurn(node, () => syncGroup([node]));
  // After the writes, so a search that runs next reads them: the memo drops its thread answers.
  if (counts.written > 0 || counts.removed > 0) noteThreadIndexWritten();
  return counts;
}

/**
 * Every node with threads, and every node the index still holds documents of (its threads are
 * gone), SWEEP_NODES_TOGETHER nodes at a time with a yield between: the event loop answers in between.
 */
export async function sweepThreadDocs(index: SearchIndex, write: DocWriter, on: boolean, opts: { force?: boolean } = {}): Promise<ThreadSyncCounts> {
  const nodes = new Set(on ? await threadTaskIds() : []);
  for (const node of indexedNodes(index)) nodes.add(node);
  const total: ThreadSyncCounts = { written: 0, removed: 0 };
  let group: string[] = [];
  const syncGroup = async () => {
    const c = await syncThreadNodes(index, group, write, on, { skipUnchanged: !opts.force, together: true });
    group = [];
    total.written += c.written;
    total.removed += c.removed;
    await yieldToLoop();
  };
  for (const node of nodes) {
    group.push(node);
    if (group.length >= SWEEP_NODES_TOGETHER) await syncGroup();
  }
  if (group.length > 0) await syncGroup();
  return total;
}

/** Wall-clock budget of one vector batch (wiring.ts VEC_BATCH_BUDGET_MS does the same for the shared walk). */
const THREAD_VEC_BATCH_BUDGET_MS = 15_000;

/** How a thread backfill ended: drained means no thread document still waits for its vectors. */
export interface ThreadBackfill { embedded: number; drained: boolean }

/**
 * The caller's pacing of the thread batches, in ms to wait before the next one: after `last`, the
 * batch before (the shared walk's own pause, wiring.ts vecBatchPauseMs: memory, free memory and
 * CPU), and with `last` null, before the first batch and again after each wait (only what the walk
 * still owes, the person at work: backfill-pacing.ts). The walk goes on when it answers 0.
 */
export type ThreadBackfillPace = (last: BackfillVectorsResult | null) => number;

/** A wait the stop can cut short (thread indexing's stop wakes it). */
export type StoppableSleep = (ms: number) => Promise<void>;

const plainSleep: StoppableSleep = (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref?.(); });

/**
 * Embed the thread index's documents that have no vectors yet, batch by batch until drained, with
 * the shared index's model (a borrowed embedder: no second model), paced by `pace`. A held walk
 * (memory pressure, no model library) or a stalled worker stops; the next pass starts it again.
 */
export async function backfillThreadVectors(
  index: SearchIndex, stopped: () => boolean, pace: ThreadBackfillPace, sleep: StoppableSleep = plainSleep,
): Promise<ThreadBackfill> {
  let cursor: MissingVecCursor | null = null;
  let embedded = 0;
  let last: BackfillVectorsResult | null = null;
  for (;;) {
    for (let wait = pace(last); wait > 0 && !stopped(); wait = pace(null)) await sleep(wait);
    if (stopped()) return { embedded, drained: false };
    const r = await index.backfillVectors({ batchDocs: 16, cursor, scanLimit: MISSING_VEC_SCAN_LIMIT, budgetMs: THREAD_VEC_BATCH_BUDGET_MS });
    embedded += r.embedded;
    // A drained answer that scanned nothing comes from an index with no embedder (no model): no
    // document will have vectors, so finding by meaning is not ready, whatever the walk says.
    if (r.drained) return { embedded, drained: r.scanned !== undefined };
    if (r.stalled || (r.scanned === undefined && r.embedded === 0)) return { embedded, drained: false };
    cursor = r.cursor;
    last = r;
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
  backfill(pace: ThreadBackfillPace): Promise<ThreadBackfill>;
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
  const backfill = async (pace: ThreadBackfillPace): Promise<ThreadBackfill> => {
    if (embedding) return embedding;
    if (stopped || !threadSearchIndexOpen() || !(await threadsSearchOn())) return { embedded: 0, drained: false };
    const before = changes;
    const run = backfillThreadVectors(getThreadSearchIndex(), () => stopped, pace, sleep).then((r) => {
      if (r.drained && changes === before) threadVectorsCurrent = true;
      return r;
    });
    embedding = run;
    try { return await run; } finally { embedding = null; }
  };
  /** The thread backfill's waits, woken by the stop: a stop does not sit out a pause (up to two
   *  minutes while the person works) before the server's budget for it runs out. */
  const sleeping = new Set<() => void>();
  const sleep: StoppableSleep = (ms) => new Promise<void>((resolve) => {
    const wake = (): void => { clearTimeout(timer); sleeping.delete(wake); resolve(); };
    const timer = setTimeout(wake, ms);
    timer.unref?.();
    sleeping.add(wake);
  });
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
      for (const wake of [...sleeping]) wake();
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
