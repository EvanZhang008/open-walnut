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
 *            thread-complete-close.ts: `by` agent with `settled`), or by rule when he ran Organize's
 *            close (organize/close.action.ts: `by` agent with `settled: 'organize'`, who pressed the
 *            key in `pressedBy`, never in `by`). It opens again (reopened, the one
 *            reopen write) for his message on it at any age (his Follow up, a join of it: merge), and,
 *            within REOPEN_WINDOW_MS of its close (opensForLine), for a session's line that brings him
 *            something to read: a state line or a thread_update with words, a needs line with its
 *            question and options. A bare or short progress line (working, waiting with holding words
 *            only) never opens it: its words go on as the card's latest line only, the answer he read
 *            kept. A thread_update follows the same rule (settledUpdate), and past the window it is
 *            refused as the line is, unless it says `reopen`: that opens it while its record is kept. A session's thread put under it within that window opens it
 *            again with the sub-card under it (thread-layers.ts openedForBranch); past it, the branch
 *            stands and it stays closed.
 *   him      he closed it himself (`by` human, not `reacted`), or a node's close rests on his word
 *            (`onHisWord`): no session opens it again, and no session writes on it: a card line, an
 *            under= naming it and a thread_update (with `reopen` too) are refused alike, and the
 *            session is told once per thread (reply-card-told.ts `standing`).
 *   session  any other close (a node's own close, dropped, Walnut's close for another reason):
 *            stays closed; its line is refused and told after each turn, as before. A close written
 *            for him without his own act on it (`reacted`: the source of a split he made, a choice or
 *            letter he answered) is one too: a node's real news on it opens it again
 *            (threads-model.ts updateThread, the `reacted` rule), as the model always said.
 *   gone     moved to another node or merged into another thread: written there, never here.
 *
 * Every card line kind (lib/card-tag.ts) has a case for each of these in
 * tests/e2e/thread-closed-lines.test.ts. Pure.
 */
// The value from the facts file, the model as types only: the page reads this rule by relative path,
// and a value import of threads-model.ts would carry the whole server model into its bundle.
import { HIDDEN_STATES } from './threads-model-facts.js';
import type { OrgThread } from './thread-types.js';
import type { ThreadPatch } from './thread-patch-types.js';
import { bareHold } from './thread-answer-facts.js';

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
  // The Organize key's close (organize/close.action.ts) is a close by rule too: `by` agent, `settled: 'organize'`.
  if (t.closed.by === 'agent' && t.closed.settled) return 'walnut';
  // `reacted`: closed for him by a reaction he made elsewhere, never his own close of it (ThreadClosed.reacted).
  if ((t.closed.by === 'human' && !t.closed.reacted) || t.closed.onHisWord) return 'him';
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

/**
 * A close a later write of the node's would undo: one made for him by a reaction of his elsewhere
 * (`reacted`: real news on it opens it, threads-model.ts updateThread), or Walnut's settle inside
 * REOPEN_WINDOW_MS (a line with something for him opens it). A node's finished close of such a
 * thread replaces that close with its own and its reason, so the card stays closed; every other
 * close (his, a node's own, Walnut's past the window, one moved or merged away) stands as it is. Pure.
 */
export function closeStillOpens(t: Closable, now: number): boolean {
  if (!t.closed || t.movedTo || t.mergedInto) return false;
  return (closedBy(t) === 'session' && !!t.closed.reacted) || opensForLine(t, now);
}

/** He closed it himself, or its close rests on his word: no session writes on it. Pure. */
export const closedByHim = (t: Closable): boolean => closedBy(t) === 'him';

/** Fields a reopen takes off: the close, the node's done mark (thread-done-kind.ts) and whose state it was (lineState). */
type Reopened = Pick<OrgThread, 'closed' | 'doneAt' | 'lineState' | 'state' | 'updatedAt'>;

/** A reopened thread's state: one out of his sight comes back as answered, unless the write names a state (`named`). Pure. */
export function reopenedState<S extends OrgThread['state']>(state: S, named: boolean): S | 'answered' {
  return !named && HIDDEN_STATES.has(state) ? 'answered' : state;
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

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** The states a short progress update holds the work in (the card line's working and waiting). */
const HOLDING: ReadonlySet<OrgThread['state']> = new Set(['new', 'working', 'pending']);

/**
 * A node's thread_update on a thread Walnut closed by itself, by the card line's rule (R2: one rule
 * for every door; sessions/status-thread-line.ts lineOutcome and reply-card.ts cardLines): within
 * REOPEN_WINDOW_MS, a decision (needs), an explicit `reopen` or words he has not read open it again;
 * a state alone, the card's own words again, or a short progress update (bareHold, in a holding
 * state) leave it closed, their words its latest line only, the answer he read kept. Past the
 * window only an explicit `reopen` opens it; anything else is refused (`refused`, the reason after the
 * thread id), as its card line is told. Null:
 * not this rule's (another closer, a close, or nothing written on the card). Pure.
 */
export function settledUpdate(t: Closable & Pick<OrgThread, 'reply'>, patch: ThreadPatch, now: number): { patch: ThreadPatch } | { refused: string } | null {
  if (!settledByWalnut(t) || patch.close) return null;
  const reply = typeof patch.reply === 'string' ? patch.reply : undefined;
  const words = reply !== undefined && flat(reply) !== '' && flat(reply) !== flat(t.reply ?? '');
  if (!(patch.reopen || patch.state !== undefined || words || typeof patch.latest === 'string' || patch.ask !== undefined || patch.options !== undefined)) return null;
  // An explicit `reopen` is the session's own decision that the matter is not finished: its age refuses nothing while the record is kept (2026-12-24:
  // unfinished threads Walnut had closed could be opened by nobody but him, and he no longer knew they were there).
  if (!patch.reopen && !opensForLine(t, now)) return { refused: 'is closed: Walnut closed it as settled over a day ago, so nothing more is written on it. If its own matter is not finished, pass reopen: true with its state and what is left, so he finds it again under the title he knows; something new about it is a new thread (thread_create). His own Follow up on it opens it again.' };
  // One opened with nothing new for him waits: left `answered`, every answer known, it settles again at that turn's end (thread-settle.ts).
  if (patch.reopen && !words && patch.state === undefined) return { patch: { ...patch, state: 'pending' } };
  if (patch.reopen || patch.state === 'needs' || (words && !(patch.state !== undefined && HOLDING.has(patch.state) && bareHold(reply)))) return { patch: { ...patch, reopen: true } };
  const { state: _s, reply: _r, reply_is: _i, ...kept } = patch;
  return { patch: words && kept.latest === undefined ? { ...kept, latest: reply } : kept };
}
