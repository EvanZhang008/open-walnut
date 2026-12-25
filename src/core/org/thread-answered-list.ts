/**
 * His messages that read as "nobody answered yet" and are not, named one by one after each was read (step `answered_by`
 * of thread-one-shape-run.ts):
 * - with a `reply`: that reply of the node, stored under another request of the same thread, answers this message too. It
 *   takes the number of the message's request into its own `for`, as a reply written to several requests holds them;
 * - without one: the message asked for nothing (thanks, half a sentence), and holds that itself (ThreadMessage.asksNothing).
 * Nothing else is written: no word, no act, no read mark, no time. Pure.
 *
 * Refused, and named with why: a message or a reply that is not on the thread, a closed thread, a message with no number,
 * a reply of another node's numbering or of the message's own request, a message that waits for nothing already, one that
 * would wait on with this answer (a reply that only says "on it"; a message still on its way), and an answer that would
 * end the wait of another message the list does not name (two messages of one number).
 */
import { requestKey, requestsOf, type RequestThread } from './thread-requests.js';
import { statusItemsOf, type Status5Thread } from './thread-status5.js';
import { isRaw, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';

/** `reply`: the one that answers the message; none: the message asked for nothing. */
export interface AnsweredItem { thread: string; message: string; reply?: string }
export const NOT_ANSWERED = ['message_not_found', 'reply_not_found', 'closed', 'no_number', 'another_node', 'same_request', 'not_waiting', 'still_waits', 'answers_more'] as const;
type Named = Omit<AnsweredItem, 'thread'>;
export interface Answered {
  made: Raw; done: Named[]; refused: Array<Named & { why: (typeof NOT_ANSWERED)[number] }>;
  /** How many of his messages wait for an answer no more. */
  ended: number;
}

/** His messages on `t` nobody answered yet, by id. */
const waiting = (t: unknown): Set<string> => new Set(statusItemsOf(t as Status5Thread).filter((x) => x.owed).flatMap((x) => x.boxes ?? []));

export function answeredList(kept: Raw, items: readonly AnsweredItem[], read: ReadBy): Answered {
  const out: Answered = { made: kept, done: [], refused: [], ended: 0 };
  const t = read(kept), closed = !!t?.closed, was = t && !closed ? waiting(t) : new Set<string>();
  const views = t ? requestsOf(t as unknown as RequestThread) : [];
  const numberOf = (id: string): { no?: number; node?: string } | undefined => { const m = t?.messages.find((x) => x.id === id); return m && { no: m.req, node: m.reqNode }; };
  const why = ({ message, reply }: Named): (typeof NOT_ANSWERED)[number] | null => {
    const its = numberOf(message);
    if (!its) return 'message_not_found';
    const under = reply === undefined ? undefined : views.find((v) => !v.derived && v.replies.some((r) => r.id === reply));
    if (reply !== undefined && !under) return 'reply_not_found';
    if (closed) return 'closed';
    if (under) {
      if (its.no === undefined) return 'no_number';
      if ((under.node ?? '') !== (its.node ?? '')) return 'another_node';
      if (under.no !== undefined && requestKey(under.no, under.node) === requestKey(its.no, its.node)) return 'same_request';
    }
    return was.has(message) ? null : 'not_waiting';
  };
  const go: Named[] = [];
  for (const { message, reply } of items) { const x = { message, ...(reply !== undefined ? { reply } : {}) }, no = why(x); if (no) out.refused.push({ ...x, why: no }); else go.push(x); }
  const named = new Set(go.map((x) => x.message));
  let now = was;
  for (const x of go) {
    const made = withAnswer(out.made, x, numberOf(x.message)!.no), left = waiting(read(made));
    const no = left.has(x.message) ? 'still_waits' : [...now].some((id) => !left.has(id) && !named.has(id)) ? 'answers_more' : null;
    // One refused is on the list no more: no other answer may end its wait unsaid.
    if (no) { out.refused.push({ ...x, why: no }); named.delete(x.message); continue; }
    out.made = made; out.done.push(x); now = left;
  }
  out.ended = was.size - now.size;
  return out;
}

/** `kept` with the one fact of `x` on it. */
const withAnswer = (kept: Raw, { message, reply }: Named, no: number | undefined): Raw => withHeads(kept, (h) => {
  if (reply === undefined) return h.id === message && h !== kept.opener ? { ...h, asksNothing: true } : h;
  if (!repliesIn(h).some((r) => r.id === reply)) return h;
  return { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) && r.id === reply ? { ...r, for: [...new Set([...(Array.isArray(r.for) ? r.for : []), no])] } : r)) };
});
