/**
 * How a card's decision is compared with the task's own ask. Two places are one decision only by an
 * id one names (declaresTaskDecision, ask-id-words.ts holdsDecisionId) or by the same question with
 * the same choices word for word after case and spaces (sameDecisionExactly). Words that are only
 * alike join nothing and stop nothing: both show (2026-12-23, the owner: no check scans an agent's
 * words to send it back; until then a line, card or report worded like another ask was). Likeness is
 * still read to keep the id of a decision its own card asks again in other words (card-decision.ts). Pure.
 */
import type { OrgThread } from './threads-model.js';
import { isDecisionId, sameOwnDecision, type AskMemory, type DecisionWords } from '../ask-decision.js';
import { threadAskText } from './thread-task-ask.js';
import { choicesOf } from './thread-ask-choices.js';
import { withAskId } from './ask-id-words.js';
import { asksDecision, keptDecisions } from './undecided.js';

/** What of a decision line is compared. */
export interface DecisionLine { thread?: string; ask?: string; options?: readonly string[]; decision?: string; decisionId?: string }

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The same question with the same choices, word for word once case and spaces are set aside, in any order (2026-12-27): one decision for certain. One choice more or fewer is another. Pure. */
export function sameDecisionExactly(a: DecisionWords, b: DecisionWords): boolean {
  if (!norm(a.ask) || norm(a.ask) !== norm(b.ask)) return false;
  const oa = (a.options ?? []).map(norm).sort();
  const ob = (b.options ?? []).map(norm).sort();
  return oa.length === ob.length && oa.every((o, i) => o === ob[i]);
}

/** `now` offers a choice `was` does not: shown as `was`, he would never see it. Pure. */
export const offersMore = (now: DecisionWords, was: DecisionWords): boolean => {
  const had = new Set((was.options ?? []).map(norm));
  return (now.options ?? []).some((o) => !had.has(norm(o)));
};

const memWords = (mem: Pick<AskMemory, 'ask' | 'options'>): DecisionWords => ({ ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) });
const lineWords = (c: DecisionLine): DecisionWords => ({ ask: c.ask, ...(c.options?.length ? { options: [...c.options] } : {}) });

/** The thread stores a decision of its own as what it waits on him for (never a pointer to another task's ask): what a write to that decision's fields asks. */
export const inNeeds = (t: OrgThread): boolean => t.state === 'needs' && asksHim(t);
/** A thread of the task that waits on him for a decision of its own, one a plain reply of the agent left open too, whatever its state says (undecided.ts; never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && !t.askOwner && asksDecision(t);

/**
 * `t` once for each decision it waits on him for, as the card that asks that one: itself in needs, then each left open on it, with
 * that one's words, choices and id (2026-12-26: a card that kept a decision was not known to hold it, so the task's report put the
 * same one there again, and he answered one while the other went on asking). Pure.
 */
export function decisionsAsked(t: OrgThread): OrgThread[] {
  if (!asksHim(t)) return [];
  const { askId: own, askIdByWords: mark, ...card } = t;
  const kept = keptDecisions(t).map((r): OrgThread => ({
    ...card, state: 'needs', ask: r.ask?.trim() || r.text, options: choicesOf(r).map((c, i) => ({ ...c, id: c.id ?? String(i + 1) })), needsAt: r.at,
    // An id given by likeness of words says so here too: as the card marks its own, or by the question's own mark.
    ...(r.askId ? (r.askIdAlike ? withAskId(card as OrgThread, r.askId, 'words') : { askId: r.askId, ...(mark && r.askId === own ? { askIdByWords: mark } : {}) }) : {}),
  }));
  return t.state === 'needs' ? [t, ...kept] : kept;
}

/** The decision a thread waits on him for, as a line or the task's own ask is compared with it. */
export const threadWords = (t: OrgThread): DecisionWords => ({ ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/** The line asks again the decision its card `t` waits on him for (card-decision.ts cardDecision keeps that card's id by it). Pure. */
export function asksItsOwnAgain(t: OrgThread, c: DecisionLine): boolean {
  return inNeeds(t) && sameOwnDecision(lineWords(c), threadWords(t));
}

/** The line asks `mem` in words alike it, with the same choices when both have them (ask-decision.ts sameOwnDecision). */
export function lineAlike(mem: Pick<AskMemory, 'ask' | 'options'>, c: DecisionLine): boolean {
  return sameOwnDecision(lineWords(c), memWords(mem));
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
