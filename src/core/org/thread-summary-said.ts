/**
 * Step `summary_reply`: a card's summary that no message says gets its own (2026-12-26, the user's rule: every message of
 * the node is one stored message with its own id and status). A write files a summary when it changes it, so one written
 * before the replies were kept was passed by for good: the card said Needs you for words that stood in no list of messages,
 * and a client that draws that list had nothing to press.
 *
 * The message is made as a write makes it (thread-requests-replies.ts fileSummary): the summary's words, time, session and
 * writer, an update, read or not as the summary is, under the last thing he had asked by then. Nothing else of the thread
 * changes: what he has to read, to decide and to hear an answer to stays as it was (his question there still waits:
 * thread-requests.ts `noAnswer`). Where it would not, the summary stays as it is and is named. Pure.
 */
import { asks } from './thread-merged-back.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import { type ReadBy } from './thread-one-shape-once.js';
import { Edit } from './thread-requests-edit.js';
import { fileSummary } from './thread-requests-replies.js';
import { isPointerThread } from './thread-requests.js';
import { summaryUnsaid, type Status5Thread } from './thread-status5.js';
import { newReplyId, type OrgThread } from './threads-model.js';

export interface SummarySaid {
  made: Raw;
  put?: { reply: string; unread: boolean; open: boolean; characters: number };
  /** Why the summary has no message still. */
  left?: 'no_message' | 'would_change_more';
}

export function summarySaid(kept: Raw, read: ReadBy, now: number): SummarySaid {
  const t = read(kept);
  // His own words, as how he answered a letter, are no message of the node.
  if (!t || t.reply_by === 'human' || isPointerThread(t) || !summaryUnsaid(t as unknown as Status5Thread)) return { made: kept };
  const to = place(kept, t);
  if (!to) return { made: kept, left: 'no_message' };
  const was = asks(kept, read, now), is = asks(to.made, read, now);
  if ((['unread', 'decisions', 'unanswered'] as const).some((k) => is[k] !== was[k])) return { made: kept, left: 'would_change_more' };
  return { made: to.made, put: { reply: to.reply.id as string, unread: !to.reply.acted, open: !t.closed, characters: String(to.reply.text).length } };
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
  return put && isRaw(made) ? { made: { ...made, ...(n === undefined ? {} : { nextN: n + 1 }) }, reply } : null;
}
