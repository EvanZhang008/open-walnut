/**
 * What the Threads list's Tree holds (thread-cards-tree.tsx; experiment threads_cards_tree). The Tree
 * is the List with every card as its one folded line (thread-fold.tsx ThreadFoldedItem) and each
 * sub-thread under its parent: the same lists (the groups by state, or the flat lists), in the same
 * order, drawn by the same components. This file only moves the sub-threads:
 *
 *   A family (a parent and its sub-threads, thread-layers-view.ts parentLines) stays together. It
 *   stands where its FIRST member stands in the List's order: the parent's place, unless a sub-thread
 *   stands earlier (one that needs him while its parent is at work), so nothing the List shows him
 *   first is ever drawn lower in the Tree. Which lists are folded changes nothing: a fold hides a
 *   group's rows and never moves one (a family that went to another group when he folded or opened
 *   one changed two counts under his press). The List's order puts what is for him first and what is
 *   over last, so a family with a member that is for him stands in a group that is for him, and a
 *   live parent never stands in a group of what is over. The parent leads, and right under each thread
 *   stands what is below it, at any depth, one more indent in for each level, in the List's order at
 *   each. A parent that only groups (thread-layers.ts groupThread) is a row like any other parent: its
 *   title and the status of what is below it.
 *   A member of a family that the List draws in another list is a RELATIVE where the Tree draws it
 *   (relativeIn): it stands there only to stay with its family. A list's head counts its own cards, as
 *   the List's head does, and says the relatives beside that number ("9 + 5 related"); a relative's
 *   row is drawn as every other row.
 *   Sub-threads of a named parent from before it was a thread (a name on its branches only) stand
 *   together where the first of them stands, under that name.
 *   One row per thread id: a thread moved to a task below leaves a closed pointer here under the same
 *   id as its record that came up from below, and the Tree draws the record (where its work is).
 *
 * Every thread that is in no family keeps the List's place exactly, so with no sub-thread the Tree's
 * lists ARE the List's (tests/web/thread-cards-tree.test.ts guards it for the whole class). Pure.
 */
import { parentLines, type ParentLine } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { layerTree, rootsOf, standsHere } from '../../../../src/core/org/thread-layers-view';
import { asAsked } from './kept-question';
import { decidesHere } from '@open-walnut/thread-view';

/**
 * Each live thread's parent here, by thread id: its line (parentLines, as the cards' "Parent:" line
 * reads it) when the parent is a named parent or a live thread of this node (standsHere, the rule the
 * statuses read too); a parent no longer here leaves the thread at the top. Pure.
 */
export function parentsHere(all: readonly OrgThread[], walnutOn: boolean): Map<string, ParentLine> {
  const lines = parentLines(all, walnutOn);
  const live = new Set(all.filter(standsHere).map((t) => t.id));
  const out = new Map<string, ParentLine>();
  for (const [id, line] of lines) if (live.has(id) && (line.named || live.has(line.id))) out.set(id, line);
  return out;
}

/** The List's lists with each family together (see the header). */
export interface Families<K extends string> {
  lists: Record<K, OrgThread[]>;
  /** The rows drawn indented, with how many levels in: 1 right under a top parent or a named parent's name, one more for each level below. */
  child: ReadonlyMap<OrgThread, number>;
  /** The first sub-thread of a named parent, with that name: said on a line above its row. */
  named: ReadonlyMap<OrgThread, string>;
  /** The rows drawn in a list that is not their own (relativeIn): there only with their family. */
  relative: ReadonlySet<OrgThread>;
}

/**
 * A row is a relative where the Tree draws it: the List draws it in another list (`own`: the list it
 * stands in there, as the List made it, so whatever holds a card in its list while he reads holds
 * here too), and it stands in `drawn` only because its family does. The ONE rule of it: the head's
 * second number reads what inFamilies marks by it (`relative`). Pure.
 */
export const relativeIn = <K extends string>(own: K, drawn: K): boolean => own !== drawn;

/**
 * A list of the Tree as its head counts it: `own`, its cards that are no relatives (what the List's
 * head counts, the very list when it holds no relative), and `related`, how many relatives stand
 * with them. `relative`: inFamilies'; none (the List, the Time views): the list as it is. Pure.
 */
export function countedIn<T extends OrgThread>(list: readonly T[], relative: ReadonlySet<OrgThread> | null | undefined): { own: readonly T[]; related: number } {
  if (!relative?.size) return { own: list, related: 0 };
  const own = list.filter((t) => !relative.has(t));
  return own.length === list.length ? { own: list, related: 0 } : { own, related: list.length - own.length };
}

/** The record from below stands for the record a move or a merge left here under its id. */
const isPointer = (t: OrgThread, below: ReadonlySet<string>): boolean => !t.owner && (!!t.movedTo || !!t.mergedInto) && below.has(t.id);

/**
 * `lists` (the List's own, each in the List's order) with every family together, `order` being the
 * order the List draws them in. `parents`: each sub-thread's parent (parentsHere). It is never told
 * which lists are folded: a family's list is its first member's, whatever shows. Pure.
 */
export function inFamilies<K extends string>(lists: Readonly<Record<K, readonly OrgThread[]>>, order: readonly K[], parents: ReadonlyMap<string, ParentLine>): Families<K> {
  const drawn = order.flatMap((k) => lists[k].map((t) => ({ k, t })));
  const below = new Set(drawn.filter(({ t }) => !!t.owner).map(({ t }) => t.id));
  const rows = drawn.filter(({ t }) => !isPointer(t, below));
  // The list each row stands in as the List draws it: its own.
  const ownList = new Map<OrgThread, K>(rows.map(({ k, t }) => [t, k]));
  // The node's own threads by id: only they have a parent here, or are one.
  const own = new Map<string, OrgThread>();
  for (const { t } of rows) if (!t.owner && !own.has(t.id)) own.set(t.id, t);
  // Each thread right under its parent when that one is drawn here, or under a named parent (a parent not
  // drawn leaves it at the top): the one read of the tree (thread-layers-view.ts layerTree), a ring opened.
  const names = new Map<string, string>();
  const tree = layerTree([...own.values()].map((t) => {
    const p = parents.get(t.id);
    if (p?.named) names.set(p.id, p.title);
    return { id: t.id, ...(p && (p.named || own.has(p.id)) ? { branchOf: { id: p.id, by: '', at: '' } } : {}) };
  }));
  const roots = rootsOf(tree);
  const familyOf = (id: string): string => roots.get(id)?.id ?? id;
  // Each family's rows as they stand: every thread, then what is below it, in the List's order at each level.
  const family = new Map<string, OrgThread[]>();
  const child = new Map<OrgThread, number>();
  for (const id of tree.order) {
    const t = own.get(id)!;
    const f = familyOf(id);
    (family.get(f) ?? family.set(f, []).get(f)!).push(t);
    const up = tree.up.get(id);
    if (up) child.set(t, (own.has(up.id) ? child.get(own.get(up.id)!) ?? 0 : 0) + 1);
  }
  const out = Object.fromEntries(order.map((k) => [k, [] as OrgThread[]])) as Record<K, OrgThread[]>;
  const named = new Map<OrgThread, string>();
  const relative = new Set<OrgThread>();
  const placed = new Set<OrgThread>();
  for (const { k, t } of rows) {
    if (placed.has(t)) continue;
    const f = !t.owner && own.get(t.id) === t ? familyOf(t.id) : null;
    const members = f === null ? [t] : family.get(f)!;
    for (const m of members) {
      placed.add(m);
      out[k].push(m);
      if (relativeIn(ownList.get(m) ?? k, k)) relative.add(m);
    }
    const name = f === null ? undefined : names.get(f);
    if (name !== undefined) named.set(members[0]!, name);
  }
  return { lists: out, child, named, relative };
}

/** Where a tree row goes: the card's thread id, and the task below whose record it is (none: the node's own). */
export interface RowCard { id: string; owner?: string }

/** The card a row opens: its own record's, so a jump never lands on a pointer here with the same id. Pure. */
export const rowCard = (t: Pick<OrgThread, 'id' | 'owner'>): RowCard => ({ id: t.id, ...(t.owner ? { owner: t.owner.task_id } : {}) });

/**
 * A view's place in the list's one scroll box (List and Tree are drawn in the same box), as what he
 * sees: how far the list's own top stands from the box's top when he leaves the view (`root`, negative
 * once it is scrolled), and, when a row of the Tree took him away, that row with its distance from the
 * box's top (rows reorder while he is away: a reply moves a row up). Never the box's scroll position:
 * the box's keeper adds and takes away room above the list (useScrollAnchor, the room for the row he
 * reads), so one scroll position is two different places before and after.
 */
export interface ViewPlace { root: number; row?: { id: string; offset: number; owner?: string; /** The first card that showed, where it is not this one: the list is drawn again from there (cards-soon.tsx reopen). */ from?: string } }

/**
 * The row he reads in a view: the first of `rows` (in the order drawn, their tops and bottoms in px)
 * that shows below `edge` (the bottom of what covers the view's top), or null with none. The List's
 * place is this card and the Tree's this row (a Tree row he pressed is the row his leave is read by). Pure.
 */
export function firstShown<T extends { top: number; bottom: number }>(rows: readonly T[], edge: number): T | null {
  return rows.find((r) => r.bottom > edge + 1) ?? null;
}

/**
 * The row a view's place is read by: the first whose head he sees in the upper half of the view (`edge` to `end`), else
 * the first that shows. A row cut by the edge may come back shorter or taller (words he sent from it, folded meanwhile),
 * and read by its top it moved every card under it (2026-12-24: the card he was typing in came back 330 px higher). Pure.
 */
export function rowReadIn<T extends { top: number; bottom: number }>(rows: readonly T[], edge: number, end: number): T | null {
  return rows.find((r) => r.top >= edge - 1 && r.top < (edge + end) / 2) ?? firstShown(rows, edge);
}

/** The places kept for one list, one per view (thread-place-store.ts keeps them for the tab); `node`: which list (listKeyOf). */
export interface ViewPlaces { node: string; list?: ViewPlace; tree?: ViewPlace; 'time-thread'?: ViewPlace; 'time-conversation'?: ViewPlace }
/** A view with a place of its own: each way of Time is one. */
export type PlacedView = Exclude<keyof ViewPlaces, 'node'>;

/** How many lists' places are kept: the ones he left last. */
export const PLACES_MAX = 64;

/** The view a list is on its way to, and whether its saved place is still to be taken there. */
export interface Entering { view: PlacedView; restore: boolean }

/**
 * What the draw of `shown` is on its way to. A view he pressed for was asked by that press (`asked`
 * names it) and stays as asked. What changed by no press of his since the draw before takes its own
 * saved place (`saved`: it has one), unless he scrolled the list himself since it came (`scrolled`):
 * the view (`changed: 'view'`: its switch was read only after the list came, as a tab's first load
 * reads the switches from the server, or the choice came from another device), or the list itself
 * (`changed: 'list'`: the node's own task was read after its list was drawn, so the list was known by
 * its name first and had no place under it). Pure.
 */
export function enteringNow(asked: Entering | null, changed: 'view' | 'list' | null, shown: PlacedView, saved: boolean, scrolled: boolean): Entering | null {
  if (!changed) return asked;
  if (changed === 'view' && asked?.view === shown) return asked;
  if (saved && !scrolled) return { view: shown, restore: true };
  return changed === 'list' ? asked : null;
}

/** The box as it stands now: its scroll position, the list's top from the box's top, and the saved row's (null: not drawn). */
export interface BoxNow { top: number; root: number; row: number | null }

/**
 * The scroll position a view takes when he comes back to it: with no place saved, its top; with a row
 * saved that is still drawn, the position that puts that row at the distance from the box's top it
 * had; else the position that puts the list's top where it stood. Pure.
 */
export function restoredTop(place: ViewPlace | undefined, now: BoxNow): number {
  if (!place) return 0;
  if (place.row && now.row !== null) return Math.max(0, now.top + now.row - place.row.offset);
  return Math.max(0, now.top + now.root - place.root);
}

/**
 * The card offers him a decision (it reads Needs you, with its decision box): a thread waiting on him,
 * its decision not asked in a task, and his to answer here (decidesHere: a completed task's thread
 * that came up only for an unread answer is not). The chat's card and a reference card ask it. Pure.
 */
export const offersDecision = (t: OrgThread): boolean =>
  !t.closed && decidesHere(asAsked(t)) && !(t.askedIn && !t.askedIn.answered);
