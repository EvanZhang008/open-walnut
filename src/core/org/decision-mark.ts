/**
 * When a stored decision is over, and when one stands by its own mark: the part of that rule (thread-requests.ts askStands,
 * undecided.ts) which reads the reply alone. Apart from them because thread-view.ts asks it too, and they import that file
 * (tests/core/dynamic-import-cycle-ratchet.test.ts). Pure, browser-safe.
 */
import type { ReplyAct, ThreadReply } from './thread-requests.js';

/** Only the acts that answer a decision read it: his choice, a close, or the rules before numbers. */
export const actSettlesDecision = (how: ReplyAct | undefined): boolean => how === 'choice' || how === 'close' || how === 'legacy';

/** The decision `r` is over by what was done to it: such an act, or an answer in his own words. THE one test of a stored decision. Pure. */
export const decisionSettled = (r: { acted?: { how: ReplyAct; ended?: true } }): boolean => !!r.acted && (actSettlesDecision(r.acted.how) || !!r.acted.ended);

/** Left open though he never made it, `r` waits on him whatever its card's state says; one in words alone that he acknowledged he has answered as far as it asks. Pure. */
export const waitsByMark = (r: Pick<ThreadReply, 'kind' | 'undecided' | 'keptOpen' | 'acted' | 'options' | 'choices'>): boolean =>
  r.kind === 'ask' && !!r.undecided && !!r.keptOpen && !decisionSettled(r) && !(r.acted && !r.options?.length && !r.choices?.length);
