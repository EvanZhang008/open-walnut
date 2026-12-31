/**
 * Which of his messages wait in a session's queue, so its running turn does not answer them (the server's
 * `queued`, src/core/org/turn-queued.ts), kept once per thread, never on the node's rows.
 *
 * It decides one thing on the page: which message's box the words being written stand in
 * (card-live-thread.ts liveAnswers). On the rows it made a new row of each thread it moved on, twice a send
 * (his message joins the queue, the session takes it), and the whole node drew in the event's own task for a
 * fact no card shows with nothing being written. Only a card with live words asks for it here (useOnQueue),
 * and only that card draws when it moves.
 *
 * The node's store (useOrgThreads.ts) takes it off the rows of a read and says which list stands: the read's,
 * or the one org-threads:queued told after that read started. It is said in the same step as the rows, so
 * the words, their box and the stored card change in one render.
 */
import { useMemo, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { keepEqual } from '@/utils/keep-equal';

/** By session, the ids of his messages of one thread its running turn does not answer. */
export type Queued = NonNullable<OrgThread['queued']>;
/** A node's whole list, by thread; a thread with none is not in it. */
export type NodeQueued = Readonly<Record<string, Queued>>;

/** By thread: its list, and the node that said it. */
const said = new Map<string, { node: string; queued: Queued }>();
const listeners = new Set<() => void>();

/** The rows of a read without the field, and the node's list they carried. The same array when none carries it. Pure. */
export function takeQueued(rows: OrgThread[]): { rows: OrgThread[]; queued: NodeQueued } {
  const queued: Record<string, Queued> = {};
  if (!rows.some((t) => t.queued)) return { rows, queued };
  return { rows: rows.map((t) => { if (!t.queued) return t; const { queued: q, ...row } = t; queued[t.id] = q; return row; }), queued };
}

/** Node `node` said its whole list: a thread it named before and does not now has none. Told when a thread's list moved. */
export function hearQueued(node: string, list: NodeQueued): void {
  let moved = false;
  for (const [id, was] of said) if (was.node === node && !list[id]) { said.delete(id); moved = true; }
  for (const [id, now] of Object.entries(list)) {
    const was = said.get(id)?.queued, queued = was ? keepEqual(was, now) : now;
    said.set(id, { node, queued });
    if (queued !== was) moved = true;
  }
  if (moved) for (const told of [...listeners]) told();
}

export function subscribeQueued(told: () => void): () => void { listeners.add(told); return () => { listeners.delete(told); }; }

/** The list of thread `id` now; undefined with none. The same object until it moves. */
export const queuedOf = (id: string): Queued | undefined => said.get(id)?.queued;

/** Thread `t` with its list on it, as liveAnswers reads it. Pure. */
export const onQueue = <T extends { id: string }>(t: T, queued: Queued | undefined = queuedOf(t.id)): T & { queued?: Queued } => (queued ? { ...t, queued } : t);

const noSub = () => () => {};
/** `t` with its list on it while it has words being written (`live`), drawn again when that list moves; `t` itself otherwise. */
export function useOnQueue<T extends { id: string }>(t: T, live: boolean): T & { queued?: Queued } {
  const queued = useSyncExternalStore(live ? subscribeQueued : noSub, () => (live ? queuedOf(t.id) : undefined));
  return useMemo(() => (queued ? onQueue(t, queued) : t), [t, queued]);
}

/** Test seam. */
export function resetQueuedForTest(): void { said.clear(); }
