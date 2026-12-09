/**
 * His Acknowledge of replies by name (`ack_replies`, the new Threads screen: threads_request_view) is
 * ONE act: it marks the replies in the request layer (thread-requests-write.ts actOnNamed) AND the old
 * read marks of the same words (`ack_answers`: a message's read mark, the node's entries read), which
 * the phone app, the counts and the tab dots read. Without the second, the new screen said Done while
 * every other view still showed the answer unread.
 *
 * namedRepliesRead reads each named reply: the reply a request holds under that name, and the entry of
 * the old card that holds its words when that entry is unread now (an answer to the message of his it
 * answers, a first post to `opener`, a summary to `description`, also where an answer drawn after it
 * carries it as its `previous`: thread-answer-ack.ts nodeEntriesOn, the one lookup). A decision is
 * never read by an Acknowledge. Pure.
 */
import type { OrgThread } from './threads-model.js';
import { replyBox, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';
import { ackAnswerOn, nodeEntriesOn, type AckRefusal, type AckSeen } from './thread-answer-ack.js';
import { heldForHisAct } from './thread-view.js';
import type { NamedReply } from './thread-requests-write.js';

/** One named reply as read: its box (thread-requests.ts replyBox), the reply, the old entry to read with it, or why there is none. */
export interface NamedRead {
  n: NamedReply;
  box: string;
  /** The reply a request holds under that name (none: no request holds it, as named). */
  reply?: ThreadReply;
  /** Its old entry, unread now: read in the same write. */
  seen?: Required<AckSeen>;
  /** Why no old entry is read with it. */
  code?: AckRefusal;
  /** Holding words with real words (heldForHisAct): his own act alone reads them. */
  held?: boolean;
}

export function namedRepliesRead(t: OrgThread, named: readonly NamedReply[], shared?: ReadonlySet<string>): NamedRead[] {
  const requests = requestsOf(t as unknown as RequestThread);
  return named.map((n): NamedRead => {
    const box = replyBox(n);
    const r = requests.find((q) => q.no === n.req && (q.node ?? undefined) === (n.node ?? undefined));
    const x = r?.replies.find((y) => y.name === n.name);
    if (!r || !x) return { n, box, code: 'no_message' };
    if (x.kind === 'ask') return { n, box, reply: x, code: 'no_answer' };
    if (x.from === 'opener' || x.from === 'summary') {
      const id = x.from === 'opener' ? 'opener' : 'description';
      const got = nodeEntriesOn(t, [{ id, at: x.at }], shared);
      if (got.read.opener === undefined && got.read.description === undefined) return { n, box, reply: x, code: got.refused[0]?.code ?? 'already_read' };
      return { n, box, reply: x, seen: { id, at: x.at } };
    }
    const mine = new Set(r.messageIds);
    const m = t.messages.find((y) => mine.has(y.id) && y.answer?.at === x.at);
    if (!m) return { n, box, reply: x, code: 'no_message' };
    const held = heldForHisAct(m.answer);
    const one = ackAnswerOn(t, m.id, x.at, shared, x.at);
    return one.ok ? { n, box, reply: x, seen: { id: m.id, at: x.at }, ...(held ? { held } : {}) } : { n, box, reply: x, code: one.code, ...(held ? { held } : {}) };
  });
}
