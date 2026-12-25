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
import { actedOn, isTold, requestsOf, type RequestThread, type ThreadReply } from './thread-requests.js';

export interface PressedReply { req: number; node?: string; name: string }
export interface Pressed {
  /** What the old marks still read. */
  answers: AckSeen[];
  /** The replies the rest of the press reads. */
  replies: PressedReply[];
}

const unread = (r: ThreadReply): boolean => !actedOn(r) && r.kind !== 'ask';

export function pressedReplies<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, seen: readonly AckSeen[], shared?: ReadonlySet<string>): Pressed {
  const answers: AckSeen[] = [];
  const replies: PressedReply[] = [];
  const requests = requestsOf(t as unknown as RequestThread);
  for (const s of seen) {
    const own = s.id === 'opener' || s.id === 'description';
    const old = own ? Object.keys(nodeEntriesOn(t, [s], shared).read).length > 0 : ackAnswerOn(t, s.id, s.at ?? '', shared, s.at).ok;
    const on = old || !s.at ? [] : requests.filter((r) => r.no !== undefined && (s.id === 'description' || (own ? !r.messageIds.length && r.from !== 'person' : r.messageIds.includes(s.id))))
      .flatMap((r) => r.replies.filter((x) => unread(x) && (s.id === 'description' ? x.from === 'summary' && x.at === s.at : x.at <= s.at!)).map((x): PressedReply => ({ req: r.no!, ...(r.node ? { node: r.node } : {}), name: x.name })));
    if (on.length) replies.push(...on); else answers.push(s);
  }
  if (!replies.length) return { answers: [...seen], replies };
  // The last of what the thread has for him: his press names the boxes too, so it ends the card as any last Acknowledge does.
  const named = new Set(replies.map((x) => `${x.node ?? ''}#${x.req}/${x.name}`));
  const left = requests.some((r) => r.replies.some((x) => unread(x) && !isTold(x) && !named.has(`${r.node ?? ''}#${r.no}/${x.name}`)));
  // A message with no answer slot (its answer came by a card line) has nothing the old marks could read: named, it refuses the whole press.
  const slot = new Set(t.messages.flatMap((m) => (m.answer ? [m.id] : [])));
  return { answers: left ? answers : seen.filter((s) => s.id === 'opener' || s.id === 'description' || slot.has(s.id)), replies };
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
