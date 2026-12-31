/**
 * A decision's words on its card, each written once (2026-12-07: a card holding its task's ask wrote
 * the question three times, in its title, its question line and its summary, and its background
 * twice, the ask's detail and the summary flat under the answer field). Pure.
 *
 *  - The question: not drawn a second time where the card's title is that very question (title-said.ts
 *    sameWords). Worded otherwise, both are drawn.
 *  - The description, above the choices: the node's reply for the decision (its summary, when it is
 *    no follow-up's answer and was not written before an answer on the card), the same text the chat
 *    shows, whole, drawn as a box's answer is; then the ask's detail (`more`) is not drawn (the reply
 *    is the card). Without any reply, the ask's detail alone, as before.
 *  - A summary that is a follow-up's answer, or an update older than an answer he had before the
 *    task asked, stays in the card's boxes, where it was before the task asked (thread-card-boxes-model.ts);
 *    the decision then keeps its own words: the thread's reply that set needs, else the ask's detail.
 *    What counts is when the task asked, never an answer that came since.
 *    A question with a message of its own on the card (questionMessage) is explained by that one, whatever the summary is.
 *    So does one another message says, or written since the task asked: it is no question's words (anothersWords).
 */
import { exchangesOf } from '@open-walnut/thread-view';
import { withoutLeftToo } from '@open-walnut/user-status';
import { anothersWords, questionMessage } from '../../../../src/core/org/choice-reads';
import { heldReplyHost } from '../../../../src/core/org/thread-reply-view';
import { actedOn, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { lastMessageOf } from '../../../../src/core/org/thread-said';
import { standsIn } from '../../../../src/core/org/thread-text-stands';
import type { OrgThread } from '@/api/org-threads';
import type { ActionItem } from '@open-walnut/user-status';
import { sameWords } from '../../../../src/core/org/title-said';

/**
 * The held question whole. A status item's `summary` is the first 120 characters of what the task asks (user-status.ts
 * ASK_SUMMARY_MAX), and the card drew that alone: a question of 230 characters ended in an ellipsis, its rest nowhere (2026-12-28). Pure.
 */
export const wholeQuestion = (item: Pick<ActionItem, 'summary' | 'form'> | undefined, shown: string): string => (item && item.form?.full?.trim()) || (item?.summary ?? shown);

/** The thread's own question for its decision box, unless its title is that question. Pure. */
export function ownQuestionOf(t: Pick<OrgThread, 'title' | 'ask'>): string | undefined {
  return t.ask?.trim() && !sameWords(t.title, t.ask) ? t.ask : undefined;
}

/** The newest answer on the card written by `upTo` (when the task asked), or none. */
function newestAnswerAt(t: Pick<OrgThread, 'messages'>, upTo?: string): string | undefined {
  return t.messages.map((m) => m.answer?.at).filter((x): x is string => !!x && (!upTo || x <= upTo)).sort().pop();
}

export interface HeldDecision {
  /** The title is the question: its question line is not drawn. */
  questionInTitle: boolean;
  /** The decision's background, above its choices (none: nothing under the question). */
  detail?: string;
  /** The summary is the decision's own words, drawn here: the card's boxes leave it out. */
  summaryHere: boolean;
  /** The summary the boxes draw (a follow-up's answer, an earlier update), or none. */
  boxReply?: string;
}

/**
 * What the card said before the question was put, still his to read: a message of the card (its id is `last`), which the question's
 * words leave out (core/org/held-ask-view.ts). A card with message boxes draws it there. One without draws it over the
 * question, or it would be read only behind the closed conversation. Pure.
 */
export function saidBeforeHeld(t: OrgThread): string | undefined {
  const held = t.heldAsk, is = lastMessageOf<ThreadReply>(t as Parameters<typeof lastMessageOf>[0]), put = t.reportAsk?.at ?? held?.at;
  if (!held || held.reply?.trim() || !is || !put || actedOn(is)) return undefined;
  if (is.askId === held.id || is.explains === held.id || is.at >= put) return undefined;
  // The very words the question is explained with are drawn there.
  return held.more && standsIn(is.text, held.more) ? undefined : is.text;
}

/**
 * A card holding its task's ask (OrgThreads.tsx, PoppedThreadCard.tsx): its question and its
 * description, each once. The description is the node's reply for the decision, the same text the
 * chat shows for that turn, whole; with such a reply the ask's detail is not drawn at all (the reply
 * is the card, read alone). Only with none, the ask's detail, as before. A reply that is a
 * follow-up's answer, or an update older than an answer he had when the task asked, stays in its
 * box, and the decision keeps its own words (the reply that set needs, else the ask's detail):
 * "nothing drawn" is never the outcome while either exists. Pure.
 */
export function heldDecisionOf(t: OrgThread, question: string, shared: ReadonlySet<string> = new Set()): HeldDecision {
  const held = t.heldAsk!;
  // The card's own summary; none, and `t.reply` is the question and its detail alone (core/org/held-ask-view.ts heldOn).
  const reply = held.reply?.trim() ? held.reply : undefined, questionInTitle = sameWords(t.title, question);
  // Asked by a message of its own on the card, that is what explains it; what the node said since stays in its box.
  const asked = questionMessage(t, held.id, held.ask), own = asked?.text;
  if (own) {
    // The summary is that very message: by its id, or its copy as stored.
    const same = !reply || (!!t.last && t.last === asked!.reply.id) || reply === own;
    return { questionInTitle, detail: own, summaryHere: same, ...(same ? {} : { boxReply: reply }) };
  }
  // Judged by when the task asked (its place's time), never by an answer that came since (2026-12-08
  // review, C1): his follow-up in a box, answered after the ask, leaves the decision's words where they were.
  const askedAt = t.reportAsk?.at;
  const newest = newestAnswerAt(t, askedAt);
  // An update the node wrote before an answer that came before the ask is that update's box, not the decision's words.
  const older = !!reply && !!newest && !!t.replyAt && t.replyAt < newest;
  const host = !!reply && !!heldReplyHost({ ...t, heldAsk: { ...held, reply } }, exchangesOf(t), shared);
  // The thread's own reply that asked him (it waited on him with it, written at or after its needs):
  // the decision's words, whatever it answers, unless it is a follow-up's answer written after the ask.
  const setNeeds = !!reply && held.was === 'needs' && !!t.needsAt && !!t.replyAt && t.replyAt >= t.needsAt && !(host && !!askedAt && t.replyAt > askedAt);
  // Another message's words, or ones written since it was asked, are never what he is asked (core/org/choice-reads.ts anothersWords).
  const inBox = !!reply && !setNeeds && (older || host || anothersWords(t, reply, held.ask, askedAt));
  const summaryHere = !!reply && !inBox;
  // What else a close left him is no word of this decision: the ask draws that line itself while it waits (ActionNeeded.tsx LeftToo).
  const said = withoutLeftToo(held.more), more = said?.trim() ? said : undefined;
  // A summary that stays in its box never takes the decision's words with it (2026-12-08, B2): the
  // decision keeps its own, the reply that set needs (above) or else the ask's detail.
  const detail = summaryHere ? reply : more;
  return { questionInTitle, ...(detail ? { detail } : {}), summaryHere, ...(inBox ? { boxReply: reply } : {}) };
}

/** The words the decision's own field shows while empty (its decision box's, thread-card-answer.tsx DecisionChoices). */
export const DECISION_FIELD = 'Reply to this decision…';
