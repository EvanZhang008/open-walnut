/**
 * What a thread's card says of the thread it hangs under (experiment threads_layers; the store's half
 * is thread-layers.ts). Nothing is nested in the list (2026-12-03, the user: the layered display was too
 * complicated; every thread is its own card, as with the experiment off): a thread under another
 * carries one quiet line, "Parent: <parent title>" (PARENT_LABEL), the title a button that takes him to
 * the parent's own card, or for a parent that is no thread here to another card under it, and
 * nothing else of the parent. One function reads the node's threads into those lines
 * (`parentLines`), so the web's Threads, the chat's top card, the card menu and the tests read the
 * same answer. Parents nest without limit (2026-12-22): a card's line names the thread right above it,
 * the Tree draws every level (`layerTree`), and a client that draws one level reads the top of the
 * chain (`rootParents`, the `parent` and `rootOf` the server sends). A named parent from before
 * grouping threads (`tp-...`, a name on its branches and no thread of its own) is read as before.
 *
 * Browser-safe and pure: the web reads it through @open-walnut/thread-groups.
 */
import { NO_OTHER_UNDER_PARENT } from './thread-card-words.js';
import { settledByWalnut } from './thread-closed-by.js';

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
  /**
   * The point of the parent it started from, when he branched out from one reply (the new Threads
   * screen's Branch out on a card, thread-branch-out.ts): that request's number and the reply's name.
   * Additive: an older build drops it and the thread still hangs under its parent.
   */
  from?: BranchFrom;
}

/** Where in its parent a sub-thread started: a request's number and, for a reply, its name (A1). */
export interface BranchFrom { req: number; name?: string }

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

type Linked = { id: string; branchOf?: ThreadBranchOf };

/** A parent that only groups (thread-layers.ts groupThread): no message of anyone's, so nothing on it is his to read. Pure. */
export const isGroupThread = (t: { group?: unknown; messages: readonly unknown[] }): boolean => t.group === true && !t.messages.length;

/**
 * A thread that is on this node with its words: its own, not one of a task below, and no pointer (a merged or
 * moved thread's record, or one with no word). THE one rule of what is a parent where the tree is shown: the
 * Tree draws a thread under it (web thread-cards-tree-model.ts parentsHere), it takes and hands on the status of
 * what is below it (thread-status5.ts statusTree), and a chain's root is looked for past it (rootParents). A
 * parent moved to another task is none: what hung under it stands at the top, and says nothing to those above.
 * What a pointer still holds in storage is parentIds' question. Pure.
 */
export const standsHere = (t: { owner?: unknown; mergedInto?: unknown; movedTo?: unknown; opener?: unknown; messages: readonly unknown[] }): boolean =>
  !t.owner && !t.mergedInto && !t.movedTo && (!!t.opener || !!t.messages.length);

/** The threads of a node as a tree, read in one pass (layerTree). */
export interface LayerTree {
  /** Each thread's own parent link; none for a top thread, nor for the one link that closed a cycle. */
  up: ReadonlyMap<string, ThreadBranchOf>;
  /** The ids right under each parent (one that is no thread here included), in the list's order. */
  under: ReadonlyMap<string, readonly string[]>;
  /** Every thread once, each followed by everything below it, in the list's order at each level: backwards, each after everything below it. */
  order: readonly string[];
  /** The threads whose link closed a cycle (older or hand-edited data: a write refuses one). */
  cut: ReadonlySet<string>;
}

/**
 * The tree of `threads`, any depth, each thread visited once whatever the shape. A cycle is opened at
 * its newest link, the one whose write closed it; every other link stands. Pure.
 */
export function layerTree(threads: readonly Linked[]): LayerTree {
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const up = new Map<string, ThreadBranchOf>();
  const under = new Map<string, string[]>();
  for (const [id, t] of byId) {
    if (!t.branchOf) continue;
    up.set(id, t.branchOf);
    const beside = under.get(t.branchOf.id);
    if (beside) beside.push(id); else under.set(t.branchOf.id, [id]);
  }
  const order: string[] = [];
  const seen = new Set<string>();
  const visit = (top: string) => {
    const todo = [top];
    while (todo.length) {
      const id = todo.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      order.push(id);
      // The last pushed is read first: each thread is followed by what is below it, in the list's order.
      todo.push(...[...(under.get(id) ?? [])].reverse());
    }
  };
  for (const id of byId.keys()) if (!byId.has(up.get(id)?.id ?? '')) visit(id);
  // What no top reaches is a cycle, or hangs under one.
  const cut = new Set<string>();
  for (const id of byId.keys()) {
    if (seen.has(id)) continue;
    const path = new Set<string>();
    let at = id;
    while (!path.has(at)) { path.add(at); at = up.get(at)!.id; }
    let newest = at;
    for (let x = up.get(at)!.id; x !== at; x = up.get(x)!.id) if (up.get(x)!.at > up.get(newest)!.at) newest = x;
    const link = up.get(newest)!;
    up.delete(newest);
    under.set(link.id, under.get(link.id)!.filter((x) => x !== newest));
    cut.add(newest);
    visit(newest);
  }
  return { up, under, order, cut };
}

/** Each thread's root link: the top of its chain (a thread, or a parent that is no thread here); none for a top thread. `through`: false for a parent the chain ends at. Pure. */
export function rootsOf(tree: Pick<LayerTree, 'up' | 'order'>, through: (id: string) => boolean = () => true): Map<string, ThreadBranchOf> {
  const roots = new Map<string, ThreadBranchOf>();
  for (const id of tree.order) {
    const link = tree.up.get(id);
    if (link) roots.set(id, (through(link.id) ? roots.get(link.id) : undefined) ?? link);
  }
  return roots;
}

/** Every id below one, at any depth. Pure. */
export function belowOf(tree: Pick<LayerTree, 'under'>, id: string): Set<string> {
  const below = new Set<string>();
  const todo = [...(tree.under.get(id) ?? [])];
  while (todo.length) {
    const x = todo.pop()!;
    if (below.has(x)) continue;
    below.add(x);
    todo.push(...(tree.under.get(x) ?? []));
  }
  return below;
}

/** Every id above a thread, the nearest first, to the first with no parent here; it stops where a chain repeats. Pure. */
export function aboveOf(t: Linked, byId: ReadonlyMap<string, Linked>): string[] {
  const above = new Set<string>();
  for (let link = t.branchOf; link && link.id !== t.id && !above.has(link.id); link = byId.get(link.id)?.branchOf) above.add(link.id);
  return [...above];
}

/**
 * The threads that what is said of `ids` depends on: each with everything above it and everything
 * below it, in the list's order. What is beside them is left out, so an answer about one thread of a
 * long list reads only its own line of the tree. Pure.
 */
export function linesOf<T extends Linked>(threads: readonly T[], ids: Iterable<string>): T[] {
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const under = new Map<string, string[]>();
  for (const t of threads) {
    if (!t.branchOf) continue;
    const beside = under.get(t.branchOf.id);
    if (beside) beside.push(t.id); else under.set(t.branchOf.id, [t.id]);
  }
  // Each walk stops where an earlier one of its kind went on, so any number of ids is one visit of each thread.
  const above = new Set<string>();
  const below = new Set<string>();
  for (const start of ids) {
    if (!byId.has(start)) continue;
    for (let id: string | undefined = start; id && !above.has(id); id = byId.get(id)?.branchOf?.id) above.add(id);
    const todo = [start];
    while (todo.length) {
      const id = todo.pop()!;
      if (below.has(id)) continue;
      below.add(id);
      todo.push(...(under.get(id) ?? []));
    }
  }
  return threads.filter((t) => above.has(t.id) || below.has(t.id));
}

/**
 * The ids anything here hangs under: every stored link, the pointer a moved thread leaves too (what is
 * below it is still here). THE one rule of what holds a closed parent (threads-model.ts prune,
 * thread-layers.ts parentsKept); the database's sweep reads the same links off its rows (threads-db.ts
 * dropExpired; tests/core/org/thread-parents-kept.test.ts runs both). Pure.
 */
export function parentIds(threads: readonly Linked[]): Set<string> {
  return new Set(threads.flatMap((t) => (t.branchOf ? [t.branchOf.id] : [])));
}

/** The root one thread hangs under (aboveOf's last): its link; null for a top thread. A list reads rootsOf, once. Pure. */
export function rootOf(t: Linked, byId: ReadonlyMap<string, Linked>): ThreadBranchOf | null {
  const above = aboveOf(t, byId);
  if (!above.length) return null;
  return (above.length === 1 ? t : byId.get(above[above.length - 2]!))?.branchOf ?? null;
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

/**
 * The open sub-cards of `id`: every thread below it, at any depth, not closed and not merged (a moved
 * one is closed by its move). One under a closed thread counts: closing that one ended nothing below
 * it. The one check of it: his follow-up never joins such a card (thread-followup-joins.ts
 * followUpThread), and with threads_branch_keeps_parent on, Walnut never closes one by itself
 * (thread-settle.ts waitsOnHim). Pure.
 */
export function openSubCards(threads: ReadonlyArray<Linked & { closed?: unknown; mergedInto?: unknown }>, id: string): string[] {
  if (!threads.some((x) => x.branchOf?.id === id)) return [];
  const below = belowOf(layerTree(threads), id);
  return threads.filter((x) => below.has(x.id) && !x.closed && !x.mergedInto).map((x) => x.id);
}
/** The threads with an open sub-card (openSubCards), read once for a pass over a whole list. Pure. */
export function withOpenSubCards(threads: Parameters<typeof openSubCards>[0]): Set<string> {
  const { up, order } = layerTree(threads);
  const byId = new Map(threads.map((t) => [t.id, t] as const));
  const over = new Set<string>();
  for (let i = order.length - 1; i >= 0; i--) {
    const t = byId.get(order[i]!)!;
    const parent = up.get(t.id)?.id;
    if (parent && (over.has(t.id) || (!t.closed && !t.mergedInto))) over.add(parent);
  }
  return over;
}
export const hasOpenSubCard = (threads: Parameters<typeof openSubCards>[0], id: string): boolean => openSubCards(threads, id).length > 0;

/** What the layers read of a thread. */
export interface LayerThread extends Linked {
  title: string;
  updatedAt: string;
  closed?: unknown;
  movedTo?: { title: string };
  /** A thread of a task below (thread-popup.ts): its parent is that task's, never this node's. */
  owner?: unknown;
  /** A merged record (threads-model.ts mergeThreads): drawn as one quiet line, never as a card. */
  mergedInto?: unknown;
  opener?: unknown;
  messages: readonly unknown[];
}

export interface LayerParent {
  id: string;
  /** The real thread's title, or the named parent's name. */
  title: string;
  /** Only a name Walnut or a session gave sibling threads (rule 2), not a thread. */
  named: boolean;
}

/** The node's own threads: a thread of a task below hangs under a parent of that task's, never of this node's. */
const ownOf = <T extends LayerThread>(all: readonly T[]): T[] => all.filter((t) => !t.owner);

/** Each link as a parent with its title now. Linear in the threads: the names read once, not once per thread. Pure. */
function titled(own: readonly LayerThread[], links: ReadonlyMap<string, ThreadBranchOf>): Map<string, LayerParent> {
  const byId = new Map(own.map((t) => [t.id, t] as const));
  const names = parentNames(own);
  const out = new Map<string, LayerParent>();
  for (const [id, link] of links) {
    const named = PARENT_ID_RE.test(link.id);
    const title = named ? names.get(link.id) ?? link.name : byId.get(link.id)?.title ?? link.name;
    if (title) out.set(id, { id: link.id, title, named });
  }
  return out;
}

/** Each thread's parent as the node reads it now, the one right above it: its id, title and kind. Pure. */
export function threadParents<T extends LayerThread>(all: readonly T[]): Map<string, LayerParent> {
  const own = ownOf(all);
  return titled(own, layerTree(own).up);
}

/** Each thread's root in place of its parent: what a client that draws one level is sent. A parent that is not here (standsHere) ends the chain: the thread says that one, as it does with one level. Pure. */
export function rootParents<T extends LayerThread>(all: readonly T[], tree: LayerTree = layerTree(ownOf(all))): Map<string, LayerParent> {
  const own = ownOf(all);
  const byId = new Map(own.map((t) => [t.id, t] as const));
  return titled(own, rootsOf(tree, (id) => { const t = byId.get(id); return !t || standsHere(t); }));
}

/** What a card says of its parent (`parentLines`). */
export interface ParentLine {
  id: string;
  /** The real thread's title, or the named parent's name. */
  title: string;
  /** Only a name Walnut or a session gave sibling threads: it has no card to go to. */
  named: boolean;
  /** The parent is a thread this node holds (drawn or folded, closed too; not a thread of a task below, not a merged record): the title takes him to its card. */
  held: boolean;
  /**
   * The ids of the OTHER cards under the same parent, in the list's order: where the title goes when the
   * parent is no thread here (a named parent, one that moved away), the next one on each click. The
   * title is never a dead end: with none here it is disabled and says so.
   */
  siblings: string[];
  /** Walnut put the thread there by itself (`via` walnut): the line offers a one-click Ungroup. */
  walnut: boolean;
}

/**
 * The line each thread's card carries, by thread id: the parent it hangs under as the node reads it
 * now, drawn by the switch of Walnut's own placing (`branchesDrawn`: off, one it placed has no line).
 * A thread of a task below has none (its parent is that task's, never this node's). Pure.
 */
export function parentLines<T extends LayerThread>(all: readonly T[], walnutOn: boolean): Map<string, ParentLine> {
  const drawn = branchesDrawn(all, walnutOn);
  const cards = new Set(drawn.filter((t) => !t.owner && !(t.closed && t.mergedInto)).map((t) => t.id));
  const parents = threadParents(drawn);
  const out = new Map<string, ParentLine>();
  // The cards under each parent, in the list's order.
  const under = new Map<string, string[]>();
  for (const t of drawn) {
    const p = parents.get(t.id);
    if (p && cards.has(t.id)) under.set(p.id, [...(under.get(p.id) ?? []), t.id]);
  }
  for (const t of drawn) {
    const p = parents.get(t.id);
    if (!p) continue;
    out.set(t.id, { ...p, held: !p.named && cards.has(p.id), siblings: (under.get(p.id) ?? []).filter((id) => id !== t.id), walnut: !!t.branchOf && branchViaOf(t.branchOf.via, t.branchOf.by) === 'walnut' });
  }
  return out;
}

/** Where a click on a parent line's title goes (`parentTarget`): a card's id, or nowhere with why. */
export type ParentTarget = { to: string; goes: 'parent' | 'sibling' } | { to: undefined; why: string };

/**
 * Where the `click`-th click (from 0) on a parent line's title goes: the parent's own card when the node
 * holds it; else the other cards under that parent, one per click, round again; with none, nowhere, and
 * the title says why (it is never plain text, and never a button that does nothing silently). Pure.
 */
export function parentTarget(line: Pick<ParentLine, 'id' | 'held' | 'siblings'>, click: number): ParentTarget {
  if (line.held) return { to: line.id, goes: 'parent' };
  if (!line.siblings.length) return { to: undefined, why: NO_OTHER_UNDER_PARENT };
  return { to: line.siblings[click % line.siblings.length]!, goes: 'sibling' };
}

/**
 * A thread may be put under this one: an open one, one that only groups, or one Walnut closed by itself
 * (a session's branch opens it again: thread-layers.ts openedForBranch). The one rule the menu offers by
 * and the write checks (branchFor). Pure.
 */
export const takesThreads = (t: Parameters<typeof isGroupThread>[0] & { closed?: unknown }): boolean => !t.closed || isGroupThread(t) || settledByWalnut(t as Parameters<typeof settledByWalnut>[0]);

/**
 * The parents a thread may move under (the card menu's Move under...): every one that would make no
 * cycle, so never itself or anything below it, and that takes threads (takesThreads); the one it hangs
 * under now whatever it is, as the menu marks it. A thread under another is offered too, with or
 * without threads of its own. The parents come first (they already carry branches), then the other
 * threads, newest change first. Pure.
 */
export function moveTargets<T extends LayerThread & Parameters<typeof takesThreads>[0]>(all: readonly T[], threadId: string): Array<{ id: string; title: string; named: boolean }> {
  const own = ownOf(all);
  const byId = new Map(own.map((t) => [t.id, t] as const));
  const parents = threadParents(all);
  const now = parents.get(threadId)?.id;
  const below = belowOf(layerTree(own), threadId);
  const may = (id: string): boolean => {
    const t = byId.get(id);
    return id !== threadId && !below.has(id) && (id === now || !t || takesThreads(t));
  };
  const out = new Map<string, { id: string; title: string; named: boolean }>();
  for (const p of parents.values()) if (may(p.id)) out.set(p.id, p);
  const others = own.filter((t) => !t.closed && !out.has(t.id) && may(t.id));
  others.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  for (const t of others) out.set(t.id, { id: t.id, title: t.title, named: false });
  return [...out.values()];
}
