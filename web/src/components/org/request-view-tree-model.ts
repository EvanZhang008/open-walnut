/**
 * Sub-threads on the new Threads screen (experiment threads_request_view, with threads_layers): what a
 * thread says of its parent and its branches, and the one-click tree (the design he approved on
 * 2026-12-08: "a sub-thread shows Parent: <title>, which opens the parent; one click shows the whole
 * tree"). Stored on each branch as `branchOf` (src/core/org/thread-layers.ts), one level only (its
 * rule 1: a branch of a branch hangs on the root), so the tree is the top-level threads, each with its
 * branches under it, and a sub-thread offers no Branch out (it would hang on the root, not under it). Read through the same `parentLines` as the old cards' "Parent:" line
 * (thread-layers-view.ts), so both screens name the same parent. Pure.
 */
import { parentLines, type BranchFrom, type ParentLine } from '@open-walnut/thread-groups';
import { changedForHimAt } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { entriesOf, liveHere, threadNo, type ReplyCard, type RequestEntry } from './request-view-model';
import { branchSetOf, isSubThread } from '../../../../src/core/org/thread-branch-set';
import type { RequestThread } from '../../../../src/core/org/thread-requests';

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

/**
 * The thread is a sub-thread by its STORED parent, the rule the server's Branch out reads
 * (core/org/thread-branch-set.ts isSubThread): one Walnut placed counts with threads_layers_auto off
 * too, though the screen then draws it at the top. No Branch out key shows on it. Pure.
 */
export function isBranchStored(all: readonly OrgThread[], id: string): boolean {
  const t = all.find((x) => x.id === id);
  return !!t && isSubThread(all, t);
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
 * Where his Branch out on request `e` goes: a later request of an open top-level thread, numbered by
 * this node; never the thread's first request (it is the thread itself), a request of a thread before
 * numbers, one whose moving set holds a decision waiting on him (the server's own rule,
 * core/org/thread-branch-set.ts, so the key never meets a refusal), nor a request of a sub-thread
 * (`isBranch`: one level is stored, so it would hang on the root). Pure.
 */
export function branchableRequest(e: Pick<RequestEntry, 't' | 'r' | 'key'>, isBranch: boolean): boolean {
  if (isBranch || e.t.closed || e.r.no === undefined || e.r.node || !e.r.messageIds.length) return false;
  const set = branchSetOf(e.t as unknown as RequestThread, e.r.messageIds[0]!);
  return set.ids.length > 0 && !set.first && !set.asking;
}

/** The reply a card shows (a fold shows its newest; a corrected reply its newest): the one his Branch out starts from. */
export const shownName = (c: ReplyCard): string => (c.kind === 'compact' ? c.replies[c.replies.length - 1]!.name : c.reply.name);

/** What his Branch out from one card came to: the sub-thread made, his words kept as a reply here, or not known yet. */
export type BranchResult = { made: OrgThread } | { replyOnly: true } | null;

/**
 * His Branch out from a card of thread `e.t`, by THIS send's id (`key`: the id the server answered
 * the send with, which his filed words keep; another window's Branch out has another): the live
 * sub-thread under `e.t` that holds his words; else his words still in `e.t` (the second write was
 * refused: they stayed a Reply); else not known yet (the filing not read yet, or no id came back). Pure.
 */
export function branchResult(all: readonly OrgThread[], e: Pick<RequestEntry, 't'>, key: string | null): BranchResult {
  if (!key) return null;
  const holds = (t: OrgThread) => t.messages.some((m) => m.key === key);
  const made = liveOf(all).find((t) => t.branchOf?.id === e.t.id && holds(t));
  if (made) return { made };
  const here = all.find((t) => t.id === e.t.id);
  return here && holds(here) ? { replyOnly: true } : null;
}

/**
 * Where request `no` of this node lives now: `threadId` when it holds it, else the live thread it moved
 * to (a later Branch out, a merge), so a "started from #57" link follows it. Pure.
 */
export function requestHome(all: readonly OrgThread[], threadId: string, no: number): string {
  const holds = (t: OrgThread) => entriesOf(t).some((x) => x.r.no === no && !x.r.node);
  const named = all.find((t) => t.id === threadId);
  if (named && liveHere(named) && holds(named)) return threadId;
  return liveOf(all).find(holds)?.id ?? threadId;
}

/** A request moved out of this thread into a sub-thread (a request's Branch out): its number and where it went. */
export interface MovedOut { no: number; to: OrgThread }

/**
 * The requests that left thread `id` by a request's Branch out (sub-threads under it made by a split,
 * not started from one reply): each its number (the sub-thread's first request) and the sub-thread, by
 * number, so the page leaves a line where each was. Pure.
 */
export function movedOutOf(branches: readonly OrgThread[]): MovedOut[] {
  const out: MovedOut[] = [];
  for (const b of branches) {
    if (b.branchOf?.via !== 'split' || b.branchOf.from) continue;
    const no = entriesOf(b)[0]?.r.no;
    if (no !== undefined) out.push({ no, to: b });
  }
  return out.sort((a, b) => a.no - b.no);
}

/** A named parent of the tree (no thread of its own), by its id: its page lists its sub-threads. Pure. */
export const namedParent = (tree: readonly TreeNode[], id: string): TreeNode | undefined => tree.find((n) => !n.t && n.id === id);
