/**
 * The third word for a thread that shares a matter with an open one (experiment threads_layers,
 * 2026-12-02). Before it, every door that handled his message's thread beside an open thread knew
 * two words only: merge (one card) or apart (two cards). A day of real use: of the cards his
 * messages opened that were merged later or never placed, 30 were another question of an open
 * card's matter, and each became a second card or was merged away (the moving card's summary
 * often lost with it). With threads hanging under a parent (thread-layers.ts) each door now has
 * three outcomes:
 *
 *   merge   an ask that serves that thread's work: one thread (a card line's merge, thread_update merge_into);
 *   under   a separate question of it (thread-asks.ts): a branch, drawn as a row of the parent's card
 *           (a card line's under="th-...", thread_update or thread_create branch_of);
 *   apart   another matter: its own card (a card line's apart="<why>").
 *
 * This module holds what the doors share: whether the word is offered (the switch), which threads a
 * branch may go under (a thread waiting on his decision included: the decision stays on its card and
 * the branch is a row under it, where a merge would read his chat words as his answer), the dry run
 * a Stop check gives a line (the store's own layer refusals), and whether two threads already sit in
 * one layer (a parent and its branch, or two branches of one parent), which the thread check and
 * Walnut's own merges read so they never pair or merge what a node or Walnut placed as two questions
 * of one matter. tests/core/org/thread-under-doors-guard.test.ts lists every door. Pure but for the switch.
 */
import { branchFor, LayerRefusal, rootOf, THREADS_LAYERS_OFF, threadsLayersNow, type BranchVia } from './thread-layers.js';
import { threadIdNow, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { waitsOnHisDecision } from './thread-one-matter.js';
import { closedByHim } from './thread-closed-by.js';

/** The third word is offered (threads_layers on): off, every door knows merge and apart only, as before. */
export const underNow = (): boolean => threadsLayersNow();

/**
 * The threads `t` may go under, newest first: open on this node (a closed thread is never offered;
 * a line may still name one Walnut closed by itself, which stays closed: thread-closed-by.ts), not `t`, not moved, merged or folded under a decision, and
 * not one of `t`'s own branches (no cycle). A thread waiting on his decision is one (a merge never
 * goes there: thread-for-now.ts joinCandidates). Pure.
 */
export function branchCandidates(threads: readonly OrgThread[], t: Pick<OrgThread, 'id'>): OrgThread[] {
  return threads
    .filter((x) => x.id !== t.id && !x.closed && !x.movedTo && !x.mergedInto && !x.foldedUnder && x.branchOf?.id !== t.id)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** A candidate as the hold names it: id and title, and when it waits on his decision, that only a branch goes there. */
export function candidateWords(c: Pick<OrgThread, 'id' | 'title' | 'state' | 'options' | 'letter' | 'choice'>): string {
  return `${c.id} ${JSON.stringify(c.title)}${waitsOnHisDecision(c) ? ' (waits on his decision: under only)' : ''}`;
}

/**
 * Why a line's under="..." would not be written, in the store's own words, or null when it would:
 * the switch off, or what branchFor refuses (no such thread, closed, one of its own branches). The
 * thread it names is read as it is now (a merged id names the thread it went into). Pure but for
 * the switch.
 */
export function underRefusal(file: Pick<ThreadsFile, 'threads'>, threadId: string, under: string, by: ThreadWriter, at: string): string | null {
  if (!underNow()) return THREADS_LAYERS_OFF;
  try {
    branchFor(file, threadId, { id: threadIdNow(file, under), via: (by === 'human' ? 'moved' : 'said') satisfies BranchVia }, by, at);
    return null;
  } catch (err) {
    if (err instanceof LayerRefusal) return err.message;
    throw err;
  }
}

/**
 * The thread a line's under="..." names (read as it is now, its parent when it is a branch) is one he
 * closed himself (thread-closed-by.ts closedByHim): the refusal stands whatever the turn, so it is told
 * once (reply-card-told.ts `standing`), and the Stop check does not hold the turn for it, as a line
 * aimed at it is not. Pure.
 */
export function underHisClose(file: Pick<ThreadsFile, 'threads'>, under: string): boolean {
  const byId = new Map(file.threads.map((x) => [x.id, x] as const));
  const named = byId.get(threadIdNow(file, under));
  if (!named) return false;
  const root = byId.get(rootOf(named, byId)?.id ?? named.id) ?? named;
  return closedByHim(root);
}

/** The matter a thread is in as the layers read it: its parent's id, its own when it is a parent, else null. Pure. */
export function layerOf(t: Pick<OrgThread, 'id' | 'branchOf'>, threads: readonly Pick<OrgThread, 'id' | 'branchOf'>[]): string | null {
  const byId = new Map(threads.map((x) => [x.id, x] as const));
  return rootOf(t, byId)?.id ?? (threads.some((x) => x.branchOf?.id === t.id) ? t.id : null);
}

/** `threadId` hangs under the matter of `underId` already (that thread, or the parent it hangs under). Pure. */
export function underAlready(threads: readonly Pick<OrgThread, 'id' | 'branchOf'>[], threadId: string, underId: string): boolean {
  const byId = new Map(threads.map((x) => [x.id, x] as const));
  const t = byId.get(threadId);
  const target = byId.get(underId);
  const root = rootOf(t ?? { id: threadId }, byId)?.id;
  return !!root && root === (target ? rootOf(target, byId)?.id ?? target.id : underId);
}

/**
 * The two threads sit in one layer: one is the other's parent, or both hang under one parent (a
 * thread or a named one). Such a pair was placed as two questions of one matter, by the node, by
 * him or by Walnut's own reading: the thread check never reads it as one question told twice, and
 * Walnut never merges it. Always false with the switch off (every door as before). Pure but for the switch.
 */
export function oneLayer(threads: readonly Pick<OrgThread, 'id' | 'branchOf'>[], a: string, b: string): boolean {
  if (!underNow() || a === b) return false;
  const ta = threads.find((t) => t.id === a);
  const tb = threads.find((t) => t.id === b);
  if (!ta || !tb) return false;
  const la = layerOf(ta, threads);
  return !!la && la === layerOf(tb, threads);
}
