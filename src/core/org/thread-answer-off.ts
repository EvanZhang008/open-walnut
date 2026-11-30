/**
 * An answer the node takes off a message of his (thread_update `answer_off`): Walnut put the wrong
 * reply under it (the answers job read the chat's next turn, or the answered check judged a reply
 * the answer), and the question waits again.
 *
 * The message keeps a mark (`answerOff`: when, by whom, and the taken reply's time and signature),
 * so the answers job, which reads every unanswered message again for 14 days, never puts the same
 * reply back. A new reply of the node, later than the one taken off and with other words, may still
 * answer it; keeping that answer drops the mark. Every writer that attaches an answer under a
 * message asks `answerMayAttach` first (tests/core/org/thread-answer-off-guard.test.ts lists them
 * from the source).
 *
 * Additive: an older release keeps the field (its normalizeMessage spreads what it does not know)
 * and may put the answer back; reading such a file, this one takes it off again (normalizedAnswerOff).
 * Pure, and free of threads-model.ts, which imports it.
 */
import crypto from 'node:crypto';
import { exchangesOf, type ViewThread } from './thread-view.js';

export interface ThreadAnswerOff {
  /** When it was taken off, and by whom ('human', 'agent' or `task:<id>`). */
  at: string;
  by: string;
  /** The taken reply's own time (ThreadAnswer.at). */
  replyAt: string;
  /** Its words' signature (answerSig). */
  sig: string;
}

/** The words a signature reads: a stored answer is clipped far beyond this, so both copies agree on it. */
export const ANSWER_SIG_CHARS = 4000;

/** A reply's signature: a hash of its first words (a stored, clipped copy loses its ellipsis first). */
export function answerSig(text: string, clipped?: boolean): string {
  const words = (clipped ? text.replace(/…$/, '') : text).trim().slice(0, ANSWER_SIG_CHARS);
  return crypto.createHash('sha256').update(words).digest('hex').slice(0, 24);
}

/** Whether reply `a` may go under message `m`: never the reply taken off it, nor one no later than it. */
export function answerMayAttach(m: { answerOff?: ThreadAnswerOff }, a: { at: string; text: string; clipped?: boolean }): boolean {
  const off = m.answerOff;
  if (!off) return true;
  return a.at > off.replyAt && answerSig(a.text, a.clipped) !== off.sig;
}

const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/**
 * A message as read from disk: a malformed mark goes; an answer the mark refuses (an older release
 * put it back) goes and the mark stays; another answer kept under it ends the mark.
 */
export function normalizedAnswerOff<M extends { answerOff?: ThreadAnswerOff; answer?: { at: string; text: string; clipped?: boolean } }>(m: M): M {
  const off = m.answerOff as Partial<ThreadAnswerOff> | undefined;
  if (off === undefined) return m;
  const { answerOff: _off, ...rest } = m;
  if (!off || typeof off !== 'object' || !isStr(off.at) || !isStr(off.by) || !isStr(off.replyAt) || !isStr(off.sig)) return rest as M;
  if (!m.answer) return m;
  if (answerMayAttach(m, m.answer)) return rest as M;
  const { answer: _gone, ...unanswered } = m;
  return unanswered as M;
}

/**
 * One message from two copies of a thread (a move retried, its messages added back): the answer
 * either holds, unless the mark either holds refuses it. Pure.
 */
export function carryAnswer<M extends { answerOff?: ThreadAnswerOff; answer?: { at: string; text: string; clipped?: boolean } }>(mine: M, theirs: M | undefined): M {
  const off = mine.answerOff ?? theirs?.answerOff;
  const answer = mine.answer ?? theirs?.answer;
  const { answer: _a, answerOff: _o, ...rest } = mine;
  if (answer && (!off || answerMayAttach({ answerOff: off }, answer))) return { ...rest, answer } as M;
  return (off ? { ...rest, answerOff: off } : rest) as M;
}

/** Why an answer cannot come off: the store's error code, its HTTP status and the words. */
export interface AnswerOffRefusal { code: 'no_message' | 'bad_input' | 'he_has_it' | 'thread_closed'; status: number; message: string }

type OffMessage = ViewThread['messages'][number] & { via?: string; answerOff?: ThreadAnswerOff; answer?: { text: string; at: string; clipped?: boolean; from?: string } };

/**
 * Thread `t`'s messages with the answer under `messageId` taken off and marked, or why not: no such
 * message, no answer on it, a letter's own reply (the node wrote it in that letter), or an answer he
 * reacted to (thread-view.ts exchangesOf: his later words, his read mark, his known mark or his
 * Acknowledge). Pure.
 */
export function takeAnswerOff<T extends ViewThread<OffMessage> & { id: string; closed?: { by: string } }>(t: T, messageId: string, by: string, at: string): T['messages'] | AnswerOffRefusal {
  if (t.closed) return { code: 'thread_closed', status: 409, message: `Thread ${t.id} is closed: its answers stay as they are (reopen it in the same call to take one off).` };
  const i = t.messages.findIndex((m) => m.id === messageId);
  if (i < 0) return { code: 'no_message', status: 404, message: `No message ${messageId} in thread ${t.id}.` };
  const m = t.messages[i];
  const answer = m.answer;
  if (!answer) return { code: 'no_message', status: 409, message: `Message ${messageId} in thread ${t.id} holds no answer: there is nothing to take off.` };
  if (answer.from === 'letter') return { code: 'bad_input', status: 409, message: `The answer under ${messageId} is your own reply in the letter he wrote in: Walnut did not pick it, so it stays.` };
  const exchange = exchangesOf(t).find((x) => x.messages.some((y) => y.id === messageId));
  if (exchange?.known) return { code: 'he_has_it', status: 409, message: `Thread ${t.id}: he reacted to the answer under ${messageId}, so it stays. Answer what he asks now in your reply.` };
  const { answer: _gone, ...rest } = m;
  const marked = { ...rest, answerOff: { at, by, replyAt: answer.at, sig: answerSig(answer.text, answer.clipped) } };
  return t.messages.map((x, k) => (k === i ? marked : x)) as T['messages'];
}
