/**
 * A decision pointer that names a card: `same_as: th-...`, or a task id whose card asks the writer's
 * words or names the writer. The card may be on any node's Threads (an Org node's too, which
 * thread-held-decision.ts never reads). The pointer keeps the card's id, so whether it still asks,
 * whether he answered, and what the writer is told are all read from that one card. Pure.
 *
 * A holder may file its card again, and the id then names it no more (2026-12-24: the task that waited
 * on such a card was told that it had changed, or its own question was back in front of him):
 *  - merged into another card of the list: `was` names the old id, so a pointer to it is one to the card
 *    that has it now (cardNow, pointerNow, pointsAtCard: the only readers of the stored id,
 *    tests/core/card-pointer-id-guard.test.ts);
 *  - closed and written anew, or asked again on the card in other words: nothing links the two. The cards
 *    that may ask it now (askedInstead) are read by meaning first (sessions/owner-reask.ts).
 */
import { isDecisionId, oneDecision } from '../ask-decision.js';
import { askKey, type RelativeAsk } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import { isSignInCard } from '../human-inbox/sign-in-card.js';
import { threadIdNow, type OrgThread, type ThreadMessage } from './threads-model.js';
import { asksHim, decisionsAsked, inNeeds } from './ask-alike.js';
import { shownAskId } from './ask-id-words.js';
import { askThreadsServed } from './ask-threads.js';
import { answeredAsksOn, picksNone } from './his-answers.js';
import { answeredAsk, headsOf } from './same-question.js';
import { answeredInBox, decisionNamedOn, repliesToDecision } from './thread-picked.js';
import { answeredByHim, askStands, decisionSettled, requestOn, validReplies, wasQuestion, type ThreadReply } from './thread-requests.js';
import { threadAskText } from './thread-view.js';
import { askedAt, askingCard, asQuestion } from './kept-served.js';

export type DecisionPointer = NonNullable<StatusReport['decision_owner']>;
/**
 * A resolved pointer's ask; `card`: the card it is, which the stored pointer keeps, and `since`: when that
 * card was put before him. `choices`: every card of an Org node that may ask it now, this one first (askedInstead).
 */
export type PointedAsk = RelativeAsk & { card?: string; since?: string; choices?: PointedAsk[] };

/** The words of one question: of a card as it asks it (askingCard, decisionsAsked), or of one that asks nothing any more. */
const cardWords = (t: OrgThread): string => threadAskText(t)?.trim() || t.title;
const cardDecisionIdOf = (t: Omit<OrgThread, 'messages'>): string | undefined => { const id = shownAskId(t); return isDecisionId(id) ? id : undefined; };

/**
 * The card is a place that asks him now: a pointer may be bound to it, and every list of such cards
 * takes this rule. Once he replied there, that decision is over (2026-12-23, his words: a reply ends
 * it, a new ask is a new one). The sign-in card is one too: a list may leave it out only where it names
 * the letters that card shows (sessions/letter-pointer.ts, tests/core/sign-in-card-lists-guard.test.ts).
 */
export const cardStillAsks = (card: OrgThread): boolean => asksHim(card);

/** The cards of `owner` that wait on him (never one of its threads he does not see). */
export function openCardsOf(owner: Task, rows: readonly OrgThread[]): OrgThread[] {
  return askThreadsServed(owner, rows).filter(cardStillAsks);
}

/** The card whose question is `hint` in other words, as it asks that one, and the open cards that name `asker`. */
export function cardsFor(cards: readonly OrgThread[], asker: string, hint: string | undefined): { words?: OrgThread; naming: OrgThread[] } {
  return {
    words: hint ? cards.flatMap(decisionsAsked).find((c) => oneDecision({ ask: cardWords(c) }, { ask: hint })) : undefined,
    naming: cards.filter((c) => c.tasks?.includes(asker)),
  };
}

/** The card `threadId` names on this list now: itself, or the one a merge put it under (threads-model.ts threadIdNow). */
export function cardNow(rows: readonly OrgThread[], threadId: string): OrgThread | undefined {
  const id = threadIdNow({ threads: rows as OrgThread[] }, threadId);
  return rows.find((t) => t.id === id);
}

/** Whether the pointer names the card `threadId` of `node`, by the ids both have now. */
export function pointsAtCard(ref: DecisionPointer | undefined, node: string, threadId: string, rows: readonly OrgThread[]): boolean {
  return !!ref?.thread && ref.taskId === node && threadIdNow({ threads: rows as OrgThread[] }, ref.thread) === threadIdNow({ threads: rows as OrgThread[] }, threadId);
}

type MergeRecord = OrgThread & { mergedInto: NonNullable<OrgThread['mergedInto']> };
/** The record a merge left of the card `id`, with where that went and when. */
const recordOf = (rows: readonly OrgThread[], id: string): MergeRecord | undefined => rows.find((t): t is MergeRecord => t.id === id && !!t.mergedInto);

/** Whether the card `threadId` was merged on, and each card it was by then still asked him as it went (`until`: the merges made up to that time). */
function askedAsItWent(rows: readonly OrgThread[], threadId: string, until: string): boolean {
  const seen = new Set<string>();
  for (let left = recordOf(rows, threadId); left && !seen.has(left.id) && left.mergedInto.at <= until; left = recordOf(rows, left.mergedInto.id)) {
    if (left.state !== 'needs') return false;
    seen.add(left.id);
  }
  return seen.size > 0;
}

/**
 * Whether `card`, which `threadId` names now (cardNow), asks him what the card of that id asked: it is that
 * card, or each card on the way still asked him when it was merged on and the one it went into asked nothing
 * anew since. A question put in place of another on a card that waits all along moves no time but
 * `updatedAt`, so a card written since counts only by the decision id both have. What no record tells
 * is no (2026-12-25, a review: a settled card was merged into one that asks another matter, and a task that
 * named the old id was told his answer to that one).
 */
export function askedOnThrough(rows: readonly OrgThread[], threadId: string, card: OrgThread): boolean {
  const seen = new Set<string>();
  for (let id = threadId; id !== card.id;) {
    const left = recordOf(rows, id);
    if (!left || left.state !== 'needs' || seen.has(id)) return false;
    seen.add(id);
    const { id: to, at } = left.mergedInto;
    // As it stood when it went on itself, which only a merge that can be taken back keeps.
    const into = to === card.id ? card : recordOf(rows, to)?.mergeKept?.from;
    if (!into) return false;
    const was = left.mergeKept && cardDecisionIdOf(left.mergeKept.from);
    if (!(was && was === cardDecisionIdOf(into)) && (into.updatedAt > at || (into.needsAt ?? '') > at)) return false;
    id = to;
  }
  return true;
}

/**
 * The pointer by the id its card has now, when the card it was merged into carries the pointed decision on:
 * it asks him that, or he replied to that there since the merge (words that name no decision only when they
 * ended that question by the card's own record, or the old card, and each it was by then, still asked as it went, which their records keep). Else as it is stored: the words from
 * before the merge are read from what the old card left (sessions/card-end.ts), and another question of
 * the kept card is read by meaning first (askedInstead). A split takes the question to a card of its own: it is that one (splitOut).
 */
export function pointerNow(ref: DecisionPointer, rows: readonly OrgThread[]): DecisionPointer {
  const card = ref.thread ? cardNow(rows, ref.thread) : undefined;
  if (!card || asksPointed(card, ref)) return !card || card.id === ref.thread ? ref : { ...ref, thread: card.id };
  const out = splitOut(rows, card, ref);
  if (out) return { ...ref, thread: out.id };
  if (card.id === ref.thread) return ref;
  const joined = card.wasBy?.[ref.thread!]?.at;
  const replied = (): boolean => !!joined && hisRepliesSince(card, { ...ref, at: ref.at && ref.at > joined ? ref.at : joined })
    .some((m) => askedAsItWent(rows, ref.thread!, m.at) || (!!ref.decisionId && m.answers?.ask_id?.toLowerCase() === ref.decisionId.toLowerCase()) || endedPointed(card, ref, m));
  return replied() ? { ...ref, thread: card.id } : ref;
}

/**
 * The card a split put the pointed question on, by its id for certain: `card` holds it no more, and the question says it was there
 * (ThreadReply.was). 2026-12-27: of two decisions merged on one card one was split out again, and the task that waited on it was
 * said to wait on the one that stayed.
 */
function splitOut(rows: readonly OrgThread[], card: OrgThread, ref: DecisionPointer): OrgThread | undefined {
  const id = ref.decisionId?.toLowerCase();
  // Over the hundreds a node keeps: the stored questions alone are looked at.
  const holds = (t: OrgThread): ThreadReply | undefined => {
    for (const h of [t.opener, ...t.messages]) for (const r of (Array.isArray(h?.replies) ? h.replies : []) as ThreadReply[]) if (r?.kind === 'ask' && !r.askIdAlike && r.askId?.toLowerCase() === id) return r;
    return undefined;
  };
  if (!id || holds(card)) return undefined;
  return rows.find((t) => { const r = t.id === card.id || t.movedTo || t.mergedInto ? undefined : holds(t); return !!r?.was && wasOn(card, r); });
}

/** One turn files the new card and closes the old one in either order. */
const SAME_TURN_MS = 10 * 60_000;
/** A card filed later than this after the old one ended is another matter: the ask that is his by then stays, and two asks of one decision are the standing pass's (sessions/standing-asks.ts). */
const REFILED_MS = 60 * 60_000;

/**
 * When `card`, which asks him no more, stopped waiting on him. No write keeps that time, so it is the first
 * thing the card shows since it last asked: his reply, a state its status line moved, the words it was settled
 * with. A close is the end of one that asked till then, and of one that shows nothing else (2026-12-25,
 * a review: a card settled for days was closed, and a question long back on him was hidden again).
 */
function stoppedAskingAt(card: OrgThread): string {
  const closed = card.closed?.at;
  if (closed && card.state === 'needs') return closed;
  const asked = card.needsAt ?? card.createdAt;
  const shown = [card.messages.find((m) => repliesToDecision(card, m) && m.at > asked)?.at, card.lineState, card.replyAt]
    .filter((x): x is string => !!x && x > asked && (!closed || x <= closed)).sort();
  return shown[0] ?? closed ?? card.updatedAt;
}

/** Every card put before him as `card` ended or soon after, whatever it is now, the newest first. None while `card` asks him, or while its task has his words. */
function filedAfter(rows: readonly OrgThread[], card: OrgThread): OrgThread[] {
  if (card.movedTo || card.mergedInto || (!card.closed && (asksHim(card) || card.state === 'new' || card.state === 'working'))) return [];
  const end = Date.parse(stoppedAskingAt(card));
  if (Number.isNaN(end)) return [];
  const [from, to] = [end - SAME_TURN_MS, end + REFILED_MS].map((ms) => new Date(ms).toISOString()) as [string, string];
  const inside = (at: string | undefined): boolean => !!at && at >= from && at <= to;
  // On the status path, for every task that waits on an ended card, over the hundreds a node keeps: which question a card asks is read of those alone that asked one in that time, once each.
  const near = (t: OrgThread): boolean => inside(t.needsAt ?? t.createdAt) || [t.opener, ...t.messages].some((h) => !!h && Array.isArray(h.replies) && h.replies.some((r) => r?.kind === 'ask' && inside(r.at)));
  return rows.filter((t) => t.id !== card.id && near(t)).map((t) => ({ t, since: askedAt(t) ?? t.createdAt })).filter(({ since }) => inside(since))
    .sort((a, b) => b.since.localeCompare(a.since)).map(({ t }) => t);
}

/** The open cards that may be `card` filed again (filedAfter). */
export const filedInstead = (rows: readonly OrgThread[], card: OrgThread): OrgThread[] => filedAfter(rows, card).filter(asksHim);

/** The cards that may have been the pointed one filed again and ask him no more: he may have answered the decision there. */
export function endedInstead(owner: Task, rows: readonly OrgThread[], ref: DecisionPointer): OrgThread[] {
  const served = askThreadsServed(owner, rows);
  const card = ref.thread ? cardNow(served, ref.thread) : undefined;
  return card ? filedAfter(served, card).filter((t) => !!t.needsAt && !asksHim(t) && !t.movedTo && !t.mergedInto && !t.askOwner) : [];
}

/**
 * What an Org node may ask now in place of the pointed decision, read by nobody yet: every decision the card itself waits on him for, else those of the cards filed instead of it.
 * Never for the sign-in card: Walnut alone writes it, one question all along (sameAsPointed), and its end is told as its letter's (sessions/letter-answered.ts).
 */
export function askedInstead(owner: Task, rows: readonly OrgThread[], ref: DecisionPointer): PointedAsk[] {
  const served = askThreadsServed(owner, rows);
  const card = ref.thread ? cardNow(served, ref.thread) : undefined;
  if (!card || isSignInCard(card) || owner.phase === 'COMPLETE' || owner.status === 'done') return [];
  return (asksHim(card) ? [card] : filedInstead(served, card)).flatMap(decisionsAsked).map((c) => cardAsk(owner, c));
}

/** A card as the fold reads a shown ask: the decision that waits on it (kept-served.ts), never what its agent said since. */
export function cardAsk(owner: Task, of: OrgThread): PointedAsk {
  const card = askingCard(of) ?? of;
  const id = cardDecisionIdOf(card);
  return { id: owner.id, title: owner.title, ask: cardWords(card), card: card.id, ...(card.needsAt ? { since: card.needsAt } : {}), ...(id ? { decision: { id, key: id } } : {}) };
}

/** The pointer stored for a resolved ask; `at`: when it was set, so his words since then are his reply to it (a pointer to a task from before 2026-12-24 has none). */
export function pointerTo(owner: PointedAsk, at: string = new Date().toISOString()): DecisionPointer {
  return {
    taskId: owner.id, ...(owner.decision?.id ? { decisionId: owner.decision.id } : {}), askKey: askKey(owner.ask),
    ...(owner.card ? { thread: owner.card } : {}), at,
  };
}

/** The card as it reads beside the ask `a` of it (cardAsk): as it asks that one, for the words it was put with. */
export const cardAsking = (card: OrgThread, a: Pick<PointedAsk, 'ask'>): OrgThread => decisionsAsked(card).find((as) => cardWords(as) === a.ask) ?? card;

type Numbered = Parameters<typeof requestOn>[0];
/** One question stored on a card: the message that asks it, what that stands under, and the card as it asks it. */
interface StoredQuestion { r: ThreadReply; under: Numbered; as: OrgThread }
/** Each question stored on the card, ended or taken back too, the newest first. */
const questionsOn = (card: OrgThread): StoredQuestion[] => [card.opener, ...card.messages]
  .flatMap((h) => (h ? validReplies(h.replies).filter(wasQuestion).map((r) => ({ r, under: h as Numbered, as: asQuestion(card, r) })) : []))
  .sort((a, b) => b.r.at.localeCompare(a.r.at));
/** The card as it asked each question stored on it, ended or not, the newest first. */
const everAsked = (card: OrgThread): OrgThread[] => questionsOn(card).filter(({ r }) => r.kind === 'ask').map(({ as }) => as);

/** Whether the card asked `ask` at some time: in what it says now, or in a question stored on it. */
export const onceAsked = (card: OrgThread, ask: string): boolean => [card, ...everAsked(card)].some((as) => askKey(cardWords(as)) === askKey(ask));

/** The card as it asks him the pointed decision now, among all it waits on him for; undefined when that one is over, whatever else it asks. */
function asksPointed(card: OrgThread, ref: DecisionPointer): OrgThread | undefined {
  if (!asksHim(card)) return undefined;
  if (isSignInCard(card)) return card;
  const asked = decisionsAsked(card);
  // A pointer an older version set while the card kept its question took the key of what the agent said since.
  return asked.find((as) => isPointed(as, ref)) ?? (!ref.decisionId && !card.ask?.trim() && isPointed(card, ref) ? asked[0] : undefined);
}

const isPointed = (card: OrgThread, ref: DecisionPointer): boolean => (!!ref.decisionId && cardDecisionIdOf(card)?.toLowerCase() === ref.decisionId.toLowerCase()) || askKey(cardWords(card)) === ref.askKey;

/**
 * Whether the card asks the very decision the pointer was set on: the same id, or the same words. A
 * card he wrote on that asks the same thing again gets a new id (thread-popup-rules.ts
 * keepThreadDecisions), so another id under the same words is that decision asked again. The sign-in
 * card's words are Walnut's, written again as the time passes: one question all along.
 */
function sameAsPointed(card: OrgThread, ref: DecisionPointer): boolean {
  // While it asks him, what it asks says so: an answered card keeps the id of the question he answered beside one it left open.
  return isSignInCard(card) || (asksHim(card) ? !!asksPointed(card, ref) : isPointed(card, ref));
}

/**
 * Whether the card asks another question than the pointed one by now: it holds another decision id or
 * an `ask` of its own, or it was put before him again since the pointer was set. A summary alone that
 * reads otherwise (a settle's "Bark it is.") is no new question.
 */
export function goneOn(of: OrgThread, ref: DecisionPointer): boolean {
  if (sameAsPointed(of, ref)) return false;
  const card = askingCard(of) ?? of;
  return !!card.ask?.trim() || (card.needsAt ?? '') > (ref.at ?? '') || (!!ref.decisionId && !!cardDecisionIdOf(card));
}

/**
 * His words on the card since the pointer was set, to the pointed decision, oldest first: a choice,
 * an answer in words, a question back or a "later" alike, since any reply of his ends that decision
 * (the pointing task reads them and judges what they decide). A card may ask several decisions, so
 * each reply is judged by the question it answered (answersPointed), never by what the card asks now.
 */
export function hisRepliesSince(card: OrgThread, ref: DecisionPointer): ThreadMessage[] {
  const his = card.messages.filter((m) => repliesToDecision(card, m) && (!ref.at || m.at >= ref.at));
  return his.length ? his.filter(isSignInCard(card) ? (m) => onSignIn(card, ref, m) : answersPointed(card, ref)) : [];
}

/** The sign-in card asks one question all along, under whatever id it has by now. */
const onSignIn = (card: OrgThread, ref: DecisionPointer, m: ThreadMessage): boolean => {
  const id = decisionNamedOn(card, m)?.toLowerCase();
  return !isDecisionId(id) || !ref.decisionId || id === ref.decisionId.toLowerCase() || id === cardDecisionIdOf(card)?.toLowerCase();
};

/** The question his words `m` are to, by its id: the one he answered or picked again, else the one he had before him as he wrote (same-question.ts). What his words took off a card that showed its task's question may be an older decision's id, so that names none. */
const namedBy = (card: OrgThread, m: ThreadMessage): string | undefined => (decisionNamedOn(card, m) ?? (m.onQuestion || !m.took?.state ? answeredAsk(m) : undefined))?.toLowerCase();

/** `r` was asked on `card`, or came to it by a merge. Not where a card merged on is read as it left (sessions/card-end.ts): his words went on with it, and hold questions other cards brought there since. */
function wasOn(card: OrgThread, r: ThreadReply): boolean {
  if (!r.was) return true;
  for (let from: ThreadReply['was'] = r.was; from; from = from.was) if (from.thread === card.id || card.wasBy?.[from.thread]) return true;
  return false;
}

/** He answered `r` by `m`, as the card's record of that question says: the time of both. */
const endedWith = (r: ThreadReply, m: ThreadMessage): boolean => answeredByHim(r) && r.acted!.at === m.at;
/** `m` ended the pointed question itself, by its id (by its words where the pointer has none). */
const endedPointed = (card: OrgThread, ref: DecisionPointer, m: ThreadMessage): boolean =>
  questionsOn(card).some(({ r, as }) => endedWith(r, m) && (ref.decisionId ? cardDecisionIdOf(as)?.toLowerCase() === ref.decisionId.toLowerCase() : isPointed(as, ref)));

/**
 * Whether a reply of his on the card is to the pointed decision (2026-12-27, a review: a card held two, he
 * pressed "Yes" on one, and the task that waited on the other was told that this ended its own):
 *  - it names it: by its id, or by the id of a question put in the same words, which is that decision asked
 *    again, unless the pointed one still waits beside it;
 *  - it names none, and the card's record says it ended that question (the time of both, `acted.at`);
 *  - it names none, that question no longer waited or the card keeps no record of it, no other question waited
 *    there as he wrote, and he wrote in no other Request of the card. Which question such words answer is
 *    not certain once the card holds another, so they are no answer then (2026-12-24, goneOn).
 * Words that a question marked as left open (undecided.ts) outlived answered it not: it waited on him after them.
 */
function answersPointed(card: OrgThread, ref: DecisionPointer): (m: ThreadMessage) => boolean {
  const open = card.closed ? { ...card, closed: undefined } : card, own = ref.decisionId?.toLowerCase();
  const all = questionsOn(card), shows = asksPointed(open, ref);
  const its = all.filter((q) => isPointed(q.as, ref) || (!!shows && shows !== open && q.r.at === shows.needsAt && q.r.askId === shows.askId));
  const others = all.filter((q) => !its.includes(q) && wasOn(card, q.r));
  const holds = !goneOn(card, ref), known = its.length > 0 || isPointed(card, ref);
  /** Asked again under one id, only the last wording waits. */
  const waits = (q: StoredQuestion, by: string): boolean => askStands(q.r, open) && !all.some((x) => x !== q && !!x.r.askId && x.r.askId === q.r.askId && x.r.at > q.r.at && x.r.at <= by);
  const has = (q: StoredQuestion, id: string): boolean => q.r.askId?.toLowerCase() === id;
  /** Whether the question of the id `id` is the pointed one; undefined: nothing on the card tells. */
  const named = (m: ThreadMessage, id: string): boolean | undefined => {
    if (id === own) return true;
    const q = all.find((x) => has(x, id) && x.r.at <= m.at) ?? all.find((x) => has(x, id));
    if (q ? its.includes(q) : card.askId?.toLowerCase() === id && isPointed(card, ref)) return !own || !its.some((x) => has(x, own) && x.r.at <= m.at && waits(x, m.at));
    // An id the card gave itself, on words it says no more, or one it does not know, tells a pointer with no id nothing.
    return q || (isDecisionId(id) && (!!own || card.askId?.toLowerCase() === id)) ? false : undefined;
  };
  const alone = (m: ThreadMessage): boolean => {
    const waiting = new Set(others.filter(({ r }) => r.kind === 'ask' && r.at <= m.at && (decisionSettled(r) ? r.acted!.at >= m.at : askStands(r, open))).map(({ r }) => r.askId ?? r.at));
    if (inNeeds(open) && !isPointed(open, ref) && shows !== open && (open.needsAt ?? '') <= m.at) waiting.add(open.askId ?? open.needsAt ?? '');
    // A pointer with no id, set on words the card says no more: the one question there is its own.
    return waiting.size <= (known || own ? 0 : 1);
  };
  /** Certain to be to it: it names it, was filed on it, or ended it. */
  const sure = (m: ThreadMessage): boolean => { const id = namedBy(card, m); return (!!id && !!named(m, id)) || its.some((q) => endedWith(q.r, m)); };
  return (m) => {
    // Answered in its own field, it is to that question and to no other, whatever else the card asked him then.
    const field = answeredInBox(card, m);
    if (field && !field.askId) return its.some(({ r }) => r.name === field.name && r.at === field.at);
    const id = namedBy(card, m), by = id ? named(m, id) : undefined;
    // What he only had before him as he wrote tells which question his words are not to; the rest is read below.
    if (by === false || (by && decisionNamedOn(card, m))) return by;
    if (its.some((q) => endedWith(q.r, m))) return true;
    const before = its.filter((q) => q.r.at <= m.at);
    // Marked as left open (undecided.ts), it is ended by the words the card says ended it, and by none before them.
    const outlived = ({ r }: StoredQuestion): boolean => !!r.undecided && (!decisionSettled(r) || (answeredByHim(r) && r.acted!.at > m.at));
    if (m.inBox || before.some(outlived)) return false;
    return holds && alone(m) && !(before.length > 0 && before.every((q) => inOtherRequest(card, q, m, sure)));
  };
}

/**
 * He wrote `m` in another Request of the card than the one that asks `q`. What he types at the foot of a card gets
 * a number of its own, so a number alone is no other Request: that is one he had there before his first reply to `q`,
 * or one the agent gave a title (ThreadMessage.asks). `sure`: a message is a reply to `q` for certain.
 */
function inOtherRequest(card: OrgThread, q: StoredQuestion, m: ThreadMessage, sure: (m: ThreadMessage) => boolean): boolean {
  const heads = headsOf(card.messages);
  const firstOf = (x: Numbered): ThreadMessage | undefined => {
    const on = requestOn(x), first = on && card.messages.find((y) => !y.reactsTo && y.req === on.req && y.reqNode === on.reqNode);
    return first && (card.messages.find((y) => y.id === heads.get(first.id)) ?? first);
  };
  const first = firstOf(m);
  if (!first || first === firstOf(q.under) || (requestOn(m)?.req === requestOn(q.under)?.req && requestOn(m)?.reqNode === requestOn(q.under)?.reqNode)) return false;
  if (card.messages.some((x) => !!x.asks && firstOf(x) === first)) return true;
  if (first === m) return false;
  const over = q.r.acted?.at ?? card.messages.find((x) => repliesToDecision(card, x) && sure(x))?.at;
  return !over || first.at < over;
}

/**
 * Whether one of those replies is to the pointed decision for certain: it names it. One that names none
 * may be about what the card is about by then, and nothing on the card tells: an answered card keeps the
 * id of what it asked while it goes on to another matter, and a merge brings words of another card.
 */
export const repliesToPointed = (card: OrgThread, ref: DecisionPointer, m: ThreadMessage): boolean =>
  !!ref.decisionId && decisionNamedOn(card, m)?.toLowerCase() === ref.decisionId.toLowerCase();

/** hisRepliesSince as the words alone. */
export const hisAnswersSince = (card: OrgThread, ref: DecisionPointer): string[] =>
  hisRepliesSince(card, ref).map((m) => m.text.replace(/\s+/g, ' ').trim());

/**
 * He answered the pointed decision on the card since the pointer was set, as the one reader of his answers says
 * (his-answers.ts): words of his that pick none of its choices, or ask back, decide nothing past the card he wrote them on.
 */
const decidedThere = (card: OrgThread, ref: DecisionPointer): boolean => answeredAsksOn(card).some((a) => !picksNone(a) && (!ref.at || a.at >= ref.at)
  && ((!!ref.decisionId && a.decision.toLowerCase() === ref.decisionId.toLowerCase()) || askKey(a.ask) === ref.askKey));

/**
 * Where a pointer to a card stands: the card still asks that decision; else answered, when he
 * replied to it there since the pointer was set (hisAnswersSince), whatever it asks now or whether
 * it was closed; else nothing, and the writer's own ask comes back. A card out of his sight
 * (askThreadsServed) asks him nothing, but what he decided on it stays decided (2026-12-27: Threads were
 * turned off on the task above after he answered there, and the task below asked him that again).
 */
export function cardPointed(owner: Task, rows: readonly OrgThread[], stored: DecisionPointer): PointedAsk | undefined {
  const ref = pointerNow(stored, rows);
  const card = rows.find((t) => t.id === ref.thread);
  if (!card) return undefined;
  const seen = askThreadsServed(owner, [card]).length > 0;
  if (!(seen ? hisAnswersSince(card, ref).length : decidedThere(card, ref))) {
    const live = seen && owner.phase !== 'COMPLETE' && owner.status !== 'done' && !card.closed && !card.movedTo;
    // Told that the sign-in card was over: nothing tells it the next end, though the card opens again.
    const over = !!ref.told_at && isSignInCard(card);
    const asks = live && !over ? asksPointed(card, ref) : undefined;
    return asks && cardAsk(owner, asks);
  }
  // The decision the pointer was set on, never the card's next one.
  const { decision: _next, ...rest } = cardAsk(owner, everAsked(card).find((as) => isPointed(as, ref)) ?? card);
  return { ...rest, ...(ref.decisionId ? { decision: { id: ref.decisionId, key: ref.decisionId } } : {}), answered: true };
}
