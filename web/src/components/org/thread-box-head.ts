/**
 * The quiet head of a box of the node's own words, on every box-shaped part of a card (the boxed card,
 * its combined reply's parts, the reply card's entries). A card says where it came from ONCE, in its
 * head (thread-origin.ts: "Opened by this task", "From <a task below>"), and the window around it names
 * the task already; so a box never names that task again (QA round 2 of 2026-12-20: "<task>'s update",
 * "<task> opened this" on every box). A box says a source only when it is another one: the first post
 * of a thread that came from a mail, a letter, a trigger or another task. Guard:
 * tests/web/thread-card-face-round2.test.ts (2). Pure.
 */
import { openerTaskId, type OpenerLike } from './thread-opener-from';
import { withoutThreadIds } from './thread-id-words';

/** The head of the node's update, and of one a newer summary replaced (its time line says when it was). */
export const UPDATE_HEAD = 'Update';
export const EARLIER_UPDATE_HEAD = 'Earlier update';
/** The decision's head, only when nothing else in its box says what it decides. */
export const DECISION_HEAD = 'Asks you';

/**
 * The head of the box of the thread's first post: its source (`from`, thread-opener-from.ts openerFrom)
 * when that is not the card's own task (`cardTask`: the task that keeps it, or the task below a popped
 * card is of), else none. The node's own first post with nothing it points at says nothing: the card's
 * head says its agent opened it.
 */
export function openerHeadOf(o: OpenerLike | null | undefined, from: string | null, cardTask: string | undefined): string | null {
  if (!o || !from) return null;
  if (o.from === 'node' && !withoutThreadIds(o.ref?.trim() ?? '').trim()) return null;
  const task = openerTaskId(o);
  if (task && task === cardTask) return null;
  return from;
}
