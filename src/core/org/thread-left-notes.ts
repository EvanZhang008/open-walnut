/**
 * Step `left_notes`, for the one-shape runner (thread-one-shape-steps.ts), which only counts: the lines a merge left on what is still open
 * (thread-merge-left.ts) that were filed as an answer. From 2026-12-24 to 2027-01-01 such a line stood under his newest message that
 * came with the merge and ended its wait, so the question it says is open read as answered by it.
 *
 * Told by the mark of the merge's own message (`mergeOf`) where it is not stored as answering none. `waits_again`: his messages with no other
 * answer, which would wait if it were; on a closed card they are counted apart (`closed`), as nothing waits there. Pure.
 */
import { waitsOn } from './thread-merged-back.js';
import { headsOf, isRaw, refOf, repliesIn, withHeads, type Raw } from './thread-one-shape.js';
import type { ReadBy } from './thread-one-shape-once.js';

export interface LeftNotes { notes: string[]; waits_again: string[]; closed: boolean }

const isNote = (r: Raw): boolean => typeof r.mergeOf === 'string' && !r.noAnswer && r.kind !== 'ask';

export function leftNotes(kept: Raw, read: ReadBy): LeftNotes | undefined {
  const notes = headsOf(kept).filter(isRaw).flatMap((h) => repliesIn(h).filter(isNote).map(refOf));
  if (!notes.length) return undefined;
  const { closed, ...open } = kept, as = withHeads(open, (h) => (repliesIn(h).some(isNote) ? { ...h, replies: (h.replies as unknown[]).map((r) => (isRaw(r) && isNote(r) ? { ...r, noAnswer: true } : r)) } : h));
  const was = waitsOn(open, read);
  return { notes, waits_again: [...waitsOn(as, read)].filter((id) => !was.has(id)).map(String), closed: isRaw(closed) };
}
