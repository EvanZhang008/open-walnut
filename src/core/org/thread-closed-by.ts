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
 *            close (until 2026-12-28: `by` agent with `settled: 'organize'`, who pressed the
 *            key in `pressedBy`, never in `by`). His message on it opens it again (his Follow up, a join of it: merge),
 *            and so does news for him (opensForNews), at any age.
 *   session  any other close (a node's own close, dropped, Walnut's close for another reason, a close written for him
 *            without his own act on it: `reacted`). News for him opens it again at any age (opensForNews): 2026-12-26, a
 *            late answer and a hand-off's result landed on such cards unread, and the cards stayed closed, drawn nowhere.
 *   him      he closed it himself (`by` human, not `reacted`), or a node's close rests on his word
 *            (`onHisWord`): no session opens it again, and no session writes on it: a card line, an
 *            under= naming it and a thread_update (with `reopen` too) are refused alike, and the
 *            session is told once per thread (reply-card-told.ts `standing`).
 *   gone     moved to another node or merged into another thread: written there, never here.
 *
 * News is a message he has to read or decide, by the status rule: news-opens-card.ts, in the store's one write, for every
 * writer. What only tells how the work goes (wip, snoozed) is none: on a closed card it is the latest line, the answer he
 * read kept. A line and a thread_update are judged before the write by the same word (closedUpdate), for the checks that
 * read an open card.
 *
 * Every card line kind (lib/card-tag.ts) has a case for each of these in
 * tests/e2e/thread-closed-lines.test.ts. Pure.
 */
// The value from the facts file, the model as types only: the page reads this rule by relative path,
// and a value import of threads-model.ts would carry the whole server model into its bundle.
import { HIDDEN_STATES, TELLS } from './threads-model-facts.js';
import { eachMessageRead } from './reads-nothing.js';
import { heldOnClose, type AskingThread } from './undecided.js';
import type { OrgThread } from './thread-types.js';
import type { ThreadPatch } from './thread-patch-types.js';
import { cardSays } from './thread-said.js';

export type ClosedBy = 'walnut' | 'him' | 'session' | 'gone';
export const CLOSED_BY: readonly ClosedBy[] = ['walnut', 'him', 'session', 'gone'];

/**
 * How long after Walnut's close its card still counts as today's (closedToday). The value is ARCHIVE_AFTER_MS's own
 * (thread-groups.ts); a guard test pins them equal (kept literal: no import cycle at load).
 */
export const REOPEN_WINDOW_MS = 24 * 3600_000;

type Closable = Pick<OrgThread, 'closed' | 'movedTo' | 'mergedInto'>;

/** Who closed `t`, or null while it is open. Pure. */
export function closedBy(t: Closable): ClosedBy | null {
  if (!t.closed) return null;
  if (t.movedTo || t.mergedInto) return 'gone';
  // The Organize key's own close (until 2026-12-28) was a close by rule too: `by` agent, `settled: 'organize'`.
  if (t.closed.by === 'agent' && t.closed.settled) return 'walnut';
  // `reacted`: closed for him by a reaction he made elsewhere, never his own close of it (ThreadClosed.reacted).
  if ((t.closed.by === 'human' && !t.closed.reacted) || t.closed.onHisWord) return 'him';
  return 'session';
}

/** Closed by Walnut as settled (the settle rule, the day clock of a done thread, a completed task): his message opens it again, at any age. Pure. */
export function settledByWalnut(t: Closable): boolean {
  return closedBy(t) === 'walnut';
}

/** Closed by Walnut or by an agent: news for him opens it again, however long ago that was. Pure. */
export function opensForNews(t: Closable): boolean {
  const by = closedBy(t);
  return by === 'walnut' || by === 'session';
}

/**
 * Closed by Walnut as settled within REOPEN_WINDOW_MS of `now`: a card not named may be guessed as the one his new message
 * joins (thread-for-now.ts), and one a sub-card is hung under opens with it (thread-layers.ts). Neither brings him words, so
 * neither reaches back into Archived. Pure.
 */
export function closedToday(t: Closable, now: number): boolean {
  return settledByWalnut(t) && now - Date.parse(t.closed!.at) < REOPEN_WINDOW_MS;
}

/**
 * A close nobody chose for this thread: Walnut's own, or one made for him by a reaction of his elsewhere (`reacted`). A
 * node's finished close of such a thread takes its place, with its reason; every other close (his, a node's own, one moved
 * or merged away) stands as it is. Pure.
 */
export function closeGivesWay(t: Closable): boolean {
  const by = closedBy(t);
  return by === 'walnut' || (by === 'session' && !!t.closed!.reacted);
}

/** He closed it himself, or its close rests on his word: no session writes on it. Pure. */
export const closedByHim = (t: Closable): boolean => closedBy(t) === 'him';

/**
 * He opened this card again himself and nothing was said on it since (no message of his, no answer, no summary): he wants it
 * open, so the turn-end rule does not close it (a later completion of its task still may). Without this the next turn's end closed it again within the hour, for the very
 * reasons it was closed the first time (2026-12-28). A session's own close still goes through. Pure.
 */
export function openedByHim(t: Pick<OrgThread, 'reopenedByHim' | 'messages' | 'replyAt'>): boolean {
  const at = t.reopenedByHim;
  if (!at) return false;
  return (t.replyAt ?? '') <= at && !t.messages.some((m) => m.at > at || (m.answer?.at ?? '') > at);
}

/** Fields a reopen takes off: the close, the node's done mark (thread-done-kind.ts), whose state it was (lineState), and why it opened the time before. */
type Reopened = Pick<OrgThread, 'closed' | 'doneAt' | 'lineState' | 'state' | 'updatedAt' | 'openedAgain' | 'reopenedByHim'>;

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
  const { closed: _c, doneAt: _d, lineState: _l, openedAgain: _o, reopenedByHim: _h, ...open } = t;
  return { ...open, updatedAt: at, state: reopenedState(open.state, named) } as T;
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * A node's thread_update on a card news may open (opensForNews), as the card's line on it (status-thread-line.ts
 * lineOutcome, reply-card.ts cardLines): a decision (needs), an explicit `reopen` or words he has to read open it again,
 * at any age; a state alone, the card's own words again, or words that only tell how the work goes (reply-said.ts saidOfPatch)
 * leave it closed, their words its latest line only, the answer he read kept. The patch to write, or null: not this rule's
 * (another closer, a close, or nothing written on the card). Pure.
 */
export function closedUpdate(t: Closable & AskingThread & Pick<OrgThread, 'reply' | 'state'>, patch: ThreadPatch): ThreadPatch | null {
  if (!opensForNews(t) || patch.close) return null;
  const reply = typeof patch.reply === 'string' ? patch.reply : undefined;
  const words = reply !== undefined && flat(reply) !== '' && flat(reply) !== flat(cardSays(t)?.text ?? '');
  if (!(patch.reopen || patch.state !== undefined || words || typeof patch.latest === 'string' || patch.ask !== undefined || patch.options !== undefined)) return null;
  // Closed on a question, a reopen that brings him no answer to read asks it again, whatever state it names: a new hand-over
  // that names its kind, never a question gone in silence (undecided.ts).
  if (patch.reopen && eachMessageRead() && (t.state === 'needs' || heldOnClose(t).length > 0) && !(words && (patch.state ?? t.state) === 'answered')) {
    const { done: _d, ...asks } = patch;
    return { ...asks, state: 'needs' };
  }
  // One opened with nothing new for him waits: left `answered`, every answer known, it settles again at that turn's end (thread-settle.ts).
  // Never one closed on its question: opened, it asks him again, a new hand-over that names its kind (threads-model.ts patchHandsToUser).
  if (patch.reopen && !words && patch.state === undefined && t.state !== 'needs') return { ...patch, state: 'pending' };
  if (patch.reopen || patch.state === 'needs' || (words && (patch.news || !(patch.state !== undefined && TELLS.has(patch.state))))) return { ...patch, reopen: true };
  const { state: _s, reply: _r, reply_is: _i, ...kept } = patch;
  return words && kept.latest === undefined ? { ...kept, latest: reply } : kept;
}
