/**
 * The fields threads_reply_is_card adds to a stored thread and to his message (threads-model.ts
 * OrgThread and ThreadMessage extend these). Types only; every field is additive: an older file reads
 * the same and an older release keeps them unread.
 */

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

/** Added to OrgThread. */
export interface ReplyCardThreadFields {
  /**
   * `reply` is the node's chat reply itself, whole (its part above the card line, reply-part.ts;
   * experiment threads_reply_is_card), not a summary written apart. Gone once anyone writes `reply`
   * otherwise. An older version keeps it unread.
   */
  replyIs?: 'reply';
  /**
   * The reply's part whole (up to THREAD_ANSWER_MAX), only when it is longer than `reply` holds:
   * `reply` then holds its head (at most THREAD_REPLY_MAX, cut at a line or sentence end), the
   * bounded text every other reader knows. Read only through thread-reply-view.ts descriptionOf;
   * any other write of `reply` drops it (setReply). Its name is the API's. An older version keeps it unread.
   */
  replyWhole?: string;
  /**
   * The result a reply's part replaced while he had not seen it, its head (reply-earlier.ts): drawn as
   * one earlier note under the part while the summary is unread; `reply` carries it too. Any other
   * write of `reply` drops it (setReply). Its name is the API's. An older version keeps it unread.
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
   * answer, else the result or what he must decide), at most LATEST_MAX width units (thread-latest.ts;
   * experiment threads_reply_is_card). Its name is the API's (`latest`, `latest_at`), as `reply_by` is.
   * An older version keeps them unread.
   */
  latest?: string;
  latest_at?: string;
  /**
   * threads_explicit_open: whether Walnut cut `latest` to fit his card when it was written (thread-latest-write.ts
   * applyLatest), so a cut line is told by what happened, never by its last characters (thread-label-check.ts
   * tldrCut). Absent on a line written before it or with the switch off. An older version keeps it unread.
   */
  latestCut?: boolean;
  /**
   * When a session's own title was taken (threads_reply_is_card): Walnut keeps the subject from then
   * on, and a later one is not written; his rename, a split and a merge still change it. An older
   * version keeps it unread.
   */
  titleTaken?: string;
  /**
   * The title a session's first taken subject was (stored with `titleTaken` when it is first set), so
   * a node can put it back after a title went on wrongly (thread-latest-write.ts titleKept). A thread
   * taken before this field has none. An older version keeps it unread.
   */
  titleFirst?: string;
}
