/**
 * His press on a box whose answer the old marks say he read already (experiment threads_request_response; 2026-12-24,
 * the user: "need me to read but no message"). A message has one read mark for its answer, and each reply under it its
 * own `acted`: news that came after he read the message, or that no box drew when he pressed, is unread by the second
 * and read by the first. The card shows those words with an Acknowledge of their own, which names his message as every
 * box's does (`ack_answers`); the replies it reads are named here, so the one path of an Acknowledge by reply name
 * (thread-requests-ack.ts) marks them, and nothing else on the card. Pure, browser-safe.
 */
import { ackAnswerOn, nodeEntriesOn, type AckSeen } from './thread-answer-ack.js';
import type { ViewMessage, ViewThread } from './thread-view.js';
import { sameEnd } from './one-reply.js';
import { splitEarlier } from './thread-reply-view.js';
import { norm } from './thread-text-stands.js';
import { actedOn, isTold, replyOfBox, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';

export interface PressedReply { req: number; node?: string; name: string }
export interface Pressed {
  /** What the old marks still read. */
  answers: AckSeen[];
  /** The replies the rest of the press reads. */
  replies: PressedReply[];
}

const ownWordsOf = (r: ThreadReply): string => norm(splitEarlier(r.text).head || r.text);
const unread = (r: ThreadReply): boolean => !actedOn(r) && r.kind !== 'ask';

export function pressedReplies<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared?: ReadonlySet<string>): Pressed {
  const answers: AckSeen[] = [];
  const replies: PressedReply[] = [];
  const requests = requestsOf(t as unknown as RequestThread);
  for (const s of seen) {
    // One reply by its own name (thread-requests.ts replyBox): that one alone, never what was written under that name since.
    const one = replyOfBox(s.id);
    if (one) {
      if (requests.some((r) => r.no === one.req && r.node === one.node && r.replies.some((x) => x.name === one.name && unread(x) && (!s.at || x.at <= s.at)))) replies.push(one);
      continue;
    }
    const own = s.id === 'opener' || s.id === 'description';
    const old = own ? Object.keys(nodeEntriesOn(t, [s], shared).read).length > 0 : ackAnswerOn(t, s.id, s.at ?? '', shared, s.at).ok;
    const on = old || !s.at ? [] : requests.filter((r) => r.no !== undefined && (s.id === 'description' || (own ? !r.messageIds.length && r.from !== 'person' : r.messageIds.includes(s.id))))
      .flatMap((r) => r.replies.filter((x) => unread(x) && (s.id === 'description' ? x.from === 'summary' && x.at === s.at : x.at <= s.at!)).map((x): PressedReply => ({ req: r.no!, ...(r.node ? { node: r.node } : {}), name: x.name })));
    if (on.length) replies.push(...on); else answers.push(s);
  }
  const marks = seen.filter((s) => !replyOfBox(s.id));
  if (!replies.length) return { answers: marks, replies };
  // One reply kept under two of his messages is read once: the same words of the same turn's end, wherever they are.
  const has = (r: { no?: number; node?: string }, x: ThreadReply): boolean => replies.some((y) => y.req === r.no && y.node === r.node && y.name === x.name);
  const read = requests.flatMap((r) => r.replies.filter((x) => has(r, x)));
  for (const r of requests) for (const x of r.replies) {
    if (r.no !== undefined && unread(x) && !has(r, x) && read.some((y) => sameEnd(y.at, x.at) && ownWordsOf(y) === ownWordsOf(x))) replies.push({ req: r.no, ...(r.node ? { node: r.node } : {}), name: x.name });
  }
  // The last of what the thread has for him: his press names the boxes too, so it ends the card as any last Acknowledge does.
  // A message with no answer slot (its answer came by a card line) has nothing the old marks could read: named, it refuses the whole press.
  const slot = new Set(t.messages.flatMap((m) => (m.answer ? [m.id] : [])));
  return { answers: leavesUnread(t, replies, answers) || answers.length ? answers : marks.filter((s) => s.id === 'opener' || s.id === 'description' || slot.has(s.id)), replies };
}

/** `t` keeps a reply for him that a press on `replies`, and on the old marks `seen`, does not read. Pure. */
export function leavesUnread(t: object, replies: readonly PressedReply[], seen: readonly AckSeen[] = []): boolean {
  return requestsOf(t as unknown as RequestThread).some((r) => r.replies.some((x) => unread(x) && !isTold(x)
    && !replies.some((y) => y.req === r.no && y.node === r.node && y.name === x.name)
    && !seen.some((s) => s.at === x.at && (r.messageIds.includes(s.id) || s.id === 'opener' || s.id === 'description'))));
}

/** `t` with those replies acted on at `at`, as the server will store them. Pure. */
export function withRepliesPressed<T extends { messages: readonly object[]; opener?: unknown }>(t: T, replies: readonly PressedReply[], at: string): T {
  type Holds = { req?: number; replies?: ThreadReply[] };
  const mark = <M extends Holds>(m: M): M => {
    const mine = (m.replies ?? []).some((r) => !actedOn(r) && replies.some((x) => x.req === m.req && x.name === r.name));
    return mine ? { ...m, replies: m.replies!.map((r) => (!actedOn(r) && replies.some((x) => x.req === m.req && x.name === r.name) ? { ...r, acted: { at, how: 'ack' as const, by: 'human' as const } } : r)) } : m;
  };
  return { ...t, messages: t.messages.map((m) => mark(m as Holds)), ...(t.opener ? { opener: mark(t.opener as Holds) } : {}) };
}
