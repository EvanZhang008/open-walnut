/**
 * A result he has not seen stays on the card when a new reply part replaces it (experiment
 * threads_reply_is_card, fix pass 2 of the build, 2026-12-02). With the switch off a line's new words
 * go above an unread result and the result stays under them as the earlier note (sessions/
 * status-thread-line.ts composeAbove, "Earlier on this card"). A reply part is the reply he read, so
 * it is never composed; but a result reported in a turn he did not start (a trigger, a notice) or
 * written by thread_update lives only in the description, and the next part would overwrite it unseen.
 *
 * So the store (threads-model.ts updateThread, the one writer of a part, every door) keeps that
 * earlier description beside the part as one note (`replyEarlier`), one level only: an earlier part
 * (words he could read in the chat) by its head (EARLIER_MAX); a summary no chat said (the session's
 * own thread_update, of this turn or an earlier one) WHOLE, up to the summary's own cap (review
 * round 3, S6: a result cut to its head lost its tail, its total, for good). Kept when:
 *  - he has not seen it (thread-view.ts summaryUnread, the summary half of hasThreadNews), or the
 *    write hands a decision to him on a card that held a result (threads_card_check, as withEarlierOf);
 *  - it is not the same words (the part says it already);
 *  - it is not an answer under a message of his in that thread, nor the thread's first post (the view
 *    lists those among his unread answers: thread-one-matter.ts earlierResultOf's rule).
 * The description stays the part exactly (thread-reply-view.ts descriptionOf); `reply` carries the
 * note the way it does today (withEarlier), within THREAD_REPLY_MAX. The view draws the note while
 * the summary is unread (cardView); any write of the description that is not a part drops it (setReply).
 */
import { cardSummaryOf, EARLIER_MAX, withEarlier } from './thread-one-matter.js';
import { descriptionOf, flat } from './thread-reply-view.js';
import { replyHead } from './thread-latest-write.js';
import { summaryUnread } from './thread-view.js';
import { THREAD_REPLY_MAX, type OrgThread } from './threads-model.js';
import { cutEnd } from '../text-cut.js';

/** How much of `reply` the note may take: its head, its label and the paragraph break. */
const NOTE_ROOM = EARLIER_MAX + 40;

/**
 * The earlier description to keep under a new part, as its bounded note, or undefined (see the
 * header). `handing`: the write hands a decision to him with threads_card_check on. Pure.
 */
export function replyEarlierOf(cur: OrgThread, part: string, handing = false): string | undefined {
  // One level: the earlier part itself, never its own note; else the card's summary as the kept-result rules read it.
  const said = (cur.replyIs === 'reply' ? descriptionOf(cur) : cardSummaryOf(cur))?.trim();
  if (!said || !(handing || summaryUnread(cur))) return undefined;
  const key = flat(said);
  if (flat(part).includes(key)) return undefined;
  if ([cur.opener?.text, ...cur.messages.map((m) => m.answer?.text)].some((x) => !!x && flat(x).includes(key))) return undefined;
  // A summary only the card holds stays whole; a part (said in the chat already) keeps its head.
  if (cur.replyIs !== 'reply') return said.slice(0, cutEnd(said, THREAD_REPLY_MAX));
  const points = Array.from(key);
  return points.length <= EARLIER_MAX ? key : `${points.slice(0, EARLIER_MAX - 1).join('').trimEnd()}…`;
}

/** What `reply` holds for a part: its head within `max`, and the earlier note under it the way a kept result reads today. Pure. */
export function replyWithEarlier(part: string, earlier: string | undefined, max: number): string {
  if (!earlier) return replyHead(part, max);
  return withEarlier(part.length + NOTE_ROOM <= max ? part : replyHead(part, max - NOTE_ROOM), earlier, max);
}
