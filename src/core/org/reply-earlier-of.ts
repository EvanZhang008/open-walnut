/**
 * The pure body of the earlier note a new part keeps beside it (reply-earlier.ts tells why and when),
 * in its own module with light imports, so the web's live card calls the store's own rule
 * (web card-live-thread.ts liveRowsThread) without the store's model (threads-model.ts), the way
 * thread-answer-max.ts was split. reply-earlier.ts re-exports it; thread-one-matter.ts re-exports the
 * summary rules it reads.
 */
import { descriptionOf, EARLIER_NOTE, flat } from './thread-reply-view.js';
import { summaryUnread } from './thread-view.js';
import { heldResult } from './thread-words-over.js';
import { EARLIER_MAX, THREAD_REPLY_MAX } from './thread-answer-max.js';
import type { OrgThread } from './threads-model.js';
import { cutEnd } from '../text-cut.js';

/** A summary without the earlier note a write left at its end. Pure. */
export function withoutEarlier(summary: string): string {
  return summary.replace(EARLIER_NOTE, '').trim();
}

/**
 * The summary a card stands for, as the rules that keep it read it: on a card a status line's words
 * went above a result he has not read (thread-words-over.ts heldResult), that result; else the
 * summary without its earlier note. Pure.
 */
export function cardSummaryOf(t: Pick<OrgThread, 'reply' | 'replyAt' | 'wordsOver'>): string {
  return heldResult(t) ?? withoutEarlier(t.reply ?? '');
}

/**
 * The earlier description to keep under a new part, as its bounded note, or undefined (see
 * reply-earlier.ts). `handing`: the write hands a decision to him with threads_card_check on. Pure.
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
