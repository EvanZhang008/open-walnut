/**
 * Which record a thread id from a request names, for every way in that takes one from a person or a
 * node (the `:thread` routes, the Compact routes, a Follow up's capture, `merge_into`, `branch_of`).
 *
 * A node's Threads list draws cards of tasks below it (threads_pop_up) by their own ids. The node's
 * own file may hold a record by the same id: the record a merge left (closed, `mergedInto` Y, with Y's
 * `was` holding the id), or an open copy a cut-off move left. 2026-12-19: his Acknowledge on such a
 * card was rewritten to Y (threads-model.ts threadIdNow over the node's file), read Y's copies of the
 * messages and closed Y, a card he never pressed, and the card's own thread was not touched.
 *
 * - threadIdNowOrBelow: a merged id is rewritten to the thread it went into only when no task below
 *   holds it live. It looks below only when the node's own record by that id is missing, merged or
 *   moved: a live record here is answered from the node's file alone (no read of any task below).
 * - namedPlace: a caller that names whose record it is (`owner`, the web's card of a task below) gets
 *   that record. One that names none gets the reading every route had before (an older client, an op).
 * - ownThreadOnly: a split, move or merge from the node's list is of its own threads only.
 *
 * Guard: tests/e2e/thread-id-below-routes-guard.test.ts.
 */
import { movedAway, threadIdNow, ThreadError } from './threads-model.js';
import { mergedAway } from './thread-merged-record.js';
import { readThreads } from './threads-store.js';
import { elsewhereThread, viewerIdsOf } from './thread-popup.js';

/** A record another node holds that a write from this node's list reaches (elsewhereThread's answer). */
export type ThreadPlace = NonNullable<Awaited<ReturnType<typeof elsewhereThread>>>;

/**
 * The thread `id` names for `viewerId` now: threads-model.ts threadIdNow over its own file, except
 * that an id it would rewrite (a record a merge left here, or an id in a thread's `was`) which is a
 * thread of a task below (open or closed) keeps its own id, so the write lands on that record,
 * never on the thread here whose `was` holds it. An id a merge put under a thread here with no
 * thread below by it still names the thread it went into.
 */
export async function threadIdNowOrBelow(viewerId: string, id: string): Promise<string> {
  const now = threadIdNow(await readThreads(viewerId), id);
  // Live here (or nowhere here): nothing to rewrite, no task below read.
  if (now === id) return id;
  // Live only: a moved pointer followed to a merge's record is the id's old name, not a thread. A
  // closed card below keeps its id: his Undo or Reopen of the Acknowledge that closed it reaches it.
  const there = await elsewhereThread(viewerId, id, { below: true });
  return there && !mergedAway(there.thread) ? id : now;
}

/**
 * The record a request by `id` names when the caller says whose it is (`owner`: the web sends the
 * task of a card it draws from a task below). Undefined when no owner is named: the caller reads the
 * id as every route did before (a node's own live record first, else elsewhereThread). Null when the
 * owner is this node itself. Else the owner's live record by that id, when this node lists the
 * owner's threads or handed the thread to it; anything else is refused, and nothing is written.
 */
export async function namedPlace(taskId: string, id: string, owner: unknown): Promise<ThreadPlace | null | undefined> {
  if (owner === undefined || owner === null || owner === '') return undefined;
  if (typeof owner !== 'string') throw new ThreadError('bad_input', 400, 'owner must be the id of the task whose thread it is.');
  if (owner === taskId) return null;
  // Only a task this node lists is read by the id the caller sent (an unknown id reads no file).
  if ((await viewerIdsOf(owner)).includes(taskId)) {
    const thread = (await readThreads(owner).catch(() => null))?.threads.find((t) => t.id === id && !movedAway(t) && !mergedAway(t));
    if (thread) return { node: owner, thread };
  } else {
    // A thread of this node's that lives on that task now (elsewhereThread) is its card here too.
    const there = await elsewhereThread(taskId, id);
    if (there?.node === owner && !mergedAway(there.thread)) return there;
  }
  throw new ThreadError('no_thread', 404, `No open thread ${id} of ${owner} on this node's Threads: read the thread again, or write it on ${owner}'s Threads.`);
}

/**
 * A thread split, moved or merged away from this node's list is one of its own: one that lives on a
 * task below (or moved on) is refused, naming where it lives, never done to a record here that shares
 * its id (a merge's or a move's), nor to the thread that record went into. `named`: namedPlace's
 * answer. Called before anything of the request is written.
 */
export async function ownThreadOnly(taskId: string, id: string, what: string, named?: ThreadPlace | null): Promise<void> {
  if (named) throw new ThreadError('thread_elsewhere', 409, `Thread ${id} lives on ${named.node}'s Threads, not this node's: ${what} it there.`);
  if (named === null) return;
  const here = (await readThreads(taskId)).threads.find((t) => t.id === id);
  if (here && !movedAway(here) && !mergedAway(here)) return;
  const there = await elsewhereThread(taskId, id);
  if (there) throw new ThreadError('thread_elsewhere', 409, `Thread ${id} lives on ${there.node}'s Threads, not this node's: ${what} it there.`);
}
