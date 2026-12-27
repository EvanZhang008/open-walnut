/**
 * Walnut's own merges of his threads: the node's apart that no merge of Walnut's crosses
 * (walnutMayMerge; review 2026-12-16). Once also "one reply, one card" (threads_each_question: two
 * cards of his questions that one reply answered became one, mergeOneReply), removed with each
 * question's own thread on 2026-12-19: only the agent files his messages.
 */
import type { OrgThread } from './threads-model.js';
import { keptApartPair } from './thread-one-matter.js';

/**
 * Whether Walnut, as its own writer, may merge `from` into `into`: never a pair the node kept apart
 * (either side's `apart.from` names the other), and never a thread on either side carrying an `apart`
 * the node or he wrote (a word that it is a subject of its own; an `apart` by 'agent', a model's
 * `different`, holds only for its pair). Every Walnut merge of his threads asks it
 * (tests/core/org/thread-followup-joins-doors-guard.test.ts). Pure.
 */
export function walnutMayMerge(from: Pick<OrgThread, 'id' | 'apart'>, into: Pick<OrgThread, 'id' | 'apart'>): boolean {
  if (keptApartPair(from, into)) return false;
  return ![from, into].some((t) => !!t.apart && t.apart.by !== 'agent');
}
