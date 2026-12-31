/**
 * An answer comes off a message of his: the agent takes a wrong one off (thread_update `answer_off`), or takes a message out of
 * a thread whose answer others there share (thread_split). The card keeps an answer twice: on each message it answers, and once
 * as a reply under one of those, which is what he reads. Both go together here, or the question still reads as answered.
 * The mark that keeps the reply from coming back: thread-answer-off.ts. Pure.
 */
import type { OrgThread } from './thread-types.js';
import { offMark } from './thread-answer-off.js';
import { eachMessageRead } from './reads-nothing.js';
import { exchangesOf, type ViewThread } from './thread-view.js';
import { markedAnswer } from './thread-said.js';
import { CUT_MIN, norm, says, standsIn } from './thread-text-stands.js';
import { requestKey, type ThreadReply } from './thread-requests.js';
import { Edit, type HeadRef, type Msg } from './thread-requests-edit.js';
import { moveReply } from './thread-requests-replies.js';
import { withIdsOf } from './thread-message-fields.js';

/** Why an answer cannot come off: the store's error code, its HTTP status and the words. */
export interface AnswerOffRefusal { code: 'no_message' | 'bad_input' | 'he_has_it' | 'thread_closed'; status: number; message: string }

/**
 * Thread `t` with the answer under `messageId` taken off and marked, or why not: no such
 * message, no answer on it, a letter's own reply (the node wrote it in that letter), or an answer he
 * has read (thread-view.ts exchangesOf: its read mark, a known mark or his Acknowledge). Pure.
 */
export function takeAnswerOff(t: OrgThread, messageId: string, by: string, at: string): OrgThread | AnswerOffRefusal {
  if (t.closed) return { code: 'thread_closed', status: 409, message: `Thread ${t.id} is closed: its answers stay as they are (reopen it in the same call to take one off).` };
  const i = t.messages.findIndex((m) => m.id === messageId);
  if (i < 0) return { code: 'no_message', status: 404, message: `No message ${messageId} in thread ${t.id}.` };
  const answer = markedAnswer(t.messages[i]!);
  if (!answer) return { code: 'no_message', status: 409, message: `Message ${messageId} in thread ${t.id} holds no answer: there is nothing to take off.` };
  if (answer.from === 'letter') return { code: 'bad_input', status: 409, message: `The answer under ${messageId} is your own reply in the letter he wrote in: Walnut did not pick it, so it stays.` };
  const exchange = exchangesOf(t as unknown as ViewThread).find((x) => x.messages.some((y) => y.id === messageId));
  if (exchange?.known) return { code: 'he_has_it', status: 409, message: `Thread ${t.id}: he reacted to the answer under ${messageId}, so it stays. Answer what he asks now in your reply.` };
  return comesOff(t, new Set([messageId]), by, at, true);
}

/**
 * `t` as an agent takes the messages `going` out of it (thread_split): one reply that stands under some that go and some that
 * stay was the answer said on this thread, so it stays here, and one that goes is a question with no answer until the agent
 * gives it one: taken along, it would stand under his question on another card as words about something else. A reply all of
 * whose messages go goes with them.
 */
export const sharedAnswerStays = (t: OrgThread, going: ReadonlySet<string>, by: string, at: string): OrgThread => comesOff(t, going, by, at, false);

type Said = { at: string; text: string; clipped?: boolean; from?: string };
const keyOf = (m: Msg): string | undefined => (m.req === undefined ? undefined : requestKey(m.req, m.reqNode));
/** The card's reply under the message it answers keeps `a`: the same words, or longer ones that grew from them. Its time says nothing: a call may file the words long before the turn that says them ends. */
const keeps = (r: ThreadReply, a: Said): boolean => r.kind !== 'ask' && !r.noAnswer && (says(r.text, a.text) || (norm(a.text).length >= CUT_MIN && standsIn(a.text, r.text)));

/**
 * `t` with the answers of the messages `off` taken off. The card's reply of one moves to the newest message that stays and has
 * that answer, or whose Request the reply names (`for`), with its id and his read mark. An answer nothing else has: with
 * `alone` it comes off too, its words staying where they are as words that answer none of his (`noAnswer`); else it is left whole.
 */
function comesOff(t: OrgThread, off: ReadonlySet<string>, by: string, at: string, alone: boolean): OrgThread {
  const e = new Edit(t), was = [...e.msgs];
  const has = (i: number, a: Said): boolean => { const b = off.has(was[i]!.id) ? undefined : markedAnswer(was[i]!) as Said | undefined; return !!b && b.from !== 'letter' && b.at === a.at && b.text === a.text; };
  const newest = (ok: (m: Msg, i: number) => boolean): number => was.reduce((at, m, i) => (!off.has(m.id) && ok(m, i) ? i : at), -1);
  // A reply stored before replies had a place (`placed`) stands under the first message of its number, whichever it answered: it is that one's where its own answer says it, but for one of this very answer's time.
  const under = (h: HeadRef, r: ThreadReply, i: number, a: Said): boolean => { const home = h.home(r), its = home < 0 ? undefined : markedAnswer(was[home]!); return home === i || (!r.placed && (r.at === a.at || !(its && says(r.text, its.text)))); };
  was.forEach((m, i) => {
    const a = off.has(m.id) ? markedAnswer(m) as Said | undefined : undefined, own = keyOf(m);
    if (!a || a.from === 'letter') return;
    const names = (r: ThreadReply, x: Msg): boolean => !!r.for?.includes(x.req!) && x.reqNode === m.reqNode;
    const head = own === undefined ? null : e.head(own), its = head?.replies().filter((r) => keeps(r, a) && under(head, r, i, a)) ?? [];
    const slot = newest((_, k) => has(k, a)), to = slot >= 0 ? slot : newest((x) => its.some((r) => names(r, x)));
    if (to < 0 && !alone) return;
    // Nobody has answered it: from now on only an answer of its own does, as for one filed today (a message stored before that rule took any word on the card for its answer).
    e.setMessage(i, { answer: undefined, answerFiled: undefined, answerOff: offMark(a, by, at), ...(eachMessageRead() ? { ownAnswer: true as const } : {}) });
    if (own === undefined) return;
    // Its Request is answered by that reply no more, wherever the reply stands, unless another of its messages has the answer.
    if (newest((x, k) => keyOf(x) === own && has(k, a)) < 0) {
      for (const key of e.keys()) {
        const h = e.head(key)!, all = h.replies(), left = all.map((r) => (names(r, m) && keeps(r, a) ? less(r, m.req!) : r));
        if (left.some((r, k) => r !== all[k])) h.set({ replies: left });
      }
    }
    const key = to < 0 ? undefined : keyOf(was[to]!);
    for (const r of its) {
      if (key === undefined) { head!.set({ replies: head!.replies().map((x) => (x.name === r.name ? { ...x, kind: 'update', noAnswer: true } : x)) }); continue; }
      const there = e.head(key)!;
      const same = there.replies().find((x) => there.home(x) === to && says(x.text, r.text));
      if (same) { head!.drop((x) => x.name === r.name); there.set({ replies: there.replies().map((x) => (x.name === same.name ? withIdsOf(x, [r]) : x)) }); continue; }
      // Gone from its Request, its name is given to no other there.
      if (key !== own) head!.drop((x) => x.name === r.name);
      moveReply(e, { key: own, r }, key, { ...less(r, was[to]!.req!), placed: true }, to);
    }
  });
  return e.t;
}

/** `r` naming Request `no` no more. */
function less(r: ThreadReply, no: number): ThreadReply {
  const { for: named, ...rest } = r, left = named?.filter((n) => n !== no);
  return left?.length ? { ...rest, for: left } : rest;
}
