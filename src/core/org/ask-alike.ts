/**
 * How a card's decision is compared with the task's own ask. Two places are one decision only by an
 * id one names (declaresTaskDecision, ask-id-words.ts holdsDecisionId) or by the same question with
 * the same choices word for word after case and spaces (sameDecisionExactly). Words that are only
 * alike join nothing and stop nothing: both show (2026-12-23, the owner: no check scans an agent's
 * words to send it back; until then a line, card or report worded like another ask was). Likeness is
 * still read to keep the id of a decision its own card asks again in other words (card-decision.ts). Pure.
 */
import type { OrgThread } from './threads-model.js';
import { plainLabels } from '../../lib/card-question.js';
import { isDecisionId, sameOwnDecision, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { threadAskText } from './thread-task-ask.js';
import { asksDecision, keptDecisions } from './undecided.js';
import { asQuestion } from './kept-served.js';

/** What of a decision line is compared. */
export interface DecisionLine { thread?: string; ask?: string; options?: readonly string[]; decision?: string; decisionId?: string }

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The same question with the same choices, word for word once case and spaces are set aside, in any order (2026-12-27): one decision for certain. One choice more or fewer is another. Pure. */
export function sameDecisionExactly(a: DecisionWords, b: DecisionWords): boolean {
  if (!norm(a.ask) || norm(a.ask) !== norm(b.ask)) return false;
  const oa = plainLabels(a.options ?? []).map(norm).sort();
  const ob = plainLabels(b.options ?? []).map(norm).sort();
  return oa.length === ob.length && oa.every((o, i) => o === ob[i]);
}

/** `now` offers a choice `was` does not: shown as `was`, he would never see it. Pure. */
export const offersMore = (now: DecisionWords, was: DecisionWords): boolean => {
  const had = new Set(plainLabels(was.options ?? []).map(norm));
  return plainLabels(now.options ?? []).some((o) => !had.has(norm(o)));
};

const memWords = (mem: Pick<AskMemory, 'ask' | 'options'>): DecisionWords => ({ ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) });
const lineWords = (c: DecisionLine): DecisionWords => ({ ask: c.ask, ...(c.options?.length ? { options: [...c.options] } : {}) });

/** The thread stores a decision of its own as what it waits on him for (never a pointer to another task's ask): what a write to that decision's fields asks. */
export const inNeeds = (t: OrgThread): boolean => t.state === 'needs' && asksHim(t);
/** A thread of the task that waits on him for a decision of its own, one a plain reply of the agent left open too, whatever its state says (undecided.ts; never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && !t.askOwner && asksDecision(t);

/**
 * `t` once for each decision it waits on him for, as the card that asks that one (kept-served.ts): itself in needs, then each
 * left open on it, the newest first, as the card draws them (2026-12-26: a card that kept a decision was not known to hold it, so
 * the task's report put the same one there again, and he answered one while the other went on asking). Pure.
 */
export function decisionsAsked(t: OrgThread): OrgThread[] {
  if (!asksHim(t)) return [];
  const kept = [...keptDecisions(t)].sort((x, y) => y.at.localeCompare(x.at)).map((r) => asQuestion(t, r));
  return t.state === 'needs' ? [t, ...kept] : kept;
}

/** The decision `id` of `t` still waits on him: the card's own, or one left open on it. Pure. */
export const stillAsks = (t: OrgThread, id: string): boolean => decisionsAsked(t).some((d) => d.askId?.toLowerCase() === id.toLowerCase());

/** The decision a thread waits on him for, as a line or the task's own ask is compared with it. */
export const threadWords = (t: OrgThread): DecisionWords => ({ ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/**
 * The decision card `t` asks him, or asked last, is `ask` word for word (sameDecisionExactly). His answer takes the choices off
 * the card and his message keeps them (ThreadMessage.took), so they are read there once he answered. Pure.
 */
export function askedExactly(t: OrgThread, ask: DecisionWords): boolean {
  const took = t.options?.length ? undefined : t.messages.filter((m) => m.took && m.took.needsAt === t.needsAt).at(-1)?.took;
  return sameDecisionExactly(threadWords(took?.options ? { ...t, options: took.options } : t), ask);
}

/** The line asks again the decision its card `t` waits on him for (card-decision.ts cardDecision keeps that card's id by it). Pure. */
export function asksItsOwnAgain(t: OrgThread, c: DecisionLine): boolean {
  return inNeeds(t) && sameOwnDecision(lineWords(c), threadWords(t));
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
