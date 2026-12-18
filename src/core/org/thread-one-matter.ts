/**
 * One matter, one card (experiment threads_one_matter, 2026-11-30). He reported the same thing three
 * times in a day: his follow-ups on one subject (a why about the answer, an objection to it, a
 * branch of the same question) each opened a card of their own, and the node merged them, if ever,
 * only once answered. The rule here: Walnut still files each message of his that names no thread
 * under a thread of its own for now, and the session he talks to judges, in the reply that answers
 * it, whether he is still on the subject of one of its open threads; then that reply joins it there
 * (its card line's merge). The rule is the prompt's (thread-rules.ts ONE_MATTER_TAG_RULE), the note
 * on his message names the join (thread-capture.ts), and the join itself goes through in that one
 * reply (thread-question.ts mergedState) and never onto a decision waiting on him (joinRefusal).
 *
 * Its second part: a card a node opens is checked against the cards of its matter as it is made
 * (thread-one-matter-check.ts; measured on 7 days of real use: of 33 pairs of open cards on one
 * matter whose records were whole, 19 second cards were opened by the node while the first was
 * open), and a decision about a matter that has a card is asked ON that card, its earlier result
 * kept under the new question (withEarlier).
 *
 * Pure but for the switch, which the status sync and the prompt inputs set (experimental-cache.ts).
 * No store import here: the model and the stores import this.
 */
import { experimentCache } from '../experimental-cache.js';
import { EARLIER_HEADS, earlierHeadFor, flat } from './thread-reply-view.js';
import { liveHeld } from './held-thread-model.js';
import { replyTagNow } from './reply-card-switch.js';
import { chatFirstNow, explicitOpenNow } from './thread-agent-files-switch.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { heldResult } from './thread-words-over.js';
import { wroteSinceNeeds } from './thread-return.js';
import { threadsLayersNow } from './thread-layers-switch.js';
import { cutEnd } from '../text-cut.js';
import { cardSummaryOf, withoutEarlier } from './reply-earlier-of.js';
import { EARLIER_MAX } from './thread-answer-max.js';

// The switch's cache is its own module (one-matter-switch.ts), so another switch can read it with no rule module.
import { oneMatterNow } from './one-matter-switch.js';
export { setOneMatter, oneMatterNow, oneMatterOn } from './one-matter-switch.js';

/** threads_card_check: a card a node opens is read against its matter's open cards first (thread-one-matter-check.ts), and a new decision about a card's matter is asked on it. Its own switch. */
const cardCheck = experimentCache('threads_card_check');
export const setCardCheck = cardCheck.set;
export const cardCheckNow = cardCheck.now;
export const cardCheckOn = cardCheck.on;
/** threads_merge_lossless: Walnut's merge that loses nothing of his needs no second read (thread-audit-merge.ts losesNothing). Its own switch. */
const lossless = experimentCache('threads_merge_lossless');
export const setMergeLossless = lossless.set;
export const mergeLosslessOn = lossless.on;
/** As last read (the status sync sets it): a merge that is not his own carries the moving card's summary (threads-model.ts mergeThreads). */
export const mergeLosslessNow = lossless.now;
/** threads_join_later: a join refused because its target waits on his decision is made once it does not (thread-join-due.ts). Its own switch. */
const joinLater = experimentCache('threads_join_later');
export const setJoinLater = joinLater.set;
export const joinLaterNow = joinLater.now;
export const joinLaterOn = joinLater.on;
/** threads_decision_one_card: a new decision about an answered card's matter shows as one card (thread-decision-fold.ts). Its own switch. */
const decisionOneCard = experimentCache('threads_decision_one_card');
export const setDecisionOneCard = decisionOneCard.set;
export const decisionOneCardNow = decisionOneCard.now;
/** Set from a real config in this process (the status sync): until then a write neither folds nor undoes a fold. */
export const decisionOneCardKnown = decisionOneCard.known;
export const forgetDecisionOneCard = decisionOneCard.forget;

/**
 * A thread that waits on his decision: needs, its choices, a decision letter or a Board choice.
 * With threads_join_later on, a letter or Board choice that ended (done) or was set aside (off) no
 * longer counts (held-thread-model.ts liveHeld): its decision is over, so a join that waited on it
 * can be made. Off: any held item counts, as before. Pure but for the switch.
 */
export function waitsOnHisDecision(t: Pick<OrgThread, 'state' | 'options' | 'letter' | 'choice'>): boolean {
  return askedOnCard(t) || heldElsewhere(t);
}
/** The node asked him on the card itself: needs, or its choices. */
const askedOnCard = (t: Pick<OrgThread, 'state' | 'options'>): boolean => t.state === 'needs' || !!t.options?.length;
/** A decision letter or Board choice about it still held. */
const heldElsewhere = (t: Pick<OrgThread, 'letter' | 'choice'>): boolean => joinLaterNow() ? liveHeld(t, 'letter') || liveHeld(t, 'choice') : !!t.letter || !!t.choice;

/**
 * threads_explicit_open: whether `into` waits on a decision his words in `from` could answer. A
 * question the node put to him after every one of those words (needsAt) is one they cannot answer:
 * they are what it asks about (QA 2026-12-18: the reply that read his "make it Friday" asked him to
 * pick a day on the right thread, and the turn end then left his message as chat). A letter or Board
 * choice still held counts as ever. Off: waitsOnHisDecision. Pure but for the switches.
 */
export function waitsOnHisDecisionFor(into: Pick<OrgThread, 'state' | 'options' | 'letter' | 'choice' | 'needsAt'>, from: Pick<OrgThread, 'messages'>): boolean {
  if (heldElsewhere(into)) return true;
  if (!askedOnCard(into)) return false;
  return !explicitOpenNow() || !into.needsAt || !from.messages.length || !from.messages.every((m) => m.at < into.needsAt!);
}

/**
 * With the switch on, a node's join of a thread of his words into one that waits on his decision is
 * refused, in words that tell it to leave them apart: a message typed in the chat is never read as
 * his answer to a decision, and the decision stays as he sees it. His own words asking to combine
 * them (`heAsked`) and a thread with no words of his move as before. Null: the join may go on. With
 * threads_layers on the words offer the branch first: a thread waiting on his decision may be a
 * parent (thread-under.ts), the decision staying on its card. Pure but for the switches.
 */
export function joinRefusal(from: Pick<OrgThread, 'id' | 'messages' | 'chatOnly'>, into: Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice' | 'needsAt'>, by: ThreadWriter, heAsked: boolean): string | null {
  // Any word of his in it counts, whoever opened the moving thread (review 2026-11-30: a node's own thread holding his replies).
  // Only his chat-only words (the turn end's placement) are judged by when the decision was asked; a card of his joins as before.
  const waits = from.chatOnly ? waitsOnHisDecisionFor(into, from) : waitsOnHisDecision(into);
  if (!oneMatterNow() || by === 'human' || heAsked || !from.messages.length || !waits) return null;
  const under = threadsLayersNow() ? `if it is a separate question of it, hang ${from.id} under it (under="${into.id}" on its line, or branch_of); else ` : '';
  return `Thread ${into.id} waits on his decision, so his words in ${from.id} do not join it: ${under}leave them apart (give ${from.id} its own line), and if they answer that decision, say so on ${into.id}.`;
}

/**
 * With the switch on, a node filing his free chat words onto a thread that waits on his decision
 * (thread_file with thread) is refused the same way: free words are never read as his answer to a
 * decision. His own Follow up or button on that card is his answer and stays (by "human"), and so
 * does Walnut's own filing. Null: it may be filed. Pure but for the switch.
 */
export function fileRefusal(into: Pick<OrgThread, 'id' | 'state' | 'options' | 'letter' | 'choice'>, by: ThreadWriter): string | null {
  if (!oneMatterNow() || by === 'human' || by === 'agent' || !waitsOnHisDecision(into)) return null;
  return `Thread ${into.id} waits on his decision, so his chat words are not filed onto it: file them without thread (their own thread), and if they answer that decision, say so on ${into.id}.`;
}

/**
 * The mark a new thread of his chat words gets at filing, with the switch on (thread-for-now.ts A): Walnut
 * opened it for his message and it is still unplaced. With threads_chat_first too, and its session asked
 * card lines (`asksLines`: the condition its turn end settles under, reply-card.ts turnEndedWith), it is
 * chat only (`chatOnly`, thread-chat-first.ts): the one place that mark is set
 * (thread-followup-joins-doors-guard). A node asked no lines gets no such mark, so none lingers for a
 * later switch to remove in bulk (review 2026-12-17 N3). Pure but for the switches.
 */
export function forNowMark(input: { via: string; threadId?: string; asksLines?: boolean }, at: string): { forNow?: string; chatOnly?: string } {
  // Only where a reply's card lines place it (threads_reply_tag): with none, nothing would.
  if (!(oneMatterNow() && replyTagNow() && input.via === 'chat' && !input.threadId)) return {};
  return chatFirstInForce() && input.asksLines ? { forNow: at, chatOnly: at } : { forNow: at };
}

/**
 * threads_chat_first as it acts: with threads_one_matter and threads_reply_tag on too, the switches
 * under which forNowMark marks his chat message chat only. Its other readers (sessions/user-asks.ts for
 * Main and a lead) ask this, so they act exactly where the mark is set. Pure but for the switches.
 */
export const chatFirstInForce = (): boolean => oneMatterNow() && replyTagNow() && chatFirstNow();

/** A pair the node placed apart (either side's `apart.from` names the other, thread-for-now.ts): no duplicate check flags it. Pure. */
export function keptApartPair(a: Pick<OrgThread, 'id' | 'apart'>, b: Pick<OrgThread, 'id' | 'apart'>): boolean {
  return !!a.apart?.from.includes(b.id) || !!b.apart?.from.includes(a.id);
}

/**
 * A card a new card on its matter could be written on instead: open here, not a decision still
 * waiting on him (one decision per card: a second one is never written over one he has not
 * answered), not a card that holds words that are not the node's (a letter, a Board choice, a task's
 * own ask or a pointer to it), and not one the new card names itself: the cards it replaces
 * (`supersedes`) and the thread it opens under (`under`: its branch_of and that thread's own parent;
 * the node said it is another question of that matter). A decision (`decision`) is never written
 * on a card that asked him one before and that he wrote on since: thread_update refuses it there
 * and sends the node to thread_create (thread-return.ts returnLack 'new'), so naming that card
 * here sent it back again (2026-12-02, production: a node passed decision "same" for a new
 * decision to get through). Pure.
 */
export function takesNewCard(
  t: Pick<OrgThread, 'id' | 'closed' | 'movedTo' | 'state' | 'letter' | 'choice' | 'reportAsk' | 'askOwner' | 'was' | 'needsAt' | 'options' | 'messages'>,
  card: { supersedes?: readonly string[]; under?: readonly string[]; decision?: boolean } = {},
): boolean {
  if (t.closed || t.movedTo) return false;
  if (t.state === 'needs') return false;
  if (t.letter || t.choice || t.reportAsk || t.askOwner) return false;
  if (card.decision && wroteSinceNeeds(t)) return false;
  const named = [...(card.supersedes ?? []), ...(card.under ?? [])];
  return !named.includes(t.id) && !(t.was ?? []).some((id) => named.includes(id));
}

/** How much of an earlier result rides under a new summary. */
export { EARLIER_MAX };
// The note an earlier write left at the summary's end (the next one replaces it: a card is no log of
// its thread), and its heads: one pattern, in thread-reply-view.ts.

/**
 * All of a summary as one block: its earlier note's words kept as paragraphs under it, the note's
 * head taken off, so the whole can go under newer words as ONE note, never a note in a note (review
 * r1: a line kept only the newest result and dropped the unread one its note held). Pure.
 */
export function earlierInline(summary: string): string {
  return summary.replace(EARLIER_HEADS, '\n\n').trim();
}

// A summary without its earlier note, and the summary a card stands for: reply-earlier-of.ts (light imports, the web reads them).
export { cardSummaryOf, withoutEarlier };

/** The words a card holds that a write's earlier note may copy: its summary with its own note, and a result a status line held. Pure. */
export function cardWordsOf(t: Pick<OrgThread, 'reply' | 'replyAt' | 'wordsOver'>): string {
  return [earlierInline(t.reply ?? ''), heldResult(t) ?? ''].join('\n\n');
}

/**
 * `summary` with `earlier` (the card's result before this write) kept under it as one short note,
 * so a decision asked on a card that held a result leaves that result readable there (2026-11-30:
 * 15 of 19 second cards a node opened carried a decision about a matter that already had a card).
 * Nothing is added when the earlier words are already in the summary, or are empty. The whole stays
 * within `max`: the earlier note is cut first. Pure.
 */
export function withEarlier(summary: string, earlier: string | undefined, max: number): string {
  const main = withoutEarlier(summary);
  const before = withoutEarlier(earlier ?? '');
  if (!before || flat(main).includes(flat(before))) return main;
  const head = headFor(main, before);
  const room = Math.min(EARLIER_MAX, max - main.length - head.length - 3);
  if (room < 40) return main;
  const points = Array.from(flat(before));
  const cut = points.length <= room ? points.join('') : `${points.slice(0, room - 1).join('').trimEnd()}\u2026`;
  return `${main}\n\n${head} ${cut}`;
}

/**
 * `summary` with `earlier` kept under it WHOLE as the same earlier note (a status line's words above
 * a result he has not read, sessions/status-thread-line.ts): never cut, its own line breaks kept;
 * null when the whole does not fit within `max`. Just the summary when the earlier words are already
 * in it, or are empty. Pure.
 */
export function withEarlierWhole(summary: string, earlier: string | undefined, max: number): string | null {
  const main = withoutEarlier(summary);
  const before = withoutEarlier(earlier ?? '');
  if (!before || flat(main).includes(flat(before))) return main.length <= max ? main : null;
  const out = `${main}\n\n${headFor(main, before)} ${before}`;
  return out.length <= max ? out : null;
}

/**
 * `summary` with `earlier` under it as one note: whole when it fits within `max` (withEarlierWhole),
 * else cut at the room left with a visible mark, never capped at EARLIER_MAX first nor dropped while
 * a character fits (a merge he made himself keeps as much of the other card as the card holds). Pure.
 */
export function withEarlierCut(summary: string, earlier: string | undefined, max: number): string {
  const whole = withEarlierWhole(summary, earlier, max);
  if (whole !== null) return whole;
  const main = withoutEarlier(summary);
  const before = withoutEarlier(earlier ?? '');
  const head = headFor(main, before);
  const room = max - main.length - head.length - 3;
  if (room < 2) return main.slice(0, cutEnd(main, max));
  return `${main}\n\n${head} ${before.slice(0, cutEnd(before, room - 1)).trimEnd()}\u2026`;
}

/** How many characters `summary` may take above `earlier` kept whole (withEarlierWhole), 0 when none. Pure. */
export function earlierWholeRoom(summary: string, earlier: string, max: number): number {
  const main = withoutEarlier(summary);
  const before = withoutEarlier(earlier);
  return Math.max(0, max - before.length - headFor(main, before).length - 3);
}

const headFor = earlierHeadFor;


/**
 * The earlier result a write would take off the card, when no answer under it still says it: the
 * card's summary (cardSummaryOf: the result under a line's words, never those words), unless one of
 * the node's answers there (or its first post) holds those words. Pure.
 */
export function earlierResultOf(t: Pick<OrgThread, 'reply' | 'replyAt' | 'wordsOver' | 'messages' | 'opener'>): string | undefined {
  const said = cardSummaryOf(t);
  if (!said) return undefined;
  const key = flat(said);
  const shown = [t.opener?.text, ...t.messages.map((m) => m.answer?.text)].some((x) => !!x && flat(x).includes(key));
  return shown ? undefined : said;
}

/**
 * `summary` with `earlier` (earlierResultOf `t`) under it as withEarlier writes it; the result a
 * status line's words went above (heldResult) is kept whole when it fits, as that card showed it. Pure.
 */
export function withEarlierOf(summary: string, t: Pick<OrgThread, 'reply' | 'replyAt' | 'wordsOver'>, earlier: string, max: number): string {
  return (heldResult(t) === earlier ? withEarlierWhole(summary, earlier, max) : null) ?? withEarlier(summary, earlier, max);
}
