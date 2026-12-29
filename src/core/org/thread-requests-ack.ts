/**
 * His Acknowledge of replies by name (`ack_replies`; its screen, the retired threads_request_view, is gone) is
 * ONE act: it marks the replies in the request layer (thread-requests-write.ts actOnNamed) AND the old
 * read marks of the same words (`ack_answers`: a message's read mark, the node's entries read), which
 * the phone app, the counts and the tab dots read. Without the second, the retired request view said Done while
 * every other view still showed the answer unread.
 *
 * namedRepliesRead reads each named reply: the reply a request holds under that name, and the entry of
 * the old card that holds its words when that entry is unread now (an answer to the message of his it
 * answers, a first post to `opener`, a summary to `description`, also where an answer drawn after it
 * carries it as its `previous`: thread-answer-ack.ts nodeEntriesOn, the one lookup). A decision is
 * never read by an Acknowledge, but for a question in words when the caller asks it (`asksInWords`: his
 * own press with threads_conversation_status on; his design: "Need you to read (Acknowledge or a
 * reply-to it makes it Acknowledged)"; thread-status5.ts askInWords): read like any reply for him. A
 * decision with choices is still read only by his choice. Pure.
 */
import type { OrgThread } from './threads-model.js';
import { carriesWords, replyBox, requestsOf, type RequestThread, type ThreadReply, type ThreadRequestView } from './thread-requests.js';
import { ackAnswerOn, pressReader, type AckRefusal, type AckSeen } from './thread-answer-ack.js';
import { BRANCH_OUT } from './box-ref.js';
import { isOpenerCopy, reworded } from './thread-message-fields.js';
import { heldForHisAct } from './thread-view.js';
import { askInWords } from './thread-status5.js';
import { sameEnd } from './one-reply.js';
import { hadBefore, type HisAct } from './request-replied.js';
import { splitEarlier } from './thread-reply-view.js';
import { norm } from './thread-text-stands.js';
import type { NamedReply } from './thread-requests-write.js';
import { markedAnswer, answerTo } from './thread-said.js';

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
  /** A question in words his Acknowledge reads (`asksInWords`). */
  ask?: true;
  /** It says other words than his card drew: not read. */
  other?: true;
}

export function namedRepliesRead(t: OrgThread, named: readonly NamedReply[], shared?: ReadonlySet<string>, opts: { asksInWords?: boolean } = {}): NamedRead[] {
  const requests = requestsOf(t as unknown as RequestThread), reads = pressReader(t, shared);
  return named.map((n): NamedRead => {
    const box = replyBox(n);
    const r = requests.find((q) => q.no === n.req && (q.node ?? undefined) === (n.node ?? undefined));
    const x = r?.replies.find((y) => y.name === n.name);
    if (!r || !x) return { n, box, code: 'no_message' };
    // Written anew under the same name since his card drew it: it stays his to read.
    if (reworded(n.words, x)) return { n, box, reply: x, code: 'thread_changed', other: true };
    // The words a decision with choices came with are read by it as any answer is; the decision waits on.
    const words = carriesWords(x) && !askInWords(x, t);
    if (x.kind === 'ask' && !words) {
      if (!opts.asksInWords || !askInWords(x, t)) return { n, box, reply: x, code: 'no_answer' };
      if (x.acted) return { n, box, reply: x, code: 'already_read' };
      // Its words as the thread's summary: the old entry that holds them is read with it, when unread now.
      const got = x.from === 'summary' ? reads.node({ id: 'description', at: x.at }) : null;
      return { n, box, reply: x, ask: true, ...((got?.read.description ?? got?.read.opener) !== undefined ? { seen: { id: 'description', at: x.at } } : {}) };
    }
    if (x.from === 'opener' || x.from === 'summary') {
      const id = x.from === 'opener' ? 'opener' : 'description';
      const got = reads.node({ id, at: x.at });
      if (got.read.opener === undefined && got.read.description === undefined) return { n, box, reply: x, code: got.refused[0]?.code ?? 'already_read' };
      return { n, box, reply: x, seen: { id, at: x.at } };
    }
    const mine = new Set(r.messageIds);
    const m = t.messages.find((y) => mine.has(y.id) && y.answer?.at === x.at);
    if (!m) return { n, box, reply: x, code: 'no_message' };
    const held = heldForHisAct(markedAnswer(m));
    const one = reads.answer(m.id, x.at);
    return one.ok ? { n, box, reply: x, seen: { id: m.id, at: x.at }, ...(held ? { held } : {}) } : { n, box, reply: x, code: one.code, ...(held ? { held } : {}) };
  });
}

/** The numbered request of the box `re` names: his message there, or `opener` for the first post's. */
const requestOfBox = (t: OrgThread, re: string) => requestsOf(t as unknown as RequestThread).find((q) => q.no !== undefined && (re === 'opener' ? !q.messageIds.length && q.from !== 'person' : q.messageIds.includes(re)));

/**
 * His Reply from one card of the retired request view (BoxRef.replies): the old entries that hold the
 * words of the replies `names` of the request box `re` names (his message there, or `opener` for the
 * first post's request), each unread now, read as his Acknowledge of those replies reads them
 * (namedRepliesRead), so the phone and the counts follow. Pure.
 */
export function replyBoxSeen(t: OrgThread, re: string, names: readonly string[], shared?: ReadonlySet<string>): Array<Required<AckSeen>> {
  const r = requestOfBox(t, re);
  if (!r || r.no === undefined) return [];
  return namedRepliesRead(t, names.map((name) => ({ req: r.no!, ...(r.node ? { node: r.node } : {}), name })), shared).flatMap((x) => (x.seen ? [x.seen] : []));
}

/**
 * The reply `r.id` of the thread, as he pressed Reply on it: null for one it does not hold, the first post, or one that says
 * more since the time his card drew (`at`). A decision is one too, answered or waiting: his words are about it, so nothing
 * beside it is read (2026-12-26: only the box was left, and a reply there he had not looked at was marked). Naming it answers
 * nothing: what answers a decision is as without the id. Pure.
 */
export function replyNamed(t: OrgThread, r: { id: string; at?: string }): { id: string; n: NamedReply } | null {
  for (const q of requestsOf(t as unknown as RequestThread)) {
    const x = q.no === undefined ? undefined : q.replies.find((y) => y.id === r.id);
    if (x) return isOpenerCopy(x) || (x.kind !== 'ask' && r.at !== undefined && x.at > r.at) ? null : { id: r.id, n: { req: q.no!, ...(q.node ? { node: q.node } : {}), name: x.name } };
  }
  return null;
}

/**
 * His words from the box `re` name a reply this thread holds, by its id or by its name there; never a decision by name (that
 * is an answer to it), nor a branch out. On a card his words open again, only such a box is kept (threads-model.ts fileMessage). Pure.
 */
export function namesReplyOn(t: OrgThread, re: string, said: { reReply?: { id: string; at?: string }; reReplies?: readonly string[] }): boolean {
  if (said.reReplies?.includes(BRANCH_OUT)) return false;
  if (said.reReply && replyNamed(t, said.reReply)) return true;
  const named = requestOfBox(t, re)?.replies.filter((x) => said.reReplies?.includes(x.name)) ?? [];
  return named.length > 0 && named.every((x) => x.kind !== 'ask');
}

/**
 * The old entry to read with each reply `ns` his words reply to: the one of its time (namedRepliesRead), else the answer in
 * its request that says the same words within a minute. One turn's words can be filed by two writers, each with its own
 * time (2026-12-25: the summary at :01.753, the answer at :01.722), and the old card would keep the reply unread. Pure.
 */
export function repliedSeen(t: OrgThread, ns: readonly NamedReply[], shared?: ReadonlySet<string>): Array<Required<AckSeen>> {
  const said = (text: string): string => norm(splitEarlier(text).head || text), requests = requestsOf(t as unknown as RequestThread);
  const seen = namedRepliesRead(t, ns, shared).flatMap(({ n, reply, seen: its }) => {
    if (its) return [its];
    // A decision has no entry but its own.
    if (!reply || reply.kind === 'ask') return [];
    const own = new Set(requests.find((q) => q.no === n.req && (q.node ?? undefined) === (n.node ?? undefined))?.messageIds);
    return t.messages.flatMap((m) => (own.has(m.id) && m.answer && sameEnd(m.answer.at, reply.at) && said(answerTo(m)!.text) === said(reply.text)
      && ackAnswerOn(t, m.id, m.answer.at, shared, m.answer.at).ok ? [{ id: m.id, at: m.answer.at }] : []));
  });
  return seen.filter((s, i) => seen.findIndex((x) => x.id === s.id && x.at === s.at) === i);
}

/** The old entries to read with every reply of the requests `its` he had before him when he wrote `by`: his words there reply to them all (request-replied.ts). Pure. */
export const requestSeen = (t: OrgThread, its: readonly ThreadRequestView[], by: HisAct, shared?: ReadonlySet<string>): Array<Required<AckSeen>> =>
  repliedSeen(t, its.flatMap((q) => q.replies.flatMap((r) => (hadBefore(t as never, r, by) ? [{ req: q.no!, ...(q.node ? { node: q.node } : {}), name: r.name }] : []))), shared);

/**
 * The one reply the box `box` drew on his card when its Acknowledge read `at`: his words from there reply to it, and read it
 * alone (2026-12-25: he replied to an update, the answer beside it was marked in its place, and the update stayed unread).
 * Two of one time: the box's own answer. Null: the box drew none the thread keeps under that time (it changed since), a
 * decision, or the first post. Pure.
 */
export function replyDrawn(t: OrgThread, box: string, at: string): { id: string; n: NamedReply } | null {
  const drawn = requestsOf(t as unknown as RequestThread)
    .filter((q) => q.no !== undefined && (box === 'description' || (box === 'opener' ? !q.messageIds.length && q.from !== 'person' : q.messageIds.includes(box))))
    .flatMap((q) => q.replies.filter((x) => x.at === at && x.kind !== 'ask' && !!x.id && !isOpenerCopy(x) && (box !== 'description' || x.from === 'summary'))
      .map((x) => ({ x, n: { req: q.no!, ...(q.node ? { node: q.node } : {}), name: x.name } })));
  const it = drawn.find(({ x }) => x.from === 'answer') ?? drawn.at(-1);
  return it ? { id: it.x.id!, n: it.n } : null;
}

/**
 * His words sent to a decision's own box (`re` with the replies it names, `reReplies`) answer the
 * decision the thread waits on: one of the named replies of the box's request is that decision (its
 * id, or neither has one). The old layer then reads them as his answer, as the request layer does
 * (thread-requests-write.ts boxAsk), so the thread leaves needs and no later write of the node asks it
 * again (round 3). Pure.
 */
export function boxAnswersDecision(t: OrgThread, re: string, names: readonly string[]): boolean {
  if (t.state !== 'needs' || t.closed) return false;
  const r = requestOfBox(t, re);
  return !!r?.replies.some((x) => x.kind === 'ask' && names.includes(x.name) && (x.askId ?? null) === (t.askId ?? null));
}
