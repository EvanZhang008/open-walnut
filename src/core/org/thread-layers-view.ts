/**
 * What a thread's card says of the thread it hangs under (experiment threads_layers; the store's half
 * is thread-layers.ts). Nothing is nested (2026-12-03, the user: the layered display was too
 * complicated; every thread is its own card, as with the experiment off): a thread under another
 * carries one quiet line, "Parent: <parent title>" (PARENT_LABEL), the title a button that takes him to
 * the parent's own card, or for a parent that is no thread here to another card under it, and
 * nothing else of the parent. One function reads the node's threads into those lines
 * (`parentLines`), so the web's Threads, the chat's top card, the card menu and the tests read the
 * same answer. A parent is one level: the root of the chain a thread hangs under (rule 1), a named
 * parent (a name Walnut or a session gave sibling threads, no thread of its own) included.
 *
 * Browser-safe and pure: the web reads it through @open-walnut/thread-groups.
 */
import { NO_OTHER_UNDER_PARENT } from './thread-card-words.js';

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

/**
 * `id` has an open sub-card under it: a thread hung under it (branchOf), not closed and not merged
 * (a moved one is closed by its move). The one check of it: his follow-up never joins such a card
 * (thread-followup-joins.ts followUpThread), and with threads_branch_keeps_parent on, Walnut never
 * closes one by itself (thread-settle.ts waitsOnHim). Pure.
 */
export function openSubCards(threads: ReadonlyArray<{ id: string; branchOf?: { id: string } | undefined; closed?: unknown; mergedInto?: unknown }>, id: string): string[] {
  return threads.filter((x) => x.branchOf?.id === id && !x.closed && !x.mergedInto).map((x) => x.id);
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
}

export interface LayerParent {
  id: string;
  /** The real thread's title, or the named parent's name. */
  title: string;
  /** Only a name Walnut or a session gave sibling threads (rule 2), not a thread. */
  named: boolean;
}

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
  /** Walnut put the thread there by itself (`via` walnut): the line offers a one-click Take out. */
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
