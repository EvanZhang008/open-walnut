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

/** What of a decision line is compared. */
export interface DecisionLine { thread?: string; ask?: string; options?: readonly string[]; decision?: string; decisionId?: string }

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/** The same question with the same choices, word for word once case and spaces are set aside: one decision for certain. Pure. */
export function sameDecisionExactly(a: DecisionWords, b: DecisionWords): boolean {
  if (!norm(a.ask) || norm(a.ask) !== norm(b.ask)) return false;
  const oa = (a.options ?? []).map(norm);
  const ob = (b.options ?? []).map(norm);
  return oa.length === ob.length && oa.every((o, i) => o === ob[i]);
}

const memWords = (mem: Pick<AskMemory, 'ask' | 'options'>): DecisionWords => ({ ask: mem.ask, ...(mem.options?.length ? { options: mem.options } : {}) });
const lineWords = (c: DecisionLine): DecisionWords => ({ ask: c.ask, ...(c.options?.length ? { options: [...c.options] } : {}) });

/** A thread of the task that waits on him for a decision of its own (never a pointer to another task's ask). */
export const asksHim = (t: OrgThread): boolean => !t.closed && !t.movedTo && t.state === 'needs' && !t.askOwner;

/** The decision a thread waits on him for, as a line or the task's own ask is compared with it. */
export const threadWords = (t: OrgThread): DecisionWords => ({ ask: threadAskText(t), ...(t.options?.length ? { options: t.options.map((o) => o.label) } : {}) });

/**
 * `t` as it asks him: the decision his question set aside (thread-held-ask.ts) read as back on it, with its own
 * choices and none left on the card. Only for a comparison of what is asked: nothing stores it. Pure.
 */
export const asItAsks = (t: OrgThread): OrgThread => (t.askAfterAnswer ? { ...t, state: 'needs', options: undefined, ...t.askAfterAnswer.patch } as OrgThread : t);

/** The line asks again the decision its card `t` waits on him for (card-decision.ts cardDecision keeps that card's id by it). Pure. */
export function asksItsOwnAgain(t: OrgThread, c: DecisionLine): boolean {
  return asksHim(t) && sameOwnDecision(lineWords(c), threadWords(t));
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
