/**
 * Who reads the shared node view (node-view.ts nodeThreadsView), counted per reader: reads, views
 * computed and their time, tree reads of a kept view's rows around and their time. One
 * `node view readers` line every memory sample (10 min) says each reader's counts since the last
 * line, labels and numbers only.
 *
 * Why: the view is read all day by many readers (the status pass every minute, the threads above, the
 * Threads routes, the recheck, the push check...), and the shared view's own counts could not say
 * which of them asked, or whose reads computed. Every call in src names its reader
 * (tests/core/org/node-view-readers-ratchet.test.ts fails on a call that does not); a call that
 * names none (a test's) counts as `unlabeled`.
 *
 * The counters are made once, here: a read only adds to numbers (no object per read).
 */
import { log } from '../../logging/index.js';
import { registerSampleNote } from '../observability/memory-ledger.js';

/** Every reader of the shared view, one label each. */
export const NODE_VIEW_READERS = [
  'status-pass', // user-status-sync.ts: every node keeping Threads, each status pass (and the minute sweep)
  // thread-popup.ts poppedIndex, each owner whose threads list above a viewer, by who asked it:
  'above-status', // user-status-sync.ts: once a status pass, every owner
  'above-list', // org-threads-v1.ts: a task's Threads list, the owners below it
  'above-sweep', // org-threads-sweep-v1.ts: Acknowledge older
  'above-held', // threads-held.ts belowOf (poppedThreadsFor)
  'recheck', // thread-recheck.ts: the reminder scan
  'push', // threads-store.ts: a thread write that enters needs
  'thread-states', // org-threads-v1.ts GET /thread-states: the Board's cards, up to 300 nodes a request
  'web', // org-threads-v1.ts: one task's list, one thread, and the thread a write answers with (an agent's too)
  'tree-fields', // thread-layers-served.ts inTheirTree: the threads a write answers with, judged in their node's whole tree (threads_layers)
  'sweep', // org-threads-sweep-v1.ts: Acknowledge older
  'owed-waits', // sessions/owed-waits.ts
  'settle', // thread-settle-run.ts
  'held', // threads-held.ts
  'note-count', // thread-note-count.ts
  'words-readback', // sessions/settled-asks.ts: which of his messages a compaction gives back as a line
  'unlabeled', // a call that names no reader (tests)
] as const;
export type NodeViewReader = typeof NODE_VIEW_READERS[number];

/** One reader's counts. `computeMs` and `treeMs` are wall time, the computation's awaits included. */
export interface ReaderCounts { reads: number; computed: number; computeMs: number; tree: number; treeMs: number }

const zero = (): ReaderCounts => ({ reads: 0, computed: 0, computeMs: 0, tree: 0, treeMs: 0 });
const counts = Object.fromEntries(NODE_VIEW_READERS.map((r) => [r, zero()])) as Record<NodeViewReader, ReaderCounts>;
const logged = Object.fromEntries(NODE_VIEW_READERS.map((r) => [r, zero()])) as Record<NodeViewReader, ReaderCounts>;

/** The reader's counters, to add to (never replaced: no allocation per read). An unknown label counts as unlabeled. */
export function readerCounts(reader: NodeViewReader | undefined): ReaderCounts {
  return counts[reader ?? 'unlabeled'] ?? counts.unlabeled;
}

/** Tests: every reader's counts so far, as copies. */
export function nodeViewReaderCounts(): Record<NodeViewReader, ReaderCounts> {
  return Object.fromEntries(NODE_VIEW_READERS.map((r) => [r, { ...counts[r] }])) as Record<NodeViewReader, ReaderCounts>;
}

/** The fixed message of the line (a reader of the log looks for it by this). */
export const NODE_VIEW_READERS_MESSAGE = 'node view readers';

const FIELDS = Object.keys(zero()) as Array<keyof ReaderCounts>;

/** Each reader's counts since the last call, readers with nothing new left out; ms rounded. Moves the mark. */
export function takeReaderCounts(): Partial<Record<NodeViewReader, ReaderCounts>> {
  const out: Partial<Record<NodeViewReader, ReaderCounts>> = {};
  for (const r of NODE_VIEW_READERS) {
    const now = counts[r];
    const was = logged[r];
    // Any of them, not reads alone: a computation can end after the line that told its read.
    if (FIELDS.some((k) => now[k] !== was[k])) {
      out[r] = {
        reads: now.reads - was.reads, computed: now.computed - was.computed, computeMs: Math.round(now.computeMs - was.computeMs),
        tree: now.tree - was.tree, treeMs: Math.round(now.treeMs - was.treeMs),
      };
    }
    Object.assign(was, now);
  }
  return out;
}

/** The line, once per memory sample; the sample itself gets how many readers it names. */
export function logReaderCounts(): number {
  const since = takeReaderCounts();
  const n = Object.keys(since).length;
  if (n) log.obs.info(NODE_VIEW_READERS_MESSAGE, since);
  return n;
}
registerSampleNote('nodeViewReaders', logReaderCounts);
