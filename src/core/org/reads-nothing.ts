/**
 * His message filed as reading nothing before it (ThreadMessage.readsNothing, threads-model.ts
 * readsNothingNow), read only while Threads are on (review round 3, S3): every place that skips such a
 * message as a receipt, or honours it, asks here. The web hands in its own reader (setReadsNothingRead:
 * web/src/components/org/reads-nothing-switch.ts).
 *
 * Two questions, one place (tests/core/org/thread-reaction-readers-guard.test.ts lists every reader):
 *  - readTo: on its own thread. A Follow up he typed on that thread's card (typedOnItsCard) is his
 *    receipt for what the card had drawn when he sent it, whatever its words: he typed in the
 *    box right under them. A message typed in the chat had no card before it: it reads nothing
 *    there by itself (the agent's word that it goes on from the last answer reads that one:
 *    thread-goes-on.ts), so three questions typed before any answer came leave three answers to read.
 *  - readsNothing: on the node's other threads. A Follow up on one card is no receipt for another.
 * A message he typed in one box of its card (typedInBox, threads_box_input) never reads more than that
 * box, whatever happened to the box since (a split took it, the send's box was refused, the switch
 * is off now): on its own thread and on every other it is no receipt, switch or not. The box's own
 * read was done when it was filed, through that box's Acknowledge rule (thread-box-follow-up.ts).
 * Every box follow-up is stored with `notLive` too, so the release before reads it as no receipt.
 * Which card he typed under is unsure for a Follow up not sent live (sentLive: a drained or
 * after-the-fact filing, or a send older on arrival than LIVE_SEND_MS): his card may have shown an
 * older thread, so it reads nothing there, unless it says how far that card went (`drewTo`). Unsure is
 * unseen (2026-12-05 review, S1).
 * Which clock decides: this leader's. Each answer carries when the leader filed it
 * (thread-answer-write.ts ThreadAnswer.filedAt) beside its transcript time, and the later of the two
 * counts (thread-view.ts seenFrom): an answer attached after his Follow up, or a host clock behind the
 * leader's, never reads as one he had read. His message's `at` is the leader's receipt for a live send.
 * Pure but for that reader; the web bundles it through thread-view.ts.
 */
import { drewTime } from './box-ref.js';
import { asksAnswer, personsReply } from './thread-answer-facts.js';
import { reachedAt, replyStanding, type StandingThread } from './thread-reply-standing.js';
import { keptReadsSwitch } from './thread-kept.js';
import { threadsOnNow } from './keeps-threads.js';

let inForce: () => boolean = threadsOnNow;
keptReadsSwitch(() => inForce());

/** Where the page reads it: its own flags. The server asks threadsOnNow. */
export function setReadsNothingRead(fn: () => boolean): void {
  inForce = fn;
}

/**
 * Threads are on, as the side reading it handed in: also what a reply he has not
 * read asks before it keeps its card in his sight (thread-view.ts hasUnreadReply), so both read the
 * switch the same way on the server and on the web.
 */
export function replyCardRead(): boolean {
  return inForce();
}

/**
 * Where a message says it is his act on one box of its card: typed in one (threads-model.ts
 * ThreadMessage.inBox, re), or his choice on the decision (ThreadMessage.chose).
 */
export interface InBox { re?: string; inBox?: boolean; chose?: boolean }

/**
 * He typed `m` in one box of its card (threads_box_input): it names the box (`re`), or it was typed
 * in one and the box is gone or was refused (`inBox`, kept when `re` goes). Pure.
 */
export function typedInBox(m: InBox): boolean {
  return m.inBox === true || m.re !== undefined;
}

/**
 * The marks a message of his carries when it is his act on one box of its card, each read when it
 * was filed, through that box's own Acknowledge rule (thread-answer-ack.ts ackAnswersOn): `re` and
 * `inBox`, a Follow up typed in one box (thread-box-follow-up.ts); `chose`, his choice or typed answer
 * on the decision, which reads the decision's own box (choice-reads.ts, threads_choice_reads_box).
 * The guard walks an act for each (tests/core/org/one-box-acts-guard.test.ts).
 */
export const ONE_BOX_MARKS = ['re', 'inBox', 'chose'] as const satisfies ReadonlyArray<keyof InBox>;

/**
 * The ONE rule "an act of his on one box reads that box only": `m` is such an act (ONE_BOX_MARKS), so it
 * is no receipt for anything else, on its thread or another, switch or not. Pure.
 */
export function readsOneBox(m: InBox): boolean {
  return typedInBox(m) || m.chose === true;
}

let choiceInForce: () => boolean = () => false;

/** Where threads_choice_reads_box is read: the server's (choice-reads-switch.ts) and the web's (reads-nothing-switch.ts) each hand theirs in. */
export function setChoiceReadsRead(fn: () => boolean): void {
  choiceInForce = fn;
}

/**
 * threads_choice_reads_box is in force with the card's boxes (threads_card_boxes), as the side reading it
 * handed in: what a box his choice left
 * unread asks before it keeps its card in his sight (thread-view.ts choiceLeftUnread). Off, a `chose`
 * mark changes nothing of where a card is listed.
 */
export function choiceReadsRead(): boolean {
  return choiceInForce();
}

let requestsInForce: () => boolean = () => false;
// What stands for a question of his (request-groups.ts answerStands) is in a kept reading (thread-status5.ts unansweredOf).
keptReadsSwitch(() => requestsInForce());
/** Where threads_request_response is read: the server's (request-response-switch.ts) and the web's (reads-nothing-switch.ts) each hand theirs in. */
export function setEachMessageRead(fn: () => boolean): void {
  requestsInForce = fn;
}
/** The card draws each message by itself (threads_request_response): a decision that only asks never stands on the answer before it, and his choice reads no such answer (choice-reads.ts decisionPick `own`). */
export const eachMessageRead = (): boolean => requestsInForce();

/**
 * `m` was filed as reading nothing before it, and the switch that wrote the mark is in force now: no
 * receipt on the node's other threads. An act on one box (readsOneBox): never one, switch or not.
 */
export function readsNothing(m: { readsNothing?: boolean } & InBox): boolean {
  return readsOneBox(m) || (m.readsNothing === true && inForce());
}

/** What a message says of where he typed it. */
export interface TypedWhere extends InBox { via?: string; delivery?: { by?: string }; mergedFrom?: string }

/**
 * He typed `m` himself in the Follow up box of the thread it is on: `via: 'follow-up'` (only a send
 * that names its thread from a card gets it, thread-capture.ts; typed or spoken, on the node's card or
 * on a card of a task below, thread-reply.ts), not a reply an agent sent in his place (personsReply),
 * and not brought here from another thread by a merge (`mergedFrom`: the card he typed on was that
 * one's). Not one typed in one box of the card (`re`, threads_box_input, thread-box-follow-up.ts): that
 * one reads only its box, read when it was filed, never the whole card. Pure.
 */
export function typedOnItsCard(m: TypedWhere): boolean {
  return m.via === 'follow-up' && personsReply(m) && !m.mergedFrom && !typedInBox(m);
}

/** A send whose own time is older than its arrival by more than this is not live (ThreadMessage.notLive): a relay or a queue held it. */
export const LIVE_SEND_MS = 10_000;

/**
 * `m` was sent live from a card showing its thread as it is now: not marked `notLive` (threads-model.ts
 * ThreadMessage.notLive: filed after the fact, a filing only, or older on arrival than LIVE_SEND_MS). Pure.
 */
export function sentLive(m: { notLive?: boolean }): boolean {
  return m.notLive !== true;
}

/**
 * What stood on a card when he wrote or pressed `by` there: all the server had filed (`filed`) by the newest message it had drawn
 * (ThreadMessage.drewTo), or, from a client that says none (the phone), by the time his act came. The one comparison of every
 * reader of his act, by record: how long the words are, or how long he had for them, plays no part (2026-12-29). Pure.
 */
export const stoodThen = (filed: string, by: { at: string; drewTo?: string }): boolean => filed <= (by.drewTo ? drewTime(by.drewTo) : by.at);

/**
 * How far his message `m` reads its own thread: as far as the card he typed it on had drawn (stoodThen). '' for one that reads
 * nothing there: typed in the chat, in one box alone (readsOneBox), or on a card that may have been an older one (sentLive). Pure.
 */
export function readTo(m: { at: string; drewTo?: string; notLive?: boolean } & TypedWhere): string {
  return typedOnItsCard(m) && !readsOneBox(m) && (m.drewTo !== undefined || sentLive(m)) ? (m.drewTo ? drewTime(m.drewTo) : m.at) : '';
}

/** A message as boxAskWaits reads it. */
type AskingMessage = StandingThread['messages'][number] & InBox & { via?: string; text?: string };

/**
 * His newest question, typed in one box, still waits for the node's answer on `t`, whatever the card's
 * state: the card stays answered while another box is unread (thread-box-follow-up.ts boxFollowUpOn),
 * so a reader that goes by state alone (the overdue clock, the summary a Stop makes the node rewrite)
 * asks this too. The one rule of "his last message has no reply" (thread-reply-standing.ts
 * replyStanding: by time, so one reply after two questions answers both), over the messages that ask
 * an answer at all (thread-answer-facts.ts asksAnswer, as the card reads them: one the agent marked as
 * asking nothing is no question, an answer filed under it still counts). Holding words are the held clock's
 * (thread-view.ts heldOpen). A decision waiting on him keeps its own clock. Pure.
 */
export function boxAskWaits(t: Omit<StandingThread, 'messages'> & { state?: string; messages: ReadonlyArray<AskingMessage> }): boolean {
  if (t.state === 'needs') return false;
  let last: AskingMessage | undefined;
  for (const m of t.messages) if (asksAnswer(m) && (!last || reachedAt(m) > reachedAt(last))) last = m;
  if (!last || !typedInBox(last)) return false;
  // A message that asks nothing keeps only its answer's time, never his time as a question.
  return replyStanding({ ...t, messages: t.messages.map((m) => (asksAnswer(m) ? m : { ...m, at: '', arrivedAt: '' })) }).unanswered;
}

/** threads_conversation_status in force: what needs him goes by his acts on each message (thread-status5.ts), for the list, the group, the counts and the word alike. */
let statusInForce: () => boolean = () => false;
/** Hand the switch's reader in (conversation-status-switch.ts on the server, at-work-switch.ts in the web). */
export function setStatusReads(fn: () => boolean): void { statusInForce = fn; }
export const statusReads = (): boolean => statusInForce();
