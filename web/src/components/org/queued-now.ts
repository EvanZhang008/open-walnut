/**
 * Which of his messages wait in a session's queue, so its running turn does not answer them (the server's
 * `queued`, src/core/org/turn-queued.ts), kept once per thread, never on the node's rows.
 *
 * It decides one thing on the page: which message's box the words being written stand in
 * (card-live-thread.ts liveAnswers). On the rows it made a new row of each thread it moved on, twice a send
 * (his message joins the queue, the session takes it), and the whole node drew in the event's own task for a
 * fact no card shows with nothing being written. Here it is read for the words being written alone (useOnQueue,
 * card-stream.ts): every card's reader is told of a move, and only one whose words it concerns draws. While his press
 * on that card is still out it reads the list as at the press, as the card's row is (ack-stay-store.tsx useAtPress).
 *
 * The node's store (useOrgThreads.ts) takes it off the rows of a read and says which list stands: the read's,
 * or the one org-threads:queued told after that read started. It is said in the same step as the rows, so
 * the words, their box and the stored card change in one render.
 */
import { useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { keepEqual } from '@/utils/keep-equal';
import { useAtPress } from './ack-stay-store';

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

/** Node `node` said its whole list (org-threads:queued): a thread it named before and does not now has none. */
export const hearQueued = (node: string, list: NodeQueued): void => say(node, list, NO_IDS);

/**
 * Node `node` took a read that lists `rows`, and `list` for the queues (null: a list told since that read started stands).
 * What another node said of a thread that is this node's own ends either way: the thread moved here since.
 * A row that says where the thread went is the record the node it left keeps, under the same id and with no owner:
 * the thread is the other node's now, and so is its list.
 */
export function hearQueuedRead(node: string, rows: readonly OrgThread[], list: NodeQueued | null): void {
  say(node, list, new Set(said.size ? rows.filter((t) => !t.owner && !t.movedTo).map((t) => t.id) : []));
}

const NO_IDS: ReadonlySet<string> = new Set();
/** Told once, when the list of a thread moved. */
function say(node: string, list: NodeQueued | null, own: ReadonlySet<string>): void {
  let moved = false;
  for (const [id, was] of said) if (was.node === node ? !!list && !list[id] : own.has(id) && !list?.[id]) { said.delete(id); moved = true; }
  for (const [id, now] of Object.entries(list ?? {})) {
    const was = said.get(id)?.queued, queued = was ? keepEqual(was, now) : now;
    said.set(id, { node, queued });
    if (queued !== was) moved = true;
  }
  if (moved) for (const told of [...listeners]) told();
}

export function subscribeQueued(told: () => void): () => void { listeners.add(told); return () => { listeners.delete(told); }; }

/** The list of thread `id` now; undefined with none. The same object until it moves. */
export const queuedOf = (id: string): Queued | undefined => said.get(id)?.queued;

/** The row last made of each thread with its list on it: the readers of one card share it. */
const made = new WeakMap<object, { queued: Queued; row: object }>();
/** Thread `t` with the list `queued` on it, as liveAnswers reads it; `t` itself with none. */
export function onQueue<T extends { id: string }>(t: T, queued: Queued | undefined): T & { queued?: Queued } {
  if (!queued) return t;
  const had = made.get(t);
  if (had?.queued === queued) return had.row as T & { queued?: Queued };
  const row = { ...t, queued };
  made.set(t, { queued, row });
  return row;
}

const noSub = () => () => {};
/** `t` with its list on it while it has words being written (`live`), drawn again when that list moves; `t` itself otherwise. */
export function useOnQueue<T extends { id: string }>(t: T, live: boolean): T & { queued?: Queued } {
  const now = useSyncExternalStore(live ? subscribeQueued : noSub, () => (live ? queuedOf(t.id) : undefined));
  const queued = useAtPress(t.id, live ? { v: now } : null, () => queuedOf(t.id));
  return live ? onQueue(t, queued?.v) : t;
}

/** Test seam. */
export function resetQueuedForTest(): void { said.clear(); }
