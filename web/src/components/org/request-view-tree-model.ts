/**
 * Sub-threads on the new Threads screen (experiment threads_request_view, with threads_layers): what a
 * thread says of its parent and its branches, and the one-click tree (the design he approved on
 * 2026-12-08: "a sub-thread shows Parent: <title>, which opens the parent; one click shows the whole
 * tree"). Stored on each branch as `branchOf` (src/core/org/thread-layers.ts), one level only (its
 * rule 1: a branch of a branch hangs on the root), so the tree is the top-level threads, each with its
 * branches under it. Read through the same `parentLines` as the old cards' "Parent:" line
 * (thread-layers-view.ts), so both screens name the same parent. Pure.
 */
import { parentLines, type BranchFrom, type ParentLine } from '@open-walnut/thread-groups';
import { changedForHimAt } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { entriesOf, liveHere, threadNo, type RequestEntry } from './request-view-model';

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
 * The tree: every top-level thread that is open or has branches, and every named parent, each with
 * its branches (any state) under it, oldest branch first; a closed thread on its own is left out (the
 * list's Done holds it). Pure.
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
  const tops = live.filter((t) => !parents.has(t.id) && (!t.closed || under.has(t.id))).sort(byNewest);
  return [
    ...tops.map((t) => ({ id: t.id, title: t.title, t, branches: branchesOf(t.id) })),
    ...[...named].map(([id, title]) => ({ id, title, branches: branchesOf(id) })),
  ];
}

/** The threads that hang under `id` here, oldest first (a page's "Sub-threads"). Pure. */
export function branchesOf(all: readonly OrgThread[], id: string, walnutOn: boolean): OrgThread[] {
  const parents = parentsHere(all, walnutOn);
  return liveOf(all).filter((t) => parents.get(t.id)?.id === id).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Where in its parent a sub-thread started when he branched it out from one reply (`branchOf.from`), or none. */
export const startedFrom = (t: OrgThread): BranchFrom | null => t.branchOf?.from ?? null;

/** The sub-threads branched out from one reply of request `e` (their `branchOf.from` names its number). Pure. */
export function startedAt(branches: readonly OrgThread[], e: Pick<RequestEntry, 'r'>): OrgThread[] {
  return e.r.no === undefined || e.r.node ? [] : branches.filter((b) => startedFrom(b)?.req === e.r.no);
}

/** "T15 title" as a row or a link draws a thread. */
export const threadLabel = (t: Pick<OrgThread, 'title'> & OrgThread): string => `${threadNo(t) ? `${threadNo(t)} ` : ''}${t.title}`;

/**
 * Where his Branch out on request `e` goes: a later request of an open thread, numbered by this node, no
 * decision of it waiting on him; never the thread's first request (it is the thread itself) nor a
 * request of a thread before numbers. Pure.
 */
export function branchableRequest(e: Pick<RequestEntry, 't' | 'r' | 'key'>): boolean {
  // A decision waiting on him lives on the thread's record: the server keeps such a request where it is.
  if (e.t.closed || e.r.no === undefined || e.r.node || !e.r.messageIds.length || e.r.status === 'needs') return false;
  return entriesOf(e.t)[0]?.key !== e.key;
}
