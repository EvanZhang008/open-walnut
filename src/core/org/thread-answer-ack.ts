/**
 * He acknowledged one answer on a card (experiment threads_reply_is_card, phase 2): the thread's
 * `ack_answer: "<tm id>"`. The exchange that message belongs to reads as of now (`readAt` on its
 * messages), so its entry leaves the card's body for the conversation's Earlier fold and every
 * other entry stays (thread-card-entries.ts). The one rule for it: the store (threads-store.ts
 * patchThread, threads-model.ts updateThread) and the web's drawing before the server answers
 * (web/src/components/org/useOrgThreads.ts) both call this.
 *
 * It never answers a decision: a thread waiting on him keeps its ask and options. When it takes the
 * last unread entry of an answered thread, the store does what his Acknowledge of the card does
 * instead (`last`; never while a message of his has only holding words). A message that is not on
 * the thread, has no answer yet or only holding words (thread-view.ts isInterim), or whose answer
 * he already read is refused, with what to do. Pure.
 */
import { cardView, exchangesOf, isInterim, type ViewMessage, type ViewThread } from './thread-view.js';

export type AnswerAck<M extends ViewMessage> =
  | { ok: true; messages: M[]; answer: { text: string; at: string }; last: boolean }
  | { ok: false; code: 'no_message' | 'no_answer' | 'already_read'; status: 404 | 409; message: string };

const NONE: ReadonlySet<string> = new Set();

/**
 * `t` with the answer to `messageId` read at `at`. `shared`: his messages whose answer one reply
 * shared with another thread (thread-view.ts sharedAnswers over the node's threads), so `last`
 * counts the entries his card draws.
 */
export function ackAnswerOn<M extends ViewMessage>(t: ViewThread<M> & { id?: string }, messageId: string, at: string, shared: ReadonlySet<string> = NONE): AnswerAck<M> {
  const where = t.id ? ` in thread ${t.id}` : '';
  const x = exchangesOf(t).find((e) => e.messages.some((m) => m.id === messageId));
  if (!x) return { ok: false, code: 'no_message', status: 404, message: `No message ${messageId}${where}: acknowledge an answer by a message of his it answers (tm-...), as the thread lists it now.` };
  if (!x.answer) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has no answer yet: there is nothing to acknowledge on it.` };
  if (isInterim(x)) return { ok: false, code: 'no_answer', status: 409, message: `Message ${messageId}${where} has only holding words so far (the node is still on it): there is nothing to acknowledge on it yet.` };
  if (x.known) return { ok: false, code: 'already_read', status: 409, message: `The answer to ${messageId}${where} is read already: it is with the earlier messages, and nothing is left to acknowledge on it.` };
  const own = new Set(x.messages.map((m) => m.id));
  const messages = legacyReadMarks(t).map((m) => (own.has(m.id) && !(m.readAt && m.readAt >= at) ? { ...m, readAt: at } : m));
  const after = cardView({ ...t, messages }, shared, { reply: true });
  // Last only with nothing left for him on it: no entry, and no message of his still on holding words.
  return { ok: true, messages, answer: { text: x.answer.text, at: x.answer.at }, last: !after.entries?.length && !after.waiting.some(isInterim) };
}

/**
 * A known mark written before answers carried their own read time stands for them only while no
 * message has one (thread-view.ts exchangesOf `marked`): the answers it covers get their read time
 * first, so one answer read now never makes the others news again (threads-model.ts preserveReaction).
 */
function legacyReadMarks<M extends ViewMessage>(t: ViewThread<M>): M[] {
  if (!t.known || t.reactedAt || t.messages.some((m) => m.readAt)) return t.messages;
  const through = t.messages.findIndex((m) => m.id === t.known!.through);
  return t.messages.map((m, i) => (i <= through && m.answer && (!t.known!.at || m.answer.at <= t.known!.at) ? { ...m, readAt: t.known!.at ?? m.answer.at } : m));
}
