/**
 * A write a thread card sent that did not go is said ON that card, beside the control he pressed, in
 * one plain sentence (2026-12-07: three presses on a box's Acknowledge were refused; the button
 * flashed and a raw server sentence appeared at the top of the list, so he never learned why). The
 * node's thread store (useOrgThreads.ts) keeps one failure per thread until his next action on it;
 * every card control writes through that store, so every refusal and every lost connection lands
 * here (tests/web/thread-write-failure-guard.test.ts holds every card write to it):
 *
 *  - the card's own controls (Acknowledge, Snooze, Watch, Reopen):
 *    the line in the card's answer row (CardWriteFailure with no box);
 *  - a box's own Acknowledge: the line in that box's foot (CardWriteFailure with its ack id);
 *  - an Undo of what an agent or Walnut did to the thread (ThreadUndoLine.tsx): on that Undo's line;
 *  - his words (a Follow up, a reply, a choice, an answer to its ask): their own "Not sent" line in
 *    their box (thread-card-answer.tsx), his words kept there.
 *
 * The words never repeat the server's own sentence (it names ids and times for an agent), but for that
 * Undo's, whose refusals are written for him (takeBackWords). A refusal
 * because the card changed while he read it says so: the page reads the thread again at once, so the
 * new version is what he sees under the sentence.
 */
import { ApiError } from '@/api/api-error';
import { errorBodyCode } from '@/api/coming-back-codes';
import { KEPT_WORDS, KeptTooLate } from '@/api/kept-writes';
export { KEPT_WORDS };
import type { OrgThreadPatch } from '@/api/org-threads';
import type { LeaveHow } from './thread-left';
import { readsOnly } from './thread-card-ack';

/** The control a write came from: his words (LeaveHow) or one of the card's own. */
export type WriteHow = LeaveHow | 'drop' | 'watch' | 'reopen' | 'split' | 'undo' | 'unread' | 'take-back' | 'other';

/** A write of his on a thread that did not go: which control, why in plain words, and the box it was (a box's own Acknowledge). */
/** `said`: no failure but what a press did that the card itself does not show (Compact asked its agent): in the quiet colour. */
export interface WriteFailure { how: WriteHow; why: string; box?: string; said?: true }

/** The `box` a refused Undo of an agent's change is filed on: said on the line that holds it (ThreadUndoLine.tsx). */
export const UNDO_LINE = 'undo-line';

/** The refusal of a card that changed while he read it. English UI text. */
export const CHANGED_WORDS = 'This changed while you were reading. Here is the new version.';
/** A press kept while the server was away, on a card that moved on since: never put on what came after it. English UI text. */
export const LATE_WORDS = 'Not saved: this changed while Walnut was away. Here is the new version.';
/** A write that never reached the server. English UI text. */
export const UNREACHED_WORDS = 'Not saved: Walnut could not reach the server. Try again.';
/** A write on a thread closed meanwhile. English UI text. */
export const CLOSED_WORDS = 'Not saved: this thread was closed meanwhile.';
/** His title or Description for a thread merged into another meanwhile: never written on that one. English UI text. */
export const MERGED_WORDS = 'Not saved: this thread was merged into another. Copy your words to that one.';
/** An Undo whose press can no longer be taken back (its time ran out, or it changed since). English UI text. */
export const TOO_LATE_WORDS = 'Too late to undo.';
/** His Mark unread that was refused: no Undo of his, so it never says one came too late. English UI text. */
export const NOT_UNREAD_WORDS = 'Not marked unread. Try again.';
/** An Undo the server could not start just now (its record was busy): nothing was changed, and the Undo is still offered. English UI text. */
export const UNDO_BUSY_WORDS = 'Not undone: Walnut was busy. Press Undo again.';
/** One press that names more messages than the server reads at once: pressed again it is refused again, so it never says so. English UI text. */
export const TOO_MANY_WORDS = 'Not saved: too many messages for one press. Acknowledge them one request at a time.';
/** Any other refusal. English UI text. */
export const NOT_SAVED_WORDS = 'Not saved. Try again.';
/** His Acknowledge answered as another thread's: nothing of this card was read. English UI text. */
export const ELSEWHERE_WORDS = 'Not saved: it reached another thread, not this card.';

/**
 * His read of card `id` of a task below (its Acknowledge, a box's own, every box at once; `owner`, the
 * task the card names) that the server answered with another thread: what it wrote, it wrote there,
 * and nothing of this card was read. 2026-12-19 walk: a list's card of a task below shared its id
 * with a record a merge left on the lead, the server took the id for the lead's thread that merge
 * went into, read and closed that one, and answered 200; the list drew this card read, and the next
 * read brought it back unread with nothing said. Said as not saved, never drawn as read
 * (useOrgThreads.ts update). Only a card that named its owner: the node's own card of a merged id is
 * answered with the thread it went into, rightly. Pure.
 */
export const wroteElsewhere = (id: string, patch: OrgThreadPatch, saved: { id: string } | null | undefined, owner: string | undefined): boolean =>
  !!owner && !!saved && saved.id !== id && (readsOnly(patch) || patch.close === 'acked');

/** The server refused his Undo as too late: it holds no record of that press any more. Pure. */
export const undoGone = (err: unknown): boolean => err instanceof ApiError && errorBodyCode(err.body) === 'undo_gone';

/** What a refused Undo of an agent's change says (core/org/thread-change-undo.ts words every one of its refusals for a person). Pure. */
export function takeBackWords(err: unknown): string {
  return undoGone(err) ? (err as ApiError).message : failureWords(err);
}

/** What a failed write says to him, from what the server answered (or no answer at all). Pure. */
export function failureWords(err: unknown): string {
  if (err instanceof Error && err.message === ELSEWHERE_WORDS) return ELSEWHERE_WORDS;
  if (err instanceof KeptTooLate) return err.message;
  if (!(err instanceof ApiError)) return UNREACHED_WORDS;
  const code = errorBodyCode(err.body);
  if (code === 'thread_changed') return CHANGED_WORDS;
  if (code === 'thread_closed') return CLOSED_WORDS;
  if (code === 'thread_merged') return MERGED_WORDS;
  if (undoGone(err)) return TOO_LATE_WORDS;
  if (code === 'undo_busy') return UNDO_BUSY_WORDS;
  if (code === 'too_many') return TOO_MANY_WORDS;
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
  const unread = !!patch.unack && patch.unack.at === undefined;
  const how: WriteHow = unread ? 'unread' : patch.unack ? 'undo'
    : patch.close === 'dropped' ? 'drop'
    : patch.close || patch.ack_answers || patch.ack_answer || patch.ack_replies ? 'ack'
    : patch.snooze !== undefined || patch.snooze_replies ? 'snooze'
    : patch.watch !== undefined || patch.watch_at !== undefined ? 'watch'
    : patch.reopen ? 'reopen'
    : 'other';
  const said = unread && (why === TOO_LATE_WORDS || why === UNDO_BUSY_WORDS || why === NOT_SAVED_WORDS) ? NOT_UNREAD_WORDS : why;
  return { how, why: said, ...(box !== undefined ? { box } : {}) };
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
  return <span className={`${f.said ? '' : 'org-thread-error '}org-thread-write-failed`} role={f.said ? 'status' : 'alert'} data-said={f.said || undefined} data-testid="org-thread-write-failed" data-how={f.how}>{f.why}</span>;
}
