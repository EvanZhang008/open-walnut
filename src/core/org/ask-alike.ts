/**
 * How a card's decision is compared with the task's own ask. Two places are one decision only by an
 * id one names (declaresTaskDecision, ask-id-words.ts holdsDecisionId) or by the same question with
 * the same choices word for word after case and spaces (sameDecisionExactly). Words that are only
 * alike join nothing and stop nothing: both show. Pure.
 */
import type { OrgThread, ThreadPatch } from './threads-model.js';
import type { ThreadReply } from './thread-requests.js';
import { threadOptionsOf } from './thread-options.js';
import { plainLabels } from '../../lib/card-question.js';
import { isDecisionId, sentTwice, type AskMemory, type AskRead, type DecisionWords } from '../ask-decision.js';
import { threadAskText } from './thread-task-ask.js';
import { ownWordsOf, splitEarlier, type Described } from './thread-reply-view.js';
import { bare } from './thread-text-stands.js';
import { THREAD_ANSWER_MAX, clipTo } from './thread-answer-max.js';
import { asksDecision, keptDecisions, leftBeside, questionsOn } from './undecided.js';
import { choicesOf } from './thread-ask-choices.js';
import { asQuestion } from './kept-served.js';

/** What of a decision line is compared. */
export interface DecisionLine { thread?: string; ask?: string; options?: readonly string[]; decision?: string; decisionId?: string }

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The same question with the same choices, word for word once case and spaces are set aside, in any order: one decision for certain. One choice more or fewer is another. Pure. */
export function sameDecisionExactly(a: DecisionWords, b: DecisionWords): boolean {
  if (!norm(a.ask) || norm(a.ask) !== norm(b.ask)) return false;
  const oa = plainLabels(a.options ?? []).map(norm).sort();
  const ob = plainLabels(b.options ?? []).map(norm).sort();
  return oa.length === ob.length && oa.every((o, i) => o === ob[i]);
}

/** `now` offers a choice `was` does not: shown as `was`, the user would never see it. Pure. */
export const offersMore = (now: DecisionWords, was: DecisionWords): boolean => {
  const had = new Set(plainLabels(was.options ?? []).map(norm));
  return plainLabels(now.options ?? []).some((o) => !had.has(norm(o)));
};

const memWords = (mem: Pick<AskMemory, 'ask' | 'options'>): DecisionWords => ({ ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) });
const lineWords = (c: DecisionLine): DecisionWords => ({ ask: c.ask, ...(c.options?.length ? { options: [...c.options] } : {}) });

/** The thread stores a decision of its own as what it waits on the user for (never a pointer to another task's ask): what a write to that decision's fields asks. */
export const inNeeds = (t: OrgThread): boolean => t.state === 'needs' && asksHim(t);
/** A thread of the task that waits on the user for a decision of its own, one a plain reply of the agent left open too, whatever its state says (undecided.ts; never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && !t.askOwner && asksDecision(t);

/**
 * `t` once for each decision it waits on the user for, as the card that asks that one (kept-served.ts): itself in needs, then each
 * left open on it, the newest first, as the card draws them. A card that keeps a decision must be known to hold it: otherwise the
 * task's report puts the same one there again, and one goes on asking after the other is answered. Pure.
 */
export function decisionsAsked(t: OrgThread): OrgThread[] {
  if (!asksHim(t)) return [];
  // In needs, its own question may be stored as left open too: that is the one `t` itself asks.
  const kept = keptDecisions(t).filter((r) => t.state !== 'needs' || leftBeside(r, t)).sort((x, y) => y.at.localeCompare(x.at)).map((r) => asQuestion(t, r));
  return t.state === 'needs' ? [t, ...kept] : kept;
}

/** The decision `id` of `t` still waits on the user: the card's own, or one left open on it. Pure. */
export const stillAsks = (t: OrgThread, id: string): boolean => decisionsAsked(t).some((d) => d.askId?.toLowerCase() === id.toLowerCase());

/** The write that ends the question `id` of `t` alone, where `t` asks another one too, which it goes on asking; undefined where it asks no other: closing the card ends that one. Pure. */
export function endsAlone(t: OrgThread, id: string): { decision: `ask-${string}`; supersedes: string[] } | undefined {
  const other = decisionsAsked(t).map((d) => d.askId).find((x) => isDecisionId(x) && x.toLowerCase() !== id.toLowerCase());
  return other ? { decision: other as `ask-${string}`, supersedes: [id] } : undefined;
}

export const CLOSE_CARD = 'Close that card with close_why';
/** How the task ends the question `id` on its card `t`: the card closes, or, where another question waits there too, that one alone ends. Pure. */
export function endOnCard(t: OrgThread, id: string): string {
  const alone = endsAlone(t, id);
  return alone ? `Another question waits there too, so end this one alone: thread_update ${JSON.stringify({ id: t.id, ...alone })}` : CLOSE_CARD;
}

/** The words of a write as a message keeps them, cut where it cuts them, without the marks of their look. */
const asKept = (words: string | undefined): string => bare(clipTo(words ?? '', THREAD_ANSWER_MAX));

/** A question as a write puts it, `r`, its words as a message keeps them. Pure. */
export const keptRead = (r: AskRead): AskRead => ({ ...r, ask_more: asKept(r.ask_more) });

/** The question card `t`, in needs, asks, as its writer put it, for the one rule of a write sent twice (ask-decision.ts sentTwice): a report's words under it are no part of that write. Pure. */
export const cardRead = (t: Pick<OrgThread, 'ask' | 'options'> & Described): AskRead => ({
  state: 'needs', ask: t.ask, ask_more: bare(splitEarlier(ownWordsOf(t)).head),
  ask_options: (t.options ?? []).map(({ label, detail, recommended }) => ({ label, detail, recommended })) as AskRead['ask_options'],
});

/** The same of a question as its message keeps it. */
const messageRead = (r: ThreadReply): AskRead => ({ state: 'needs', ask: r.ask ?? r.text, ask_more: bare(r.text), ask_options: choicesOf(r) as AskRead['ask_options'] });

/** `patch` is the very write that put the question `r` of a card, whether he answered that or not. Choices it leaves out are that one's. Pure. */
export function sameWrite(r: ThreadReply, patch: Pick<ThreadPatch, 'ask' | 'reply' | 'options'>): boolean {
  try { return sentTwice(messageRead(r), keptRead({ state: 'needs', ask: patch.ask, ask_more: patch.reply, ask_options: patch.options ? threadOptionsOf(patch.options) : choicesOf(r) as AskRead['ask_options'] })); } catch { return false; }
}

/**
 * The id of the question waiting on `t` that `now` is the very write of, sent twice (ask-decision.ts sentTwice): the card's own, or one that
 * waits beside it, for a write may come again after the next question is up. `now`: all he reads of the write, or how that stands beside
 * the question compared. Undefined: it is another question. Pure.
 */
export function putTwice(t: OrgThread, now: (was: AskRead) => AskRead): string | undefined {
  const own = inNeeds(t) ? [{ id: t.askId, was: cardRead(t) }] : [];
  const all = [...own, ...questionsOn(t).map((r) => ({ id: r.askId, was: messageRead(r) }))];
  return all.find(({ id, was }) => !!id && sentTwice(was, keptRead(now(was))))?.id;
}

/** The decision a thread waits on the user for, as a line or the task's own ask is compared with it. */
export const threadWords = (t: OrgThread): DecisionWords => ({ ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/**
 * The decision card `t` asks the user, or asked last, is `ask` word for word (sameDecisionExactly). An answer takes the choices
 * off the card and its message keeps them (ThreadMessage.took), so they are read there once it is answered. Pure.
 */
export function askedExactly(t: OrgThread, ask: DecisionWords): boolean {
  const took = t.options?.length ? undefined : t.messages.filter((m) => m.took && m.took.needsAt === t.needsAt).at(-1)?.took;
  return sameDecisionExactly(threadWords(took?.options ? { ...t, options: took.options } : t), ask);
}

/** The line is `mem` word for word (sameDecisionExactly). */
export function lineExactly(mem: Pick<AskMemory, 'ask' | 'options'>, c: DecisionLine): boolean {
  return sameDecisionExactly(lineWords(c), memWords(mem));
}

/**
 * The line names the task's decision `mem` by its id (decision="ask-..."): the one door by which a
 * line in other words becomes it. decision="same" alone never does (thread-return.ts: this card's own
 * decision again).
 */
export function declaresTaskDecision(c: DecisionLine, mem: Pick<AskMemory, 'id'>): boolean {
  return isDecisionId(c.decisionId) && isDecisionId(mem.id) && c.decisionId.toLowerCase() === mem.id.toLowerCase();
}
