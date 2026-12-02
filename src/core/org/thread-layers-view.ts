/**
 * What a list of threads draws once threads hang under parents (experiment threads_layers; the
 * store's half is thread-layers.ts). One pure function turns a node's listed threads into the list's
 * entries: a parent card with its rows, or a single card, and decides the rules the user was promised
 * (2026-12-02, variant A) in one place, so the web's Threads, Threads only, a task's pane, the phone's
 * port of it and the tests all read the same answer:
 *
 *   3  wherever a branch shows, its parent shows: a list filtered down to one branch still draws it
 *      under its parent (a card when two or more rows are left, else the branch's own card marked
 *      "under <parent>"); the parent's name is read from the whole node, never from the filtered list;
 *      a branch that moved to another node keeps its parent's name there.
 *   4  no count is made here: every count still counts threads (thread-groups.ts threadCounts), and a
 *      group's number is its threads, never its entries.
 *   5  a branch that waits on his decision is drawn alone in Needs you (`under`, which jumps to the
 *      parent card) and is one row of the parent card too (kind `needs`, which jumps back).
 *   6  the parent card sits in the group of the most urgent of its other branches: the first group of
 *      `order` that holds a row with a result or in progress (To review, then Working, then Waiting).
 *   7  a parent goes with its last branch: a closed branch is no row, so with one row left it is the
 *      branch's own card (marked), with none nothing.
 *   8  `ackable`: the rows Acknowledge all acknowledges, the ones with a result only.
 *   9  a branch that moved to another lead's list still hangs here, as a row with that lead's name.
 *
 * Browser-safe and pure: the web reads it through @open-walnut/thread-groups.
 */

export const PARENT_ID_RE = /^tp-[a-f0-9]{6,32}$/;
const THREAD_ID = /^th-[a-f0-9]{6,32}$/;
/** A parent id as written: a thread's or a named parent's. */
export const isParentId = (id: unknown): id is string => typeof id === 'string' && (THREAD_ID.test(id) || PARENT_ID_RE.test(id));

/**
 * Who put a thread under its parent: `said` a session named it, `moved` the user moved it, `split` it
 * was split out of that thread, `walnut` Walnut read the meaning and put it there (experiment
 * threads_layers_auto, thread-layers-auto.ts): the only one the row offers to take out in one click.
 */
export const BRANCH_VIAS = ['said', 'moved', 'split', 'walnut'] as const;
export type BranchVia = typeof BRANCH_VIAS[number];
/** Walnut's own writer (threads-model.ts ThreadWriter 'agent'): its placements carry it as `by`. */
export const WALNUT_WRITER = 'agent';

/**
 * A stored or sent `via` as this version reads it, else undefined. A placement of Walnut's that an
 * older version wrote back lost its `via` (that one knew only the first three) and kept `by`, so a
 * parent with no `via` and Walnut's writer as `by` reads as Walnut's again: back and forth loses
 * nothing. Pure.
 */
export function branchViaOf(via: unknown, by?: unknown): BranchVia | undefined {
  if ((BRANCH_VIAS as readonly unknown[]).includes(via)) return via as BranchVia;
  return via === undefined && by === WALNUT_WRITER ? 'walnut' : undefined;
}

/** The thread a thread branched from, as stored on the branch (thread-layers.ts). */
export interface ThreadBranchOf {
  /** `th-...` a thread of this node, or `tp-...` a named parent. */
  id: string;
  /** A named parent's name; for a thread, its title when the branch was put under it (shown when that thread is not here). */
  name?: string;
  by: string;
  at: string;
  via?: BranchVia;
}

/**
 * The threads as a list draws them, by the switch of Walnut's own placing (experiment
 * threads_layers_auto, read at view time): on, every parent as stored; off, a parent that reads as
 * Walnut's (`via` walnut, or none with Walnut's writer) is left out, so its thread is drawn as its own
 * card again, and switching on brings it back. Nothing is rewritten: the store keeps the placement,
 * and his take-out (`branchRefused`) stays final either way. A parent a session, he or a split gave
 * is drawn whatever the switch. Pure; the same array when nothing is left out.
 */
export function branchesDrawn<T extends Linked>(all: readonly T[], walnutOn: boolean): readonly T[] {
  if (walnutOn || !all.some((t) => t.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut')) return all;
  return all.map((t) => {
    if (!t.branchOf || branchViaOf(t.branchOf.via, t.branchOf.by) !== 'walnut') return t;
    const { branchOf: _walnuts, ...rest } = t;
    return rest as T;
  });
}

/** How far a read follows a chain of parents before it stops (older or hand-edited data only). */
const CHAIN_MAX = 20;

type Linked = { id: string; branchOf?: ThreadBranchOf };

/**
 * The root a thread hangs under (rule 1: one level): its parent's parent and so on, to the first id
 * with no parent here. Null with no parent. A chain that comes back to an id it passed (only older
 * or hand-edited data: a write refuses a cycle) stops before the repeat. Pure.
 */
export function rootOf(t: Linked, byId: ReadonlyMap<string, Linked>): ThreadBranchOf | null {
  if (!t.branchOf) return null;
  let at: ThreadBranchOf = t.branchOf;
  const seen = new Set<string>([t.id]);
  for (let i = 0; i < CHAIN_MAX; i++) {
    const up: ThreadBranchOf | undefined = byId.get(at.id)?.branchOf;
    if (!up || seen.has(up.id) || up.id === at.id) break;
    seen.add(at.id);
    at = up;
  }
  return seen.has(at.id) ? null : at;
}

/** Every named parent's name now, in one pass: the newest one its branches carry. Pure. */
export function parentNames(threads: readonly Linked[]): Map<string, string> {
  const best = new Map<string, ThreadBranchOf>();
  for (const t of threads) {
    const b = t.branchOf;
    if (!b?.name) continue;
    const was = best.get(b.id);
    if (!was || b.at > was.at) best.set(b.id, b);
  }
  return new Map([...best].map(([id, b]) => [id, b.name!] as const));
}

/** A named parent's name now: the newest one its branches carry; null when none here carries it. */
export function parentName(threads: readonly Linked[], parentId: string): string | null {
  return parentNames(threads).get(parentId) ?? null;
}

/** What the layers read of a thread. */
export interface LayerThread extends Linked {
  title: string;
  updatedAt: string;
  closed?: unknown;
  movedTo?: { title: string };
  /** A thread of a task below (thread-popup.ts): its parent is that task's, never this node's. */
  owner?: unknown;
}

export interface LayerParent {
  id: string;
  /** The real thread's title, or the named parent's name. */
  title: string;
  /** Only a name Walnut or a session gave sibling threads (rule 2), not a thread. */
  named: boolean;
}

/** A row of a parent card: `needs` jumps to its own card in Needs you, `moved` is in another lead's list. */
export type RowKind = 'needs' | 'result' | 'progress' | 'moved';
/** `group`: the list the thread is in (its group's dot and word). */
export interface LayerRow<T> { thread: T; kind: RowKind; group: string }

export interface LayerCounts { needs: number; results: number; progress: number; moved: number; rows: number }

/** "Under <parent>" on a card drawn alone. `card`: the parent card is in this list (the mark jumps there). `self`: the card IS the parent's own thread. */
export interface UnderMark { id: string; title: string; card: boolean; self?: boolean }

export interface ParentEntry<T> {
  kind: 'parent'; key: string; parent: LayerParent; rows: LayerRow<T>[]; counts: LayerCounts;
  /**
   * The parent's own thread (a thread parent drawn in this list), never one of its rows, counts or
   * Acknowledge all: the card's head reaches it. `inCard`: it has no card of its own in the lists
   * (a result or in progress), so the head opens it in place; else the head jumps to its card.
   */
  self?: { thread: T; group: string; inCard: boolean };
  /** Rule 8: what Acknowledge all acknowledges, the rows with a result. */
  ackable: T[];
  /** The newest change of its live rows (the header's time). */
  newest: string;
}
export interface CardEntry<T> { kind: 'card'; key: string; thread: T; under?: UnderMark }
export type LayerEntry<T> = ParentEntry<T> | CardEntry<T>;

/** How a thread of list `g` takes part: a row (`needs`/`moved` are drawn alone too), or `alone` (its own card, marked). */
export type KindOf<T, G> = (t: T, g: G) => RowKind | 'alone';

const KIND_ORDER: Record<RowKind, number> = { needs: 0, result: 1, progress: 2, moved: 3 };

/** Each thread's parent as the node reads it now (rules 1 and 2): its root's id, title and kind. Pure. */
export function threadParents<T extends LayerThread>(all: readonly T[]): Map<string, LayerParent> {
  const byId = new Map(all.map((t) => [t.id, t] as const));
  // Linear in the threads (a chain is at most CHAIN_MAX long): the names read once, not once per thread.
  const names = parentNames(all);
  const out = new Map<string, LayerParent>();
  for (const t of all) {
    if (t.owner) continue;
    const root = rootOf(t, byId);
    if (!root) continue;
    const named = PARENT_ID_RE.test(root.id);
    const title = named ? names.get(root.id) ?? root.name : byId.get(root.id)?.title ?? root.name;
    if (title) out.set(t.id, { id: root.id, title, named });
  }
  return out;
}

/**
 * The entries of each list: a thread's own card, or one parent card in the place of its first row
 * (rules 3 to 9, the header). `lists` in his order (newest change first), `order` the lists from the
 * most urgent, `all` the node's threads (the parent's name and the threads he filtered out). Pure.
 */
export function layerLists<G extends string, T extends LayerThread>(lists: Readonly<Record<G, readonly T[]>>, opts: { all: readonly T[]; order: readonly G[]; kindOf: KindOf<T, G> }): Record<G, LayerEntry<T>[]> {
  const parents = threadParents(opts.all);
  const roots = new Set([...parents.values()].map((p) => p.id));
  const keyOf = (t: T): string | null => (t.owner ? null : parents.get(t.id)?.id ?? (roots.has(t.id) ? t.id : null));
  const byRoot = new Map([...parents.values()].map((p) => [p.id, p] as const));
  const parentOf = (key: string): LayerParent | null => byRoot.get(key) ?? null;
  // Every drawn thread of a parent, with its list and how it takes part.
  const members = new Map<string, Array<{ t: T; g: G; kind: RowKind | 'alone' }>>();
  for (const g of opts.order) {
    for (const t of lists[g] ?? []) {
      const key = keyOf(t);
      if (!key) continue;
      const list = members.get(key) ?? [];
      list.push({ t, g, kind: opts.kindOf(t, g) });
      members.set(key, list);
    }
  }
  // The parent cards (rules 5 to 7): its branches are the rows, never the parent's own thread. Two
  // rows or more, or one beside the parent's own thread when that thread itself has a result or is in
  // progress (drawn in the card); and one of them (or that thread) with a result or in progress. A
  // parent thread closed or acknowledged with one branch left is no card: that branch is its own
  // card, marked "Under <parent>".
  const isLive = (k: RowKind | 'alone') => k === 'result' || k === 'progress';
  const cards = new Map<string, { entry: ParentEntry<T>; at: G; first: string }>();
  for (const [key, ms] of members) {
    const parent = parentOf(key);
    if (!parent) continue;
    const self = ms.find((m) => m.t.id === key);
    const rows = ms.filter((m) => m !== self && m.kind !== 'alone') as Array<{ t: T; g: G; kind: RowKind }>;
    const live = rows.filter((m) => isLive(m.kind));
    const selfLive = !!self && isLive(self.kind);
    if (rows.length < (selfLive ? 1 : 2) || (!live.length && !selfLive)) continue;
    // Rule 6: the group of its most urgent branch; with none live, the parent thread's own.
    const at = opts.order.find((g) => live.some((m) => m.g === g)) ?? self!.g;
    const first = live.find((m) => m.g === at)?.t.id ?? self!.t.id;
    const sorted = [...rows].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || b.t.updatedAt.localeCompare(a.t.updatedAt));
    const count = (k: RowKind) => rows.filter((m) => m.kind === k).length;
    const newest = [...rows.filter((m) => m.kind !== 'moved'), ...(selfLive ? [self!] : [])].reduce((a, m) => (m.t.updatedAt > a ? m.t.updatedAt : a), '');
    cards.set(key, {
      at, first,
      entry: {
        kind: 'parent', key: `parent-${key}`, parent, rows: sorted.map((m) => ({ thread: m.t, kind: m.kind, group: m.g })),
        counts: { needs: count('needs'), results: count('result'), progress: count('progress'), moved: count('moved'), rows: rows.length },
        ackable: sorted.filter((m) => m.kind === 'result').map((m) => m.t), newest,
        ...(self ? { self: { thread: self.t, group: self.g, inCard: selfLive } } : {}),
      },
    });
  }
  const out = {} as Record<G, LayerEntry<T>[]>;
  for (const g of Object.keys(lists) as G[]) {
    const entries: LayerEntry<T>[] = [];
    for (const t of lists[g] ?? []) {
      const key = keyOf(t);
      const parent = key ? parentOf(key) : null;
      if (!key || !parent) { entries.push({ kind: 'card', key: t.id, thread: t }); continue; }
      const card = cards.get(key);
      const kind = opts.kindOf(t, g);
      const self = t.id === key;
      if (card && (kind === 'result' || kind === 'progress')) {
        // Its row is in the parent card, drawn once, where the card's first row stood.
        if (g === card.at && t.id === card.first) entries.push(card.entry);
        continue;
      }
      // Drawn alone: the parent's own thread with no card around it reads as any thread.
      if (self && !card) { entries.push({ kind: 'card', key: t.id, thread: t }); continue; }
      entries.push({ kind: 'card', key: t.id, thread: t, under: { id: parent.id, title: parent.title, card: !!card, ...(self ? { self: true } : {}) } });
    }
    out[g] = entries;
  }
  return out;
}

/** A thread closed here because it went to another node (threads-model.ts movedAway). */
const movedHere = (t: LayerThread): boolean => !!t.closed && !!t.movedTo;

/** The groups of his Threads by state (thread-groups.ts), in the order rule 6 reads them. */
export const LAYER_GROUP_ORDER = ['needs', 'read', 'working', 'waiting', 'known', 'finished', 'done', 'archived'] as const;
type StateGroup = typeof LAYER_GROUP_ORDER[number];

/**
 * His Threads by state as layers: Needs you rows jump to their own card there (rule 5), To review
 * holds the rows with a result, Working and Waiting the ones in progress; Acknowledged and Done-folded
 * cards stand alone, marked; a closed pointer of a branch that moved on is a row too (rule 9) and stays
 * in Closed. Pure.
 */
export function layerThreadGroups<T extends LayerThread>(groups: Readonly<Record<StateGroup, readonly T[]>>, all: readonly T[]): Record<StateGroup, LayerEntry<T>[]> {
  return layerLists(groups, {
    all, order: LAYER_GROUP_ORDER,
    kindOf: (t, g) => (g === 'needs' ? 'needs' : g === 'read' ? 'result' : g === 'working' || g === 'waiting' ? 'progress'
      : (g === 'done' || g === 'archived') && movedHere(t) ? 'moved' : 'alone'),
  });
}

/** The lists of the flat layout (the Brief on, a task's own pane), in the order rule 6 reads them. */
export const LAYER_FLAT_ORDER = ['open', 'hidden', 'snoozed', 'closed'] as const;
type FlatList = typeof LAYER_FLAT_ORDER[number];

/** The flat layout as layers: in the open list a thread waiting on him is alone (and a row), one with a result a row (and Acknowledge all's), any other one in progress; in progress and snoozed are rows; closed stand alone. Pure. */
export function layerFlatLists<T extends LayerThread & { state: string }>(lists: Readonly<Record<FlatList, readonly T[]>>, all: readonly T[]): Record<FlatList, LayerEntry<T>[]> {
  return layerLists(lists, {
    all, order: LAYER_FLAT_ORDER,
    kindOf: (t, g) => (g === 'open' ? (t.state === 'needs' ? 'needs' : t.state === 'answered' ? 'result' : 'progress') : g === 'closed' ? (movedHere(t) ? 'moved' : 'alone') : 'progress'),
  });
}

/** Every list as plain cards (threads_layers off): the same entries, so a list draws one way. Pure. */
export function plainLists<G extends string, T extends { id: string }>(lists: Readonly<Record<G, readonly T[]>>): Record<G, CardEntry<T>[]> {
  const out = {} as Record<G, CardEntry<T>[]>;
  for (const g of Object.keys(lists) as G[]) out[g] = (lists[g] ?? []).map((t) => ({ kind: 'card', key: t.id, thread: t }));
  return out;
}

/**
 * The parents a thread may move under (the card menu's Move under...): the open top-level threads and the parents of the list,
 * never itself or its own branches. The parents come first (they already carry branches), then the other threads, newest change first. Pure.
 */
export function moveTargets<T extends LayerThread>(all: readonly T[], threadId: string): Array<{ id: string; title: string; named: boolean }> {
  const parents = threadParents(all);
  const out = new Map<string, { id: string; title: string; named: boolean }>();
  for (const p of parents.values()) if (p.id !== threadId) out.set(p.id, p);
  const others: T[] = [];
  for (const t of all) {
    if (t.owner || t.closed || t.id === threadId || parents.has(t.id) || out.has(t.id)) continue;
    others.push(t);
  }
  others.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  for (const t of others) out.set(t.id, { id: t.id, title: t.title, named: false });
  // Its own branches are never listed (they have a parent), so no pick makes a cycle.
  return [...out.values()];
}
