/**
 * A decision pointer that names a card: `same_as: th-...`, or the id of a task with one card that lists the
 * writer (cardsFor). The card may be on any node's Threads (an Org node's too, which
 * thread-held-decision.ts never reads), another team's where the card has the writer on it (cardsFor, putQuestionOn). The pointer keeps the card's id, so whether it still asks,
 * whether he answered, and what the writer is told are all read from that one card. Pure.
 *
 * A holder may file its card again, and the id then names it no more. Without the rules below, a task that
 * waits on such a card is told that it changed, or its own question is shown to the user again:
 *  - merged into another card of the list: `was` names the old id, so a pointer to it is one to the card
 *    that has it now (cardNow, pointerNow, pointsAtCard: the only readers of the stored id,
 *    tests/core/card-pointer-id-guard.test.ts);
 *  - closed and written anew, or asked again on the card under another id in other words: nothing links the
 *    two, so the pointer holds nothing and the writer's own ask is on him.
 */
import { createHash } from 'node:crypto';
import { isDecisionId } from '../ask-decision.js';
import { type RelativeAsk, askedInWords, exactWords } from '../same-ask.js';
import type { StatusReport } from '../user-status.js';
import type { Task } from '../types.js';
import { isSignInCard } from '../human-inbox/sign-in-card.js';
import { threadIdNow, type OrgThread, type ThreadMessage } from './threads-model.js';
import { asksHim, decisionsAsked, inNeeds } from './ask-alike.js';
import { shownAskId } from './ask-id-words.js';
import { askThreadsServed } from './ask-threads.js';
import { answeredAsk, headsOf } from './same-question.js';
import { answeredInBox, answersDecision, decisionNamedOn, repliesToDecision } from './thread-picked.js';
import { answeredByHim, askStands, decisionSettled, requestOn, validReplies, wasQuestion, type ThreadReply } from './thread-requests.js';
import { oneWaitingAt } from './thread-held-decision.js';
import { threadAskText } from './thread-view.js';
import { askingCard, asQuestion } from './kept-served.js';

export type DecisionPointer = NonNullable<StatusReport['decision_owner']>;
/**
 * A resolved pointer's ask; `card`: the card it is, which the stored pointer keeps, and `since`: when that
 * card was put before him.
 */
export type PointedAsk = RelativeAsk & { card?: string; since?: string };

/** What a pointer keeps of a question on a card of another team: a digest of its words, so a record on the task holds none of them. */
export const askDigest = (ask: string): string => `#${createHash('sha256').update(exactWords(ask)).digest('hex').slice(0, 32)}`;
/** Whether `key`, the words a pointer keeps or their askDigest, is that of the question `ask`. */
export const isKeyOf = (key: string, ask: string): boolean => (key.startsWith('#') ? key === askDigest(ask) : askedInWords(ask, key));

/** The words of one question: of a card as it asks it (askingCard, decisionsAsked), or of one that asks nothing any more. */
const cardWords = (t: OrgThread): string => threadAskText(t)?.trim() || t.title;
const cardDecisionIdOf = (t: Omit<OrgThread, 'messages'>): string | undefined => { const id = shownAskId(t); return isDecisionId(id) ? id : undefined; };

/**
 * The card is a place that asks him now: a pointer may be bound to it, and every list of such cards
 * takes this rule. Once the user replied there, that decision is over: a reply ends it, and a new ask
 * is a new decision. The sign-in card is one too: a list may leave it out only where it names
 * the letters that card shows (sessions/letter-pointer.ts, tests/core/sign-in-card-lists-guard.test.ts).
 */
export const cardStillAsks = (card: OrgThread): boolean => asksHim(card);

/** The cards of `owner` that wait on him (never one of its threads he does not see). */
export function openCardsOf(owner: Task, rows: readonly OrgThread[]): OrgThread[] {
  return askThreadsServed(owner, rows).filter(cardStillAsks);
}

/**
 * The open cards (openCardsOf) whose `tasks` list `asker`, and `one`: the card a pointer means that names their task
 * alone, when a single one does. Nothing else picks a card: not its words, and not that it is the only open one, which
 * may ask about something else. The session then names the card by its id.
 */
export function cardsFor(cards: readonly OrgThread[], asker: string): { one?: OrgThread; naming: OrgThread[] } {
  const naming = cards.filter((c) => c.tasks?.includes(asker));
  return { one: naming.length === 1 ? naming[0] : undefined, naming };
}

/** `taskId` put up a question that waits on `card`, by the card's own record of who wrote it: its card for that decision, also on another team's Threads and where the card lists it not. */
export function putQuestionOn(card: OrgThread, taskId: string): boolean {
  const by = `task:${taskId}`;
  return (cardStillAsks(card) && card.reply_by === by) || questionsOn(card).some(({ r }) => r.kind === 'ask' && r.by === by && askStands(r, card));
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
 * the kept card is not the pointed one. A split takes the question to a card of its own: it is that one (splitOut).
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

/** A card as the fold reads a shown ask: the decision that waits on it (kept-served.ts), never what its agent said since. */
export function cardAsk(owner: Task, of: OrgThread): PointedAsk {
  const card = askingCard(of) ?? of;
  const id = cardDecisionIdOf(card);
  return { id: owner.id, title: owner.title, ask: cardWords(card), card: card.id, ...(card.needsAt ? { since: card.needsAt } : {}), ...(id ? { decision: { id, key: id } } : {}) };
}

/** The pointer stored for a resolved ask, with no word of one of another team (`elsewhere`); `at`: when it was set, so his words since then are his reply to it (a pointer to a task from before 2026-12-24 has none). */
export function pointerTo(owner: PointedAsk, at: string = new Date().toISOString()): DecisionPointer {
  return {
    taskId: owner.id, ...(owner.decision?.id ? { decisionId: owner.decision.id } : {}), askKey: owner.elsewhere ? askDigest(owner.ask) : exactWords(owner.ask),
    ...(owner.card ? { thread: owner.card } : {}), at,
  };
}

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
export const onceAsked = (card: OrgThread, ask: string): boolean => [card, ...everAsked(card)].some((as) => askedInWords(cardWords(as), ask));

/** The card as it asks him the pointed decision now, among all it waits on him for; undefined when that one is over, whatever else it asks. */
function asksPointed(card: OrgThread, ref: DecisionPointer): OrgThread | undefined {
  if (!asksHim(card)) return undefined;
  if (isSignInCard(card)) return card;
  const asked = decisionsAsked(card), is = pointedOn(card, ref);
  // A pointer an older version set while the card kept its question took the key of what the agent said since.
  return asked.find(is) ?? (!ref.decisionId && !card.ask?.trim() && isPointed(card, ref) ? asked[0] : undefined);
}

const isPointed = (card: OrgThread, ref: DecisionPointer): boolean => (!!ref.decisionId && cardDecisionIdOf(card)?.toLowerCase() === ref.decisionId.toLowerCase()) || isKeyOf(ref.askKey, cardWords(card));

/**
 * isPointed for the questions of `card`, each as the card asks it. A pointer with no id whose words are no question's of this card was
 * set by an older Walnut, which kept only some of them. Then the times tell: it is of the one question that waited here as it was set, by the questions' own records (oneWaitingAt). With no record, the card's
 * times do: put before him by then, and not written since but for his own reply to it, before its agent wrote there anew.
 */
function pointedOn(card: OrgThread, ref: DecisionPointer): (as: OrgThread) => boolean {
  const { at } = ref, byWords = (as: OrgThread): boolean => isPointed(as, ref);
  if (ref.decisionId || !at || [card, ...everAsked(card)].some(byWords)) return byWords;
  const all = questionsOn(card).filter(({ r }) => r.kind === 'ask');
  if (all.length) {
    // Asked again under one id by then, it is one question, in its last words.
    const last = all.filter(({ r }, i) => !(r.acted && r.acted.at < at) && !all.some((x, j) => j < i && !!r.askId && x.r.askId === r.askId && x.r.at <= at));
    const one = oneWaitingAt(last, at, ({ r }) => r.at)?.r;
    return (as) => !!one && (one.askId && as.askId ? one.askId === as.askId : one.at === as.needsAt);
  }
  const writtenAt = card.replyAt ?? '', waited = (card.needsAt ?? card.createdAt) <= at && (card.updatedAt <= at || card.messages.some((m) => m.at >= at && !(writtenAt > at && writtenAt <= m.at) && repliesToDecision(card, m)));
  return () => waited;
}

/**
 * Whether the card asks the very decision the pointer was set on: the same id, or the same words. A
 * card he wrote on that asks the same thing again gets a new id (thread-popup-rules.ts
 * keepThreadDecisions), so another id under the same words is that decision asked again. The sign-in
 * card's words are Walnut's, written again as the time passes: one question all along.
 */
function sameAsPointed(card: OrgThread, ref: DecisionPointer): boolean {
  // While it asks him, what it asks says so: an answered card keeps the id of the question he answered beside one it left open.
  return isSignInCard(card) || (asksHim(card) ? !!asksPointed(card, ref) : pointedOn(card, ref)(card));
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
const endedPointed = (card: OrgThread, ref: DecisionPointer, m: ThreadMessage): boolean => {
  const is = pointedOn(card, ref);
  return questionsOn(card).some(({ r, as }) => endedWith(r, m) && (ref.decisionId ? cardDecisionIdOf(as)?.toLowerCase() === ref.decisionId.toLowerCase() : is(as)));
};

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
  const all = questionsOn(card), shows = asksPointed(open, ref), is = pointedOn(card, ref);
  const its = all.filter((q) => is(q.as) || (!!shows && shows !== open && q.r.at === shows.needsAt && q.r.askId === shows.askId));
  const others = all.filter((q) => !its.includes(q) && wasOn(card, q.r));
  const holds = !goneOn(card, ref), known = its.length > 0 || is(card);
  /** Asked again under one id, only the last wording waits. */
  const waits = (q: StoredQuestion, by: string): boolean => askStands(q.r, open) && !all.some((x) => x !== q && !!x.r.askId && x.r.askId === q.r.askId && x.r.at > q.r.at && x.r.at <= by);
  const has = (q: StoredQuestion, id: string): boolean => q.r.askId?.toLowerCase() === id;
  /** Whether the question of the id `id` is the pointed one; undefined: nothing on the card tells. */
  const named = (m: ThreadMessage, id: string): boolean | undefined => {
    if (id === own) return true;
    const q = all.find((x) => has(x, id) && x.r.at <= m.at) ?? all.find((x) => has(x, id));
    if (q ? its.includes(q) : card.askId?.toLowerCase() === id && is(card)) return !own || !its.some((x) => has(x, own) && x.r.at <= m.at && waits(x, m.at));
    // An id the card gave itself, on words it says no more, or one it does not know, tells a pointer with no id nothing.
    return q || (isDecisionId(id) && (!!own || card.askId?.toLowerCase() === id)) ? false : undefined;
  };
  const alone = (m: ThreadMessage): boolean => {
    const waiting = new Set(others.filter(({ r }) => r.kind === 'ask' && r.at <= m.at && (decisionSettled(r) ? r.acted!.at >= m.at : askStands(r, open))).map(({ r }) => r.askId ?? r.at));
    if (inNeeds(open) && !is(open) && shows !== open && (open.needsAt ?? '') <= m.at) waiting.add(open.askId ?? open.needsAt ?? '');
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
    // It ended this one, beside another of its Request that it names.
    if (by === false && (m.re || m.chose) && !m.repick && its.some((q) => endedWith(q.r, m))) return true;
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
  !!ref.decisionId && answersDecision(card, m, ref.decisionId);

/** hisRepliesSince as the words alone. */
export const hisAnswersSince = (card: OrgThread, ref: DecisionPointer): string[] =>
  hisRepliesSince(card, ref).map((m) => m.text.replace(/\s+/g, ' ').trim());

/**
 * Where a pointer to a card stands: the card still asks that decision; else answered, when he
 * replied to it there since the pointer was set (hisAnswersSince), whatever it asks now or whether
 * it was closed; else nothing, and the writer's own ask comes back. A card out of his sight
 * (askThreadsServed) asks him nothing, but his reply on it counts as it does on one he sees (2026-12-27:
 * Threads were turned off on the task above after he answered there, and the task below asked him that
 * again). One rule for both: the task was told his words, and whether they decide it is its own to read.
 */
export function cardPointed(owner: Task, rows: readonly OrgThread[], stored: DecisionPointer): PointedAsk | undefined {
  const ref = pointerNow(stored, rows);
  const card = rows.find((t) => t.id === ref.thread);
  if (!card) return undefined;
  const seen = askThreadsServed(owner, [card]).length > 0;
  if (!hisAnswersSince(card, ref).length) {
    const live = seen && owner.phase !== 'COMPLETE' && owner.status !== 'done' && !card.closed && !card.movedTo;
    // Told that the sign-in card was over: nothing tells it the next end, though the card opens again.
    const over = !!ref.told_at && isSignInCard(card);
    const asks = live && !over ? asksPointed(card, ref) : undefined;
    return asks && cardAsk(owner, asks);
  }
  // The decision the pointer was set on, never the card's next one.
  const { decision: _next, ...rest } = cardAsk(owner, everAsked(card).find(pointedOn(card, ref)) ?? card);
  return { ...rest, ...(ref.decisionId ? { decision: { id: ref.decisionId, key: ref.decisionId } } : {}), answered: true };
}
