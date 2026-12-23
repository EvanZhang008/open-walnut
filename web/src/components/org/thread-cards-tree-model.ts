/**
 * What the Threads list's Tree holds (thread-cards-tree.tsx; experiment threads_cards_tree). The
 * Tree is a second look at the same cards, and the list draws a card (or a row) for every record the
 * node's read holds: the open ones in their groups, every closed one under Closed, a merged one as its
 * one line (OrgThreads.tsx closedAll, MergedThreadRow.tsx). So the Tree has a row for each record:
 *   tree    the node's own threads in the retired request view's tree (request-view-tree-model.ts threadTree,
 *           which leaves out a task's thread popped up here and a moved or merged copy);
 *   below   the threads of tasks below that came up here, by task, under "From tasks below": the live
 *           ones as rows, the closed ones and every thread of a task that completed folded under one
 *           line at its end (belowClosed), as the node's own closed threads are;
 *   other   the rest the retired request view leaves out (a thread moved or merged away, a record with no
 *           words yet), under "Moved or merged".
 * One row per thread id: a list jump goes by id (thread-focus.ts), so two rows of one id would open
 * the same card. A thread moved to a task below leaves a closed pointer here with its id, and its
 * record there comes up here too (threads_pop_up): the
 * Tree draws only the record from below, where its work is, which is the card the jump lands on.
 * A row opens its card in the list. Pure.
 */
import { changedForHimAt, decidesHere } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { entriesOf, pageCounts } from './request-view-model';
import { threadTree, type TreeNode } from './request-view-tree-model';

/** The threads of one task below that came up here, the open ones first, each part newest change first. */
export interface BelowGroup { id: string; title: string; threads: OrgThread[] }

const newest = (a: OrgThread, b: OrgThread) => changedForHimAt(b).localeCompare(changedForHimAt(a)) || a.id.localeCompare(b.id);
const openFirst = (a: OrgThread, b: OrgThread) => Number(!!a.closed) - Number(!!b.closed) || newest(a, b);

/** The threads of tasks below that came up here, by task: the task with the newest change (open or closed) first. Pure. */
export function belowGroups(all: readonly OrgThread[]): BelowGroup[] {
  const by = new Map<string, OrgThread[]>();
  for (const t of all) if (t.owner) (by.get(t.owner.task_id) ?? by.set(t.owner.task_id, []).get(t.owner.task_id)!).push(t);
  return [...by.entries()]
    .map(([id, threads]) => {
      const latest = threads.slice().sort(newest)[0]!;
      // The task's name as its newest thread carries it (a renamed task's older threads keep the old name).
      return { id, title: latest.owner!.title, threads: threads.sort(openFirst), latest };
    })
    .sort((a, b) => newest(a.latest, b.latest))
    .map(({ id, title, threads }) => ({ id, title, threads }));
}

/**
 * A thread of a task below that is over: closed, or its task completed (its row carries the only
 * reasons it may still be listed for, thread-view.ts aboveReasonsOf: an open task's row carries none).
 * The Tree folds it, as it folds the node's own closed threads. Pure.
 */
export const overBelow = (t: OrgThread): boolean => !!t.owner && (!!t.closed || t.above !== undefined);

/** Everything the Tree draws: the node's own tree, the groups of tasks below (live rows, then the folded ones), and the rest. */
export interface CardsTreeRows { tree: TreeNode[]; below: BelowGroup[]; belowClosed: BelowGroup[]; other: OrgThread[] }

export const NO_ROWS: CardsTreeRows = { tree: [], below: [], belowClosed: [], other: [] };

/** The groups with only the threads `keep` takes, the empty ones left out. Pure. */
const groupsOf = (groups: readonly BelowGroup[], keep: (t: OrgThread) => boolean): BelowGroup[] =>
  groups.map((g) => ({ ...g, threads: g.threads.filter(keep) })).filter((g) => g.threads.length > 0);

const idsOf = (tree: readonly TreeNode[]): Set<string> => {
  const out = new Set<string>();
  const walk = (n: TreeNode) => { if (n.t) out.add(n.t.id); n.branches.forEach(walk); };
  tree.forEach(walk);
  return out;
};

export function cardsTreeRows(all: readonly OrgThread[], walnutOn: boolean): CardsTreeRows {
  const tree = threadTree(all, walnutOn);
  const inTree = idsOf(tree);
  // A record from below whose id the own tree holds (an open copy a cut-off move left here) has its row there.
  const every = belowGroups(all.filter((t) => !t.owner || !inTree.has(t.id))).filter((g) => g.threads.length > 0);
  const fromBelow = new Set(every.flatMap((g) => g.threads.map((t) => t.id)));
  // The rest, once each: a pointer to a thread that came up from below is that thread's row there.
  const seen = new Set<string>();
  const other = all.filter((t) => !t.owner && !inTree.has(t.id) && !fromBelow.has(t.id) && !seen.has(t.id) && !!seen.add(t.id)).sort(newest);
  return { tree, below: groupsOf(every, (t) => !overBelow(t)), belowClosed: groupsOf(every, overBelow), other };
}

/**
 * The card offers him a decision (it reads Needs you, with its decision box): a thread waiting on him,
 * its decision not asked in a task, and his to answer here (decidesHere: a completed task's thread
 * that came up only for an unread answer is not). Pure.
 */
export const offersDecision = (t: OrgThread): boolean =>
  !t.closed && t.state === 'needs' && !(t.askedIn && !t.askedIn.answered) && decidesHere(t);

/**
 * The counts a Tree row shows, as its card in the list says them: "needs you" exactly when the card
 * offers a decision. The request model reads a thread waiting on him with unread words and no question
 * or choices stored as for his information (thread-requests.ts openThreadStatus), while its card is in
 * Needs you with its decision box: there its newest request counts as needing him. A thread whose card
 * offers no decision (decidesHere) counts no request as needing him. A closed thread of a task below:
 * "Closed". Pure.
 */
export function cardCounts(t: OrgThread): string {
  if (t.closed && t.owner) return 'Closed';
  const entries = entriesOf(t);
  const decision = offersDecision(t);
  const asNeeds = entries.some((e) => e.r.status === 'needs');
  if (decision === asNeeds) return pageCounts(entries);
  const last = entries.length - 1;
  return pageCounts(entries.map((e, i) => {
    if (decision) return i === last ? { ...e, r: { ...e.r, status: 'needs' as const } } : e;
    return e.r.status === 'needs' ? { ...e, r: { ...e.r, status: 'fyi' as const } } : e;
  }));
}

/** The ids of the threads the Tree has a row for. Pure. */
export function treeIds(rows: CardsTreeRows): Set<string> {
  const out = idsOf(rows.tree);
  for (const g of [...rows.below, ...rows.belowClosed]) for (const t of g.threads) out.add(t.id);
  for (const t of rows.other) out.add(t.id);
  return out;
}

/** The records of the node's read the Tree has no row for (none, by design: a guard reads it). Pure. */
export function missingFromTree(all: readonly OrgThread[], rows: CardsTreeRows): OrgThread[] {
  const ids = treeIds(rows);
  return all.filter((t) => !ids.has(t.id));
}

/** An open thread is drawn below the node's own (the own tree's "No open threads" would say otherwise). Pure. */
export const openBelow = (rows: CardsTreeRows): boolean => rows.below.length > 0;

/** Where a tree row goes: the card's thread id, and the task below whose record it is (none: the node's own). */
export interface RowCard { id: string; owner?: string }

/**
 * The card a tree row opens: the thread's own; a named parent's (no card of its own) its first
 * sub-thread's; a thread of a task below names that task, so the jump lands on that record's card and
 * never on a pointer here with the same id; none for an id the Tree does not hold. Pure.
 */
export function rowCard(rows: CardsTreeRows, id: string): RowCard | null {
  for (const n of rows.tree) {
    if (n.id === id) return n.t ? { id: n.id } : n.branches[0] ? { id: n.branches[0].id } : null;
    if (n.branches.some((b) => b.id === id)) return { id };
  }
  for (const g of [...rows.below, ...rows.belowClosed]) if (g.threads.some((t) => t.id === id)) return { id, owner: g.id };
  return rows.other.some((t) => t.id === id) ? { id } : null;
}

/**
 * A view's place in the list's one scroll box (List and Tree are drawn in the same box), as what he
 * sees: how far the list's own top stands from the box's top when he leaves the view (`root`, negative
 * once it is scrolled), and, when a row of the Tree took him away, that row with its distance from the
 * box's top (rows reorder while he is away: a reply moves a row up). Never the box's scroll position:
 * the box's keeper adds and takes away room above the list (useScrollAnchor, the room for the row he
 * reads), so one scroll position is two different places before and after.
 */
export interface ViewPlace { root: number; row?: { id: string; offset: number; owner?: string } }

/**
 * The row he reads in a view: the first of `rows` (in the order drawn, their tops and bottoms in px)
 * that shows below `edge` (the bottom of what covers the view's top), or null with none. The List's
 * place is this card, as the Tree's is the row he pressed. Pure.
 */
export function firstShown<T extends { top: number; bottom: number }>(rows: readonly T[], edge: number): T | null {
  return rows.find((r) => r.bottom > edge + 1) ?? null;
}

/** The places kept for one node's list, one per view, each saved when he leaves that view. */
export interface ViewPlaces { node: string; list?: ViewPlace; tree?: ViewPlace }

/** How many nodes' places are kept: the ones he left last. */
export const PLACES_MAX = 64;

/**
 * The places kept, by node, for as long as the page lives (a reload starts fresh). Kept here and not
 * in the list: the list leaves the page whenever he looks at another tab of the rail or at another
 * node, and comes back at the card he read (2026-12-23: a look at Tasks and back put the list at its
 * top, its place was the list's own and went with it).
 */
const kept = new Map<string, ViewPlaces>();

/** The places kept for this node (none kept: its list starts fresh). Pure read. */
export const placesOf = (node: string): ViewPlaces => kept.get(node) ?? { node };

/** Keeps `place` as the node's place in `view`: the node he left last is the last one dropped. */
export function keepPlace(node: string, view: 'list' | 'tree', place: ViewPlace): void {
  const next = { ...placesOf(node), [view]: place };
  kept.delete(node);
  kept.set(node, next);
  if (kept.size > PLACES_MAX) kept.delete(kept.keys().next().value!);
}

/** Every place forgotten (a test starts fresh). */
export const forgetPlaces = (): void => kept.clear();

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

/** The row marked as the one he came from: the last row he went to a card from, while the Tree still draws it. Pure. */
export const cameFrom = (rows: CardsTreeRows, id: string | null): string | null => (id && rowCard(rows, id) ? id : null);
