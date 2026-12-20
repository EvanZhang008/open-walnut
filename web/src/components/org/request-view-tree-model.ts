/**
 * The Tree of a node's Threads (with threads_layers; drawn by request-view-tree.tsx RequestTree for the
 * cards' List / Tree, thread-cards-tree.tsx). Stored on each branch as `branchOf`
 * (src/core/org/thread-layers.ts), one level only (its rule 1: a branch of a branch hangs on the root),
 * so the tree is the top-level threads, each with its branches under it. Read through the same
 * `parentLines` as the cards' "Parent:" line (thread-layers-view.ts), so both name the same parent. Pure.
 */
import { parentLines, type ParentLine } from '@open-walnut/thread-groups';
import { changedForHimAt } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { liveHere, threadNo } from './request-view-model';

/** One row of the tree: a thread, or a named parent (a name a session gave sibling threads, no thread of its own). */
export interface TreeNode {
  id: string;
  title: string;
  /** The thread; none for a named parent, which has no page. */
  t?: OrgThread;
  branches: TreeNode[];
}

/** Newest change for him first (changedForHimAt, as every list of his), then id: the tree's top rows. */
const byNewest = (a: OrgThread, b: OrgThread) => changedForHimAt(b).localeCompare(changedForHimAt(a)) || a.id.localeCompare(b.id);

/** The threads the tree and the lines read: the node's own, live (no merged or moved copy, no task's thread here). */
const liveOf = (all: readonly OrgThread[]) => all.filter(liveHere);

/**
 * Each live thread's parent here, by thread id: its line (parentLines) when the parent is a named
 * parent or a live thread of this node; a parent no longer here leaves the thread at the top. Pure.
 */
export function parentsHere(all: readonly OrgThread[], walnutOn: boolean): Map<string, ParentLine> {
  const lines = parentLines(all, walnutOn);
  const live = new Set(liveOf(all).map((t) => t.id));
  const out = new Map<string, ParentLine>();
  for (const [id, line] of lines) if (live.has(id) && (line.named || live.has(line.id))) out.set(id, line);
  return out;
}

/**
 * The tree: every top-level thread, open or closed, and every named parent, each with its branches
 * (any state) under it, oldest branch first. The view draws the closed ones on their own (no branch)
 * folded under one line (request-view-tree.tsx RequestTree), as the list's Done is. Pure.
 */
export function threadTree(all: readonly OrgThread[], walnutOn: boolean): TreeNode[] {
  const parents = parentsHere(all, walnutOn);
  const live = liveOf(all);
  const under = new Map<string, OrgThread[]>();
  const named = new Map<string, string>();
  for (const t of live) {
    const p = parents.get(t.id);
    if (!p) continue;
    (under.get(p.id) ?? under.set(p.id, []).get(p.id)!).push(t);
    if (p.named) named.set(p.id, p.title);
  }
  const branchesOf = (id: string): TreeNode[] => (under.get(id) ?? []).slice().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).map((t) => ({ id: t.id, title: t.title, t, branches: [] }));
  const tops = live.filter((t) => !parents.has(t.id)).sort(byNewest);
  return [
    ...tops.map((t) => ({ id: t.id, title: t.title, t, branches: branchesOf(t.id) })),
    ...[...named].map(([id, title]) => ({ id, title, branches: branchesOf(id) })),
  ];
}

/** A row of the tree that is a closed thread with no branch: drawn folded, under "Closed" (the list's Done holds them too). */
export const closedAlone = (n: TreeNode): boolean => !!n.t?.closed && !n.branches.length;

/** "T15 title" as a row or a link draws a thread. */
export const threadLabel = (t: Pick<OrgThread, 'title'> & OrgThread): string => `${threadNo(t) ? `${threadNo(t)} ` : ''}${t.title}`;
