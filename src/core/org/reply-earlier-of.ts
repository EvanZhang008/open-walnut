/**
 * The words of a summary without the earlier note older writes left at its end, and that note's own cut, in a module with
 * light imports (thread-one-matter.ts re-exports the summary rules). A new write keeps no copy of the result it replaces:
 * that result is a message of its own (reply-earlier.ts).
 */
import { EARLIER_NOTE } from './thread-reply-view.js';
import { heldResult } from './thread-words-over.js';
import { oneNote } from './thread-answer-max.js';
import type { OrgThread } from './thread-types.js';
import { cardSays } from './thread-said.js';

/** A summary without the earlier note a write left at its end. Pure. */
export function withoutEarlier(summary: string): string {
  return summary.replace(EARLIER_NOTE, '').trim();
}

/**
 * The summary a card stands for, as the rules that keep it read it: on a card a status line's words
 * went above a result he has not read (thread-words-over.ts heldResult), that result; else the
 * summary without its earlier note. Pure.
 */
export function cardSummaryOf(t: Pick<OrgThread, 'reply' | 'replyAt' | 'wordsOver'>): string {
  return heldResult(t) ?? withoutEarlier(cardSays(t)?.text ?? '');
}

/**
 * Earlier words as the note keeps them, at most `room` characters with the cut mark: line by line as
 * written, so a table or a list stays one (2026-12-23: flattened to one line, a table read as bars and
 * dashes), in one note (thread-answer-max.ts oneNote). Pure.
 */
export function earlierLines(words: string, room: number): string {
  const points = Array.from(oneNote(words));
  return points.length <= room ? points.join('') : `${points.slice(0, room - 1).join('').trimEnd()}\u2026`;
}
