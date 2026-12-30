/**
 * Which letter took a send of Walnut's own. An alert whose sign-in ask joined another open letter (the
 * sign-in fold, credential-ask.ts) keeps its op key in that letter's `joinedOps`, so its retry (a restart,
 * its next check) finds it there and adds nothing again. Two letters that only sound alike stay two
 * letters: a sender that wants its words in an open letter names it (human_inbox_reply). Pure: the store
 * calls it under its write lock.
 */
import type { LetterRecord } from './types.js';
import { JOINED_OPS_MAX } from './normalize.js';

/**
 * The letter that already took this op's send (the sign-in fold), or undefined. Not one its
 * sender or a rule closed since (settled, archived with a reason): the alert's send after that is
 * its own letter (2026-12-21 review: else a settled letter took the same send again and again).
 */
export function letterJoinedBy(opKey: string | undefined, letters: readonly LetterRecord[]): LetterRecord | undefined {
  if (!opKey) return undefined;
  return letters.find((l) => l.joinedOps?.includes(opKey) && !l.settled && !(l.archived && l.archivedReason));
}

/** Remember that `letter` took this op's send. */
export function noteJoinedOp(letter: LetterRecord, opKey: string | undefined): void {
  if (!opKey || letter.createdByOp === opKey) return;
  letter.joinedOps = [...(letter.joinedOps ?? []).filter((o) => o !== opKey), opKey].slice(-JOINED_OPS_MAX);
}
