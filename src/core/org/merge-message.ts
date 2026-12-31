/**
 * A merge is said on the kept card by one ordinary message: a card holds only messages, so a merge needs no special element
 * on it. A merge that leaves nothing open still writes its message, and that message needs nothing of the user.
 *
 *  - A session that says what the merge leaves open: its words, unread, take the place of the one below right after the
 *    merge (thread-merge-left.ts); refused, the one below stays.
 *  - Every merge (nothing left open, made by the user, made by Walnut): this one, written with the merge. It is the old
 *    title as a link, stored handled from its own time, as every message with nothing to read in it is (`acted` done). So the
 *    card's state, its line, its latest words and what is unread on it stay as they were.
 *
 * Which thread came in is stored on the message (ThreadReply.mergeOf), never read out of its words; by it the merge's Undo
 * takes the message off again (thread-unmerge.ts). Pure.
 */
import { Edit } from './thread-requests-edit.js';
import { newReplyId } from './thread-reply-id.js';
import { saidUnder } from './merge-wrote.js';
import { FIRST_ROUND, requestKey, validReplies, type RequestFields, type ThreadReply } from './thread-requests.js';
import { answerTo } from './thread-said.js';
import type { OrgThread } from './thread-types.js';
import type { ThreadWriter } from './thread-message-types.js';

export interface MergeOf { id: string; title?: string }

/** The old thread's title as a link: the last line of what a merge leaves open, and all another merge says. */
export const mergedFromLine = (from: MergeOf): string =>
  `Merged in: [${(from.title?.replace(/\s+/g, ' ').trim() || from.id).replace(/[\\[\]]/g, '\\$&')}](thread:${from.id})`;

/**
 * The kept thread `t` with the message of the merge of `from`, made at `at`; as it is when no message there has a number yet.
 * It answers no message of the user, so it stands where the user was told something already: the user's newest message there
 * with words of the node by that time, else the first post, else the user's newest. Never one that came with the merge while there is another: a split
 * takes those out again, and with them it would say that a thread came into itself.
 */
export function withMergeSaid(t: OrgThread, from: MergeOf, by: ThreadWriter, at: string): OrgThread {
  const e = new Edit(t), all = e.msgs.map((m, i) => ({ m, i })).filter(({ m }) => m.req !== undefined);
  const own = all.filter(({ m }) => m.mergedFrom !== from.id && m.at <= at);
  const on = own.filter(({ m }) => !!answerTo(m) || saidUnder(m)).pop()?.i ?? (e.opener?.req !== undefined ? -1 : (own.pop() ?? all.pop())?.i);
  if (on === undefined) return t;
  const h = on < 0 ? e.opener! : e.msgs[on]!, key = requestKey(h.req!, h.reqNode), head = e.head(key)!;
  const said: ThreadReply = {
    id: newReplyId(`merge/${from.id}/${t.id}/${at}`), name: `${e.round(key, FIRST_ROUND)}${head.next()}`, at, filedAt: at, kind: 'update', noAnswer: true, text: mergedFromLine(from), from: 'summary', by, placed: true, mergeOf: from.id, acted: { at, how: 'done' },
  };
  head.set({ replies: [...head.replies(), said] }, new Map([[said.name, on]]));
  return e.t;
}

/** `t` with its message `id` marked as the one the merge of `from` wrote. */
export function markedMergeOf(t: OrgThread, id: string, from: string): OrgThread {
  const mark = <H extends object>(h: H): H => {
    const replies = validReplies((h as RequestFields).replies);
    return replies.some((r) => r.id === id) ? { ...h, replies: replies.map((r) => (r.id === id ? { ...r, mergeOf: from } : r)) } : h;
  };
  return { ...t, messages: t.messages.map(mark), ...(t.opener ? { opener: mark(t.opener) } : {}) };
}

/** `t` without the message the merge of `from` wrote: what stood on the two threads, and no more. */
export function withoutMergeSaid(t: OrgThread, from: string): OrgThread {
  const rest = <H extends object>(h: H): H => {
    const replies = (h as RequestFields).replies;
    return replies?.some((r) => r.mergeOf === from) ? { ...h, replies: replies.filter((r) => r.mergeOf !== from) } : h;
  };
  return { ...t, messages: t.messages.map(rest), ...(t.opener ? { opener: rest(t.opener) } : {}) };
}
