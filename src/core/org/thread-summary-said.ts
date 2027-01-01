/**
 * Step `summary_reply`: a card's summary that no message says gets its own, because every message of the node is one stored
 * message with its own id and status. A write files a summary only when it changes it, so one written before replies were
 * kept would never be filed: the card would say Needs you for words that stand in no list of messages, and a client that
 * draws that list would have nothing to press.
 *
 * The message is made as a write makes it (thread-requests-replies.ts fileSummary): the summary's words, time, session and
 * writer, an update, read or not as the summary is, under the last thing the user had asked by then. Nothing else of the thread
 * changes: what the user has to read, to decide and to hear an answer to stays as it was (a question there still waits:
 * thread-requests.ts `noAnswer`). Where it would not, the summary stays as it is and is named. Pure.
 */
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { type ReadBy } from './thread-one-shape-once.js';
import { Edit } from './thread-requests-edit.js';
import { fileSummary, hisOwnWords } from './thread-requests-replies.js';
import { isPointerThread } from './thread-requests.js';
import { unansweredOf, type Status5Thread } from './thread-status5.js';
import { summaryNaming, unsaidNow } from './which-message-name.js';
import { opened, outlastsNextWrite, seenAlike, seesOf, type Sees } from './thread-step-check.js';
import { newReplyId } from './thread-reply-id.js';
import type { OrgThread } from './threads-model.js';

export interface SummarySaid {
  made: Raw;
  put?: { reply: string; unread: boolean; open: boolean; characters: number };
  /** Why the summary has no message still. */
  left?: 'no_message' | 'would_change_more' | 'next_write';
}

/**
 * What the user sees, a question with no answer by whether it is owed one and not by its word: the message of an unread summary stands under the last
 * of them, which reads as the user's to read while it is unread, as where a write files it, and waits for its answer all the same.
 */
const seesOwed = (t: OrgThread, now: number): Sees => ({ ...seesOf(t, now), waits: unansweredOf(opened(t) as unknown as Status5Thread) });

export function summarySaid(kept: Raw, read: ReadBy, now: number): SummarySaid {
  const t = read(kept);
  // The user's own words, such as a reply to a letter, are no message of the node.
  if (!t || t.reply_by === 'human' || isPointerThread(t) || !unsaidNow(t)) return { made: kept };
  const to = place(kept, t);
  if (!to) return { made: kept, left: 'no_message' };
  const is = read(to.made);
  // A closed card whose summary is unread asks nothing of the user, and would with its message: it stays as it is.
  if (!is || !seenAlike(seesOwed(t, now), seesOwed(is, now))) return { made: kept, left: 'would_change_more' };
  if (!outlastsNextWrite(t, is, now)) return { made: kept, left: 'next_write' };
  return { made: to.made, put: { reply: to.reply.id as string, unread: !to.reply.acted, open: !t.closed, characters: String(to.reply.text).length } };
}

/**
 * The same for the words of the card that are the user's own and in no user message (thread-requests-replies.ts hisOwnWords): stored as the user's, read,
 * answering nothing. Part of the step `old_texts` (thread-text-said.ts). What the user sees of the card stays, now and after the next write. Pure.
 */
export function hisWordsSaid(kept: Raw, read: ReadBy, now: number): Omit<SummarySaid, 'left'> & { left?: SummarySaid['left'] | 'decision'; length?: number } {
  const t = read(kept), words = t && !isPointerThread(t) ? hisOwnWords(t) : undefined;
  if (!t || !words || !unsaidNow(t)) return { made: kept };
  const length = words.length;
  if (t.state === 'needs') return { made: kept, left: 'decision', length };
  const to = place(kept, t), is = to && read(to.made);
  if (!to || !is) return { made: kept, left: 'no_message', length };
  if (!seenAlike(seesOf(t, now), seesOf(is, now))) return { made: kept, left: 'would_change_more', length };
  if (!outlastsNextWrite(t, is, now)) return { made: kept, left: 'next_write', length };
  return { made: to.made, put: { reply: to.reply.id as string, unread: false, open: !t.closed, characters: String(to.reply.text).length } };
}

/** `kept` with its summary's message where a write puts it. */
function place(kept: Raw, t: OrgThread): { made: Raw; reply: Raw } | null {
  const e = new Edit(t), filed = fileSummary(e);
  if (!filed) return null;
  const at = [e.t.opener, ...e.t.messages].map((h) => h as unknown as Raw | undefined).find((h) => h && repliesIn(h).includes(filed as unknown as Raw));
  const n = typeof kept.nextN === 'number' ? kept.nextN : undefined;
  const reply: Raw = { ...filed, id: newReplyId(`${t.id}|summary|${filed.at}`), ...(n === undefined ? {} : { n }) };
  let put = false;
  const made = withHeads(kept, (h) => { if (put || !at || h.id !== at.id) return h; put = true; return { ...h, replies: [...(Array.isArray(h.replies) ? h.replies as unknown[] : []), reply] }; });
  return put && isRaw(made) ? { made: summaryNaming({ ...made, ...(n === undefined ? {} : { nextN: n + 1 }) }, String(reply.id)), reply } : null;
}
