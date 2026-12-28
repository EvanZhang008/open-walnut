/**
 * What a thread still owes him: every refusal of a close that names his question or his decision, and
 * the count an agent reads (2026-12-16: a node told to close what is over was refused on six old cards
 * that thread_get read as answered with 0 unanswered; tests/core/org/thread-owed-guard.test.ts lists the doors).
 *
 *  - His question: no judge here. thread-status5.ts unansweredOf decides, as it does for what the card
 *    says (Status5.unanswered); this file only names the message and the call that answers it
 *    (2026-12-26: a rule of its own over the old answer fields refused the close of a card whose status
 *    said nobody waits).
 *  - His decision waits (off his list, a decision only he can make is never made): open, and in needs or with its choices (options), as the read's group reads
 *    it (thread-groups.ts: Needs you is state needs). A decision letter or Board choice waits on him
 *    only so (held-marks.ts holdsHeld: live and in needs); one that left needs, or ended, is its own
 *    conversation (held-thread-model.ts settleHeldThread), so a mark alone refuses nothing. A task
 *    that once asked it (askOwner) counts only while it is in needs, as the read's group reads it
 *    (thread-task-ask.ts threadAskedIn). The join's stricter rule (thread-one-matter.ts
 *    waitsOnHisDecision) answers another question: whether his words may go into the card, never
 *    whether it may close.
 *  - He pressed a choice and the agent said nothing after it (thread-status5.ts pickedOf): a done or a close with no words
 *    would take his pick off the list with nobody acting on it (2026-12-26). One that says something, or why it closes, goes through.
 *  - His question was answered and he has not read it (2026-12-26, his lead: five cards were closed so in two days, ten
 *    answers with them; off his list, he believes nobody answered). thread-status5.ts says what he has not read; words that only
 *    tell how the work goes hold no close, and a merge takes what is unread along. 2026-12-27: words of a wip line
 *    end his question's wait, so unread they hold it as well: a close over "on it" would leave him no answer.
 * Pure.
 */
import { saidUnder } from './merge-wrote.js';
import { holdsDecisionId } from './ask-id-words.js';
import { holdsHeld, liveHeld } from './held-marks.js';
import { isTold, requestOn } from './thread-requests.js';
import { pickedOf, status5Of, unansweredOf, type Status5, type Status5Thread } from './thread-status5.js';
import { eachMessageRead } from './reads-nothing.js';
import { keptDecisions } from './undecided.js';
import { nameIt, unnamedAnswer } from './unnamed-answer.js';
import type { OrgThread } from './threads-model.js';
import type { OnQuestion } from './thread-message-types.js';

/** A thread as the rule reads it (threads-model.ts OrgThread, or a read of one). */
export type OwedThread = { state?: string; messages: ReadonlyArray<{ id: string; at: string; text?: string; answer?: unknown; replies?: ReadonlyArray<{ noAnswer?: unknown }>; quoted?: true; onQuestion?: OnQuestion }> };

/** Why a question of his is owed: only holding words under it, or nothing at all. */
export type OwedWhy = 'holding' | 'none';
export interface OwedQuestion { id: string; why: OwedWhy; text: string }

/** His questions on `t` with no answer, oldest first: the status rule's list, with what stands under each. Pure. */
export function owedQuestions(t: OwedThread): OwedQuestion[] {
  const owed = unansweredOf(t as unknown as Status5Thread);
  return owed.length ? t.messages.filter((m) => owed.includes(m.id)).map((m) => ({ id: m.id, why: m.answer || saidUnder(m) ? 'holding' : 'none', text: m.text ?? '' })) : [];
}

/** How many there are on a thread an op was served: what its own status says, else (threads_conversation_status off) the same rule here. Pure. */
export const unansweredCount = (t: OwedThread & { status5?: Pick<Status5, 'unanswered'> }): number => (t.status5 ? t.status5.unanswered?.length ?? 0 : owedQuestions(t).length);

/** A refusal the rule makes, as threads-model.ts throws it (a ThreadError). */
export interface OwedRefusal { code: 'no_answer' | 'not_reacted'; status: 409; message: string }

/** Every refusal the rule makes is at most this many bytes: the node reads each one. */
export const OWED_REFUSAL_MAX_BYTES = 300;
/** His words quoted in a refusal: at most this many characters, fewer when the bytes run out. */
const QUOTE_MAX = 40;
const QUOTE_MIN = 8;

const bytes = (s: string): number => new TextEncoder().encode(s).length;
/** `s` cut to `n` characters, never inside one (an emoji is two UTF-16 units). */
const clip = (s: string, n: number): string => {
  const chars = Array.from(s);
  return chars.length > n ? `${chars.slice(0, n - 1).join('').trimEnd()}\u2026` : s;
};

/** The call that answers an owed question of thread `id`: a summary written after it is its reply. */
export const answerCall = (id: string, reply = '<its answer>'): string => `thread_update {"id":"${id}","reply":"${reply}","state":"done"}`;

type DecisionThread = Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice'> & { closed?: unknown };

/** His decision waits on `t` (the rule above): open, in needs or with its choices. Pure. */
export function decisionWaits(t: Omit<DecisionThread, 'id'>): boolean {
  return !t.closed && (t.state === 'needs' || !!t.options?.length || keptDecisions(t as never).length > 0);
}

/** What holds his decision on `t`, in the refusal's words: its live letter or Board choice, else its state. */
const heldBy = (t: DecisionThread): string =>
  holdsHeld(t, 'letter') ? 'its decision letter' : holdsHeld(t, 'choice') ? 'its Board choice' : t.state === 'needs' ? 'state needs' : t.options?.length ? 'its options' : 'its question';

/** The agent may call the decision on `t` void, with its reason (undecided.ts): its own question, never a letter's, a Board choice's or a task's report's, which end by their item. */
export const mayVoid = (t: Omit<DecisionThread, 'id'>): boolean => eachMessageRead() && !liveHeld(t, 'letter') && !liveHeld(t, 'choice') && !(t as { reportAsk?: unknown }).reportAsk;

/**
 * The agent's `outdated` ends the question the card asks in needs: its own, also beside one of its task's report (2026-12-28: with both on
 * one card it ended neither, and the agent was not told). Not where the card asks the report's very question: that is the task's status.
 */
export const outdatedEnds = (t: Omit<DecisionThread, 'id'> & Pick<OrgThread, 'askId' | 'askIdByWords'>): boolean => {
  const { reportAsk, ...own } = t as typeof t & { reportAsk?: { id: string } };
  return mayVoid(reportAsk && !holdsDecisionId(t, reportAsk.id) ? own : t);
};

/** Why `what` ("closed") of thread `t` is refused for his decision, or null. Pure. */
export function decisionRefusal(t: DecisionThread, what: string): OwedRefusal | null {
  if (!decisionWaits(t)) return null;
  const held = heldBy(t);
  // A letter or Board choice is settled by its own answer; a plain decision the node may take off its card.
  const item = liveHeld(t, 'letter') || liveHeld(t, 'choice');
  // Where a plain reply leaves the decision (undecided.ts), only the reason it is void takes it off.
  const off = item ? '' : eachMessageRead() ? '; void? outdated=why, or close with close_why' : `; a decision no longer wanted: ${answerCall(t.id, '<what changed>')} first`;
  return { code: 'not_reacted', status: 409, message: `Not ${what}: thread ${t.id} waits on his decision (${held}). His answer, or his words asking to close it (user_words), settles it${off}.` };
}

/**
 * Why `what` ("closed") of thread `t` is refused for a question of his, or null: the first owed one
 * names its message, why it counts as unanswered and the call that answers it, in at most
 * OWED_REFUSAL_MAX_BYTES (his words quoted shorter when they take more bytes, CJK text). His words asking for the close close it. Pure.
 */
export function questionRefusal(t: OwedThread & { id: string }, what: string): OwedRefusal | null {
  const q = owedQuestions(t)[0];
  if (!q) return null;
  const why = q.why === 'holding' ? 'only your holding words' : 'none under it, nothing of yours since';
  // While several of his Requests wait, a thread_update answers none of them: the line that names it does (unnamed-answer.ts).
  const named = (unnamedAnswer(t as never)?.which.length ?? 0) > 1 && requestOn(t.messages.find((m) => m.id === q.id) as Parameters<typeof requestOn>[0]);
  const call = !named ? answerCall(t.id) : `on your card line, ${nameIt({ req: named.req, id: q.id })}`;
  const say = (n: number) => `Not ${what}: his message ${q.id} ${JSON.stringify(clip(q.text, n))} has no answer yet (${why}). Answer it: ${call}; or close on his words (user_words).`;
  let n = QUOTE_MAX;
  while (n > QUOTE_MIN && bytes(say(n)) > OWED_REFUSAL_MAX_BYTES) n -= 2;
  return { code: 'no_answer', status: 409, message: say(n) };
}

/** Why `what` ("closed", "marked done") of thread `t` with no words of the agent's is refused for a choice he pressed that has no word yet of what came of it, or null: his newest one is named. Pure. */
export function pickRefusal(t: OwedThread & { id: string }, what: string): OwedRefusal | null {
  const picked = pickedOf(t as unknown as Status5Thread), his = t.messages.find((m) => m.id === picked[picked.length - 1]);
  if (!his) return null;
  const closing = what === 'closed' ? `; or close with close_why` : '';
  return { code: 'no_answer', status: 409, message: `Not ${what}: he ${his.quoted && his.onQuestion?.pick === undefined ? 'answered' : 'picked'} ${JSON.stringify(clip(his.text ?? '', QUOTE_MAX))} on ${t.id}, and you have not said what came of it. Say it in your chat reply above its card line or by ${answerCall(t.id, '<what was done>')}${closing}.` };
}

/** The answers under his messages on `t` that he is not through with (unread, or put aside until later), oldest first, by id: words written while the work goes on too, for they end his question's wait (thread-status5.ts coveredIn). Pure. */
export function unreadAnswers(t: OwedThread): string[] {
  const under = t.messages.flatMap((m) => ((m.replies ?? []) as ReadonlyArray<{ id?: string; kind?: string; told?: boolean; noAnswer?: true }>).filter((r) => r.kind === 'answer' || (r.kind === 'update' && !isTold(r) && !r.noAnswer)));
  if (!under.length) return [];
  const { messages } = status5Of(t as unknown as Status5Thread, Date.now());
  return under.flatMap((r) => (r.id && messages[r.id] && messages[r.id] !== 'acknowledged' ? [r.id] : []));
}

/** At most this many answers are named in a refusal. */
const NAMED_MAX = 3;

/** Why `what` ("closed") of thread `t` is refused for an answer he has not read, or null. `fresh`: it is the reply of the same write, which no id names yet. */
export function unreadRefusal(t: OwedThread & { id: string }, what: string, fresh = false): OwedRefusal | null {
  const ids = unreadAnswers(t);
  if (!ids.length) return null;
  if (fresh) return { code: 'no_answer', status: 409, message: `Not ${what}: the reply of this call answers what he asked, and closed he never sees it. Write it without the close and leave the card done until he acknowledges it.` };
  const more = ids.length > NAMED_MAX ? ` and ${ids.length - NAMED_MAX} more` : '';
  return { code: 'no_answer', status: 409, message: `Not ${what}: he has not read your answer to what he asked (${ids.slice(0, NAMED_MAX).join(', ')}${more}). Off his list, he believes nobody answered. Leave the card done until he acknowledges it, or close on his words (user_words).` };
}

/** His decision, his questions, then the answers he has not read: what a close that needs no reaction of his is refused for (thread-node-close.ts). */
export function owedRefusal(t: OwedThread & DecisionThread, what: string, voided = false): OwedRefusal | null {
  return  (voided && mayVoid(t) ? null : decisionRefusal(t, what)) ?? questionRefusal(t, what) ?? unreadRefusal(t, what);
}
