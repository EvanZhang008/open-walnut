/**
 * The fields the reply as the card adds to a stored thread and to his message (threads-model.ts
 * OrgThread and ThreadMessage extend these). Types only; every field is additive: an older file reads
 * the same and an older release keeps them unread.
 */
import type { AskChoice } from './thread-ask-choices.js';

/** Added to ThreadMessage. */
export interface ReplyCardMessageFields {
  /**
   * Filed as reading nothing before it (readsNothingNow): no read receipt on the answers, first post
   * or summary before it, here or wherever a merge, split or move takes it (thread-view.ts
   * readsWhatCameBefore). Still his word on the thread (readsAsReaction). Additive: absent on data
   * written before it and on every message filed with the switch off, which read as before; an older
   * release keeps it and never reads it.
   */
  readsNothing?: true;
}

/**
 * What a task's report last put under the question its card asks (report-said.ts): `text`, at the report's time `at`; the
 * card's `own` words, which stay when the next report takes its place; `key`: the digest of the description made of the
 * two. With another description it reads as absent.
 */
export interface ReportSaid { text: string; at: string; own: string; key: string }

/** What a question said till other words took their place in its message, and when it said them (ask-wordings.ts). */
export interface AskWording {
  text: string;
  at: string;
  /** Its own short line, where it had one. */
  tldr?: string;
  /** Its question's line and choices, where they were others than the message's now, in any part. */
  ask?: string;
  options?: string[];
  choices?: AskChoice[];
  /** The thread whose merge brought them here: taking it back takes them off again, as it does a message with this mark (ThreadReply.mergeOf). */
  mergeOf?: string;
}

/** Added to OrgThread. */
export interface ReplyCardThreadFields {
  /** The report's part of the description, kept apart from the card's own words. Written by report-said.ts alone; any other write of `reply` drops it (setReply). An older version keeps it unread. Added 2026-12-26. */
  reportSaid?: ReportSaid;
  /**
   * `reply` is the node's chat reply itself, whole (its part above the card line, reply-part.ts)
   * , not a summary written apart. Gone once anyone writes `reply`
   * otherwise. An older version keeps it unread.
   */
  replyIs?: 'reply';
  /**
   * The reply's part, or a summary written apart, whole (up to THREAD_ANSWER_MAX), only when it is longer than `reply` holds:
   * `reply` then holds its head (at most THREAD_REPLY_MAX, cut at a line or sentence end), the
   * bounded text every other reader knows. Read only through thread-said.ts descriptionOf;
   * any other write of `reply` drops it (setReply). Its name is the API's. An older version keeps it unread.
   */
  replyWhole?: string;
  /**
   * An older text of the card kept beside `reply`, whole or its head: the other card's words a merge brought
   * (thread-merge-carry.ts), or, on a card written before 2026-12-26, the result a reply's part replaced.
   * Drawn as one earlier note while the summary is unread. Any other write of `reply` drops it (setReply).
   */
  replyEarlier?: string;
  /**
   * The digest of the `reply` the whole and the note were written beside (thread-reply-view.ts
   * replyKeyOf): with another `reply` they read as absent, and the next write drops them. An older
   * version keeps it unread.
   */
  replyKey?: string;
  /**
   * One line under the subject: what is newest on it (his newest question while it waits for an
   * answer, else the result or what he must decide), at most LATEST_MAX width units (thread-latest.ts)
   * . Its name is the API's (`latest`, `latest_at`), as `reply_by` is.
   * An older version keeps them unread.
   */
  latest?: string;
  latest_at?: string;
  /** When `latest` was written, once new words took `latest_at` off (threads-model.ts setReply): what tells one from before a decision of his (thread-line-over.ts). An older version keeps it unread. */
  latestSaid?: string;
  /**
   * threads_explicit_open: whether Walnut cut `latest` to fit his card when it was written (thread-latest-write.ts
   * applyLatest), so a cut line is told by what happened, never by its last characters (thread-label-check.ts
   * tldrCut). Absent on a line written before it or with the switch off. An older version keeps it unread.
   */
  latestCut?: boolean;
}
