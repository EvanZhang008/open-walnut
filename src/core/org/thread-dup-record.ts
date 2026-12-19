/**
 * The record of a pair judged one matter or not (thread-one-matter-check.ts, a card being made read
 * against the open cards of its matter): each judged pair of a node (thread-audit-store.ts `judged`,
 * no map of its own) keeps both cards as they were, what nominated it, and the verdict and reason.
 */
import type { AuditCard, RepeatCandidate } from './thread-audit-rules.js';
import type { PairVerdict } from './thread-audit-rules.js';
import type { JudgedPair } from './thread-audit-store.js';

const cardOf = (s: RepeatCandidate['a']): AuditCard =>
  ({ id: s.thread.id, title: s.thread.title, state: s.thread.state, taskId: s.taskId, ...(s.taskTitle ? { taskTitle: s.taskTitle } : {}) });

/** The record of a pair just judged: the verdict, both cards as they are, what nominated it. Pure. */
export function judgedEntry(c: RepeatCandidate, v: { verdict: PairVerdict; reason: string }, sig: string, at: string, prev?: JudgedPair): JudgedPair {
  return {
    verdict: v.verdict, sig, at, ...(v.reason ? { reason: v.reason } : {}),
    cards: [cardOf(c.a), cardOf(c.b)], by: c.why,
    // Kept apart by the node: it stays with the pair (it holds only while both cards read the same: keptApart).
    ...(prev?.apart ? { apart: prev.apart } : {}),
    ...(prev?.apart && prev.outcome?.code === 'kept_apart' ? { outcome: prev.outcome } : {}),
  };
}
