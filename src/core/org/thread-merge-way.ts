/**
 * Which way two cards merge when each holds something to keep (threads-model.ts mergeThreads, the
 * one merge every door reaches: thread_update merge_into, a card line's merge=, Walnut's own checks).
 * 2026-12-14: the thread Walnut opened for a task's own question and a card in needs about the same
 * decision each refused to go under the other, and each refusal named the other way.
 *
 * The rule:
 *  - The card that waits on his decision stays: its card, its buttons and its decision id are what
 *    he sees. A decision is a card in needs (its `askId`, or the task's ask it names as its owner),
 *    the task's own question shown on it (its place `reportAsk`), a decision letter or a Board choice.
 *  - A merge never removes or hides a decision of his on a guess (2026-12-14 review 2: "Which day
 *    should the apple trees be pruned?" and "Which day should the hedge be trimmed?", both Monday or
 *    Tuesday, read as one by their words and one of them was gone). Two cards that both wait on him
 *    are ONE decision only when that is certain: a decision id agrees, or the caller says so in the
 *    same call (MergeOptions.sameDecision, thread_update `decision: "same"` with merge_into). Likeness
 *    of words or choices only picks which sentence a refusal uses (sameTaskDecision), never what goes.
 *  - The task's own question counts in every place it sits (ASK_PLACES): on the card Walnut opened for
 *    it, and on his request card the place rule put it on (2026-12-15: read only on the first, his
 *    request read as waiting on nothing, and his words were refused under the needs card either way).
 *  - One decision: a letter or a Board choice never moves; else his request holding the task's own
 *    question stays (his words and the task's ask stay where he wrote them; it keeps its own state and
 *    the other card's needs, that question, goes); else the older card stays, and of two opened
 *    at one time the first by id, so both directions give one answer. Neither waits: a card the node
 *    opened keeps its first post (his ask goes under it). The moving card's needs and the task's own
 *    question go onto the card that stays (carriedDecision); a needs that is the task's own question
 *    (certain, as above) is held once, as the task's ask (heldAsTaskAsk).
 *  - Not certain: no merge either way. The refusal says each card holds a decision and names both
 *    ways out: the same merge saying they are one decision (tried first: named only when it goes),
 *    or two cards (with the `supersedes` write when one ask replaces the other and that write goes).
 *    Two letters or two Board choices of different ids are two items of his for certain: the caller's
 *    word does not make them one (a card holds one letter and one choice; the second would be lost).
 *  - "A decision id agrees" is between ids of one kind and scope (DECISION_ID_KINDS): a Board choice
 *    is one only with a choice of the same Board and key, never with a letter or a task's decision
 *    whose text it happens to share.
 *  - An id Walnut gave a card because its words look like another question's (`askIdByWords`,
 *    ask-id-words.ts) agrees with nothing: it rests on likeness (2026-12-15: the hedge card got the
 *    apple question's id), so such a pair merges only when the caller says they are one.
 *
 * A refusal names a call only once that call was tried with the same rule (mergeThreads `trial`),
 * so a refused pair is never told to merge a way that is refused too. His words on a card beside a
 * card waiting on his decision (the join rule, thread-one-matter.ts joinRefusal) join it only with the
 * caller's word that they are about that decision (`decision: "same"`); both refusals of such a pair
 * name that merge (2026-12-15: his request card, the task's question taken off it, and the node's
 * needs card for that question were refused both ways, plain and stated, naming no call). Pure.
 */
import { isDecisionId, sameTaskDecision, type DecisionWords } from '../ask-decision.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { namedVerdict, writerTask } from './thread-named-verdict.js';
import { certainAskId } from './ask-id-words.js';
import { liveHeld } from './held-marks.js';
import { LEFT_OPEN_ARG } from './thread-agent-files-switch.js';

/**
 * Every reason a merge is refused, one registry (tests/core/org/thread-merge-way-guard.test.ts
 * enumerates the refusals in the source against it): a refusal added later with no case there fails it.
 */
export const MERGE_REFUSALS = [
  'same_thread', 'into_closed', 'from_closed', 'two_decisions', 'stays', 'join',
] as const;
export type MergeRefusal = typeof MERGE_REFUSALS[number];

type Kind = 'needs' | 'ask' | 'letter' | 'choice';
interface Waiting { kind: Kind; key?: DecisionKey; words?: DecisionWords }

/**
 * Every kind of decision id a card holds (2026-12-14 review 3: compared as plain text, two Board
 * choices of two Boards with one key read as one decision and the second was gone). An id is one
 * decision with another only between kinds ID_MATCHES pairs, by their whole key; its guard
 * (tests/core/org/thread-merge-id-kind-guard.test.ts) reads the kinds decisionKey gives from here.
 *  - card: the id a card gets each time it enters needs (`askId` `ak-`, thread-popup-rules.ts stampAskIds).
 *  - decision: a task's decision id (`ask-`, ask-decision.ts mintAskId): the task's own question on the
 *    card (`reportAsk.id`), the task's ask a needs card names (`askOwner.decision`), or the card's own
 *    `askId` once a report's id was put on it or one was minted for it (thread-popup-rules.ts).
 *  - letter: a decision letter's id (`lt-`, human-inbox/store.ts).
 *  - choice: a Board choice, its key scoped by its Board (`choice` board and id), also as a task's
 *    decision names it (`choice:<board>/<id>`, ask-decision.ts statusDecision).
 */
export const DECISION_ID_KINDS = ['card', 'decision', 'letter', 'choice'] as const;
export type DecisionIdKind = typeof DECISION_ID_KINDS[number];
/** The kinds an id of each kind may be one decision with: each only its own (the shape of an id gives its kind). */
export const ID_MATCHES: Readonly<Record<DecisionIdKind, readonly DecisionIdKind[]>> = {
  card: ['card'], decision: ['decision'], letter: ['letter'], choice: ['choice'],
};
/** A decision id with its kind; a Board choice's value is `<board>/<id>`. */
export interface DecisionKey { kind: DecisionIdKind; value: string }

/** A task's decision that is a Board choice (ask-decision.ts statusDecision). */
const CHOICE_DECISION = /^choice:([^/]+)\/(.+)$/;

/** The kind and key of the id `raw` read from the field `from` of a card (`board`: a choice's Board). Pure. */
export function decisionKey(from: 'askId' | 'owner' | 'report' | 'letter' | 'choice', raw: string | undefined, board?: string): DecisionKey | undefined {
  if (!raw) return undefined;
  if (from === 'letter') return { kind: 'letter', value: raw.toLowerCase() };
  if (from === 'choice') return { kind: 'choice', value: `${board ?? ''}/${raw}` };
  const choice = CHOICE_DECISION.exec(raw);
  if (choice) return { kind: 'choice', value: `${choice[1]}/${choice[2]}` };
  // Lowered before the check: isDecisionId is a type guard, so `raw` reads as never where it fails.
  const value = raw.toLowerCase();
  if (from === 'askId' && !isDecisionId(raw)) return { kind: 'card', value };
  return { kind: 'decision', value };
}

/** One decision by its id: kinds that may match, the same key (a Board's choice keys as written). */
export const sameKey = (a: DecisionKey | undefined, b: DecisionKey | undefined): boolean =>
  !!a && !!b && ID_MATCHES[a.kind].includes(b.kind) && a.value === b.value;

const ASKS: ReadonlySet<Kind> = new Set(['needs', 'ask']);

/**
 * Every place a task's own question sits on a card (each is written by thread-report-ask.ts askPlaceOf;
 * tests/core/org/thread-merge-way-guard.test.ts reads its writers from the source against this list,
 * and tests/e2e/thread-merge-deadlock.test.ts runs every case for each):
 *  - ask_thread: the card Walnut opened for it (`askThread`: threads-store.ts openAskThreadIn, and
 *    thread-report-ask.ts ownAskThreadAgain);
 *  - his_request: an open card of the task the place rule put it on (thread-report-ask.ts placeAsk: the
 *    card the status answer names, the one his newest message is on, the only open one), most often
 *    his own request (2026-12-15: a replay met it, and no merge of it with a needs card went either way).
 */
export const ASK_PLACES = ['ask_thread', 'his_request'] as const;
export type AskPlace = typeof ASK_PLACES[number];

/** Where the task's own question shows on `t`, still asking (open, its place on it), or null. Pure. */
export function askPlaceOn(t: OrgThread): AskPlace | null {
  if (!t.reportAsk || t.closed || t.movedTo) return null;
  return t.askThread ? 'ask_thread' : 'his_request';
}

/** The task's own question shows on it, in any of its places (ASK_PLACES), still asking. */
const askStands = (t: OrgThread): boolean => askPlaceOn(t) !== null;
/** His request holding the task's own question: his words and the task's ask stay where he wrote and reads them. */
const askOnHisRequest = (t: OrgThread): boolean => askPlaceOn(t) === 'his_request';

/** The decisions `t` waits on him for. Pure. */
export function waitingOn(t: OrgThread): Waiting[] {
  const out: Waiting[] = [];
  if (t.state === 'needs') {
    // An id given by likeness of words is no key (ask-id-words.ts): its words still pick a refusal's sentence.
    out.push({ kind: 'needs', key: decisionKey('askId', certainAskId(t)), words: needsWordsOf(t) });
    // The node said its ask is the decision a task asks (thread-task-ask.ts): that decision's id too.
    if (t.askOwner?.decision) out.push({ kind: 'needs', key: decisionKey('owner', t.askOwner.decision) });
  }
  if (askStands(t)) out.push({ kind: 'ask', key: decisionKey('report', t.reportAsk!.id), words: { id: t.reportAsk!.id, ask: t.reportAsk!.ask || t.title } });
  if (t.letter) out.push({ kind: 'letter', key: decisionKey('letter', t.letter.id) });
  if (t.choice) out.push({ kind: 'choice', key: decisionKey('choice', t.choice.id, t.choice.board) });
  return out;
}

/** The needs `t` stores, as decisions are compared: its decision id, words and choices. */
const needsWordsOf = (t: OrgThread): DecisionWords => ({
  ...(t.askId ? { id: t.askId } : {}), ask: t.ask || t.title, ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}),
});

/** Some decision of `a` is one of `b`'s by its id, of a kind and scope that may match: certain, no guess. Pure. */
export function shareDecisionId(a: OrgThread, b: OrgThread): boolean {
  const wb = waitingOn(b);
  return waitingOn(a).some((x) => wb.some((y) => sameKey(x.key, y.key)));
}

/** A letter or a Board choice on each side, none the same: two items of his for certain. */
function fixedApart(a: OrgThread, b: OrgThread): boolean {
  const fixed = (t: OrgThread) => waitingOn(t).filter((x) => x.kind === 'letter' || x.kind === 'choice');
  const fa = fixed(a);
  const fb = fixed(b);
  return fa.length > 0 && fb.length > 0 && !fa.some((x) => fb.some((y) => sameKey(x.key, y.key)));
}

/**
 * Both wait on him and it is not certain they wait for one decision: no decision id agrees and the
 * caller did not say so (`stated`), or each holds its own letter or Board choice. Pure.
 */
export function twoDecisions(a: OrgThread, b: OrgThread, stated = false): boolean {
  if (!waitingOn(a).length || !waitingOn(b).length) return false;
  if (fixedApart(a, b)) return true;
  return !stated && !shareDecisionId(a, b);
}

/** The two ask alike by their words and choices (the task's own rule): only picks a refusal's sentence. */
function alike(a: OrgThread, b: OrgThread): boolean {
  const asks = (t: OrgThread) => waitingOn(t).filter((x) => ASKS.has(x.kind) && x.words?.ask);
  const wb = asks(b);
  return asks(a).some((x) => wb.some((y) => sameTaskDecision(x.words!, y.words!)));
}

/** What keeps `t` in place, in a refusal's words. */
function heldWords(t: OrgThread, other: OrgThread): string {
  if (t.letter && !other.letter) return `its letter ${t.letter.id}`;
  if (t.choice && !other.choice) return 'his pick of a choice';
  if (t.state === 'needs' && !waitingOn(other).length) return 'a decision waiting on him (needs)';
  if (askStands(t) && !waitingOn(other).length) return `the task's own question to him (${t.askThread ? 'the thread Walnut opened for it' : 'on his request'})`;
  // Both wait on him with one decision: his request holding the task's question stays, else the older card, whatever opened either.
  if (waitingOn(t).length && waitingOn(other).length) {
    if (askOnHisRequest(t) && !askOnHisRequest(other)) return 'his request with the task\'s own question on it (his words and the same decision)';
    return t.createdAt === other.createdAt ? 'the same decision, opened at the same time and first by id' : 'the same decision and is the older card';
  }
  if (t.opener && !other.opener) return 'your own post, and his ask goes under it';
  return 'the same decision and is the older card';
}

/** The older card, and of two opened at one time the first by id: one answer whichever way it is asked. */
const older = (a: OrgThread, b: OrgThread): OrgThread => (a.createdAt !== b.createdAt ? (a.createdAt < b.createdAt ? a : b) : a.id <= b.id ? a : b);

/**
 * The card that stays when `a` and `b` merge, or null when either may (nothing on either side that
 * the other must keep). Call only for a pair that is not twoDecisions. Pure.
 */
export function stayer(a: OrgThread, b: OrgThread): OrgThread | null {
  const fixed = (t: OrgThread) => !!t.letter || !!t.choice;
  if (fixed(a) !== fixed(b)) return fixed(a) ? a : b;
  const wa = waitingOn(a).length > 0;
  const wb = waitingOn(b).length > 0;
  if (wa !== wb) return wa ? a : b;
  // Both wait on him with one decision: his request holding the task's own question stays (his words
  // and the task's ask stay where he wrote them; the other card's needs is that question), else the
  // older card (the moving one's first post is carried).
  if (wa) return askOnHisRequest(a) !== askOnHisRequest(b) ? (askOnHisRequest(a) ? a : b) : older(a, b);
  // Neither waits: a card the node opened keeps its first post; else either way.
  if (!!a.opener !== !!b.opener) return a.opener ? a : b;
  return null;
}

/**
 * A merge asked as `from` into `into` keeps `from`: what it holds, in a refusal's words; undefined when `into` stays as asked. A merge names
 * two threads that are one matter, and which of them stays is read off what each holds (stayer): the session asked again the
 * other way round for nothing. Two that may be two decisions stay as asked, for their refusal. Pure.
 */
export function keptInstead(from: OrgThread, into: OrgThread, stated = false): string | undefined {
  return !twoDecisions(from, into, stated) && stayer(from, into) === from ? heldWords(from, into) : undefined;
}

/** The merge call of `from` into `into`, saying they are one decision when `stated`. */
export const mergeCall = (from: string, into: string, stated: boolean): string =>
  `thread_update {"id":"${from}","merge_into":"${into}"${stated ? ',"decision":"same"' : ''}${LEFT_OPEN_ARG}}`;

/** A refusal of the merge of `from` into `into` by what each holds, before the reverse is tried. */
export interface WayVerdict { refusal: Extract<MergeRefusal, 'two_decisions' | 'stays'>; message: string }

/** How the way rule tries a merge before a refusal names it: null when it goes, else its refusal's words. */
export type TryMerge = (from: string, into: string, stated: boolean) => string | null;

/**
 * Why `from` may not go into `into` by the way rule, or null: a card asks one decision, so a second one merged in would
 * leave him with nothing to answer it on. `tryWay` makes a merge with the same
 * rule (a trial, nothing written), asked only for a call a refusal would name (it is never named when
 * refused). `stated`: the caller said the two ask one decision. Pure.
 */
export function wayRefusal(from: OrgThread, into: OrgThread, tryWay: TryMerge, who: { by: ThreadWriter; node: string; stated?: boolean }): WayVerdict | null {
  const stated = !!who.stated;
  if (twoDecisions(from, into, stated)) {
    return { refusal: 'two_decisions', message: twoDecisionsWords(from, into, tryWay, who) };
  }
  if (stayer(from, into) !== from) return null;
  const held = heldWords(from, into);
  // The way under `from` says one decision again when only the caller's word made them one.
  const say = stated && !shareDecisionId(from, into);
  const other = tryWay(into.id, from.id, say);
  if (other === null) {
    return { refusal: 'stays', message: `Thread ${from.id} holds ${held}, so it stays and ${into.id} goes under it with everything it holds: ${mergeCall(into.id, from.id, say)}.` };
  }
  // The way under it goes only with the caller's word that the two are one decision (his words on a
  // card beside the card waiting on that decision, 2026-12-15): named, so the refusal names a call that goes.
  if (!say && tryWay(into.id, from.id, true) === null) {
    return { refusal: 'stays', message: `Thread ${from.id} holds ${held}, so it stays, and ${into.id} goes under it only as that decision: ${other} If ${into.id} is about that decision, say so in the merge: ${mergeCall(into.id, from.id, true)}; else keep both.` };
  }
  return { refusal: 'stays', message: `Thread ${from.id} holds ${held}, so it stays, and ${into.id} cannot go under it now either: ${other}` };
}

/**
 * The supersedes write that takes `gone` off his Needs you for `keep`, or null when it would be
 * refused: `keep` must wait on him as stored (state needs), and `gone` be the writer's to take off
 * (thread-supersede.ts namedVerdict, as namedElsewhere judges it on this node). Pure.
 */
export function supersedeCall(keep: OrgThread, gone: OrgThread, who: { by: ThreadWriter; node: string }): string | null {
  const writer = writerTask(who.by);
  if (!writer || keep.state !== 'needs' || keep.closed || keep.movedTo) return null;
  if (namedVerdict(gone, writer).verdict !== 'replace') return null;
  return `thread_update {"id":"${keep.id}","supersedes":["${gone.id}"]}`;
}

/**
 * The refusal of two cards that each hold a decision of his: both ways out, each named only when it
 * goes. Likeness of their words picks the sentence; it never merges them. Two sentences at most.
 */
function twoDecisionsWords(a: OrgThread, b: OrgThread, tryWay: TryMerge, who: { by: ThreadWriter; node: string }): string {
  const calls = [supersedeCall(b, a, who), supersedeCall(a, b, who)].filter((c): c is string => !!c);
  const replaces = calls.length ? `, or when one ask replaces the other write the one that stays with supersedes: ${calls.join(', or ')}` : '';
  if (fixedApart(a, b)) return `Threads ${a.id} and ${b.id} each hold a letter or a choice of his of their own, so they are not merged either way: keep both${replaces}.`;
  // The way the caller's word would take: under the card that stays as one decision, tried first.
  const keep = stayer(a, b) ?? older(a, b);
  const gone = keep === a ? b : a;
  const refused = tryWay(gone.id, keep.id, true);
  const same = refused === null ? `say so in the merge: ${mergeCall(gone.id, keep.id, true)}` : `the merge cannot go now either: ${refused}`;
  if (alike(a, b)) {
    return `Threads ${a.id} and ${b.id} each hold a decision of his and ask alike, but nothing says they are one (no decision id of theirs agrees for certain), so they are not merged on likeness. If they are one decision, ${same}; if two, they stay two cards${replaces}.`;
  }
  return `Threads ${a.id} and ${b.id} wait on him for two different decisions, so they are not merged: they stay two cards${replaces}. If they are one decision after all, ${same}.`;
}

/**
 * The card `into` once `from` goes under it, carrying what `from` waits on him for that `into` does
 * not hold: its needs (state, words, options, decision id, owner, when it entered needs) and the
 * task's own question (its place `reportAsk` and the mark `askThread`), so the decision shows once,
 * on the card that stays. `one`: the two are one decision for certain (shareDecisionId, or the
 * caller's word `stated`): only then is a needs held as the task's ask. `into` as it is when `from`
 * waits on him for nothing: a needs `into` held already is never touched (review 2).
 *
 * The caller's word holds a needs as the task's question only where that question is the node's own (`ownAsk`, the id its report
 * asks now; threads-store.ts mergeThread reads it): only that one is read on the card in its place (thread-report-ask.ts
 * withHeldAsk). A place another task's question left on a card it was moved or merged into reads as nothing here, so its needs,
 * words, choices, id and kind stay: taken off with the merge, the question would be asked nowhere.
 * `ownAsk` absent: the caller does not say whose the question is, and every place is the node's own, as before. Pure.
 */
export function carriedDecision(into: OrgThread, from: OrgThread, one: { certain: boolean; stated: boolean; ownAsk?: string }): OrgThread {
  let next = into;
  // The caller's word for a place of the node's own question.
  const said = (place: { id: string } | undefined): boolean => one.stated && !!place && (one.ownAsk === undefined || place.id === one.ownAsk);
  // His request holding the task's own question takes a needs that is that question as held already:
  // it keeps its own state (an answer on it he has not read stays so), and the needs goes (heldAsTaskAsk's rule).
  const heldThere = one.certain && askOnHisRequest(into) && isTaskAsk(from, into.reportAsk!.id, said(into.reportAsk));
  if (from.state === 'needs' && into.state !== 'needs' && !heldThere) {
    next = {
      ...next, state: 'needs',
      ...(from.ask && !into.ask ? { ask: from.ask } : {}),
      // A card whose letter or Board choice waits keeps that item, its question and its choices: the caller said the two are one decision.
      ...(from.options?.length && !liveHeld(into, 'letter') && !liveHeld(into, 'choice') ? { options: from.options } : {}),
      // Its id goes with how it was given (ask-id-words.ts): a mark of `into`'s own never stays on it.
      ...(from.askId ? { askId: from.askId, askIdByWords: from.askIdByWords } : {}),
      userKind: from.userKind,
      ...(from.askOwner && !into.askOwner ? { askOwner: from.askOwner } : {}),
      ...(from.needsAt ? { needsAt: from.needsAt } : {}),
    };
  }
  if (from.askThread && !into.askThread) next = { ...next, askThread: from.askThread };
  if (from.reportAsk && !into.reportAsk) {
    next = { ...next, reportAsk: from.reportAsk };
    // The mark names the decision whose place is here: left on an older one, the task's question
    // worded anew read as another's, and Walnut opened a second card for it (2026-12-23).
    if (next.askThread && next.askThread.id !== from.reportAsk.id) next.askThread = { ...(from.askThread ?? next.askThread), id: from.reportAsk.id };
  }
  // Held once as the task's own question: a needs that is it by its id, or the caller's word for a place of the node's own question.
  return one.certain && waitingOn(from).length ? heldAsTaskAsk(next, said(next.reportAsk)) : next;
}

/**
 * A card that now holds a needs and the task's own question as ONE decision for certain (the needs'
 * id is the task's decision id, or the caller said the two cards are one) holds it once, as the
 * task's ask (2026-12-14 review 1: stored in needs, the readers that show the task's ask on its card
 * skip it, ask-threads.ts askPlacesOf and thread-report-ask.ts withHeldAsk, so the task's Needs you
 * drew a second card with a second decision id). Its place stays and its needs goes: no options, no
 * decision id and no needs clock of its own. A needs pointing at another task's ask stays as it is.
 *
 * Stored `working`: the node's own work on that decision. (a) While the task asks, every read shows
 * it as needs with the task's id, words and buttons (withHeldAsk heldOn reads any open card that is
 * not stored in needs). (b) Once he answers on it his words move it to working as they move any
 * card (repliedSinceAsk: it reads as stored, the task's session reads his answer). (c) Once the task
 * withdraws or changes its ask the place comes off and it reads working: no stale needs and no
 * buttons of a decision that is over, and no summary shown as a new result (answered would show the
 * needs' old words as news; pending would put his messages where nobody looks). Pure.
 */
function heldAsTaskAsk(t: OrgThread, stated: boolean): OrgThread {
  if (!t.reportAsk || t.closed || t.movedTo || !isTaskAsk(t, t.reportAsk.id, stated)) return t;
  const { askId: _id, askIdByWords: _mark, options: _options, needsAt: _at, userKind: _kind, ...rest } = t;
  return { ...rest, state: 'working' as const };
}

/**
 * The needs `t` stores is the task's own question `askId` for certain: its decision id is that one
 * (never one given by words), or the caller said the two are one (`stated`). A needs pointing at
 * another task's ask, or a letter's or a Board choice's card (its needs is that item's), never is. Pure.
 */
function isTaskAsk(t: OrgThread, askId: string, stated: boolean): boolean {
  if (t.state !== 'needs' || t.askOwner || t.letter || t.choice) return false;
  return stated || sameKey(decisionKey('askId', certainAskId(t)), decisionKey('report', askId));
}
