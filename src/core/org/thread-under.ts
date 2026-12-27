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
 *   under   a separate question of it: a branch, drawn as a row of the parent's card
 *           (a card line's under="th-...", thread_update or thread_create branch_of);
 *   apart   another matter: its own card (a card line's apart="<why>").
 *
 * This module holds what the doors share: whether the word is offered (the switch), which threads a
 * branch may go under (a thread waiting on his decision included: the decision stays on its card and
 * the branch is a row under it, where a merge would read his chat words as his answer), the dry run
 * a Stop check gives a line (the store's own layer refusals), and whether two threads already sit in
 * one tree of threads, which the thread check and
 * Walnut's own merges read so they never pair or merge what a node or Walnut placed as two questions
 * of one matter. tests/core/org/thread-under-doors-guard.test.ts lists every door. Pure but for the switch.
 */
import { rootOf, threadsLayersNow } from './thread-layers.js';
import { aboveOf } from './thread-layers-view.js';
import { threadIdNow, type OrgThread, type ThreadsFile } from './threads-model.js';
import { closedByHim } from './thread-closed-by.js';

/** The third word is offered (threads_layers on): off, every door knows merge and apart only, as before. */
export const underNow = (): boolean => threadsLayersNow();

/**
 * The thread a line's under="..." names (read as it is now) is one he
 * closed himself (thread-closed-by.ts closedByHim): the refusal stands whatever the turn, so it is told
 * once (reply-card-told.ts `standing`), and the Stop check does not hold the turn for it, as a line
 * aimed at it is not. Pure.
 */
export function underHisClose(file: Pick<ThreadsFile, 'threads'>, under: string): boolean {
  const id = threadIdNow(file, under);
  const named = file.threads.find((x) => x.id === id);
  return !!named && closedByHim(named);
}

/** The matter a thread is in as the layers read it: its parent's id, its own when it is a parent, else null. Pure. */
export function layerOf(t: Pick<OrgThread, 'id' | 'branchOf'>, threads: readonly Pick<OrgThread, 'id' | 'branchOf'>[]): string | null {
  const byId = new Map(threads.map((x) => [x.id, x] as const));
  return rootOf(t, byId)?.id ?? (threads.some((x) => x.branchOf?.id === t.id) ? t.id : null);
}

/** `threadId` hangs under `underId` already, right under it or deeper: a line that says so again moves nothing up. Pure. */
export function underAlready(threads: readonly Pick<OrgThread, 'id' | 'branchOf'>[], threadId: string, underId: string): boolean {
  const byId = new Map(threads.map((x) => [x.id, x] as const));
  return aboveOf(byId.get(threadId) ?? { id: threadId }, byId).includes(underId);
}

/**
 * The two threads sit in one tree: one hangs under the other, or both under one top (a
 * thread or a named one), at any depth. Such a pair was placed as two questions of one matter, by the node, by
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
