/**
 * What a merge carries onto the kept card: one rule for every merge that carries (threads-model.ts
 * mergeThreads), so a merge never takes words off the kept card that the moving card's words do not
 * hold (2026-12-06, production: a status answer opened a hidden thread whose first post was one line
 * of progress; Walnut's thread check merged it into an answered card whose result he had not read,
 * and the older rule for two cards the node opened made that progress line the summary, the result
 * gone from his card).
 *
 * One card's words are the kept card's summary; the other's stay on the thread as the message they are, with their own
 * time and his read mark, never as a note under it (2026-12-25, the user: each message is its own card, so no text
 * twice). His messages bring their replies, the moving card's first post and the replies under it come along
 * (thread-message-numbers.ts carryFirstPosts), and words no message says yet become one (thread-requests-replies.ts
 * fileMergedWords), so a merge loses nothing. Which card's words are on top:
 *  - a result he has not read (a card in his sight, answered or needs, whose summary or first post
 *    he has not read, or a status line's words above such a result: thread-words-over.ts heldResult)
 *    is never put under words that are not one: progress, or a result he has read;
 *  - words of progress (a card in any state but answered or needs: progressState) never go above a result on
 *    a card he can see, read or unread (review of 2026-12-06: an acknowledged card came back to
 *    review with one line of progress on top);
 *  - a card that waits on his decision keeps its own words on top: its buttons are drawn under them
 *    (2026-12-24, a walk of the page: another card's result stood over them and read as the question);
 *  - so does one whose summary says what an earlier merge left open, while he has not read it: it is no result, and any
 *    card's words would hide a matter still open (2026-12-25, a walk of the page);
 *  - otherwise the newer goes on top, except a moving result he already acknowledged (resultKnown);
 *  - a kept card with no summary takes the moving card's words as its summary (its first post stays).
 * A moving unread result on top puts the card in his sight (threads-model.ts mergeThreads: `raises`).
 * A merge cuts nothing and none is refused for its length (2026-12-24, the user: long or not is no
 * reason to stop one): words longer than a summary are kept whole beside its head, as a long reply is.
 * The words on top keep their writer and time, so a result stays unread exactly as it was. A moving card
 * the node opened (its first post, `opener`) with no summary of its own brings that post as its
 * words. A status line's words above a held result are progress about it: the result is the card's words, the line's
 * are left to the node's chat (review r1 of threads_line_words_current). Pure.
 */
import { THREAD_REPLY_MAX, type OrgThread } from './threads-model.js';
import { exchangesOf, hasUnreadReply, joinedNoteUnread, summaryUnread } from './thread-view.js';
import { heldResult } from './thread-words-over.js';
import { cardSummaryOf } from './thread-one-matter.js';
import { descriptionOf, earlierNoteOf, noteSeen, splitEarlier } from './thread-reply-view.js';
import { replyHead } from './thread-latest-write.js';
import { namesMerged } from './merged-from-line.js';
import { cardSays } from './thread-said.js';

export interface MergeCarry {
  /**
   * Whose words are the kept card's summary after the merge: its own (`into`), the moving card's
   * summary (`from`), or the moving card's first post (`opener`, a card the node opened with no summary).
   */
  top: 'into' | 'from' | 'opener';
  /** The words on top are the moving card's result he has not read: the merged card goes in his sight. */
  raises: boolean;
  /** The moving card's words, on top or not, say what an earlier merge left open, and he has not read them: the merged card never becomes answered for them, for it would close once he read it. */
  open?: true;
}

type Card = OrgThread;

/**
 * The states whose words are a result for him (answered, needs). Every other state's words are
 * progress for the merge, the one set it reads for who goes on top, what is an unread result, the
 * refusal and the note mark: new, working, pending (a status line's `waiting` is stored pending,
 * sessions/status-thread-line.ts TARGET), and any state no store writes (a raw `waiting`). Whether
 * the merged card is in his sight is threads-model.ts HIDDEN_STATES, as everywhere. Pure.
 */
const RESULT_STATES: ReadonlySet<string> = new Set(['answered', 'needs']);
export const progressState = (state: string): boolean => !RESULT_STATES.has(state);

/** He acknowledged the card's result, alone or with the card, or it was marked known, after it was written (`at`). Pure. */
export function resultKnown(t: Pick<OrgThread, 'ackedAt' | 'known' | 'entriesRead'>, at: string): boolean {
  return t.entriesRead?.description === at || t.entriesRead?.opener === at || (!!t.ackedAt && t.ackedAt >= at) || (!!t.known && t.known.at >= at);
}

/** The card's first post is still unread on it (thread-view.ts exchangesOf, the opener's own read). Pure. */
function openerUnread(t: Card): boolean {
  if (!t.opener) return false;
  const x = exchangesOf(t).find((e) => e.opener);
  return !!x && !x.known;
}

/** The earlier note the card's summary holds (beside it, or written into its end); none on a held result's card (its note is the result). Pure. */
function noteOf(t: Card): string | undefined {
  if (heldResult(t) !== undefined) return undefined;
  return earlierNoteOf(t) ?? splitEarlier(cardSays(t)?.text ?? '').note;
}

/** The words a card keeps whole beside its summary's head (a reply's part, a long summary), when it keeps some; none on a held result's card. Pure. */
function wholeOf(t: Card): string | undefined {
  const whole = heldResult(t) === undefined ? descriptionOf(t) : undefined;
  return whole !== undefined && whole !== (cardSays(t)?.text ?? '') ? whole : undefined;
}

const saysLeft = (t: Card, text: string | undefined): boolean => !!text && Object.keys(t.wasBy ?? {}).some((id) => namesMerged(text, id));

/** The card's summary, or the note under it, says what an earlier merge left open, and he has not read it. Pure. */
function leftUnread(t: Card): boolean {
  return (saysLeft(t, wholeOf(t) ?? cardSummaryOf(t)) && summaryUnread(t)) || (saysLeft(t, noteOf(t)) && !noteSeen(t) && (summaryUnread(t) || joinedNoteUnread(t)));
}

/** What an earlier merge left open is a reply of its own on the card, and he has not acted on it: it keeps the card in his sight by itself (hasUnreadReply), whatever the state. Pure. */
export function leftReplyStands(t: Card): boolean {
  return hasUnreadReply({ ...t, state: 'working' }) && t.messages.some((m) => ((m as { replies?: ReadonlyArray<{ text: string; acted?: unknown }> }).replies ?? []).some((x) => !x.acted && saysLeft(t, x.text)));
}

/** `word` of `t` is a result he has not read: a card in his sight, and that word unread there; what a merge left open is one on any card. Pure. */
function unreadResult(t: Card, word: 'summary' | 'opener'): boolean {
  if (word === 'summary' && leftUnread(t)) return true;
  if (progressState(t.state)) return false;
  return word === 'opener' ? openerUnread(t) : heldResult(t) !== undefined || summaryUnread(t);
}

/**
 * The carry of a merge of `from` into `into` (see the header), or null when the moving card has no
 * words of its own to carry (no summary, no first post). Pure.
 */
export function mergeCarryOf(from: Card, into: Card): MergeCarry | null {
  const fromSays = !!cardSummaryOf(from).trim();
  if (!fromSays && !from.opener) return null;
  const word = fromSays ? 'summary' : 'opener';
  const fromTop: MergeCarry['top'] = fromSays ? 'from' : 'opener';
  const movingUnread = unreadResult(from, word);
  const open = fromSays && leftUnread(from) ? { open: true as const } : {};
  // Its unread first post is a result only on a card in his sight; on a hidden one it is progress.
  const postUnread = fromSays && openerUnread(from) && !progressState(from.state);
  if (!cardSummaryOf(into).trim()) return { top: fromTop, raises: movingUnread || postUnread, ...open };
  const fromAt = fromSays ? from.replyAt ?? from.updatedAt : from.opener!.at;
  const intoAt = into.replyAt ?? into.updatedAt;
  const keptUnread = unreadResult(into, 'summary');
  const fromShown = !progressState(from.state);
  const intoShown = !progressState(into.state);
  // A card that waits on his decision keeps its question on top, over its buttons, whatever joins it; so does what a merge left open.
  const movesUp = into.state === 'needs' || leftUnread(into) ? false : keptUnread !== movingUnread ? movingUnread
    : fromShown !== intoShown ? fromShown
      : fromAt > intoAt && !resultKnown(from, fromAt);
  return movesUp ? { top: fromTop, raises: movingUnread || postUnread, ...open } : { top: 'into', raises: false, ...open };
}

/** The kept card's summary a carry writes: `reply`, and beside a head cut to its room the words whole (OrgThread.replyWhole). */
export interface CarriedSummary { reply: string; whole?: string }

/** The summary `plan` writes on the kept card, or null when the kept card's own words stay (every field of it as it is). Pure. */
export function carriedSummaryOf(from: Card, plan: MergeCarry): CarriedSummary | null {
  if (plan.top === 'into') return null;
  const whole = plan.top === 'from' ? wholeOf(from) : undefined;
  const words = (whole ?? (plan.top === 'from' ? cardSummaryOf(from) : from.opener!.text)).trim();
  return whole === undefined && words.length <= THREAD_REPLY_MAX ? { reply: words } : { reply: replyHead(words, THREAD_REPLY_MAX), whole: words };
}
