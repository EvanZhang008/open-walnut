/**
 * What the Threads list's Tree holds (thread-cards-tree.tsx; experiment threads_cards_tree). The
 * Tree is a second look at the same cards, and the list draws a card (or a row) for every record the
 * node's read holds: the open ones in their groups, every closed one under Closed, a merged one as its
 * one line (OrgThreads.tsx closedAll, MergedThreadRow.tsx). So the Tree has a row for each record:
 *   tree    the node's own threads in the new screen's tree (request-view-tree-model.ts threadTree,
 *           which leaves out a task's thread popped up here and a moved or merged copy);
 *   below   the threads of tasks below that came up here, by task, under "From tasks below";
 *   other   the rest the new screen leaves out (a thread moved or merged away, a record with no
 *           words yet), under "Moved or merged".
 * One row per thread id: a list jump goes by id (thread-focus.ts), so two rows of one id would open
 * the same card. A thread moved to a task below leaves a closed pointer here with its id, and its
 * record there comes up here too (threads_pop_up, with threads_one_id off or for a plain move): the
 * Tree draws only the record from below, where its work is, which is the card the jump lands on.
 * A row opens its card in the list. Pure.
 */
import { changedForHimAt, decidesHere } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { entriesOf } from './request-view-model';
import { threadTree, type TreeNode } from './request-view-tree-model';
import { pageCounts } from './request-view-watching';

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

/** Everything the Tree draws: the node's own tree, the groups of tasks below, and the rest. */
export interface CardsTreeRows { tree: TreeNode[]; below: BelowGroup[]; other: OrgThread[] }

export const NO_ROWS: CardsTreeRows = { tree: [], below: [], other: [] };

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
  const below = belowGroups(all.filter((t) => !t.owner || !inTree.has(t.id))).filter((g) => g.threads.length > 0);
  const fromBelow = new Set(below.flatMap((g) => g.threads.map((t) => t.id)));
  // The rest, once each: a pointer to a thread that came up from below is that thread's row there.
  const seen = new Set<string>();
  const other = all.filter((t) => !t.owner && !inTree.has(t.id) && !fromBelow.has(t.id) && !seen.has(t.id) && !!seen.add(t.id)).sort(newest);
  return { tree, below, other };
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
  for (const g of rows.below) for (const t of g.threads) out.add(t.id);
  for (const t of rows.other) out.add(t.id);
  return out;
}

/** The records of the node's read the Tree has no row for (none, by design: a guard reads it). Pure. */
export function missingFromTree(all: readonly OrgThread[], rows: CardsTreeRows): OrgThread[] {
  const ids = treeIds(rows);
  return all.filter((t) => !ids.has(t.id));
}

/** An open thread is drawn below the node's own (the own tree's "No open threads" would say otherwise). Pure. */
export const openBelow = (rows: CardsTreeRows): boolean => rows.below.some((g) => g.threads.some((t) => !t.closed));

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
  for (const g of rows.below) if (g.threads.some((t) => t.id === id)) return { id, owner: g.id };
  return rows.other.some((t) => t.id === id) ? { id } : null;
}
