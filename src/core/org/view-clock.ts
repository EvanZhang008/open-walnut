/**
 * The one way the Threads view of a node (node-view-compute.ts) reads the clock. Every part of that
 * view that depends on the time asks one of these questions about one thread or one task's answers,
 * never `now` itself, so the shared view (node-view.ts) can tell whether a kept view still holds at
 * a later time: it asks the same questions again and compares the answers (clockFactsHold). Pure
 * but for `Date.now` in the caller that picks `now`.
 *
 * Each question is the predicate the view used before, at the time given:
 *   held     a result a linked task's own thread may hold (thread-subject-pairs.ts heldCandidate: 7 days)
 *   recent   a card a task's own threads may be paired with (thread-same-subject.ts openAndRecent: 14 days)
 *   shown    a thread he sees now (thread-view.ts shownToHim: snoozes, overdue, unread replies)
 *   snoozed  a thread he put aside until a time (thread-view.ts snoozedNow)
 *   answer   the answer given for him that still holds for an ask (same-ask.ts answerFor)
 * A new time-dependent read in the view joins this list; tests/core/org/node-view-differential.test.ts
 * fails on any other read of the clock while the view is computed.
 */
import { answerFor, type AnswerDecision, type AskAnswer } from '../same-ask.js';
import { openAndRecent } from './thread-same-subject.js';
import { shownToHim, snoozedNow } from './thread-view.js';
import type { OrgThread } from './threads-model.js';

/** A result a task's own thread may hold: open, waiting to be read, linked to tasks, written in the last week. */
export const RESULT_RECENT_MS = 7 * 24 * 3_600_000;
export const heldCandidate = (t: Pick<OrgThread, 'closed' | 'state' | 'tasks' | 'updatedAt'>, now: number): boolean =>
  !t.closed && t.state === 'answered' && !!t.tasks?.length && now - Date.parse(t.updatedAt) <= RESULT_RECENT_MS;

type HeldThread = Pick<OrgThread, 'closed' | 'state' | 'tasks' | 'updatedAt'>;
type AnyThread = Parameters<typeof shownToHim>[0];
type Answers = readonly (AskAnswer | null | undefined)[];

export interface ViewClock {
  held(t: HeldThread): boolean;
  recent(t: OrgThread): boolean;
  shown(t: AnyThread): boolean;
  snoozed(t: Parameters<typeof snoozedNow>[0]): boolean;
  answer(answers: Answers, ask: string | null | undefined, decision?: AnswerDecision | null): AskAnswer | null;
}

/** The questions answered at `now`, nothing kept. */
export function clockAt(now: number): ViewClock {
  return {
    held: (t) => heldCandidate(t, now),
    recent: (t) => openAndRecent(t, now),
    shown: (t) => shownToHim(t, undefined, now),
    snoozed: (t) => snoozedNow(t, now),
    answer: (answers, ask, decision) => answerFor(answers, ask, now, decision),
  };
}

/** One question the view asked and its answer. The arguments are the view's own inputs (kept by identity). */
export type ClockFact =
  | { kind: 'held' | 'recent' | 'shown' | 'snoozed'; of: object; was: boolean }
  | { kind: 'answer'; answers: Answers; ask: string | null | undefined; decision: AnswerDecision | null | undefined; was: AskAnswer | null };

/** A clock at `now` that keeps every question asked and its answer (each thread's once per kind). */
export function recordingClock(now: number): { clock: ViewClock; facts: ClockFact[] } {
  const at = clockAt(now);
  const facts: ClockFact[] = [];
  const seen = { held: new Map<object, boolean>(), recent: new Map<object, boolean>(), shown: new Map<object, boolean>(), snoozed: new Map<object, boolean>() };
  const one = <K extends keyof typeof seen>(kind: K, t: object, ask: () => boolean): boolean => {
    const hit = seen[kind].get(t);
    if (hit !== undefined) return hit;
    const was = ask();
    seen[kind].set(t, was);
    facts.push({ kind, of: t, was });
    return was;
  };
  return {
    facts,
    clock: {
      held: (t) => one('held', t, () => at.held(t)),
      recent: (t) => one('recent', t, () => at.recent(t)),
      shown: (t) => one('shown', t, () => at.shown(t)),
      snoozed: (t) => one('snoozed', t, () => at.snoozed(t)),
      answer: (answers, ask, decision) => {
        const was = at.answer(answers, ask, decision);
        facts.push({ kind: 'answer', answers, ask, decision, was });
        return was;
      },
    },
  };
}

/** Every question asked again at `now` gets the answer it got: a view made from those answers is the view at `now`. */
export function clockFactsHold(facts: readonly ClockFact[], now: number): boolean {
  const at = clockAt(now);
  for (const f of facts) {
    if (f.kind === 'answer') { if (at.answer(f.answers, f.ask, f.decision) !== f.was) return false; continue; }
    if (at[f.kind](f.of as never) !== f.was) return false;
  }
  return true;
}
