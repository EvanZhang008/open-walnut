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
 * A kept view holds no task list, only the rows it read and the list's number (see `recent`).
 * With the store's rows not frozen (WALNUT_STORE_FREEZE=0) a row can change in place, so no view is
 * kept. Nothing else is cached here: a view whose computation read something that failed is not kept.
 * Readers never change what they get (in a test run it is frozen, frozen-read.ts).
 */
import type { Task } from '../types.js';
import type { OrgThread } from './threads-model.js';
import { sortedThreads } from './threads-model.js';
import { freezeReadForTests } from './frozen-read.js';
import { withReadScope } from '../read-scope.js';
import { AROUND_ROW_READ_NAMES, aroundRowReads, computeNodeView, personWroteAt, prefetchPointerReads, threadsForPointers, type NodeViewOf, type NodeViewOpts, type ViewInputs } from './node-view-compute.js';
import { clockFactsHold } from './view-clock.js';
import { switchEpoch } from '../switch-epoch.js';
import { sameTreeShape, taskByIdIn, treeShapeBuilds, treeShapeIdOf } from '../task-tree-index.js';
import { markThreadsReadOnly } from './thread-kept.js';
import { threadsNamed } from './threads-named.js';
import { registerMemoryHolder, registerSampleNote } from '../observability/memory-ledger.js';
import { keptViewsReading } from './node-view-memory.js';
import { readerCounts, type NodeViewReader, type ReaderCounts } from './node-view-readers.js';

export type NodeThreadsView = NodeViewOf<OrgThread>;

interface Kept {
  source: readonly OrgThread[];
  epoch: number;
  view: NodeThreadsView;
  /** What the computation read, but the task list: `list` names it. */
  inputs: Omit<ViewInputs, 'all'>;
  /** The list its rows were last found on, by number (listIdOf), and that list's tree shape; null: no task was read. */
  list: { id: number; shape: number } | null;
  sessionGen: number | null;
  usedAt: number;
  /** The ids of inputs.around, made at its first check on a new list. */
  aroundIds?: ReadonlySet<string>;
  /**
   * Other tree shapes its rows around were found on, the same rows in the same order (newest first,
   * at most AROUND_SHAPES_KEPT): on a list of one of them its rows are checked at their places, never
   * by reading the tree again. The store's list and a list filtered from it (org-store.ts orgTaskView)
   * have two shapes and take turns: 2026-12-17 on the Mac 61 of a sample's whole-tree reads came in
   * ten minutes when no tree shape was built at all.
   */
  aroundShapes?: number[];
  /** aroundRowReads of each row of inputs.around, made at the first new row met among them. */
  aroundReads?: string[];
  /** Why its last check of the rows around failed (the memory sample's aroundWhy); none: a member moved. */
  aroundWhy?: string;
}
const AROUND_SHAPES_KEPT = 4;

/** Views kept, by node and carry; at most KEPT_MAX, and none read in KEPT_IDLE_MS. */
const kept = new Map<string, Kept>();
const KEPT_MAX = 1_000;
const KEPT_IDLE_MS = 10 * 60_000;
let lastPrune = 0;
// What the kept views hold (node-view-memory.ts): they keep a list id, never the list, so this counts
// the views and the lists their `around` rows still hold (2026-12-16: a kept list chain held every list).
registerMemoryHolder({ name: 'node-view.kept', budgetBytes: 192 * 1048576, read: () => keptViewsReading(kept) });
/** A miss being computed, shared by the reads of the same inputs that come meanwhile. */
const computing = new Map<string, { source: readonly OrgThread[]; all: readonly Task[]; epoch: number; p: Promise<NodeThreadsView> }>();

/**
 * Task lists by number. A kept view names the list it was last checked on by number, never the list
 * itself: a kept view that held its list held that whole board and everything worked out of it
 * while the list lived (its tree index, a status pass's board facts, the threads-above context:
 * some 15 to 25 MB a list), and the row diff kept from that list held the next list, so one view
 * nobody read for ten minutes held every list since (found 2026-12-16 behind a heap that grew from
 * 2.0 to 4.1 GB in the two minutes after a Mac wake, while two status passes wrote 49 and 44 tasks,
 * each write a new list).
 */
const listIds = new WeakMap<readonly Task[], number>();
let listSeq = 0;
function listIdOf(list: readonly Task[]): number {
  let id = listIds.get(list);
  if (id === undefined) listIds.set(list, id = ++listSeq);
  return id;
}

/**
 * The last lists read here, the only task lists this file holds: a kept view last checked on one of
 * them reads the one row diff from it to the list now, shared by every view (changedRows). A view
 * checked on an older list compares its own rows by place, when the tree kept its shape.
 */
const RECENT_LISTS = 4;
let recent: Array<{ id: number; list: readonly Task[] }> = [];
function noteList(list: readonly Task[]): void {
  const id = listIdOf(list);
  if (recent[0]?.id !== id) recent = [{ id, list }, ...recent.filter((r) => r.id !== id)].slice(0, RECENT_LISTS);
}

const stats = { reads: 0, hits: 0, joined: 0, computed: 0, rowsChecked: 0, aroundDiff: 0, aroundPlace: 0, aroundTree: 0, aroundTreeMs: 0, aroundRowsTaken: 0 };
/**
 * How a kept view's rows around its node were checked since the last memory sample (aroundHolds):
 * by the one row diff from a recent list, row by row at their places on a tree of the same shape, or
 * by the whole tree read again (treeAround, the long one), with its time. 2026-12-17 on the Mac the
 * loop's long holds named treeAround under aroundHolds 21 times in 2 h 14 min (7.1 s), against 4 in
 * 2 h 32 min the day before; which way the views were checked is what this line says.
 */
/**
 * Why a read found no kept view to give (since the last memory sample): none kept for it (`none`:
 * a first read, one pruned idle or past KEPT_MAX, one not kept), or which input moved (whyNotHeld).
 * 2026-12-17 on the Mac one read in four to seven computed its view again (1,868 to 3,445 a ten
 * minutes); which input moved is what this says.
 */
let misses: Record<string, number> = {};
/**
 * Of the `around` misses, why (aroundHolds): `members` (a row joined, left or moved place), `carried`
 * (a new row of one a carried result names, handed out whole), or the name of the first read
 * (node-view-compute.ts AROUND_ROW_READ_NAMES) whose value changed. 2026-12-17 after f9a622b83 the Mac still counted 1,390 to 2,145 around
 * misses a ten minutes, cause not measured; this says which.
 */
let aroundWhy: Record<string, number> = {};
let sampled = { aroundDiff: 0, aroundPlace: 0, aroundTree: 0, aroundTreeMs: 0, reads: 0, computed: 0, shapes: 0, taken: 0 };
registerSampleNote('nodeViewAround', () => {
  const d = {
    reads: stats.reads - sampled.reads, computed: stats.computed - sampled.computed,
    diff: stats.aroundDiff - sampled.aroundDiff, place: stats.aroundPlace - sampled.aroundPlace,
    tree: stats.aroundTree - sampled.aroundTree, treeMs: Math.round(stats.aroundTreeMs - sampled.aroundTreeMs),
    shapes: treeShapeBuilds() - sampled.shapes, taken: stats.aroundRowsTaken - sampled.taken,
  };
  sampled = { aroundDiff: stats.aroundDiff, aroundPlace: stats.aroundPlace, aroundTree: stats.aroundTree, aroundTreeMs: stats.aroundTreeMs, reads: stats.reads, computed: stats.computed, shapes: treeShapeBuilds(), taken: stats.aroundRowsTaken };
  // shapes: task-list tree shapes built (a task write that moved the tree makes the next list build one).
  const miss = Object.entries(misses).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}:${n}`).join(',');
  misses = {};
  const why = Object.entries(aroundWhy).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k}:${n}`).join(',');
  aroundWhy = {};
  return `reads=${d.reads} computed=${d.computed} diff=${d.diff} place=${d.place} tree=${d.tree}/${d.treeMs}ms shapes=${d.shapes} taken=${d.taken} miss=${miss || '-'} aroundWhy=${why || '-'}`;
});
/** Tests: the task lists this file holds now (at most RECENT_LISTS, and the ones of computations running). */
export function _nodeViewListsHeldForTesting(): number {
  return new Set([...recent.map((r) => r.list), ...[...computing.values()].map((c) => c.all)]).size;
}
/** What the shared view did so far (the bench, the guard tests). */
export function nodeViewStats(): Readonly<typeof stats> { return { ...stats }; }
/** Tests: why the around misses since the last memory sample were (see `aroundWhy`). */
export function _nodeViewAroundWhyForTesting(): Readonly<Record<string, number>> { return { ...aroundWhy }; }
/** Tests: why reads found no kept view since the last memory sample (see `misses`). */
export function _nodeViewMissesForTesting(): Readonly<Record<string, number>> { return { ...misses }; }
/** Tests: forget every kept view. */
export function _forgetNodeViewsForTesting(): void { kept.clear(); computing.clear(); recent = []; diffs.clear(); }

/** The order every reader gets: open first, newest change first (threads-model.ts sortedThreads), once per stored list. */
const sorted = new WeakMap<readonly OrgThread[], OrgThread[]>();
function sortedOnce(threads: readonly OrgThread[]): OrgThread[] {
  let s = sorted.get(threads);
  // What a merged record keeps for a split back (thread-merged-record.ts MergeKept: the merged thread's own words) is the store's, never served.
  if (!s) sorted.set(threads, s = sortedThreads(threads).map((t) => { if (!t.mergeKept) return t; const { mergeKept: _kept, ...rest } = t; return rest; }));
  return s;
}

/**
 * The node's Threads as he reads them: its stored threads (readThreads), open first and newest
 * first, each with what a task's ask or a result below adds (node-view-compute.ts), and the results
 * below it carries. `carry: false` for a reader of its needs alone; `tasks`, the store's list when
 * the caller holds it; `reader`, who asks (node-view-readers.ts: every call in src names one).
 * Never change what it returns.
 */
export function nodeThreadsView(taskId: string, opts: NodeViewOpts & { tasks?: readonly Task[]; reader?: NodeViewReader } = {}): Promise<NodeThreadsView> {
  // One read (read-scope.ts): its files asked about once, or once in the read it runs inside.
  return withReadScope(() => viewNow(taskId, opts));
}

async function viewNow(taskId: string, opts: NodeViewOpts & { tasks?: readonly Task[]; reader?: NodeViewReader }): Promise<NodeThreadsView> {
  stats.reads++;
  const by = readerCounts(opts.reader);
  by.reads++;
  const [{ readThreads }, { taskStoreSnapshot }, { STORE_FREEZE_ENABLED }] = await Promise.all([
    import('./threads-store.js'), import('../task-manager.js'), import('../task-cache-rows.js'),
  ]);
  const source = (await readThreads(taskId)).threads;
  const threads = sortedOnce(source);
  // `tasks`: the store's list a caller already holds for every node it reads (the threads above, a
  // status pass): no store read per node. The view is of the rows it is given, checked as any list.
  const all = opts.tasks ?? await taskStoreSnapshot();
  opts = { carry: opts.carry };
  if (!STORE_FREEZE_ENABLED) {
    stats.computed++;
    by.computed++;
    const t0 = performance.now();
    try { return (await computeNodeView(taskId, threads, all, opts)).view; } finally { by.computeMs += performance.now() - t0; }
  }
  noteList(all);
  // A call that names a card out of sight (threads-named.ts) has a view of its own: it takes nobody's place.
  const key = `${taskId}\u0000${opts.carry === false ? 0 : 1}${[...threadsNamed()].filter((id) => source.some((t) => t.id === id && t.closed)).sort().map((id) => `\u0000${id}`).join('')}`;
  const now = Date.now();
  prune(now);
  const hit = kept.get(key);
  const miss = hit ? await whyNotHeld(hit, taskId, source, all, by) : 'none';
  if (miss === null) {
    stats.hits++;
    hit!.usedAt = now;
    kept.delete(key);
    kept.set(key, hit!);
    return hit!.view;
  }
  misses[miss] = (misses[miss] ?? 0) + 1;
  if (miss === 'around') { const why = hit!.aroundWhy ?? 'members'; aroundWhy[why] = (aroundWhy[why] ?? 0) + 1; }
  const epoch = switchEpoch();
  const running = computing.get(key);
  if (running && running.source === source && running.all === all && running.epoch === epoch) {
    stats.joined++;
    const view = await running.p;
    // Computed from what it read when it started: still the view now when every input holds, as a
    // kept view's (another node's threads or his word to a task may have moved while it ran).
    const done = kept.get(key);
    if (done?.view === view && await holds(done, taskId, source, all, by)) return view;
  }
  const p = (async () => {
    // Read before the computation: a session write while it runs leaves the kept view checked again.
    const { sessionStoreGenerationNow } = await import('../session-tracker.js');
    const sessionGen = await sessionStoreGenerationNow().catch(() => null);
    stats.computed++;
    by.computed++;
    const t0 = performance.now();
    let computed: { view: NodeThreadsView; inputs: ViewInputs };
    try { computed = await computeNodeView(taskId, threads, all, opts); } finally { by.computeMs += performance.now() - t0; }
    const { view, inputs } = computed;
    freezeReadForTests(view);
    if (inputs.keep) {
      // A kept view is read only: its threads' readings are kept with them (thread-kept.ts).
      markThreadsReadOnly(view.threads);
      const { all: read, ...rest } = inputs;
      // The rows in a list of its own: the board's list of them carries its id map and what is made from
      // it (tasks-by-id.ts PartById), and the places of a tree that may be gone long before this view.
      if (rest.around) rest.around = [...rest.around];
      kept.delete(key);
      kept.set(key, { source, epoch, view, inputs: rest, list: read ? { id: listIdOf(read), shape: treeShapeIdOf(read) } : null, sessionGen, usedAt: Date.now() });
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
async function holds(hit: Kept, taskId: string, source: readonly OrgThread[], all: readonly Task[], by: ReaderCounts): Promise<boolean> {
  return (await whyNotHeld(hit, taskId, source, all, by)) === null;
}

/** Why a kept view is not the view of the inputs now (null: it is): what the memory sample counts (`miss`). */
type Miss = 'threads' | 'switch' | 'clock' | 'node' | 'around' | 'below' | 'person';
async function whyNotHeld(hit: Kept, taskId: string, source: readonly OrgThread[], all: readonly Task[], by: ReaderCounts): Promise<Miss | null> {
  if (hit.source !== source) return 'threads';
  if (hit.epoch !== switchEpoch()) return 'switch';
  if (!clockFactsHold(hit.inputs.facts, Date.now())) return 'clock';
  const inputs = hit.inputs;
  const list = hit.list;
  const id = listIdOf(all);
  if (list && list.id !== id) {
    if (inputs.node !== undefined && (taskByIdIn(all, taskId) ?? null) !== inputs.node) return 'node';
    const shape = treeShapeIdOf(all);
    if (inputs.around && !(await aroundHolds(hit, inputs.around, list, shape, taskId, all, by))) return 'around';
    // The same rows on this list: its next read does not compare them again.
    hit.list = { id, shape };
  }
  if (inputs.own.length > 1) await prefetchPointerReads(inputs.own.map((o) => o.id));
  for (const own of inputs.own) {
    const read = await threadsForPointers(own.id);
    if (!read.ok || read.threads !== own.threads) return 'below';
  }
  if (inputs.personAt) {
    const { sessionStoreGenerationNow } = await import('../session-tracker.js');
    const gen = await sessionStoreGenerationNow().catch(() => null);
    if (gen === null || gen !== hit.sessionGen) {
      const again = await personWroteAt(inputs.personAt.tasks);
      if (!again.ok || !sameAnswers(again.at, inputs.personAt.at)) return 'person';
      hit.sessionGen = gen;
    }
  }
  return null;
}

/**
 * Whether the rows around the node on `all` are the kept view's, the same objects in the same order.
 * Its last list still held here: the rows that changed from it (one diff shared by every view). Older,
 * with the tree in the same shape: each row at its place (every id is where it was). Else the rows
 * around read again.
 */
async function aroundHolds(hit: Kept, around: readonly Task[], list: { id: number; shape: number }, shape: number, taskId: string, all: readonly Task[], by: ReaderCounts): Promise<boolean> {
  hit.aroundWhy = undefined;
  return aroundRowsHold(hit, around, list, shape, taskId, all, by);
}
async function aroundRowsHold(hit: Kept, around: readonly Task[], list: { id: number; shape: number }, shape: number, taskId: string, all: readonly Task[], by: ReaderCounts): Promise<boolean> {
  const from = recent.find((r) => r.id === list.id)?.list;
  const changed = from ? changedRows(list.id, from, all) : null;
  if (changed) {
    stats.aroundDiff++;
    // One tree shape: the rows around are the same unless one of them is a new row.
    const ids = hit.aroundIds ??= new Set(around.map((t) => t.id));
    let swaps: Array<[number, Task]> | null = null;
    for (const id of changed) {
      if (!ids.has(id)) continue;
      const at = around.findIndex((t) => t.id === id);
      const now = taskByIdIn(all, id);
      if (at < 0 || !now || !sameReads(hit, at, now)) return false;
      (swaps ??= []).push([at, now]);
    }
    if (swaps) takeRows(hit, swaps);
    return true;
  }
  if (shape === list.shape || hit.aroundShapes?.includes(shape)) {
    stats.aroundPlace++;
    stats.rowsChecked += around.length;
    let swaps: Array<[number, Task]> | null = null;
    for (let i = 0; i < around.length; i++) {
      const now = taskByIdIn(all, around[i]!.id);
      if (now === around[i]) continue;
      if (!now || !sameReads(hit, i, now)) return false;
      (swaps ??= []).push([i, now]);
    }
    if (swaps) takeRows(hit, swaps);
    return true;
  }
  const { treeAroundTasks } = await import('../same-ask-tree.js');
  const startedAt = performance.now();
  const now = treeAroundTasks(taskId, all, { allOpen: true });
  stats.aroundTree++;
  stats.aroundTreeMs += performance.now() - startedAt;
  by.tree++;
  by.treeMs += performance.now() - startedAt;
  stats.rowsChecked += now.length;
  if (now.length !== around.length) return false;
  let swaps: Array<[number, Task]> | null = null;
  for (let i = 0; i < now.length; i++) {
    const row = now[i]!;
    if (row === around[i]) continue;
    if (row.id !== around[i]!.id || !sameReads(hit, i, row)) return false;
    (swaps ??= []).push([i, row]);
  }
  if (swaps) takeRows(hit, swaps);
  // The same rows on both shapes: a later list of either is checked at its places. Not when the read
  // gave the list a shape of its own (task-tree-index.ts writableShape: rows changed in place).
  if (treeShapeIdOf(all) === shape) hit.aroundShapes = [shape, list.shape, ...(hit.aroundShapes ?? []).filter((s) => s !== shape && s !== list.shape)].slice(0, AROUND_SHAPES_KEPT);
  return true;
}

/**
 * Whether row `now`, a new object for the kept view's row around at `at`, reads the same to the view
 * (node-view-compute.ts aroundRowReads), and the view does not return that row (`carried`).
 */
function sameReads(hit: Kept, at: number, now: Task): boolean {
  const around = hit.inputs.around!;
  if (hit.view.carried.some((c) => c.task.id === now.id)) { hit.aroundWhy = 'carried'; return false; }
  const reads = hit.aroundReads ??= around.map(aroundRowReads);
  const was = reads[at]!;
  const is = aroundRowReads(now);
  if (was === is) return true;
  hit.aroundWhy = changedField(was, is);
  return false;
}

/** The first read's name (node-view-compute.ts AROUND_ROW_READ_NAMES) whose value differs between two aroundRowReads texts. */
function changedField(was: string, is: string): string {
  const a = JSON.parse(was) as unknown[];
  const b = JSON.parse(is) as unknown[];
  const i = a.findIndex((v, k) => JSON.stringify(v) !== JSON.stringify(b[k]));
  return i < 0 ? 'members' : AROUND_ROW_READ_NAMES[i]!;
}

/** The new rows in their places: the kept view's inputs name them from now on (its reads are the same). */
function takeRows(hit: Kept, swaps: ReadonlyArray<[number, Task]>): void {
  const around = [...hit.inputs.around!];
  for (const [at, row] of swaps) around[at] = row;
  const byId = new Map(swaps.map(([, row]) => [row.id, row] as const));
  const personAt = hit.inputs.personAt && { ...hit.inputs.personAt, tasks: hit.inputs.personAt.tasks.map((t) => byId.get(t.id) ?? t) };
  hit.inputs = { ...hit.inputs, around, ...(personAt ? { personAt } : {}) };
  stats.aroundRowsTaken += swaps.length;
}

/**
 * The ids whose row is a new object from one task list to the next, when both have one tree shape
 * (task-tree-index.ts sameTreeShape); null when the shape moved (read the rows around instead).
 * Once per pair of lists, shared by every kept view: after a write every view was last checked on
 * the list before it, so one pass over the board serves them all (a treeAround per kept view was
 * about 130,000 rows for one read of Main, 2026-12-14). Kept by the lists' numbers: a diff that held
 * the list it leads to held every list after it (see listIds).
 */
const diffs = new Map<string, ReadonlySet<string> | null>();
const DIFFS_KEPT = 64;
function changedRows(fromId: number, from: readonly Task[], to: readonly Task[]): ReadonlySet<string> | null {
  const key = `${fromId}>${listIdOf(to)}`;
  const hit = diffs.get(key);
  if (hit !== undefined) return hit;
  let changed: Set<string> | null = null;
  if (sameTreeShape(from, to)) {
    changed = new Set();
    stats.rowsChecked += to.length;
    for (let i = 0; i < to.length; i++) if (from[i] !== to[i]) changed.add(to[i]!.id);
  }
  if (diffs.size >= DIFFS_KEPT) diffs.clear();
  diffs.set(key, changed);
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
