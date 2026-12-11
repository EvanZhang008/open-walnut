/**
 * Who closed a thread, and what a session's line for it may do then: the one rule every door that
 * writes a card line reads (the Stop check and the turn end through reply-card-decision.ts
 * notOpenReason, reply-card.ts cardLines and sessions/status-thread-line.ts lineOutcome; the store's
 * updateThread for thread_update; the turn end's judge and the follow-up joins through
 * thread-for-now.ts joinCandidates). 2026-12-11, a check on a copy of his data: a card Walnut closed
 * by itself as settled refused the next line aimed at it, so his follow-up became a card of its own,
 * a decision under it lost its question and options, and a waiting line written to it was stored
 * nowhere; the settle rule's own text says his words open such a card again.
 *
 *   walnut   Walnut closed it by itself as settled (thread-settle.ts, thread-done-kind.ts,
 *            thread-complete-close.ts: `by` agent with `settled`). It opens again (reopened, the one
 *            reopen write) for his message on it at any age (his Follow up, a join of it: merge), and,
 *            within REOPEN_WINDOW_MS of its close (opensForLine), for a session's line that brings him
 *            something to read: a state line or a thread_update with words, a needs line with its
 *            question and options. A bare or short progress line (working, waiting with holding words
 *            only) never opens it: its words go on as the card's latest line only, the answer he read
 *            kept. A thread under it never opens it (each thread is its own card, with its Parent: link).
 *   him      he closed it himself (`by` human), or a node's close rests on his word (`onHisWord`):
 *            no session opens it again, and no session writes on it: a card line and a thread_update
 *            are refused alike, and the session is told once per thread (reply-card-told.ts `standing`).
 *   session  any other close (a node's own close, dropped, Walnut's close for another reason):
 *            stays closed; its line is refused and told after each turn, as before.
 *   gone     moved to another node or merged into another thread: written there, never here.
 *
 * Every card line kind (lib/card-tag.ts) has a case for each of these in
 * tests/e2e/thread-closed-lines.test.ts. Pure.
 */
import type { OrgThread } from './threads-model.js';

export type ClosedBy = 'walnut' | 'him' | 'session' | 'gone';
export const CLOSED_BY: readonly ClosedBy[] = ['walnut', 'him', 'session', 'gone'];

/**
 * How long after Walnut's close a session's line may open the card again: the day it is still under
 * Closed, not Archived (thread-groups.ts ARCHIVE_AFTER_MS, the same window the joins' candidates use).
 * The value is ARCHIVE_AFTER_MS's own; a guard test pins them equal (kept literal: no import cycle at load).
 */
export const REOPEN_WINDOW_MS = 24 * 3600_000;

type Closable = Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'>;

/** Who closed `t`, or null while it is open. Pure. */
export function closedBy(t: Closable): ClosedBy | null {
  if (!t.closed) return null;
  if (t.movedTo || t.mergedInto) return 'gone';
  if (t.closed.by === 'agent' && t.closed.settled) return 'walnut';
  if (t.closed.by === 'human' || t.closed.onHisWord) return 'him';
  return 'session';
}

/** Closed by Walnut as settled (the settle rule, the day clock of a done thread, a completed task): his message opens it again, at any age. Pure. */
export function settledByWalnut(t: Closable): boolean {
  return closedBy(t) === 'walnut';
}

/** Closed by Walnut as settled within REOPEN_WINDOW_MS of `now`: a session's line with something for him opens it again. Pure. */
export function opensForLine(t: Closable, now: number): boolean {
  return settledByWalnut(t) && now - Date.parse(t.closed!.at) < REOPEN_WINDOW_MS;
}

/** He closed it himself, or its close rests on his word: no session writes on it. Pure. */
export const closedByHim = (t: Closable): boolean => closedBy(t) === 'him';

/** Fields a reopen takes off: the close, the node's done mark (thread-done-kind.ts) and whose state it was (lineState). */
type Reopened = Pick<OrgThread, 'closed' | 'doneAt' | 'lineState' | 'state' | 'updatedAt'>;

/** A reopened thread's state: one out of his sight comes back as answered, unless the write names a state (`named`). Pure. */
export function reopenedState<S extends OrgThread['state']>(state: S, named: boolean): S | 'answered' {
  return !named && (state === 'new' || state === 'working' || state === 'pending') ? 'answered' : state;
}

/**
 * The one reopen write (his message joined to it: thread-settle.ts reopenSettled; any write with
 * `reopen`: threads-model.ts updateThread): the close, the done mark and the status answer's state
 * mark go, the state as reopenedState says (`named`: the write names one, which then stands), its
 * messages and known marks stay. `at`: the write's time. Pure.
 */
export function reopened<T extends Reopened>(t: T, at: string, named = false): T {
  const { closed: _c, doneAt: _d, lineState: _l, ...open } = t;
  return { ...open, updatedAt: at, state: reopenedState(open.state, named) } as T;
}
