/**
 * Who closed a thread, and what a session's line for it may do then: the one rule every door that
 * writes a card line reads (2026-12-11, a check on a copy of his data: a card Walnut closed by
 * itself as settled, threads_close_settled, refused the next line aimed at it, so his follow-up
 * became a card of its own, a decision under it lost its question and options, and a waiting line
 * written to it was stored nowhere; the settle rule's own text says his words open such a card again).
 *
 *   walnut   Walnut closed it by itself as settled (thread-settle.ts, thread-done-kind.ts,
 *            thread-complete-close.ts: `by` agent with `settled`). A line for his message or for
 *            work on it opens it again: a join or a branch of his follow-up under it, a state line
 *            with words, a needs line (its question and choices kept), a merge into it, a
 *            thread_update or thread_create naming it.
 *   him      he closed it himself (`by` human), or a node's close rests on his word (`onHisWord`):
 *            no session opens it again. Its line is refused and told to the session once, through
 *            the line refusals (reply-card-told.ts), as before.
 *   session  any other close (a node's own close, dropped, Walnut's close for another reason):
 *            stays closed, refused and told as for `him`.
 *   gone     moved to another node or merged into another thread: written there, never here.
 *
 * Every card line kind (lib/card-tag.ts) has a case for each of these in
 * tests/e2e/thread-closed-lines.test.ts. Pure.
 */
import type { OrgThread } from './threads-model.js';

export type ClosedBy = 'walnut' | 'him' | 'session' | 'gone';
export const CLOSED_BY: readonly ClosedBy[] = ['walnut', 'him', 'session', 'gone'];

type Closable = Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'>;

/** Who closed `t`, or null while it is open. Pure. */
export function closedBy(t: Closable): ClosedBy | null {
  if (!t.closed) return null;
  if (t.movedTo || t.mergedInto) return 'gone';
  if (t.closed.by === 'agent' && t.closed.settled) return 'walnut';
  if (t.closed.by === 'human' || t.closed.onHisWord) return 'him';
  return 'session';
}

/** Closed by Walnut as settled (the settle rule, the day clock of a done thread, a completed task): a line for it may open it again. Pure. */
export function settledByWalnut(t: Closable): boolean {
  return closedBy(t) === 'walnut';
}

/**
 * `t` open again for a line that a session wrote for his message or for work on it, when Walnut
 * closed it by itself: its close and the close's reason go, its messages and known marks stay. Any
 * other thread comes back as it is (the caller's own refusal then reads it closed). Pure.
 */
export function openedForLine<T extends Closable & Pick<OrgThread, 'updatedAt'>>(t: T, at: string): T {
  if (!settledByWalnut(t)) return t;
  const { closed: _c, ...open } = t;
  return { ...open, updatedAt: at } as T;
}
