/**
 * A press or words of his that reached the server late: the page kept them while the server was away
 * (web/src/api/kept-writes.ts) and says how long ago he made them (`pressed_ago`, ms, on a second try only). The card
 * may have moved on since (2026-12-28: ten minutes down, the tasks working on), and then the press is
 * no answer to what stands there now. Judged from the record alone (ids and times, never his words):
 *  - an option he pressed counts only while the very question he saw still waits, not asked anew since;
 *  - words of his in no box of the card would answer the question that waits: not one asked after them;
 *  - his Acknowledge of a whole card, or his Snooze of it, never takes away news he has not seen. One that
 *    names what it reads (ack_answers, ack_replies) is judged by the store, as every such press is.
 * Refused, nothing is written: the page says so on the card, and his words are in their box again.
 */
import { waitingOnCard } from './asked-answer.js';
import { pressedQuestion } from './pressed-question.js';
import { summaryAt } from './thread-reply-standing.js';
import type { PressRef } from './box-ref.js';
import type { OrgThread } from './thread-types.js';

/** When he made a late press, from how long ago the page says it was (ms: its own clock may be off); none for one sent live. */
export const pressedAt = (ago: unknown, now: number = Date.now()): string | undefined => (typeof ago === 'number' && Number.isFinite(ago) && ago >= 0 ? new Date(now - ago).toISOString() : undefined);

const later = (...times: Array<string | undefined>): string => times.reduce<string>((a, b) => (b && b > a ? b : a), '');
/** When the node last asked on its own card: `needsAt` keeps the first asking while it waits, so the words it asks with count too. */
const ownAskedAt = (t: OrgThread): string => (t.state === 'needs' ? later(t.needsAt, t.by !== 'human' ? summaryAt(t) : undefined) : '');
/** When the question that waits on the thread now was asked. */
const askedAt = (t: OrgThread): string => later(ownAskedAt(t), t.reportAsk?.at);

/** His late answer (`press`: the question and the option he pressed) is to a question the thread asks no more, or his late words would answer one asked after them. Pure. */
export function answersAnother(t: OrgThread, at: string, text: string, press?: PressRef): boolean {
  // A pointer to where the thread went: judged by nobody here, his words follow it.
  if (t.movedTo || t.mergedInto) return false;
  const q = press?.ask !== undefined ? pressedQuestion(t, text, press) : undefined;
  // The node asked again on the card after he pressed, under the same id: the terms he pressed on may be others.
  if (q?.waits) return (!q.id || q.id === t.askId) && ownAskedAt(t) > at;
  // One left open beside the one the card asks: named by its id, his answer is to it alone, whatever was asked since.
  const ask = press?.ask?.toLowerCase(), left = ask !== undefined && waitingOnCard(t).find((w) => w.id?.toLowerCase() === ask);
  if (left) return left.at > at;
  if (press?.pick !== undefined) return true;
  return askedAt(t) > at;
}

/** The node said or asked something on the thread after `at`. Pure. */
export function newsSince(t: OrgThread, at: string): boolean {
  const said = t.by !== 'human' ? summaryAt(t) : undefined;
  if (askedAt(t) > at || (said ?? '') > at) return true;
  return t.messages.some((m) => (m.answer?.at ?? '') > at) || [t.opener, ...t.messages].some((m) => (m?.replies ?? []).some((r) => r.at > at));
}
