/**
 * A decision's words on its card, each written once (2026-12-07: a card holding its task's ask wrote
 * the question three times, in its title, its question line and its summary, and its background
 * twice, the ask's detail and the summary flat under the answer field). Pure.
 *
 *  - The question: the card's title says it when it is the question, or the question the task first
 *    asked (`reportAsk.ask`, the words Walnut titled the thread with), or the same decision in other
 *    words (questionSaidByTitle). Then the question line is not drawn; a title that is a subject of
 *    its own (a title that asks nothing) keeps the question line.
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
import { bare, standsIn } from '../../../../src/core/org/thread-text-stands';
import type { OrgThread } from '@/api/org-threads';
import { questionSaidByTitle } from '../../../../src/core/org/title-said';
export { questionSaidByTitle };

const flat = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The thread's own question for its decision box, unless its title says it. Pure. */
export function ownQuestionOf(t: Pick<OrgThread, 'title' | 'ask' | 'reportAsk'>): string | undefined {
  return t.ask?.trim() && !questionSaidByTitle(t.title, t.ask, t.reportAsk?.ask) ? t.ask : undefined;
}

/** The newest answer on the card written by `upTo` (when the task asked), or none. */
function newestAnswerAt(t: Pick<OrgThread, 'messages'>, upTo?: string): string | undefined {
  return t.messages.map((m) => m.answer?.at).filter((x): x is string => !!x && (!upTo || x <= upTo)).sort().pop();
}

export interface HeldDecision {
  /** The title says the question: its question line is not drawn. */
  questionInTitle: boolean;
  /** The decision's background, above its choices (none: nothing under the question). */
  detail?: string;
  /** The summary is the decision's own words, drawn here: the card's boxes leave it out. */
  summaryHere: boolean;
  /** The summary the boxes draw (a follow-up's answer, an earlier update), or none. */
  boxReply?: string;
}

/**
 * The decision's own reply on the card: the summary the task asked with (`heldAsk.reply`), else the
 * thread's own summary when the projection did not write it (a thread whose card line set needs:
 * withHeldAsk keeps it and writes no `heldAsk.reply`). Pure.
 */
function decisionReplyOf(t: OrgThread): string | undefined {
  const held = t.heldAsk!;
  if (held.reply?.trim()) return held.reply;
  // The projection's own words (the question and its detail) are not a reply of the node's.
  const projected = flat([held.ask, held.more].filter((x) => x?.trim()).join('\n\n'));
  return t.reply?.trim() && flat(t.reply) !== projected && flat(t.reply) !== flat(held.ask) ? t.reply : undefined;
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
  const reply = decisionReplyOf(t), questionInTitle = questionSaidByTitle(t.title, question, t.reportAsk?.ask);
  // Asked by a message of its own on the card, that is what explains it; what the node said since stays in its box.
  const own = questionMessage(t, held.id, held.ask)?.text;
  if (own) {
    const same = !reply || flat(reply) === flat(own) || standsIn(reply, own);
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

const unmarked = (s: string): string => bare(s).replace(/\s+/g, ' ').trim();
/** The words `said` hold the question `ask`, whole: a card that draws them asks it already. Pure. */
export const saysQuestion = (said: string | null | undefined, ask: string | null | undefined): boolean => !!said && !!ask && !!unmarked(ask) && unmarked(said).includes(unmarked(ask));
