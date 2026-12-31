/**
 * The quiet head of a box of the node's own words, on every box-shaped part of a card (the boxed card,
 * its combined reply's parts, the reply card's entries): a first post's source, or a decision with no question. A message of the
 * node says no kind of itself: it is known by its words and its time, and by its writer's name where another task wrote it. A card says where it came from ONCE, in its
 * head (thread-origin.ts: "Opened by this task", "From <a task below>"), and the window around it names
 * the task already; so a box never names that task again (QA round 2 of 2026-12-20: "<task>'s update",
 * "<task> opened this" on every box). A box says a source only when it is another one: the first post
 * of a thread that came from a mail, a letter, a trigger or another task. Guard:
 * tests/web/thread-card-face-round2.test.ts (2). Pure.
 */
import { NODE_FROM, openerTaskId, type OpenerLike } from './thread-opener-from';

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
  if (o.from === 'node' && from === NODE_FROM) return null;
  const task = openerTaskId(o);
  if (task && task === cardTask) return null;
  return from;
}
