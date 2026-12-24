/**
 * Has his last message on a thread had its reply? The one rule every reader of "no reply" asks
 * (tests/core/org/thread-reply-standing-guard.test.ts lists them): the overdue clock and its card
 * line (thread-view.ts threadOverdue, overdueLine, shownToHim), the reminder's quiet gap and its
 * words (thread-recheck.ts), the summary a Stop hold makes the node rewrite (summaryBehindHim), and
 * the owed-question rule behind thread_get's and thread_list's "with no answer yet" count
 * (thread-owed.ts, which every refusal of a close names too).
 *
 * His last message is answered when an answer filed under a message came after it, OR the node's
 * summary was written after it: by the Threads rules that summary IS the reply on the card (his
 * message outdates it, and the node rewrites it). 2026-11-30: a working thread whose node rewrote
 * its summary four hours after his last message, in turns he did not start (so no answer was filed
 * under any of his five messages), was still read as "his last message has no reply", reminded
 * every 30 minutes for good, with the age of the node's own last write printed as his message's.
 *
 * The summary's time is `replyAt` (moved only by a write that changed its words, threads-model.ts
 * updateThread), so a title, state or link write never makes it a reply; one he wrote himself
 * (`reply_by: "human"`) never answers him, nor does a summary from before `replyAt` existed (its
 * last change may have been a state or a title: he is reminded once more at worst). A message is
 * compared by when it reached the thread it is in (`arrivedAt`, stamped by a merge that brought it
 * under a summary written before it came), never by when he wrote it. A summary written at a turn's
 * end by a turn that had not read his newest message is never written at all (the status line is
 * fenced, sessions/status-thread-question.ts listForQuestion; a card line, org/reply-card.ts
 * seenUpTo). Pure, shared by the web view through thread-view.ts.
 */

/** What the rule reads of a thread (threads-model.ts OrgThread, or the web's copy of it). */
export interface StandingThread {
  messages: ReadonlyArray<{ at: string; answer?: { at: string }; arrivedAt?: string }>;
  reply?: string;
  replyAt?: string;
  /** Who wrote `reply` (threads-model.ts OrgThread.reply_by); absent on summaries written before 2026-11-07. */
  reply_by?: string;
  updatedAt?: string;
  by?: string;
}

/**
 * When the node last rewrote the thread's summary. A thread written before `replyAt` existed reads
 * its last change when the node made it, which may be later than the summary itself (a state-only
 * write), so supersededBySummary trusts it only against the thread's first post.
 */
export function summaryAt(t: Pick<StandingThread, 'reply' | 'replyAt' | 'updatedAt' | 'by'>): string | undefined {
  if (!t.reply?.trim()) return undefined;
  if (t.replyAt) return t.replyAt;
  return t.by && t.by !== 'human' ? t.updatedAt : undefined;
}

/** When a message reached the thread it is in: when he wrote it, or when a merge brought it under a summary written before (threads-model.ts mergeThreads). */
export function reachedAt(m: { at: string; arrivedAt?: string }): string {
  return m.arrivedAt && m.arrivedAt > m.at ? m.arrivedAt : m.at;
}

/** When he last wrote on the thread, '' when never. */
export function hisLastAt(t: Pick<StandingThread, 'messages'>): string {
  return t.messages.reduce((a, m) => (m.at > a ? m.at : a), '');
}

export interface ReplyStanding {
  /** His last message on the thread, '' when none. */
  hisAt: string;
  /** The node's newest reply: an answer filed under a message, or its summary ('' when none). */
  repliedAt: string;
  /** When the node's summary was written, as a reply ('' when none): what a card reads his later words against (thread-view.ts cardView). */
  summaryRepliedAt: string;
  /** He wrote after the summary (or there is none, or he wrote it): the node owes a new one. */
  summaryBehind: boolean;
  /** His last message has no reply: no answer filed after it, no summary of the node's written after it. */
  unanswered: boolean;
}

/** The node's summary as a reply: its own time, written by the node (not him), stamped since `replyAt` existed. */
export function summaryReplyAt(t: Pick<StandingThread, 'reply' | 'replyAt' | 'reply_by'>): string | undefined {
  return t.reply?.trim() && t.replyAt && t.reply_by !== 'human' ? t.replyAt : undefined;
}

/** What reached the thread at `reached` outdates the summary written at `s` (none, or older): the card's stale mark. */
const outdates = (s: string | undefined, reached: string): boolean => !s || s < reached;

/**
 * His message `m` outdates the summary of `t`: the card's stale mark (summaryBehind) read for that one
 * message, so a summary written after it is its reply (thread-owed.ts reads his questions by it). Pure.
 */
export function outdatesSummary(t: Pick<StandingThread, 'reply' | 'replyAt' | 'reply_by'>, m: { at: string; arrivedAt?: string }): boolean {
  return outdates(summaryReplyAt(t), reachedAt(m));
}

/** Where his last message stands: the one rule (see the head of this file). Pure. */
export function replyStanding(t: StandingThread): ReplyStanding {
  let hisAt = '';
  let reached = '';
  let answeredAt = '';
  for (const m of t.messages) {
    if (m.at > hisAt) hisAt = m.at;
    const r = reachedAt(m);
    if (r > reached) reached = r;
    if (m.answer && m.answer.at > answeredAt) answeredAt = m.answer.at;
  }
  const s = summaryReplyAt(t);
  const repliedAt = s && s > answeredAt ? s : answeredAt;
  const summaryBehind = !!reached && outdates(s, reached);
  const unanswered = !!reached && summaryBehind && !(answeredAt > reached);
  return { hisAt, repliedAt, summaryRepliedAt: s ?? '', summaryBehind, unanswered };
}

/** His last message on the thread has no reply yet. Pure. */
export function hisLastUnanswered(t: StandingThread): boolean {
  return replyStanding(t).unanswered;
}

/**
 * He wrote in the thread after its summary was written (2026-11-08, the user, on a card that kept
 * the node's old summary after he had answered it: "I already replied, but this thread is not
 * updated at all ... Walnut needs to make sure it doesn't happen"): the summary no longer says where
 * it stands, whatever the node then said in its chat. A thread with no summary he wrote in owes one
 * too. A summary written before replyAt existed gets its time stamped at the first write after
 * (threads-model.ts stampLegacyReplyAt), so a state-only write never makes it current.
 */
export function summaryBehindHim(t: StandingThread): boolean {
  return replyStanding(t).summaryBehind;
}
