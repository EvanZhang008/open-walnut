/**
 * The task tree of a task list: the tasks above a task (its leader chain), below it, and beside it
 * (its teammates, teamKeysOf; for Main or a lead, its Brief team). same-ask-tree.ts reads the asks
 * around a task from it; nodeView, the status pass and the Brief read it through that.
 *
 * Built once per list, and its shape kept across lists: the store hands out a new list after every
 * task write (task-manager.ts taskStoreSnapshot, about a dozen a minute), and nearly none of those
 * writes moves a task in the tree, yet each new list rebuilt every index (2026-12-04: 4 to 8 MB of
 * garbage per cold tree read, most of a status pass's). The shape is held by position, never by
 * row, so every answer is the new list's own rows; a list keeps the shape only while it has the
 * same ids in the same order and every row's TREE_SHAPE_FIELDS hold the values the shape was built
 * from. Every read below that decides the tree reads only those fields
 * (tests/core/task-tree-shape-guard.test.ts fails on a new one).
 */
import type { Task } from './types.js';
import type { TreeAsk } from './same-ask.js';
import { briefTeam } from './brief-team.js';
import { sameTaskArea } from './router/same-area.js';
import { isFrozenList, sealedList } from '../lib/frozen-list.js';
import { keepPartOf } from './tasks-by-id.js';

export { tasksByIdOf } from './tasks-by-id.js';

/** How far a leader chain is walked (subtask-limits.ts caps sessions at 3 levels below a top-level task). */
const MAX_HOPS = 12;

/**
 * Every task field the tree is built from (the ids, the leader links, roles, projects, openness,
 * plugin-only, area, and the creation time teammates are ranked by). A write that changes any of
 * them on any row builds the tree again; a write that changes only other fields keeps it.
 */
export const TREE_SHAPE_FIELDS = [
  'id', 'parent_task_id', 'org_role', 'org_leads', 'project', 'phase', 'status', 'plugin_only', 'router_area_id', 'created_at',
] as const satisfies ReadonlyArray<keyof Task>;

/** Tasks by id: a Map, or the shape's positions read on one list (only `get` is used). */
export type TasksById = Pick<ReadonlyMap<string, Task>, 'get'>;

export const taskIsOpen = (t: Pick<Task, 'phase' | 'status'>): boolean => t.phase !== 'COMPLETE' && t.status !== 'done';
const projectKey = (p: string | undefined) => (p ?? '').trim().toLowerCase();

/**
 * The teams a task is in, as keys: `root:<id>`, the top-level task it is under (itself when it has
 * no leader; the walk stops below Main, a VP or a lead), and `lead:<id>` for each open lead or VP
 * that leads it: one it is under, or one whose projects (Task.project, org_leads) hold its project.
 * Two tasks share a team when they share a key. Main is no team: its org is every project. Pure.
 */
export function teamKeysOf(task: Task, byId: TasksById, leads: readonly Task[], isOpen: (t: Task) => boolean = taskIsOpen): string[] {
  let root = task;
  const keys: string[] = [];
  for (let hops = 0; root.parent_task_id && hops < MAX_HOPS; hops++) {
    const up = byId.get(root.parent_task_id);
    if (!up || up.id === task.id) break;
    if (up.org_role) {
      if (up.org_role === 'lead' && isOpen(up)) keys.push(`lead:${up.id}`);
      break;
    }
    root = up;
  }
  keys.push(`root:${root.id}`);
  // Its own project only: a subtask filed in another project is that project's, and its top-level
  // task's tree (the root key) already holds it with its own family.
  const own = projectKey(task.project);
  for (const l of own ? leadsByProject(leads).get(own) ?? [] : []) {
    if (!keys.includes(`lead:${l.id}`)) keys.push(`lead:${l.id}`);
  }
  return keys;
}

/** The open leads and VPs over a task's teams (teamKeysOf): the ones it is under, and those that lead its project. Pure. */
export function leadsOver(task: Task, everything: readonly Task[], byId: TasksById): Task[] {
  const leads = everything.filter((t) => t.org_role === 'lead' && taskIsOpen(t));
  return teamKeysOf(task, byId, leads).flatMap((k) => (k.startsWith('lead:') ? byId.get(k.slice(5)) ?? [] : []));
}

/**
 * The leads of each project key, in the order `leads` lists them, built once per `leads` array:
 * teamKeysOf runs for every task of the board, so a scan of every lead's projects per task made one
 * read of the board cost tasks x leads x projects (2026-11-20: 7,900 tasks held the event loop for
 * seconds at a time, every Threads read of every node). Callers never edit `leads` in place.
 */
const leadIndexes = new WeakMap<readonly Task[], { size: number; byProject: Map<string, Task[]> }>();
function leadsByProject(leads: readonly Task[]): ReadonlyMap<string, readonly Task[]> {
  const cached = leadIndexes.get(leads);
  if (cached && cached.size === leads.length) return cached.byProject;
  const byProject = new Map<string, Task[]>();
  for (const l of leads) {
    for (const p of new Set([l.project, ...(l.org_leads ?? [])].map(projectKey).filter(Boolean))) {
      (byProject.get(p) ?? byProject.set(p, []).get(p)!).push(l);
    }
  }
  leadIndexes.set(leads, { size: leads.length, byProject });
  return byProject;
}

/** A task that is in a team: open, not Main, a VP or a lead (never Needs you), not a plugin's own. */
const member = (t: Task, isOpen: (t: Task) => boolean = taskIsOpen): boolean => isOpen(t) && !t.org_role && !t.plugin_only;

/**
 * Membership options. `allOpen`: every task counts as open, for the readers that must still see a
 * finished task's answered decision (withTaskAsks, resolveDecisionOwner). They used to pass a copy
 * of every finished task marked open, about 7,000 object copies per call on a real board.
 */
export interface TreeOptions { allOpen?: boolean }
const everyOpen = (): boolean => true;

type Relation = TreeAsk['relation'];
/** The rows around a node, by their places in the list, and each one's RELATIONS number. Numbers, not an
 *  object per row: every node with Threads keeps its own, and they were a tenth of the heap's objects
 *  (400,000 on a board of 9,500 tasks, 2026-12-26), marked again by every collection. */
interface Around { at: Int32Array; relation: Uint8Array }
const RELATIONS: readonly Relation[] = ['ancestor', 'descendant', 'team', 'elsewhere'];
/** A list's teammates read: positions in the list it is asked on (any list of the same shape). */
type Teammates = (task: Task, rows: readonly Task[]) => number[];

/**
 * What a shape is checked by: every tree field but phase and status, which the tree reads only as
 * whether a task is open (taskIsOpen), so a task moving between two open phases (a turn starting or
 * ending, the commonest write) keeps the shape.
 */
const SIG_FIELDS = TREE_SHAPE_FIELDS.filter((f) => f !== 'phase' && f !== 'status');
const sigValue = (t: Task, f: number): unknown => (f === SIG_FIELDS.length ? taskIsOpen(t) : t[SIG_FIELDS[f]!]);
const SIG_WIDTH = SIG_FIELDS.length + 1;

/** The tree of one shape, by position in the list; holds no row but its leads (teamKeysOf's `leads`). */
interface TreeShape {
  /** The shape's number (treeShapeIdOf): a reader that must not hold a list names its shape by it. */
  id: number;
  /** sig[f][i]: SIG_FIELDS[f] of row i when built (an array value copied), and last whether it is open; the next list is checked against it. */
  sig: unknown[][];
  /**
   * The last list found to hold this shape. A frozen row of the store (task-cache-rows.ts: a changed
   * task is a new object) that is the same object at the same place holds its fields, so the check
   * of a new list reads only the rows that changed, never every field of the board.
   */
  checked?: readonly Task[];
  /**
   * `checked` is frozen, and so is each of its rows and their org_leads: nothing in it can change,
   * so it holds the shape for good and is not read again (shapeHolds). The store's list is such a
   * list; a check of all its rows at each node's first tree read on a new shape was among the
   * live server's longest loop holds (2026-12-22, the stall profiles).
   */
  checkedSealed?: boolean;
  pos: Map<string, number>;
  childrenOf?: Map<string, number[]>;
  teammates: Map<boolean, Teammates>;
  /** treeAround's answers by task id and allOpen, as positions. */
  around: Map<string, Around>;
}

/** One list's index: the shape it has, and what is read on its own rows. */
interface TreeIndex {
  shape: TreeShape;
  childrenOf?: Map<string, Task[]>;
  /** The answers around each node read on this list, by task id and allOpen (aroundRead). */
  around: Map<string, AroundRead>;
}

/**
 * One node's answer on one list, taken at its first read by either reader: the shape's positions,
 * the list's rows at them then (treeAroundTasks), and treeAround's { task, relation } of those rows,
 * made only when treeAround asks.
 */
interface AroundRead {
  at: Around;
  tasks: readonly Task[];
  rows?: ReadonlyArray<Readonly<{ task: Task; relation: Relation }>>;
}

/**
 * Keyed by the list itself: callers never edit a task list in place (the size check catches a
 * test's push). One pass over the board reads the tree of every node with the same list
 * (thread-popup.ts poppedIndex, user-status-sync.ts), and each read rebuilt it all (2026-11-24).
 */
const treeIndexes = new WeakMap<readonly Task[], { size: number; index: TreeIndex }>();
/**
 * The shapes the last new lists had, newest first: the next new list keeps one when its rows hold
 * it. A few, not one: the store's own list and a list filtered from it (org-store.ts orgTaskView
 * leaves test-run tasks out) take turns, and with one kept each turn built the whole tree again.
 */
let lastShapes: TreeShape[] = [];
const SHAPES_KEPT = 3;

function treeIndexOf(everything: readonly Task[]): TreeIndex {
  const hit = treeIndexes.get(everything);
  if (hit && hit.size === everything.length) return hit.index;
  let shape = lastShapes.find((s) => shapeHolds(s, everything));
  if (!shape) shape = shapeOf(everything);
  lastShapes = [shape, ...lastShapes.filter((s) => s !== shape)].slice(0, SHAPES_KEPT);
  const index: TreeIndex = { shape, around: new Map() };
  treeIndexes.set(everything, { size: everything.length, index });
  return index;
}

/**
 * The shape a lazy read of `rows` may write into: the shared one only while the rows still hold it.
 * A list's rows can change after its index was made (the store edits rows in place), and a read
 * written into the shared shape from such a list would be kept by every later list of that shape.
 * Such a list gets a shape of its own, built from its rows as they are now, shared with no other list.
 */
function writableShape(index: TreeIndex, rows: readonly Task[]): TreeShape {
  if (!shapeHolds(index.shape, rows)) index.shape = shapeOf(rows);
  return index.shape;
}

/** Tests: forget the kept shapes, so the next list builds its own (a test of one board's shape). */
export function _forgetTreeShapesForTesting(): void { lastShapes = []; }

let shapeBuilds = 0;
let shapeRowsRead = 0;
/** How many shapes were built so far (the guard test and the bench read it). */
export function treeShapeBuilds(): number { return shapeBuilds; }
/** How many rows the shape checks and builds read so far (the bench and the read-work guard). */
export function treeShapeRowsRead(): number { return shapeRowsRead; }

/** A row nothing can change a tree field of: frozen, with its one array field frozen too. */
const rowSealed = (t: Task): boolean => Object.isFrozen(t) && (!t.org_leads || Object.isFrozen(t.org_leads));

function shapeOf(rows: readonly Task[]): TreeShape {
  shapeBuilds++;
  shapeRowsRead += rows.length;
  const sig: unknown[][] = Array.from({ length: SIG_WIDTH }, () => new Array(rows.length));
  const pos = new Map<string, number>();
  let sealed = isFrozenList(rows);
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]!;
    if (sealed && !rowSealed(t)) sealed = false;
    for (let f = 0; f < SIG_WIDTH; f++) {
      const v = sigValue(t, f);
      // A copy: a row that is not the store's frozen one may be edited in place, its array with it.
      sig[f]![i] = Array.isArray(v) ? [...v] : v;
    }
    pos.set(t.id, i);
  }
  return { id: shapeBuilds, sig, pos, teammates: new Map(), around: new Map(), checked: rows, checkedSealed: sealed };
}

/** The rows have the shape's ids in its order, and every tree field as it was. Reads only, no garbage. */
function shapeHolds(shape: TreeShape, rows: readonly Task[]): boolean {
  if (shape.sig[0]!.length !== rows.length) return false;
  // The sealed list it was last found to hold: it is still that list (see `checkedSealed`).
  if (shape.checked === rows && shape.checkedSealed) return true;
  const before = shape.checked && shape.checked.length === rows.length ? shape.checked : null;
  let sealed = isFrozenList(rows);
  for (let i = 0; i < rows.length; i++) {
    const t = rows[i]!;
    const same = before !== null && before[i] === t;
    const frozen = (sealed || same) && rowSealed(t);
    if (!frozen) sealed = false;
    // The same frozen row it was checked as: its fields are those (see `checked`).
    if (same && frozen) continue;
    shapeRowsRead++;
    for (let f = 0; f < SIG_WIDTH; f++) {
      const now: unknown = sigValue(t, f);
      const was = shape.sig[f]![i];
      if (now === was) continue;
      if (!Array.isArray(now) || !Array.isArray(was) || now.length !== was.length) return false;
      for (let k = 0; k < now.length; k++) if (now[k] !== was[k]) return false;
    }
  }
  shape.checked = rows;
  shape.checkedSealed = sealed;
  return true;
}

/**
 * Whether two lists have one tree shape: the same ids in the same places, every tree field the
 * same (each list's rows checked against it when it was indexed). Every tree read of one list is
 * then the other's, place for place, so where the two hold the same row objects they hold the same
 * answers (node-view.ts: a kept view's rows around its node).
 */
export function sameTreeShape(a: readonly Task[], b: readonly Task[]): boolean {
  return a.length === b.length && treeIndexOf(a).shape === treeIndexOf(b).shape;
}

/**
 * The number of the list's tree shape: two lists with the same number have one shape (sameTreeShape),
 * so each task id is at the same place in both. A number, not the shape: a kept view that held the
 * shape would hold the last list it was checked on (TreeShape.checked).
 */
export function treeShapeIdOf(everything: readonly Task[]): number {
  return treeIndexOf(everything).shape.id;
}

/** The list's own rows by id, through the shape's positions: no map of its own. */
function rowsById(pos: ReadonlyMap<string, number>, rows: readonly Task[]): TasksById {
  return { get: (id) => { const i = pos.get(id); return i === undefined ? undefined : rows[i]; } };
}

/** One task of the list by id, read through the list's tree index (no id map of its own). */
export function taskByIdIn(everything: readonly Task[], id: string): Task | undefined {
  const i = treeIndexOf(everything).shape.pos.get(id);
  return i === undefined ? undefined : everything[i];
}

/** The list's tasks by parent id, in list order, built fresh. Callers that read one list again use tasksByParentOf. */
export function groupByParent(everything: readonly Task[]): Map<string, Task[]> {
  return groupedByParent(everything, (t) => t);
}

/** The list's tasks by parent id (list order), shared with the tree reads of the same list. Never edit it. */
export function tasksByParentOf(everything: readonly Task[]): ReadonlyMap<string, readonly Task[]> {
  // The list's own rows, grouped from the list itself: no lazy write into the shared shape.
  const index = treeIndexOf(everything);
  return index.childrenOf ??= groupByParent(everything);
}

/** The shape's children by parent id, as positions. `shape` must hold `rows` now (writableShape). */
function childrenAt(shape: TreeShape, rows: readonly Task[]): ReadonlyMap<string, readonly number[]> {
  return shape.childrenOf ??= groupedByParent(rows, (_t, i) => i);
}

/** The one grouping by parent id, in list order: of rows (groupByParent) or of positions (the shape). */
function groupedByParent<V>(rows: readonly Task[], value: (t: Task, i: number) => V): Map<string, V[]> {
  const byParent = new Map<string, V[]>();
  rows.forEach((t, i) => { if (t.parent_task_id) (byParent.get(t.parent_task_id) ?? byParent.set(t.parent_task_id, []).get(t.parent_task_id)!).push(value(t, i)); });
  return byParent;
}

/** Its leader chain, by id. */
function ancestorsOf(task: Task, byId: TasksById): Set<string> {
  const out = new Set<string>();
  let cur = task.parent_task_id ? byId.get(task.parent_task_id) : undefined;
  for (let hops = 0; cur && hops < MAX_HOPS && cur.id !== task.id; hops++) {
    out.add(cur.id);
    cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
  }
  return out;
}

/** Whether `id` is in its leader chain: ancestorsOf(task, byId).has(id) with no set made (it runs for every member a teammates read meets). */
function hasAncestor(task: Task, id: string, byId: TasksById): boolean {
  let cur = task.parent_task_id ? byId.get(task.parent_task_id) : undefined;
  for (let hops = 0; cur && hops < MAX_HOPS && cur.id !== task.id; hops++) {
    if (cur.id === id) return true;
    cur = cur.parent_task_id ? byId.get(cur.parent_task_id) : undefined;
  }
  return false;
}

/**
 * Every task's teammates beside it: in one of its teams, never itself, a task above it or one
 * below it (those are its leader chain and its subtasks, which fold by depth). `only` keeps the
 * members it is given (the ones that ask the user), the first made first. Pure.
 */
export function teammatesIndex(everything: readonly Task[], only: (t: Task) => boolean = () => true, opts: TreeOptions = {}): (task: Task) => Task[] {
  // The store's list: the places its tree shape holds already (the status pass asks this of every new list).
  const pos = isFrozenList(everything) ? treeIndexOf(everything).shape.pos : placesOf(everything);
  const of = buildTeammates(everything, only, opts.allOpen ? everyOpen : taskIsOpen, pos);
  return (task) => of(task, everything).map((i) => everything[i]!);
}

const placesOf = (rows: readonly Task[]): Map<string, number> => {
  const pos = new Map<string, number>();
  rows.forEach((t, i) => pos.set(t.id, i));
  return pos;
};

/**
 * Built on `rows`, asked on any list of the same shape (its positions are the same rows there).
 * The read it returns keeps no row of `rows` but its leads: a kept shape must not hold a stale board.
 */
function buildTeammates(rows: readonly Task[], only: (t: Task) => boolean, isOpen: (t: Task) => boolean, pos: ReadonlyMap<string, number>): Teammates {
  const leads = rows.filter((t) => t.org_role === 'lead' && isOpen(t));
  const keysOf = new Map<string, string[]>();
  const keys = (t: Task, byId: TasksById) => keysOf.get(t.id) ?? keysOf.set(t.id, teamKeysOf(t, byId, leads, isOpen)).get(t.id)!;
  const byKey = membersByKey(rows, pos, (t) => member(t, isOpen) && only(t), keys);
  const rank = firstMadeRank(rows);
  return (task, now) => {
    if (!member(task, isOpen)) return [];
    const byId = rowsById(pos, now);
    const above = ancestorsOf(task, byId);
    const seen = new Map<string, number>();
    for (const k of keys(task, byId)) {
      for (const i of byKey.get(k) ?? []) {
        const t = now[i]!;
        if (t.id === task.id || above.has(t.id) || seen.has(t.id) || hasAncestor(t, task.id, byId)) continue;
        if (!sameTaskArea(task, t)) continue;
        seen.set(t.id, i);
      }
    }
    // The first made first (one with no time last), as same-ask.ts ranks them: by each row's place in
    // that order, worked out once per shape (created_at and id are tree fields, the same on every list
    // of it). 2026-12-17 on the Mac: the sort by text at every read held the loop at each start
    // (computeNodeView > treeAround > treeAroundAt > sort, 9 holds of 250 ms or more, 3.3 s in all).
    return [...seen.values()].sort((a, b) => rank[a]! - rank[b]!);
  };
}

/** Each row's place in the first-made-first order (created_at, a row with none last, then id). Keeps no row. */
function firstMadeRank(rows: readonly Task[]): Int32Array {
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  const order = rows.map((_, i) => i).sort((a, b) => cmp(rows[a]!.created_at || '\uffff', rows[b]!.created_at || '\uffff') || cmp(rows[a]!.id, rows[b]!.id));
  const rank = new Int32Array(rows.length);
  order.forEach((at, place) => { rank[at] = place; });
  return rank;
}

/** The positions of the members in each team key. Its own function, so the read above captures no `rows`. */
function membersByKey(rows: readonly Task[], pos: ReadonlyMap<string, number>, isMember: (t: Task) => boolean, keys: (t: Task, byId: TasksById) => string[]): Map<string, number[]> {
  const byId = rowsById(pos, rows);
  const byKey = new Map<string, number[]>();
  rows.forEach((t, i) => {
    if (!isMember(t)) return;
    for (const k of keys(t, byId)) (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(i);
  });
  return byKey;
}

/** The tasks around `taskId`, each with where it stands to it. Never the task itself. Pure. */
export function treeAround(taskId: string, everything: readonly Task[], opts: TreeOptions = {}): Array<Readonly<{ task: Task; relation: Relation }>> {
  // Pure in the list, the task and allOpen: one pass over the board asks the same trees again for
  // every node it reads (2026-11-24: nodeView and treeAround were 10 to 20% of the server's CPU in
  // the memory bursts after a restart, the whole org walked for Main on every call).
  const read = aroundRead(taskId, everything, opts);
  read.rows ??= read.tasks.map((task, i) => Object.freeze({ task, relation: RELATIONS[read.at.relation[i]!]! }));
  return read.rows.slice();
}

/**
 * treeAround's tasks alone, in its order: one sealed list (sealedList) per task list, node and allOpen, shared
 * by every reader of them. For the readers that keep only the rows (node-view-compute.ts
 * computeNodeView, node-view.ts aroundRowsHold): treeAround makes and freezes one { task, relation }
 * per task around, and a lead's or Main's rows around are its whole team, made again on every new
 * task list (2026-12-22, the live server's stall profiles: among its longest loop holds).
 * Never edit what it returns.
 */
export function treeAroundTasks(taskId: string, everything: readonly Task[], opts: TreeOptions = {}): readonly Task[] {
  return aroundRead(taskId, everything, opts).tasks;
}

/** The node's answer on this list (AroundRead): the shape's positions, worked out at the shape's first read of it. */
function aroundRead(taskId: string, everything: readonly Task[], opts: TreeOptions): AroundRead {
  const index = treeIndexOf(everything);
  const key = `${taskId}\u0000${opts.allOpen ? 1 : 0}`;
  let read = index.around.get(key);
  if (!read) {
    let at = index.shape.around.get(key);
    if (!at) {
      const shape = writableShape(index, everything);
      const rows = treeAroundAt(taskId, everything, shape, opts);
      shape.around.set(key, at = { at: Int32Array.from(rows, (r) => r.at), relation: Uint8Array.from(rows, (r) => RELATIONS.indexOf(r.relation)) });
    }
    const rows: Task[] = new Array(at.at.length);
    for (let i = 0; i < rows.length; i++) rows[i] = everything[at.at[i]!]!;
    const tasks = sealedList(rows);
    keepPartOf(tasks, at.at, index.shape.pos, everything.length);
    index.around.set(key, read = { at, tasks });
  }
  return read;
}

/** `shape` must hold `everything` now (writableShape): what it builds lazily is written into it. */
function treeAroundAt(taskId: string, everything: readonly Task[], shape: TreeShape, opts: TreeOptions): Array<{ at: number; relation: Relation }> {
  const { pos } = shape;
  const selfAt = pos.get(taskId);
  if (selfAt === undefined) return [];
  const self = everything[selfAt]!;
  const out = new Map<string, { at: number; relation: Relation }>();
  const up = (t: Task) => (t.parent_task_id ? pos.get(t.parent_task_id) : undefined);
  let cur = up(self);
  for (let hops = 0; cur !== undefined && hops < MAX_HOPS && everything[cur]!.id !== taskId; hops++) {
    out.set(everything[cur]!.id, { at: cur, relation: 'ancestor' });
    cur = up(everything[cur]!);
  }
  const childrenOf = childrenAt(shape, everything);
  const queue = [...(childrenOf.get(taskId) ?? [])];
  for (let q = 0; q < queue.length; q++) {
    const t = everything[queue[q]!]!;
    if (t.id === taskId || out.has(t.id)) continue;
    out.set(t.id, { at: queue[q]!, relation: 'descendant' });
    queue.push(...(childrenOf.get(t.id) ?? []));
  }
  if (self.org_role === 'main' || self.org_role === 'lead') {
    // briefTeam keeps list order and the rows themselves: walk the list beside it for each row's own
    // position (with a duplicate id the first row stays, as before; pos would give the last).
    const team = briefTeam(self, everything, rowsById(pos, everything));
    for (let i = 0, j = 0; i < everything.length && j < team.length; i++) {
      if (everything[i] !== team[j]) continue;
      if (!out.has(team[j]!.id)) out.set(team[j]!.id, { at: i, relation: 'team' });
      j++;
    }
  } else {
    const allOpen = !!opts.allOpen;
    let teammates = shape.teammates.get(allOpen);
    if (!teammates) shape.teammates.set(allOpen, teammates = buildTeammates(everything, () => true, allOpen ? everyOpen : taskIsOpen, pos));
    for (const i of teammates(self, everything)) if (!out.has(everything[i]!.id)) out.set(everything[i]!.id, { at: i, relation: 'team' });
  }
  return [...out.values()].filter((a) => sameTaskArea(self, everything[a.at]!));
}
