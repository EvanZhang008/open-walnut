/**
 * A write a thread card sent that did not go is said ON that card, beside the control he pressed, in
 * one plain sentence (2026-12-07: three presses on a box's Acknowledge were refused; the button
 * flashed and a raw server sentence appeared at the top of the list, so he never learned why). The
 * node's thread store (useOrgThreads.ts) keeps one failure per thread until his next action on it;
 * every card control writes through that store, so every refusal and every lost connection lands
 * here (tests/web/thread-write-failure-guard.test.ts holds every card write to it):
 *
 *  - the card's own controls (Acknowledge, Snooze, Watch, Reopen, a move under a parent, a split):
 *    the line in the card's answer row (CardWriteFailure with no box);
 *  - a box's own Acknowledge: the line in that box's foot (CardWriteFailure with its ack id);
 *  - his words (a Follow up, a reply, a choice, an answer to its ask): their own "Not sent" line in
 *    their box (thread-card-answer.tsx), his words kept there.
 *
 * The words never repeat the server's own sentence (it names ids and times for an agent). A refusal
 * because the card changed while he read it says so: the page reads the thread again at once, so the
 * new version is what he sees under the sentence.
 */
import { ApiError } from '@/api/api-error';
import { errorBodyCode } from '@/api/coming-back-codes';
import type { OrgThreadPatch } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';

/** The control a write came from: his words (LeaveHow) or one of the card's own. */
export type WriteHow = LeaveHow | 'drop' | 'watch' | 'reopen' | 'move' | 'split' | 'undo' | 'other';

/** A write of his on a thread that did not go: which control, why in plain words, and the box it was (a box's own Acknowledge). */
export interface WriteFailure { how: WriteHow; why: string; box?: string }

/** The refusal of a card that changed while he read it. English UI text. */
export const CHANGED_WORDS = 'This changed while you were reading. Here is the new version.';
/** A write that never reached the server. English UI text. */
export const UNREACHED_WORDS = 'Not saved: Walnut could not reach the server. Try again.';
/** A write on a thread closed meanwhile. English UI text. */
export const CLOSED_WORDS = 'Not saved: this thread was closed meanwhile.';
/** An Undo whose press can no longer be taken back (its time ran out, or it changed since). English UI text. */
export const TOO_LATE_WORDS = 'Too late to undo.';
/** Any other refusal. English UI text. */
export const NOT_SAVED_WORDS = 'Not saved. Try again.';

/** The server refused his Undo as too late: it holds no record of that press any more. Pure. */
export const undoGone = (err: unknown): boolean => err instanceof ApiError && errorBodyCode(err.body) === 'undo_gone';

/** What a failed write says to him, from what the server answered (or no answer at all). Pure. */
export function failureWords(err: unknown): string {
  if (!(err instanceof ApiError)) return UNREACHED_WORDS;
  const code = errorBodyCode(err.body);
  if (code === 'thread_changed') return CHANGED_WORDS;
  if (code === 'thread_closed') return CLOSED_WORDS;
  if (undoGone(err)) return TOO_LATE_WORDS;
  // No answer (a proxy's or a host's 502 to 504): the server was not reached.
  if (err.status === 0 || err.status === 502 || err.status === 503 || err.status === 504) return UNREACHED_WORDS;
  return NOT_SAVED_WORDS;
}

/**
 * What failed and where it is said: `box`, the box whose own control sent the write (its caller says
 * so); none, the card's own control, whatever the patch names (2026-12-08 review: a card's Acknowledge
 * naming one entry was filed on a box no surface drew). Pure.
 */
export function failureOfPatch(patch: OrgThreadPatch, why: string, box?: string): WriteFailure {
  const how: WriteHow = patch.unack ? 'undo'
    : patch.close === 'dropped' ? 'drop'
    : patch.close || patch.ack_answers || patch.ack_answer || patch.ack_replies ? 'ack'
    : patch.snooze !== undefined ? 'snooze'
    : patch.watch !== undefined || patch.watch_at !== undefined ? 'watch'
    : patch.reopen ? 'reopen'
    : patch.branch_of !== undefined ? 'move'
    : 'other';
  return { how, why, ...(box !== undefined ? { box } : {}) };
}

/** His words' own failures, said by their box's "Not sent" line, never by this one. */
const WORDS: ReadonlySet<WriteHow> = new Set<WriteHow>(['follow-up', 'reply', 'choice', 'answer']);

/** The failure this line says: the card's (`box` none) or that box's; none for his words. Pure. */
export function failureHere(f: WriteFailure | null | undefined, box?: string): WriteFailure | null {
  if (!f || WORDS.has(f.how)) return null;
  return (box === undefined ? !f.box : f.box === box) ? f : null;
}

/** The line itself, beside the control he pressed: the card's answer row, or a box's foot. */
export function CardWriteFailure({ failure, box }: { failure: WriteFailure | null | undefined; box?: string }) {
  const f = failureHere(failure, box);
  if (!f) return null;
  return <span className="org-thread-error org-thread-write-failed" role="alert" data-testid="org-thread-write-failed" data-how={f.how}>{f.why}</span>;
}
