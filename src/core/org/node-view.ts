/**
 * The Threads view of a node, one per state of what it depends on, shared by every reader: the
 * Threads route and the thread-states route, the status passes, the threads above (thread-popup.ts),
 * the hand-off rows, the recheck, owed waits, the settle check and the push (2026-12-14: computed
 * again on every read, about 100 ms a read of a busy node and 1 to 2 s on a loaded Mac, and keyed,
 * where it was kept at all, by the task store's list, which every task write replaces).
 *
 * A kept view holds while each input it read holds (node-view-compute.ts names them all):
 *   the node's threads   the same list readThreads shares (a write, a file changed outside, a
 *                        press leaving reach or the 60 s view sweep gives a new one)
 *   switches             switch-epoch.ts has not moved
 *   the clock            every question it asked the clock gets the same answer now (view-clock.ts)
 *   task rows            the node's row and the rows around it are the same objects, in the same
 *                        order (the store's rows are frozen: a changed task is a new object). On the
 *                        list it was last checked on, no row is read again
 *   other nodes' threads the same list for each node read (node-view-compute.ts threadsForPointers)
 *   his word to a task   the session store's generation, else the same answers read again
 * With the store's rows not frozen (WALNUT_STORE_FREEZE=0) a row can change in place, so no view is
 * kept. Nothing else is cached here: a view whose computation read something that failed is not kept.
 * Readers never change what they get (in a test run it is frozen, frozen-read.ts).
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { sortedThreads } from './threads-model.js';
import { freezeReadForTests } from './frozen-read.js';
import { withReadScope } from '../read-scope.js';
import { computeNodeView, personWroteAt, prefetchPointerReads, threadsForPointers, type NodeViewOf, type NodeViewOpts, type ViewInputs } from './node-view-compute.js';
import { clockFactsHold } from './view-clock.js';
import { switchEpoch } from '../switch-epoch.js';
import { sameTreeShape } from '../task-tree-index.js';
import { markThreadsReadOnly } from './thread-kept.js';

export type NodeThreadsView = NodeViewOf<OrgThread>;

interface Kept {
  source: readonly OrgThread[];
  epoch: number;
  view: NodeThreadsView;
  inputs: ViewInputs;
  sessionGen: number | null;
  usedAt: number;
  /** The ids of inputs.around, made at its first check on a new list. */
  aroundIds?: ReadonlySet<string>;
}

/** Views kept, by node and carry; at most KEPT_MAX, and none read in KEPT_IDLE_MS. */
const kept = new Map<string, Kept>();
const KEPT_MAX = 1_000;
const KEPT_IDLE_MS = 10 * 60_000;
let lastPrune = 0;
/** A miss being computed, shared by the reads of the same inputs that come meanwhile. */
const computing = new Map<string, { source: readonly OrgThread[]; all: readonly Task[]; epoch: number; p: Promise<NodeThreadsView> }>();

const stats = { reads: 0, hits: 0, joined: 0, computed: 0, rowsChecked: 0 };
/** What the shared view did so far (the bench, the guard tests). */
export function nodeViewStats(): Readonly<typeof stats> { return { ...stats }; }
/** Tests: forget every kept view. */
export function _forgetNodeViewsForTesting(): void { kept.clear(); computing.clear(); }

/** The order every reader gets: open first, newest change first (threads-model.ts sortedThreads), once per stored list. */
const sorted = new WeakMap<readonly OrgThread[], OrgThread[]>();
function sortedOnce(threads: readonly OrgThread[]): OrgThread[] {
  let s = sorted.get(threads);
  if (!s) sorted.set(threads, s = sortedThreads(threads));
  return s;
}

/**
 * The node's Threads as he reads them: its stored threads (readThreads), open first and newest
 * first, each with what a task's ask or a result below adds (node-view-compute.ts), and the results
 * below it carries. `carry: false` for a reader of its needs alone; `tasks`, the store's list when
 * the caller holds it. Never change what it returns.
 */
export function nodeThreadsView(taskId: string, opts: NodeViewOpts & { tasks?: readonly Task[] } = {}): Promise<NodeThreadsView> {
  // One read (read-scope.ts): its files asked about once, or once in the read it runs inside.
  return withReadScope(() => viewNow(taskId, opts));
}

async function viewNow(taskId: string, opts: NodeViewOpts & { tasks?: readonly Task[] }): Promise<NodeThreadsView> {
  stats.reads++;
  const [{ readThreads }, { taskStoreSnapshot }, { STORE_FREEZE_ENABLED }] = await Promise.all([
    import('./threads-store.js'), import('../task-manager.js'), import('../task-cache-rows.js'),
  ]);
  const source = (await readThreads(taskId)).threads;
  const threads = sortedOnce(source);
  // `tasks`: the store's list a caller already holds for every node it reads (the threads above, a
  // status pass): no store read per node. The view is of the rows it is given, checked as any list.
  const all = opts.tasks ?? await taskStoreSnapshot();
  opts = { carry: opts.carry };
  if (!STORE_FREEZE_ENABLED) { stats.computed++; return (await computeNodeView(taskId, threads, all, opts)).view; }
  const key = `${taskId}\u0000${opts.carry === false ? 0 : 1}`;
  const now = Date.now();
  prune(now);
  const hit = kept.get(key);
  if (hit && await holds(hit, taskId, source, all)) {
    stats.hits++;
    hit.usedAt = now;
    kept.delete(key);
    kept.set(key, hit);
    return hit.view;
  }
  const epoch = switchEpoch();
  const running = computing.get(key);
  if (running && running.source === source && running.all === all && running.epoch === epoch) {
    stats.joined++;
    const view = await running.p;
    // Computed from what it read when it started: still the view now when every input holds, as a
    // kept view's (another node's threads or his word to a task may have moved while it ran).
    const done = kept.get(key);
    if (done?.view === view && await holds(done, taskId, source, all)) return view;
  }
  const p = (async () => {
    // Read before the computation: a session write while it runs leaves the kept view checked again.
    const { sessionStoreGenerationNow } = await import('../session-tracker.js');
    const sessionGen = await sessionStoreGenerationNow().catch(() => null);
    stats.computed++;
    const { view, inputs } = await computeNodeView(taskId, threads, all, opts);
    freezeReadForTests(view);
    if (inputs.keep) {
      // A kept view is read only: its threads' readings are kept with them (thread-kept.ts).
      markThreadsReadOnly(view.threads);
      kept.delete(key);
      kept.set(key, { source, epoch, view, inputs, sessionGen, usedAt: Date.now() });
      if (kept.size > KEPT_MAX) kept.delete(kept.keys().next().value as string);
    } else {
      kept.delete(key);
    }
    return view;
  })();
  computing.set(key, { source, all, epoch, p });
  try {
    return await p;
  } finally {
    if (computing.get(key)?.p === p) computing.delete(key);
  }
}

/** Whether the kept view is the view of the inputs as they are now (see the file's comment). */
async function holds(hit: Kept, taskId: string, source: readonly OrgThread[], all: readonly Task[]): Promise<boolean> {
  if (hit.source !== source || hit.epoch !== switchEpoch()) return false;
  if (!clockFactsHold(hit.inputs.facts, Date.now())) return false;
  const inputs = hit.inputs;
  if (inputs.all && inputs.all !== all) {
    const { treeAround, taskByIdIn } = await import('../same-ask-tree.js');
    if (inputs.node !== undefined && (taskByIdIn(all, taskId) ?? null) !== inputs.node) return false;
    if (inputs.around) {
      const changed = changedRows(inputs.all, all);
      if (changed) {
        // One tree shape: the rows around are the same unless one of them is a new row.
        const ids = hit.aroundIds ??= new Set(inputs.around.map((t) => t.id));
        for (const id of changed) if (ids.has(id)) return false;
      } else {
        const now = treeAround(taskId, all, { allOpen: true });
        stats.rowsChecked += now.length;
        if (now.length !== inputs.around.length) return false;
        for (let i = 0; i < now.length; i++) if (now[i]!.task !== inputs.around[i]) return false;
      }
    }
    // The same rows on this list: its next read does not compare them again.
    inputs.all = all;
  }
  if (inputs.own.length > 1) await prefetchPointerReads(inputs.own.map((o) => o.id));
  for (const own of inputs.own) {
    const read = await threadsForPointers(own.id);
    if (!read.ok || read.threads !== own.threads) return false;
  }
  if (inputs.personAt) {
    const { sessionStoreGenerationNow } = await import('../session-tracker.js');
    const gen = await sessionStoreGenerationNow().catch(() => null);
    if (gen === null || gen !== hit.sessionGen) {
      const again = await personWroteAt(inputs.personAt.tasks);
      if (!again.ok || !sameAnswers(again.at, inputs.personAt.at)) return false;
      hit.sessionGen = gen;
    }
  }
  return true;
}

/**
 * The ids whose row is a new object from one task list to the next, when both have one tree shape
 * (task-tree-index.ts sameTreeShape); null when the shape moved (read the rows around instead).
 * Once per pair of lists, shared by every kept view: after a write every view was last checked on
 * the list before it, so one pass over the board serves them all (a treeAround per kept view was
 * about 130,000 rows for one read of Main, 2026-12-14).
 */
const diffs = new WeakMap<readonly Task[], { to: readonly Task[]; changed: ReadonlySet<string> | null }>();
function changedRows(from: readonly Task[], to: readonly Task[]): ReadonlySet<string> | null {
  const hit = diffs.get(from);
  if (hit?.to === to) return hit.changed;
  let changed: Set<string> | null = null;
  if (sameTreeShape(from, to)) {
    changed = new Set();
    stats.rowsChecked += to.length;
    for (let i = 0; i < to.length; i++) if (from[i] !== to[i]) changed.add(to[i]!.id);
  }
  diffs.set(from, { to, changed });
  return changed;
}

function sameAnswers(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

function prune(now: number): void {
  if (now - lastPrune < 60_000) return;
  lastPrune = now;
  for (const [key, k] of kept) if (now - k.usedAt > KEPT_IDLE_MS) kept.delete(key);
}
