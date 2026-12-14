/**
 * Which way two cards merge when each holds something to keep (threads-model.ts mergeThreads, the
 * one merge every door reaches: thread_update merge_into, a card line's merge=, Walnut's own checks).
 * 2026-12-14: the thread Walnut opened for a task's own question and a card in needs about the same
 * decision each refused to go under the other, and each refusal named the other way.
 *
 * The rule:
 *  - The card that waits on his decision stays: its card, its buttons and its decision id are what
 *    he sees. A decision is a card in needs (its words and options, its `askId`), the task's own
 *    question shown on it (`askThread` with `reportAsk`), a decision letter or a Board choice.
 *  - A letter or a Board choice never moves: its card stays. Both wait on him with the SAME decision
 *    (one id, or one ask in other words with the same choices: ask-decision.ts sameTaskDecision, the
 *    rule the task's ask and its threads are judged by everywhere): the older card stays, and of two
 *    opened at one time the first by id, so both directions give one answer.
 *    Neither waits: a card the node opened keeps its first post (his ask goes under it).
 *    The moving card's needs (state, words, options, decision id, owner) and the task's own question
 *    (its `reportAsk` and `askThread` link) go onto the card that stays (carriedDecision). A needs that
 *    is the task's own question in other words is that question: the card holds it as the task's ask
 *    (read as needs while the task asks it, under the task's decision id), never as a second needs.
 *  - Both wait on him with two DIFFERENT decisions: two decisions, never merged, either way.
 *
 * A refusal names a call only once that call was tried with the same rule (mergeThreads `trial`),
 * so a refused pair is never told to merge a way that is refused too. Pure.
 */
import { sameTaskDecision, type DecisionWords } from '../ask-decision.js';
import type { OrgThread, ThreadWriter } from './threads-model.js';
import { namedVerdict, writerTask } from './thread-named-verdict.js';

/**
 * Every reason a merge is refused, one registry (tests/core/org/thread-merge-way-guard.test.ts
 * enumerates the refusals in the source against it): a refusal added later with no case there fails it.
 */
export const MERGE_REFUSALS = [
  'same_thread', 'into_closed', 'from_closed', 'folded', 'own_question', 'two_decisions', 'stays', 'join', 'cut_unread',
] as const;
export type MergeRefusal = typeof MERGE_REFUSALS[number];

type Kind = 'needs' | 'ask' | 'letter' | 'choice';
interface Waiting { kind: Kind; id?: string; words?: DecisionWords }

const ASKS: ReadonlySet<Kind> = new Set(['needs', 'ask']);

/** The task's own question shows on it (the thread Walnut opened for it, still asking). */
const askStands = (t: OrgThread): boolean => !!t.askThread && !!t.reportAsk && !t.closed && !t.movedTo;

/** The decisions `t` waits on him for. Pure. */
export function waitingOn(t: OrgThread): Waiting[] {
  const out: Waiting[] = [];
  if (t.state === 'needs') {
    out.push({ kind: 'needs', ...(t.askId ? { id: t.askId } : {}), words: needsWordsOf(t) });
    // The node said its ask is the decision a task asks (thread-task-ask.ts): that decision's id too.
    if (t.askOwner?.decision) out.push({ kind: 'needs', id: t.askOwner.decision });
  }
  if (askStands(t)) out.push({ kind: 'ask', id: t.reportAsk!.id, words: askWordsOf(t) });
  if (t.letter) out.push({ kind: 'letter', id: t.letter.id });
  if (t.choice) out.push({ kind: 'choice', id: t.choice.id });
  return out;
}

/** The task's own question on `t` as its place keeps it: its decision id, words and choices. */
const askWordsOf = (t: OrgThread): DecisionWords => ({
  id: t.reportAsk!.id, ask: t.reportAsk!.ask || t.title, ...(t.reportAsk!.options?.length ? { options: t.reportAsk!.options } : {}),
});

/** The needs `t` stores, as the task's decisions are compared: its decision id, words and choices. */
const needsWordsOf = (t: OrgThread): DecisionWords => ({
  ...(t.askId ? { id: t.askId } : {}), ask: t.ask || t.title, ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}),
});

const one = (a: Waiting, b: Waiting): boolean => (!!a.id && a.id === b.id)
  || (ASKS.has(a.kind) && ASKS.has(b.kind) && !!a.words?.ask && !!b.words?.ask && sameTaskDecision({ ...a.words, id: a.id }, { ...b.words, id: b.id }));

/** Both wait on him and no decision of one is one of the other's. Pure. */
export function twoDecisions(a: OrgThread, b: OrgThread): boolean {
  const wa = waitingOn(a);
  const wb = waitingOn(b);
  if (!wa.length || !wb.length) return false;
  if (!wa.some((x) => wb.some((y) => one(x, y)))) return true;
  // A letter or a Board choice never moves: one on each side, not the same one, are two decisions too.
  const fixed = (w: Waiting[]) => w.filter((x) => x.kind === 'letter' || x.kind === 'choice');
  const fa = fixed(wa);
  const fb = fixed(wb);
  return fa.length > 0 && fb.length > 0 && !fa.some((x) => fb.some((y) => x.id === y.id));
}

/** What keeps `t` in place, in a refusal's words. */
function heldWords(t: OrgThread, other: OrgThread): string {
  if (t.letter && !other.letter) return `its letter ${t.letter.id}`;
  if (t.choice && !other.choice) return 'his pick of a choice';
  if (t.state === 'needs' && !waitingOn(other).length) return 'a decision waiting on him (needs)';
  if (askStands(t) && !waitingOn(other).length) return 'the task\'s own question to him (the thread Walnut opened for it)';
  // Both wait on him with one decision: the older card stays, whatever opened either.
  if (waitingOn(t).length && waitingOn(other).length) {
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
  // Both wait on him with one decision: the older card stays (the moving one's first post is carried).
  if (wa) return older(a, b);
  // Neither waits: a card the node opened keeps its first post; else either way.
  if (!!a.opener !== !!b.opener) return a.opener ? a : b;
  return null;
}

/** A refusal of the merge of `from` into `into` by what each holds, before the reverse is tried. */
export interface WayVerdict { refusal: Extract<MergeRefusal, 'two_decisions' | 'stays'>; message: string }

/**
 * Why `from` may not go into `into` by the way rule, or null. `reverse`: the outcome of the merge the
 * other way, tried with the same rule (null when it goes through, else its refusal's words), asked
 * only when the rule keeps `from` (it is never named when refused). Pure.
 */
export function wayRefusal(from: OrgThread, into: OrgThread, reverse: () => string | null, who: { by: ThreadWriter; node: string }): WayVerdict | null {
  if (twoDecisions(from, into)) {
    return { refusal: 'two_decisions', message: twoDecisionsWords(from, into, who) };
  }
  if (stayer(from, into) !== from) return null;
  const held = heldWords(from, into);
  const other = reverse();
  if (other === null) {
    return { refusal: 'stays', message: `Thread ${from.id} holds ${held}, so it stays and ${into.id} goes under it with everything it holds: thread_update {"id":"${into.id}","merge_into":"${from.id}"}.` };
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
  if (namedVerdict(gone, writer, { own: who.node === writer, below: false, node: who.node }).verdict !== 'replace') return null;
  return `thread_update {"id":"${keep.id}","supersedes":["${gone.id}"]}`;
}

function twoDecisionsWords(a: OrgThread, b: OrgThread, who: { by: ThreadWriter; node: string }): string {
  const head = `Threads ${a.id} and ${b.id} wait on him for two different decisions, so they are not merged either way: keep both.`;
  const calls = [supersedeCall(b, a, who), supersedeCall(a, b, who)].filter((c): c is string => !!c);
  if (calls.length) return `${head} If one ask replaces the other, write the one that stays with supersedes naming the other: ${calls.join(', or ')}.`;
  // The task's own question leaves only by its report: a report that asks the other decision replaces it.
  if (askStands(a) || askStands(b)) return `${head} If the other ask replaces the task's own question, report that ask instead (task_report_set).`;
  return head;
}

/**
 * The card `into` once `from` goes under it, carrying what `from` waits on him for that `into` does
 * not hold: its needs (state, words, options, decision id, owner, when it entered needs) and the
 * task's own question (its place `reportAsk` and the mark `askThread`), so the decision shows once,
 * on the card that stays. `into` as it is when `from` carries none. Pure.
 */
export function carriedDecision(into: OrgThread, from: OrgThread): OrgThread {
  let next = into;
  if (from.state === 'needs' && into.state !== 'needs') {
    next = {
      ...next, state: 'needs',
      ...(from.ask && !into.ask ? { ask: from.ask } : {}),
      ...(from.options?.length ? { options: from.options } : {}),
      ...(from.askId ? { askId: from.askId } : {}),
      ...(from.askOwner && !into.askOwner ? { askOwner: from.askOwner } : {}),
      ...(from.needsAt ? { needsAt: from.needsAt } : {}),
    };
  }
  if (from.reportAsk && !into.reportAsk) next = { ...next, reportAsk: from.reportAsk };
  if (from.askThread && !into.askThread) next = { ...next, askThread: from.askThread };
  return heldAsTaskAsk(next, into.reportAsk ? into : from);
}

/**
 * A card that now holds a needs and the task's own question about one decision holds it once, as the
 * task's ask (2026-12-14 review: stored in needs, the readers that show the task's ask on its card
 * skip it, ask-threads.ts askPlacesOf and thread-report-ask.ts withHeldAsk, so the task's Needs you
 * drew a second card with a second decision id). Its place stays and its needs goes: no options, no
 * decision id and no needs clock of its own; it reads needs, with the task's id, words and choices,
 * while the task asks it, and what `holder` (the card that held the question) stored once it does not.
 * A needs of another decision, or one pointing at another task's ask, stays as it is. Pure.
 */
function heldAsTaskAsk(t: OrgThread, holder: OrgThread): OrgThread {
  if (t.state !== 'needs' || !t.reportAsk || t.askOwner || t.closed || t.movedTo) return t;
  if (!sameTaskDecision(needsWordsOf(t), askWordsOf(t))) return t;
  const { askId: _id, options: _options, needsAt: _at, ...rest } = t;
  return { ...rest, state: holder.state !== 'needs' ? holder.state : 'working' };
}
